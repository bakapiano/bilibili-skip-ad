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
  stripJsonFence
} from "./gateway-protocols.js";
import {
  GATEWAY_PRESETS,
  shouldFallbackToResponses as shouldFallbackToResponses2,
  shouldRetryResponsesStream as shouldRetryResponsesStream2,
  parseResponsesStream as parseResponsesStream2,
  parseResponsesPayload as parseResponsesPayload2,
  parseAnthropicPayload as parseAnthropicPayload2
} from "./gateway-protocols.js";
const GATEWAY_PROTOCOLS = Object.freeze(["openai", "anthropic"]);
const GATEWAY_ENDPOINTS = Object.freeze(["", "chat", "responses"]);
function isPrivateIpv4(host) {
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
  return a === 192 && b === 168 || a === 169 && b === 254;
}
function isLocalOrPrivateHost(hostname) {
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
function isCleanBaseUrl(url, value) {
  const validScheme = url.protocol === "https:" || url.protocol === "http:";
  const noParts = !url.username && !url.password && !url.search && !url.hash;
  const cleanChars = !/[?#%\\]/.test(value);
  const cleanPath = /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname);
  return validScheme && Boolean(url.hostname) && noParts && cleanChars && cleanPath;
}
function gatewayBase(rawValue) {
  const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
  if (!trimmed || /\s/.test(trimmed) || /^[/\\]/.test(trimmed)) {
    throw new Error("请填写网关 Base URL。");
  }
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (!explicit && /^[a-z][\w+.-]*:(?!\d+(?:\/|$))/i.test(trimmed)) {
    throw new Error("地址格式无效，请填写 HTTP 或 HTTPS 的 Base URL。");
  }
  let url;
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
function isHttpGateway(value) {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }
  try {
    return new URL(gatewayBase(value)).protocol === "http:";
  } catch {
    return false;
  }
}
function gatewayHostPattern(base) {
  const url = new URL(gatewayBase(base));
  return url.protocol + "//" + url.hostname + "/*";
}
function gatewayConfig(settings) {
  if (settings.modelProvider !== "compatible" || !settings.gatewayUrl) {
    return null;
  }
  const base = gatewayBase(settings.gatewayUrl);
  const model = settings.gatewayModel || "";
  if (model !== "" && !validGatewayModel(model)) {
    throw new Error("请填写网关模型 ID。");
  }
  const protocol = settings.gatewayProtocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(settings.gatewayNoKey);
  const endpoint = protocol === "openai" && ["chat", "responses"].includes(settings.gatewayEndpoint) ? settings.gatewayEndpoint : "";
  return { base, model, protocol, noKey, endpoint };
}
function validGatewayModel(model) {
  return typeof model === "string" && /^[\w.:-][\w.:/@+-]{0,199}$/.test(model);
}
function gatewayNamespace(config) {
  return config ? "compatible:" + (config.protocol || "openai") + ":" + encodeURIComponent(config.base) + ":" + encodeURIComponent(config.model) : "";
}
function gatewayKeyFor(secret, config) {
  return config && secret?.base === config.base ? secret.key || "" : "";
}
function gatewaySecret(base, key, previous) {
  if (typeof key !== "string" || key.length > 2048 || /[^\x21-\x7e]/.test(key)) {
    throw new Error("网关 Key 格式异常。");
  }
  return { base, key: key || gatewayKeyFor(previous, { base }) };
}
function gatewayHeaders(config, key) {
  const headers = { "Content-Type": "application/json" };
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
function gatewayRequest(request, config, review = false) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const body = { ...request };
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
    ...review ? { reasoning_effort: "high" } : {},
    // WorkBuddy exposes DeepSeek's mode switch; do not impose it on other providers.
    .../^cn:deepseek-/.test(config.model) ? { thinking: { type: review ? "enabled" : "disabled" } } : {}
  };
}
function splitMessages(messages = []) {
  const systemParts = [];
  const rest = [];
  for (const item of messages) {
    if (item?.role === "system") {
      systemParts.push(String(item.content || ""));
    } else if (item?.role) {
      rest.push({ role: item.role, content: String(item.content || "") });
    }
  }
  return { system: systemParts.join("\n\n"), messages: rest };
}
function gatewayResponsesRequest(request, config, review = false) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const { system, messages } = splitMessages(request.messages);
  const input = messages.length === 1 && messages[0].role === "user" ? messages[0].content : messages;
  return {
    model: config.model,
    ...system ? { instructions: system } : {},
    input,
    max_output_tokens: request.max_tokens || 8192,
    ...request.response_format?.type === "json_object" ? { text: { format: { type: "json_object" } } } : {},
    ...review ? { reasoning: { effort: "high" } } : {},
    stream: false
  };
}
function gatewayAnthropicRequest(request, config, review = false) {
  if (!validGatewayModel(config.model)) {
    throw new Error("请先选择网关模型。");
  }
  const { system, messages } = splitMessages(request.messages);
  return {
    model: config.model,
    max_tokens: request.max_tokens || 8192,
    ...system ? { system } : {},
    messages,
    ...review ? {} : { temperature: 0 }
  };
}
function attemptSignal(timeoutMs, externalSignal) {
  const timerSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timerSignal;
  }
  return typeof AbortSignal.any === "function" ? AbortSignal.any([timerSignal, externalSignal]) : externalSignal.aborted ? externalSignal : timerSignal;
}
async function runResponsesRequest(send, request, config, opts) {
  const reqBody = {
    ...gatewayResponsesRequest(request, config, opts.includeReasoning),
    stream: opts.stream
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
  const payload = opts.stream || looksLikeEventStream(contentType, body) ? parseResponsesStream(body) : parseResponsesPayload(JSON.parse(body));
  return { ok: true, payload };
}
async function parseChatCompletionResponse(response, request) {
  const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
  const contentType = response.headers?.get("content-type") || "";
  const payload = looksLikeEventStream(contentType, body) ? parseCompletionStream(body) : JSON.parse(body);
  if (request.response_format?.type === "json_object" && typeof payload?.choices?.[0]?.message?.content === "string") {
    payload.choices[0].message.content = stripJsonFence(payload.choices[0].message.content);
  }
  return { ok: true, payload };
}
async function executeGatewayRequest(fetcher, request, config, key, {
  review = false,
  signal,
  timeoutMs = 12e4
} = {}) {
  const headers = gatewayHeaders(config, key);
  const send = (path, body) => fetcher(config.base + path, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    signal: attemptSignal(timeoutMs, signal),
    headers,
    body: JSON.stringify(body)
  });
  if (config.protocol === "anthropic") {
    const response2 = await send("/messages", gatewayAnthropicRequest(request, config, review));
    if (!response2.ok) {
      return { ok: false, status: response2.status };
    }
    const body = new TextDecoder().decode(await boundedBody(response2, MAX_BYTES));
    return {
      ok: true,
      payload: parseAnthropicPayload(JSON.parse(body))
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
          includeReasoning: review
        });
      }
    }
    return { ok: false, status: response.status };
  }
  return parseChatCompletionResponse(response, request);
}
function gatewayUsage(raw) {
  if (!raw) {
    return null;
  }
  const count = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const credit = typeof raw.credit === "number" && Number.isFinite(raw.credit) && raw.credit >= 0 ? raw.credit : null;
  return {
    promptTokens: count(raw.prompt_tokens),
    outputTokens: count(raw.completion_tokens),
    credit,
    costCny: null,
    provider: "compatible"
  };
}
export {
  GATEWAY_ENDPOINTS,
  GATEWAY_PRESETS,
  GATEWAY_PROTOCOLS,
  executeGatewayRequest,
  gatewayAnthropicRequest,
  gatewayBase,
  gatewayConfig,
  gatewayHeaders,
  gatewayHostPattern,
  gatewayKeyFor,
  gatewayNamespace,
  gatewayRequest,
  gatewayResponsesRequest,
  gatewaySecret,
  gatewayUsage,
  isHttpGateway,
  parseAnthropicPayload2 as parseAnthropicPayload,
  parseResponsesPayload2 as parseResponsesPayload,
  parseResponsesStream2 as parseResponsesStream,
  shouldFallbackToResponses2 as shouldFallbackToResponses,
  shouldRetryResponsesStream2 as shouldRetryResponsesStream,
  validGatewayModel
};
