import { MAX_BYTES } from "./constants.js";
import { boundedBody } from "./bilibili.js";
import { parseCompletionStream } from "./model-stream.js";
import {
  looksLikeEventStream,
  parseAnthropicPayload,
  parseResponsesPayload,
  parseResponsesStream,
  readErrorSnippet,
  shouldFallbackToResponses,
  shouldRetryResponsesStream,
  shouldRetryWithoutReasoning,
  stripJsonFence,
} from "./gateway-protocols.js";
import type { Fetcher } from "./types.js";

export {
  GATEWAY_PRESETS,
  shouldFallbackToResponses,
  shouldRetryResponsesStream,
  parseResponsesStream,
  parseResponsesPayload,
  parseAnthropicPayload,
} from "./gateway-protocols.js";

export interface GatewayConfig {
  base: string;
  model: string;
  protocol: "openai" | "anthropic";
  noKey: boolean;
  endpoint: "" | "chat" | "responses";
}

export const GATEWAY_PROTOCOLS = Object.freeze(["openai", "anthropic"]);
export const GATEWAY_ENDPOINTS = Object.freeze(["", "chat", "responses"]);

function isPrivateIpv4(host: string): boolean {
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) {
    return false;
  }
  const octets = ipv4.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 127 || a === 10) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return (a === 192 && b === 168) || (a === 169 && b === 254);
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = String(hostname || "").toLowerCase();
  if (!host) {
    return false;
  }
  if (host === "localhost" || host === "[::1]" || host === "::1") {
    return true;
  }
  if (isPrivateIpv4(host) || /\.(?:local|lan|internal)$/.test(host)) {
    return true;
  }
  return !host.includes(".") && !host.includes(":");
}

function isCleanBaseUrl(url: URL, value: string): boolean {
  const validScheme = url.protocol === "https:" || url.protocol === "http:";
  const noParts = !url.username && !url.password && !url.search && !url.hash;
  const cleanChars = !/[?#%\\]/.test(value);
  const cleanPath = /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname);
  return validScheme && Boolean(url.hostname) && noParts && cleanChars && cleanPath;
}

// Never derive a privileged request destination from page messages or model output.
export function gatewayBase(rawValue: unknown): string {
  const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
  if (!trimmed || /\s/.test(trimmed) || /^[/\\]/.test(trimmed)) {
    throw new Error("请填写网关 Base URL。");
  }
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (!explicit && /^[a-z][\w+.-]*:(?!\d+(?:\/|$))/i.test(trimmed)) {
    throw new Error("地址格式无效，请填写 HTTP 或 HTTPS 的 Base URL。");
  }
  let url: URL;
  try {
    if (explicit) {
      url = new URL(trimmed);
    } else {
      const probe = new URL("http://" + trimmed);
      url = isLocalOrPrivateHost(probe.hostname) ? probe : new URL("https://" + trimmed);
    }
  } catch {
    throw new Error("地址格式无效，请填写 HTTP 或 HTTPS 的 Base URL。");
  }
  if (!isCleanBaseUrl(url, trimmed)) {
    throw new Error("请填写 HTTP 或 HTTPS 的 Base URL，不可包含凭据、参数或片段。");
  }
  if (url.pathname.replace(/\/$/, "").endsWith("/chat/completions")) {
    throw new Error("请填写 Base URL（例如以 /v1 结尾），不包含 /chat/completions。");
  }
  return url.href.replace(/\/$/, "");
}

export function isHttpGateway(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }
  try {
    return new URL(gatewayBase(value)).protocol === "http:";
  } catch {
    return false;
  }
}

// Host access is scheme + hostname; the transport separately pins the exact port and path.
export function gatewayHostPattern(base: string): string {
  const url = new URL(gatewayBase(base));
  return url.protocol + "//" + url.hostname + "/*";
}

export function gatewayConfig(settings: Record<string, unknown>): GatewayConfig | null {
  if (settings.modelProvider !== "compatible" || !settings.gatewayUrl) {
    return null;
  }
  const base = gatewayBase(settings.gatewayUrl);
  const model = (settings.gatewayModel as string) || "";
  // An empty model is a saved setup draft: its key can list models, but cannot run inference.
  if (model !== "" && !validGatewayModel(model)) {
    throw new Error("请填写网关模型 ID。");
  }
  const protocol = settings.gatewayProtocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(settings.gatewayNoKey);
  const endpoint =
    protocol === "openai" && ["chat", "responses"].includes(settings.gatewayEndpoint as string)
      ? (settings.gatewayEndpoint as "chat" | "responses")
      : "";
  return { base, model, protocol, noKey, endpoint };
}

export function validGatewayModel(model: unknown): model is string {
  return typeof model === "string" && /^[\w.:-][\w.:/@+-]{0,199}$/.test(model);
}

export function gatewayNamespace(config: GatewayConfig | null | undefined): string {
  return config
    ? "compatible:" +
        (config.protocol || "openai") +
        ":" +
        encodeURIComponent(config.base) +
        ":" +
        encodeURIComponent(config.model)
    : "";
}

export function gatewayKeyFor(
  secret: { base?: string; key?: string } | null | undefined,
  config: { base: string } | null | undefined,
): string {
  return config && secret?.base === config.base ? secret.key || "" : "";
}

export function gatewaySecret(
  base: string,
  key: unknown,
  previous?: { base?: string; key?: string } | null,
): { base: string; key: string } {
  if (typeof key !== "string" || key.length > 2048 || /[^\x21-\x7e]/.test(key)) {
    throw new Error("网关 Key 格式异常。");
  }
  return { base, key: key || gatewayKeyFor(previous, { base }) };
}

export function gatewayHeaders(
  config: Pick<GatewayConfig, "protocol" | "noKey">,
  key: string,
): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (!config.noKey && key) {
      headers["x-api-key"] = key;
    }
  } else if (!config.noKey && key) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

interface ModelRequestLike {
  messages?: Array<{ role?: string; content?: string }>;
  max_tokens?: number;
  temperature?: number;
  thinking?: unknown;
  response_format?: { type?: string };
  [key: string]: unknown;
}

export function gatewayRequest(request: ModelRequestLike, config: GatewayConfig, review = false) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const body: Record<string, unknown> = { ...request };
  delete body.thinking;
  if (new URL(config.base).origin === "https://api.openai.com") {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
    delete body.temperature;
  }
  return {
    ...body,
    model: config.model,
    stream: false,
    ...(review ? { reasoning_effort: "high" } : {}),
    // WorkBuddy exposes DeepSeek's mode switch; do not impose it on other providers.
    ...(/^cn:deepseek-/.test(config.model)
      ? { thinking: { type: review ? "enabled" : "disabled" } }
      : {}),
  };
}

function splitMessages(messages: Array<{ role?: string; content?: string }> = []) {
  const systemParts: string[] = [];
  const rest: Array<{ role: string; content: string }> = [];
  for (const item of messages) {
    if (item?.role === "system") {
      systemParts.push(String(item.content || ""));
    } else if (item?.role) {
      rest.push({ role: item.role, content: String(item.content || "") });
    }
  }
  return { system: systemParts.join("\n\n"), messages: rest };
}

export function gatewayResponsesRequest(
  request: ModelRequestLike,
  config: GatewayConfig,
  review = false,
) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const { system, messages } = splitMessages(request.messages);
  const input =
    messages.length === 1 && messages[0].role === "user" ? messages[0].content : messages;
  return {
    model: config.model,
    ...(system ? { instructions: system } : {}),
    input,
    max_output_tokens: request.max_tokens || 8192,
    ...(request.response_format?.type === "json_object"
      ? { text: { format: { type: "json_object" } } }
      : {}),
    ...(review ? { reasoning: { effort: "high" } } : {}),
    stream: false,
  };
}

export function gatewayAnthropicRequest(
  request: ModelRequestLike,
  config: GatewayConfig,
  review = false,
) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const { system, messages } = splitMessages(request.messages);
  return {
    model: config.model,
    max_tokens: request.max_tokens || 8192,
    ...(system ? { system } : {}),
    messages,
    ...(review ? {} : { temperature: 0 }),
  };
}

function attemptSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timerSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timerSignal;
  }
  return typeof AbortSignal.any === "function"
    ? AbortSignal.any([timerSignal, externalSignal])
    : externalSignal.aborted
      ? externalSignal
      : timerSignal;
}

type GatewayResult = { ok: boolean; status?: number; payload?: Record<string, unknown> };

async function runResponsesRequest(
  send: (path: string, body: unknown) => Promise<Response>,
  request: ModelRequestLike,
  config: GatewayConfig,
  opts: { stream: boolean; includeReasoning: boolean },
): Promise<GatewayResult> {
  const reqBody = {
    ...gatewayResponsesRequest(request, config, opts.includeReasoning),
    stream: opts.stream,
  };
  const response = await send("/responses", reqBody);
  if (!response.ok) {
    if (response.status === 400) {
      const snippet = await readErrorSnippet(response);
      if (!opts.stream && shouldRetryResponsesStream(response.status, snippet)) {
        return runResponsesRequest(send, request, config, { ...opts, stream: true });
      }
      if (opts.includeReasoning && shouldRetryWithoutReasoning(response.status, snippet, true)) {
        return runResponsesRequest(send, request, config, { ...opts, includeReasoning: false });
      }
    }
    return { ok: false, status: response.status };
  }
  const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
  const contentType = response.headers?.get("content-type") || "";
  const payload =
    opts.stream || looksLikeEventStream(contentType, body)
      ? parseResponsesStream(body)
      : parseResponsesPayload(JSON.parse(body) as Record<string, unknown>);
  return { ok: true, payload };
}

async function parseChatCompletionResponse(
  response: Response,
  request: ModelRequestLike,
): Promise<GatewayResult> {
  const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
  const contentType = response.headers?.get("content-type") || "";
  const payload = (
    looksLikeEventStream(contentType, body) ? parseCompletionStream(body) : JSON.parse(body)
  ) as { choices?: Array<{ message?: { content?: string } }> };
  if (
    request.response_format?.type === "json_object" &&
    typeof payload?.choices?.[0]?.message?.content === "string"
  ) {
    payload.choices[0].message.content = stripJsonFence(payload.choices[0].message.content);
  }
  return { ok: true, payload };
}

export async function executeGatewayRequest(
  fetcher: Fetcher,
  request: ModelRequestLike,
  config: GatewayConfig,
  key: string,
  {
    review = false,
    signal,
    timeoutMs = 120000,
  }: { review?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<GatewayResult> {
  const headers = gatewayHeaders(config, key);
  const send = (path: string, body: unknown) =>
    fetcher(config.base + path, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      signal: attemptSignal(timeoutMs, signal),
      headers,
      body: JSON.stringify(body),
    });

  if (config.protocol === "anthropic") {
    const response = await send("/messages", gatewayAnthropicRequest(request, config, review));
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
    return {
      ok: true,
      payload: parseAnthropicPayload(JSON.parse(body) as Record<string, unknown>),
    };
  }

  if (config.endpoint === "responses") {
    return runResponsesRequest(send, request, config, { stream: false, includeReasoning: review });
  }

  const response = await send("/chat/completions", gatewayRequest(request, config, review));
  if (!response.ok) {
    if ([400, 404, 422, 501].includes(response.status)) {
      const snippet = await readErrorSnippet(response);
      if (shouldFallbackToResponses(response.status, snippet)) {
        return runResponsesRequest(send, request, config, {
          stream: false,
          includeReasoning: review,
        });
      }
    }
    return { ok: false, status: response.status };
  }
  return parseChatCompletionResponse(response, request);
}

export function gatewayUsage(raw: Record<string, unknown> | null | undefined) {
  if (!raw) {
    return null;
  }
  const count = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const credit =
    typeof raw.credit === "number" && Number.isFinite(raw.credit) && raw.credit >= 0
      ? raw.credit
      : null;
  return {
    promptTokens: count(raw.prompt_tokens),
    outputTokens: count(raw.completion_tokens),
    credit,
    costCny: null,
    provider: "compatible",
  };
}
