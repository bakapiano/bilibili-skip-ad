import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { executeGatewayRequest, gatewayBase, gatewaySecret, validGatewayModel } from "./gateway.js";
import { firstPassRequest, parseFirstPass } from "./two-tier.js";

const SAMPLE_AD_CONTEXT = Object.freeze({
  video: Object.freeze({
    bvid: "BV1TEST00001",
    page: 1,
    cid: 1,
    title: "显示器色域科普与日常护眼设置",
    duration: 30,
  }),
  cues: Object.freeze([
    Object.freeze({
      id: 1,
      from: 0,
      to: 6,
      content: "大家好，今天聊聊显示器色域和色准的基本概念。",
    }),
    Object.freeze({
      id: 2,
      from: 6,
      to: 14,
      content: "开始前先感谢本期赞助商星云快充，氮化镓百瓦充电头小巧不发烫。",
    }),
    Object.freeze({
      id: 3,
      from: 14,
      to: 21,
      content: "点击评论区置顶链接报我暗号，领专属优惠券立减五十元。",
    }),
    Object.freeze({
      id: 4,
      from: 21,
      to: 30,
      content: "好，回到正题，我们先看 sRGB 和 P3 色域的区别。",
    }),
  ]),
});

function summarizeAdProbeResult(content) {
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

// Read the directory before applying a draft; reuse a saved key only for its original base.
export async function listGatewayModels(draft, previous, fetcher, hasPermission) {
  let base;
  try {
    base = gatewayBase(draft?.base);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", error?.message || "请填写网关 Base URL。");
  }
  const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    try {
      ({ key } = gatewaySecret(base, draft?.key || "", previous));
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("SETTINGS", error?.message || "网关 Key 格式异常。");
    }
    assert(key, "KEY", "请为这个网关地址填写专用 API Key。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该网关的站点权限。");
  const headers = { Accept: "application/json" };
  if (protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (key) {
      headers["x-api-key"] = key;
    }
  } else if (key) {
    headers.Authorization = "Bearer " + key;
  }
  let response;
  try {
    response = await fetcher(base + "/models", {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers,
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError("TIMEOUT", "获取模型列表超时，请确认服务已启动且网络可达。");
    }
    throw new AppError("GATEWAY_NETWORK", "无法连接到接口地址，请确认服务已启动或检查地址。");
  }
  assert(response.ok, "GATEWAY_HTTP", `模型目录返回 HTTP ${response.status}，请检查地址和 Key。`);
  let list;
  try {
    list = JSON.parse(new TextDecoder().decode(await boundedBody(response)));
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("GATEWAY_MODELS", "网关返回的模型目录不是有效的 JSON。");
  }
  assert(Array.isArray(list.data), "GATEWAY_MODELS", "网关未返回兼容的模型目录。");
  const models = [];
  const seen = new Set();
  const endpoints = {};
  for (const item of list.data) {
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

export async function testGatewayConnection(draft, savedSecrets, fetcher, hasPermission) {
  const get = fetcher.bind(globalThis);
  const started = performance.now();
  const provider = draft?.provider === "deepseek" ? "deepseek" : "compatible";

  if (provider === "deepseek") {
    const rawKey = typeof draft?.key === "string" ? draft.key.trim() : "";
    const savedKey =
      typeof savedSecrets?.deepseekKey === "string" ? savedSecrets.deepseekKey.trim() : "";
    const key = rawKey || savedKey;
    assert(key, "KEY", "请先填写或保存 DeepSeek API Key。");
    assert(key.length <= 2048 && !/\s/.test(key), "KEY", "DeepSeek API Key 格式异常。");
    const probeBody = {
      ...firstPassRequest(SAMPLE_AD_CONTEXT),
      model: "deepseek-chat",
      max_tokens: 512,
    };
    let response;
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
        body: JSON.stringify(probeBody),
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new AppError("TIMEOUT", "连接 DeepSeek 接口超时，请检查网络后重试。");
      }
      throw new AppError("GATEWAY_NETWORK", "无法连接 DeepSeek 接口，请检查网络状态。");
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new AppError("KEY", `DeepSeek API Key 无效或无权限（HTTP ${response.status}）。`);
      }
      if (response.status === 402) {
        throw new AppError("GATEWAY_HTTP", "DeepSeek 账户余额不足（HTTP 402）。");
      }
      if (response.status === 429) {
        throw new AppError("GATEWAY_HTTP", "DeepSeek 请求过于频繁，请稍后再试（HTTP 429）。");
      }
      throw new AppError("GATEWAY_HTTP", `DeepSeek 接口返回 HTTP ${response.status}，请稍后重试。`);
    }
    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(await boundedBody(response)));
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError("OUTPUT", "DeepSeek 接口返回的响应不是有效的 JSON。");
    }
    assert(
      Array.isArray(payload?.choices) && payload.choices.length > 0,
      "OUTPUT",
      "DeepSeek 接口返回的响应格式异常。",
    );
    const content = payload.choices[0]?.message?.content;
    const summary = summarizeAdProbeResult(content);
    return {
      ok: true,
      elapsedMs: Math.max(1, Math.round(performance.now() - started)),
      model: "deepseek-chat",
      endpoint: "chat",
      ...summary,
    };
  }

  let base;
  try {
    base = gatewayBase(draft?.base);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", error?.message || "请填写网关 Base URL。");
  }
  const model = String(draft?.model || "").trim();
  assert(validGatewayModel(model), "SETTINGS", "请先选择或填写有效的模型 ID。");
  const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(draft?.noKey);
  const endpoint =
    protocol === "openai" && ["chat", "responses"].includes(draft?.endpoint) ? draft.endpoint : "";
  let key = "";
  if (!noKey) {
    try {
      ({ key } = gatewaySecret(
        base,
        typeof draft?.key === "string" ? draft.key.trim() : "",
        savedSecrets?.gatewaySecret || null,
      ));
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("SETTINGS", error?.message || "网关 Key 格式异常。");
    }
    assert(key, "KEY", "请为这个网关地址填写 API Key，或开启免 Key 模式。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该网关的站点权限。");

  const config = { base, model, protocol, noKey, endpoint };
  let usedEndpoint = protocol === "anthropic" ? "messages" : endpoint || "chat";
  const observedFetch = (url, init) => {
    try {
      const pathname = new URL(url).pathname;
      if (pathname.endsWith("/responses")) {
        usedEndpoint = "responses";
      } else if (pathname.endsWith("/messages")) {
        usedEndpoint = "messages";
      } else if (pathname.endsWith("/chat/completions")) {
        usedEndpoint = "chat";
      }
    } catch {
      // Keep default endpoint hint if URL parsing fails.
    }
    return get(url, init);
  };

  let result;
  try {
    result = await executeGatewayRequest(
      observedFetch,
      {
        ...firstPassRequest(SAMPLE_AD_CONTEXT),
        max_tokens: 512,
      },
      config,
      key,
      { review: false, timeoutMs: 30000 },
    );
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError("TIMEOUT", "网关测试超时，请确认服务已启动且网络可达。");
    }
    if (error instanceof SyntaxError) {
      throw new AppError("OUTPUT", "网关返回的响应不是有效的 JSON。");
    }
    throw new AppError("GATEWAY_NETWORK", "无法连接到网关地址，请确认服务已启动或检查地址。");
  }
  if (!result?.ok) {
    if (result?.status === 401 || result?.status === 403) {
      throw new AppError("KEY", `网关认证失败（HTTP ${result.status}），请检查 API Key。`);
    }
    if (result?.status === 404) {
      throw new AppError("GATEWAY_HTTP", "网关返回 HTTP 404，请检查接口地址、协议和模型名。");
    }
    throw new AppError(
      "GATEWAY_HTTP",
      `网关返回 HTTP ${result?.status || 0}，请检查地址、协议、Key 和模型名。`,
    );
  }
  assert(
    Array.isArray(result.payload?.choices) && result.payload.choices.length > 0,
    "OUTPUT",
    "网关返回了不兼容的响应格式。",
  );
  const content = result.payload.choices[0]?.message?.content;
  const summary = summarizeAdProbeResult(content);
  return {
    ok: true,
    elapsedMs: Math.max(1, Math.round(performance.now() - started)),
    model,
    endpoint: usedEndpoint,
    ...summary,
  };
}
