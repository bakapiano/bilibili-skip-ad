import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import {
  executeGatewayRequest,
  gatewayBase,
  gatewaySecret,
  validGatewayModel,
  type GatewayConfig,
} from "./gateway.js";
import { firstPassRequest, parseFirstPass } from "./two-tier.js";
import type { Fetcher, VideoContext } from "./types.js";

const SAMPLE_AD_CONTEXT: VideoContext = Object.freeze({
  video: Object.freeze({
    bvid: "BV1TEST00001",
    page: 1,
    cid: 1,
    title: "显示器色域科普与日常护眼设置",
    part: "",
    duration: 30,
  }),
  cues: [
    { id: 1, from: 0, to: 6, content: "大家好，今天聊聊显示器色域和色准的基本概念。" },
    {
      id: 2,
      from: 6,
      to: 14,
      content: "开始前先感谢本期赞助商星云快充，氮化镓百瓦充电头小巧不发烫。",
    },
    { id: 3, from: 14, to: 21, content: "点击评论区置顶链接报我暗号，领专属优惠券立减五十元。" },
    { id: 4, from: 21, to: 30, content: "好，回到正题，我们先看 sRGB 和 P3 色域的区别。" },
  ],
  source: "sample",
  video_key: "BV1TEST00001:p1:1",
  transcript_sha256: "",
});

function summarizeAdProbeResult(content: string) {
  const parsed = parseFirstPass(SAMPLE_AD_CONTEXT, content);
  const blocks = [...parsed.direct, ...parsed.pending];
  const segmentCount = blocks.length;
  const brand = blocks[0]?.subject || "";
  const detail =
    segmentCount > 0
      ? brand
        ? `识别出 ${segmentCount} 段示例广告（${brand}）`
        : `识别出 ${segmentCount} 段示例广告`
      : "已通过 JSON 广告指令校验（识别出 0 段示例广告）";
  return { segmentCount, brand, detail };
}

function resolveDraftBase(rawBase: unknown): string {
  try {
    return gatewayBase(rawBase);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError(
          "SETTINGS",
          (error as { message?: string })?.message || "请填写网关 Base URL。",
        );
  }
}

function resolveDraftKey(
  base: string,
  rawKey: string,
  previous: { base?: string; key?: string } | null | undefined,
): string {
  try {
    return gatewaySecret(base, rawKey, previous).key;
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", (error as { message?: string })?.message || "网关 Key 格式异常。");
  }
}

function parseModelDirectoryItems(
  data: Array<{ id?: string; supported_endpoints?: unknown[] }>,
  protocol: "openai" | "anthropic",
) {
  const models: string[] = [];
  const seen = new Set<string>();
  const endpoints: Record<string, string> = {};
  for (const item of data) {
    const id = item?.id;
    if (!validGatewayModel(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    models.push(id);
    if (protocol === "openai") {
      const supported = Array.isArray(item.supported_endpoints)
        ? item.supported_endpoints.map((ep) => String(ep).toLowerCase())
        : [];
      const hasResponses = supported.some((ep) => ep === "/responses" || ep.endsWith("/responses"));
      const hasChat = supported.some(
        (ep) => ep === "/chat/completions" || ep.endsWith("/chat/completions"),
      );
      endpoints[id] = hasResponses && !hasChat ? "responses" : "chat";
    }
  }
  return { models, endpoints };
}

function directoryHeaders(protocol: "openai" | "anthropic", key: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (key) {
      headers["x-api-key"] = key;
    }
  } else if (key) {
    headers.Authorization = "Bearer " + key;
  }
  return headers;
}

// Read the directory before applying a draft; reuse a saved key only for its original base.
export async function listGatewayModels(
  draft: { base?: string; protocol?: string; noKey?: boolean; key?: string } | undefined,
  previous: { base?: string; key?: string } | null | undefined,
  fetcher: Fetcher,
  hasPermission: (target: { base: string }) => Promise<boolean>,
) {
  const base = resolveDraftBase(draft?.base);
  const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
  let key = "";
  if (!draft?.noKey) {
    key = resolveDraftKey(base, draft?.key || "", previous);
    assert(key, "KEY", "请为这个网关地址填写专用 API Key。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该网关的站点权限。");
  let response: Response;
  try {
    response = await fetcher(base + "/models", {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: directoryHeaders(protocol, key),
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    const errName = (error as { name?: string })?.name;
    if (errName === "TimeoutError" || errName === "AbortError") {
      throw new AppError("TIMEOUT", "获取模型列表超时，请确认服务已启动且网络可达。");
    }
    throw new AppError("GATEWAY_NETWORK", "无法连接到接口地址，请确认服务已启动或检查地址。");
  }
  assert(response.ok, "GATEWAY_HTTP", `模型目录返回 HTTP ${response.status}，请检查地址和 Key。`);
  let list: { data?: Array<{ id?: string; supported_endpoints?: unknown[] }> };
  try {
    list = JSON.parse(new TextDecoder().decode(await boundedBody(response))) as typeof list;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("GATEWAY_MODELS", "网关返回的模型目录不是有效的 JSON。");
  }
  assert(Array.isArray(list.data), "GATEWAY_MODELS", "网关未返回兼容的模型目录。");
  return parseModelDirectoryItems(list.data, protocol);
}

function throwDeepSeekProbeHttp(status: number): never {
  if (status === 401 || status === 403) {
    throw new AppError("KEY", `DeepSeek API Key 无效或无权限（HTTP ${status}）。`);
  }
  if (status === 402) {
    throw new AppError("GATEWAY_HTTP", "DeepSeek 账户余额不足（HTTP 402）。");
  }
  if (status === 429) {
    throw new AppError("GATEWAY_HTTP", "DeepSeek 请求过于频繁，请稍后再试（HTTP 429）。");
  }
  throw new AppError("GATEWAY_HTTP", `DeepSeek 接口返回 HTTP ${status}，请稍后重试。`);
}

function mapDeepSeekProbeError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  const errName = (error as { name?: string })?.name;
  if (errName === "TimeoutError" || errName === "AbortError") {
    throw new AppError("TIMEOUT", "连接 DeepSeek 接口超时，请检查网络后重试。");
  }
  throw new AppError("GATEWAY_NETWORK", "无法连接 DeepSeek 接口，请检查网络状态。");
}

async function parseDeepSeekProbePayload(response: Response) {
  try {
    return JSON.parse(new TextDecoder().decode(await boundedBody(response))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("OUTPUT", "DeepSeek 接口返回的响应不是有效的 JSON。");
  }
}

async function testDeepSeekConnection(
  draft: { key?: string } | undefined,
  savedSecrets: { deepseekKey?: string } | undefined,
  get: Fetcher,
  started: number,
) {
  const key =
    (typeof draft?.key === "string" ? draft.key.trim() : "") ||
    (typeof savedSecrets?.deepseekKey === "string" ? savedSecrets.deepseekKey.trim() : "");
  assert(key, "KEY", "请先填写或保存 DeepSeek API Key。");
  assert(key.length <= 2048 && !/\s/.test(key), "KEY", "DeepSeek API Key 格式异常。");
  let response: Response;
  try {
    response = await get("https://api.deepseek.com/chat/completions", {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(25000),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        ...firstPassRequest(SAMPLE_AD_CONTEXT),
        model: "deepseek-chat",
        max_tokens: 512,
      }),
    });
  } catch (error) {
    mapDeepSeekProbeError(error);
  }
  if (!response.ok) {
    throwDeepSeekProbeHttp(response.status);
  }
  const payload = await parseDeepSeekProbePayload(response);
  assert(
    Array.isArray(payload?.choices) && payload.choices.length > 0,
    "OUTPUT",
    "DeepSeek 接口返回的响应格式异常。",
  );
  const summary = summarizeAdProbeResult(payload.choices[0]?.message?.content || "");
  return {
    ok: true,
    elapsedMs: Math.max(1, Math.round(performance.now() - started)),
    model: "deepseek-chat",
    endpoint: "chat",
    ...summary,
  };
}

function mapCompatibleProbeError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  const errName = (error as { name?: string })?.name;
  if (errName === "TimeoutError" || errName === "AbortError") {
    throw new AppError("TIMEOUT", "网关测试超时，请确认服务已启动且网络可达。");
  }
  if (error instanceof SyntaxError) {
    throw new AppError("OUTPUT", "网关返回的响应不是有效的 JSON。");
  }
  throw new AppError("GATEWAY_NETWORK", "无法连接到网关地址，请确认服务已启动或检查地址。");
}

function throwCompatibleProbeHttp(status: number | undefined): never {
  if (status === 401 || status === 403) {
    throw new AppError("KEY", `网关认证失败（HTTP ${status}），请检查 API Key。`);
  }
  if (status === 404) {
    throw new AppError("GATEWAY_HTTP", "网关返回 HTTP 404，请检查接口地址、协议和模型名。");
  }
  throw new AppError(
    "GATEWAY_HTTP",
    `网关返回 HTTP ${status || 0}，请检查地址、协议、Key 和模型名。`,
  );
}

function trackEndpointHint(url: string, fallback: string): string {
  try {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith("/responses")) {
      return "responses";
    }
    if (pathname.endsWith("/messages")) {
      return "messages";
    }
    if (pathname.endsWith("/chat/completions")) {
      return "chat";
    }
  } catch {
    // Keep default endpoint hint if URL parsing fails.
  }
  return fallback;
}

function resolveProbeEndpoint(protocol: "openai" | "anthropic", rawEndpoint?: string) {
  if (protocol === "openai" && (rawEndpoint === "chat" || rawEndpoint === "responses")) {
    return rawEndpoint;
  }
  return "";
}

function resolveCompatibleProbeConfig(
  draft:
    | {
        base?: string;
        model?: string;
        protocol?: string;
        noKey?: boolean;
        endpoint?: string;
        key?: string;
      }
    | undefined,
  savedSecrets: { gatewaySecret?: { base?: string; key?: string } | null } | undefined,
) {
  const base = resolveDraftBase(draft?.base);
  const model = String(draft?.model || "").trim();
  assert(validGatewayModel(model), "SETTINGS", "请先选择或填写有效的模型 ID。");
  const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(draft?.noKey);
  const endpoint = resolveProbeEndpoint(protocol, draft?.endpoint);
  let key = "";
  if (!noKey) {
    const rawKey = typeof draft?.key === "string" ? draft.key.trim() : "";
    key = resolveDraftKey(base, rawKey, savedSecrets?.gatewaySecret || null);
    assert(key, "KEY", "请为这个网关地址填写 API Key，或开启免 Key 模式。");
  }
  const config: GatewayConfig = { base, model, protocol, noKey, endpoint };
  return { config, key };
}

export async function testGatewayConnection(
  draft:
    | {
        provider?: string;
        base?: string;
        model?: string;
        protocol?: string;
        noKey?: boolean;
        endpoint?: string;
        key?: string;
      }
    | undefined,
  savedSecrets:
    { deepseekKey?: string; gatewaySecret?: { base?: string; key?: string } | null } | undefined,
  fetcher: Fetcher,
  hasPermission: (target: { base: string }) => Promise<boolean>,
) {
  const get = fetcher.bind(globalThis);
  const started = performance.now();
  if (draft?.provider === "deepseek") {
    return testDeepSeekConnection(draft, savedSecrets, get, started);
  }
  const { config, key } = resolveCompatibleProbeConfig(draft, savedSecrets);
  assert(await hasPermission({ base: config.base }), "HOST", "没有该网关的站点权限。");

  let usedEndpoint = config.protocol === "anthropic" ? "messages" : config.endpoint || "chat";
  const observedFetch: Fetcher = (url, init) => {
    usedEndpoint = trackEndpointHint(String(url), usedEndpoint);
    return get(url, init);
  };

  let result: Awaited<ReturnType<typeof executeGatewayRequest>>;
  try {
    result = await executeGatewayRequest(
      observedFetch,
      { ...firstPassRequest(SAMPLE_AD_CONTEXT), max_tokens: 512 },
      config,
      key,
      { review: false, timeoutMs: 30000 },
    );
  } catch (error) {
    mapCompatibleProbeError(error);
  }
  if (!result?.ok) {
    throwCompatibleProbeHttp(result?.status);
  }
  const choices = result.payload?.choices as Array<{ message?: { content?: string } }> | undefined;
  assert(Array.isArray(choices) && choices.length > 0, "OUTPUT", "网关返回了不兼容的响应格式。");
  const summary = summarizeAdProbeResult(choices[0]?.message?.content || "");
  return {
    ok: true,
    elapsedMs: Math.max(1, Math.round(performance.now() - started)),
    model: config.model,
    endpoint: usedEndpoint,
    ...summary,
  };
}
