import { MAX_BYTES } from "./constants.js";
import { boundedBody } from "./bilibili.js";
import { parseCompletionStream } from "./model-stream.js";

export const GATEWAY_PROTOCOLS = Object.freeze(["openai", "anthropic"]);
export const GATEWAY_ENDPOINTS = Object.freeze(["", "chat", "responses"]);
export const GATEWAY_PRESETS = Object.freeze([
  {
    id: "openai",
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "claude",
    label: "Claude",
    url: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    noKey: false,
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    url: "https://open.bigmodel.cn/api/paas/v4",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "kimi",
    label: "Kimi",
    url: "https://api.moonshot.cn/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "minimax",
    label: "MiniMax",
    url: "https://api.minimaxi.com/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    url: "https://api.siliconflow.cn/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "dashscope",
    label: "阿里百炼",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "volcengine",
    label: "火山方舟",
    url: "https://ark.cn-beijing.volces.com/api/v3",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    protocol: "openai",
    noKey: false,
  },
  {
    id: "ollama",
    label: "Ollama",
    url: "http://127.0.0.1:11434/v1",
    protocol: "openai",
    noKey: true,
  },
]);

function isLocalOrPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) {
    return false;
  }
  if (host === "localhost" || host === "[::1]" || host === "::1") {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number);
    if (a <= 255 && b <= 255 && c <= 255 && d <= 255) {
      return (
        a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254)
      );
    }
  }
  if (/\.(?:local|lan|internal)$/.test(host)) {
    return true;
  }
  return !host.includes(".") && !host.includes(":");
}

// Never derive a privileged request destination from page messages or model output.
export function gatewayBase(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    /\s/.test(value.trim()) ||
    /^[/\\]/.test(value.trim())
  ) {
    throw new Error("请填写网关 Base URL。");
  }
  value = value.trim();
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  if (!explicit && /^[a-z][\w+.-]*:(?!\d+(?:\/|$))/i.test(value)) {
    throw new Error("地址格式无效，请填写 HTTP 或 HTTPS 的 Base URL。");
  }
  let url;
  try {
    if (explicit) {
      url = new URL(value);
    } else {
      const probe = new URL("http://" + value);
      url = isLocalOrPrivateHost(probe.hostname) ? probe : new URL("https://" + value);
    }
  } catch {
    throw new Error("地址格式无效，请填写 HTTP 或 HTTPS 的 Base URL。");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(value) ||
    /%|\\/.test(value) ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname)
  ) {
    throw new Error("请填写 HTTP 或 HTTPS 的 Base URL，不可包含凭据、参数或片段。");
  }
  if (url.pathname.replace(/\/$/, "").endsWith("/chat/completions")) {
    throw new Error("请填写 Base URL（例如以 /v1 结尾），不包含 /chat/completions。");
  }
  return url.href.replace(/\/$/, "");
}

export function isHttpGateway(value) {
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
export function gatewayHostPattern(base) {
  const url = new URL(gatewayBase(base));
  return url.protocol + "//" + url.hostname + "/*";
}

export function gatewayConfig(settings) {
  if (settings.modelProvider !== "compatible" || !settings.gatewayUrl) {
    return null;
  }
  const base = gatewayBase(settings.gatewayUrl);
  const model = settings.gatewayModel || "";
  // An empty model is a saved setup draft: its key can list models, but cannot run inference.
  if (model !== "" && !validGatewayModel(model)) {
    throw new Error("请填写网关模型 ID。");
  }
  const protocol = settings.gatewayProtocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(settings.gatewayNoKey);
  const endpoint =
    protocol === "openai" && ["chat", "responses"].includes(settings.gatewayEndpoint)
      ? settings.gatewayEndpoint
      : "";
  return { base, model, protocol, noKey, endpoint };
}
export function validGatewayModel(model) {
  return typeof model === "string" && /^[\w.:-][\w.:/@+-]{0,199}$/.test(model);
}

export function gatewayNamespace(config) {
  return config
    ? "compatible:" +
        (config.protocol || "openai") +
        ":" +
        encodeURIComponent(config.base) +
        ":" +
        encodeURIComponent(config.model)
    : "";
}

export function gatewayKeyFor(secret, config) {
  return config && secret?.base === config.base ? secret.key : "";
}

export function gatewaySecret(base, key, previous) {
  if (typeof key !== "string" || key.length > 2048 || /[^\x21-\x7e]/.test(key)) {
    throw new Error("网关 Key 格式异常。");
  }
  return { base, key: key || gatewayKeyFor(previous, { base }) };
}

export function gatewayHeaders(config, key) {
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

export function gatewayRequest(request, config, review = false) {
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
    ...(review ? { reasoning_effort: "high" } : {}),
    // WorkBuddy exposes DeepSeek's mode switch; do not impose it on other providers.
    ...(/^cn:deepseek-/.test(config.model)
      ? { thinking: { type: review ? "enabled" : "disabled" } }
      : {}),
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

export function gatewayResponsesRequest(request, config, review = false) {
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

export function gatewayAnthropicRequest(request, config, review = false) {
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

export function shouldFallbackToResponses(status, bodyText) {
  if (![400, 404, 422, 501].includes(status) || typeof bodyText !== "string") {
    return false;
  }
  return /\/responses|unsupported_api_for_model|v1\/responses/i.test(bodyText);
}

export function shouldRetryResponsesStream(status, bodyText) {
  if (status !== 400 || typeof bodyText !== "string") {
    return false;
  }
  return /stream\b.*(?:must|required|true)|streaming\s+is\s+required/i.test(bodyText);
}

function shouldRetryWithoutReasoning(status, bodyText, review) {
  if (!review || status !== 400 || typeof bodyText !== "string") {
    return false;
  }
  return /reasoning(?:\.effort|_effort)?.*(?:not supported|unsupported|unknown|invalid)/i.test(
    bodyText,
  );
}

function stripJsonFence(text) {
  const trimmed = String(text || "").trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : text;
}

function looksLikeEventStream(contentType, bodyText) {
  if (typeof contentType === "string" && contentType.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  return /^\s*(?:event:|data:)/m.test(String(bodyText || "").slice(0, 512));
}

export function parseResponsesStream(text) {
  let deltaText = "";
  let completedResponse = null;
  let failedStatus = null;
  for (const block of String(text || "")
    .replaceAll("\r\n", "\n")
    .split("\n\n")) {
    const lines = block.split("\n");
    let eventName = "";
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    const rawData = dataLines.join("\n").trim();
    if (!rawData || rawData === "[DONE]") {
      continue;
    }
    let frame;
    try {
      frame = JSON.parse(rawData);
    } catch {
      continue;
    }
    const type = frame?.type || eventName;
    if (type === "response.output_text.delta" && typeof frame.delta === "string") {
      deltaText += frame.delta;
    } else if (
      type === "response.output_text.done" &&
      !deltaText &&
      typeof frame.text === "string"
    ) {
      deltaText = frame.text;
    } else if (type === "response.completed" && frame.response) {
      completedResponse = frame.response;
    } else if (type === "response.incomplete" && frame.response) {
      completedResponse = frame.response;
    } else if (type === "response.failed") {
      failedStatus = "failed";
      if (frame.response) {
        completedResponse = frame.response;
      }
    }
  }
  if (completedResponse) {
    const parsed = parseResponsesPayload(completedResponse);
    if (!parsed.choices[0].message.content && deltaText) {
      parsed.choices[0].message.content = stripJsonFence(deltaText);
    }
    return parsed;
  }
  return {
    choices: [
      {
        finish_reason: failedStatus || (deltaText.trim() ? "stop" : "incomplete"),
        message: { content: stripJsonFence(deltaText) },
      },
    ],
    usage: null,
  };
}

export function parseResponsesPayload(payload) {
  let text = typeof payload?.output_text === "string" ? payload.output_text : "";
  if (!text && Array.isArray(payload?.output)) {
    const chunks = [];
    for (const item of payload.output) {
      if (item?.type === "message" && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (
            (part?.type === "output_text" || part?.type === "text") &&
            typeof part.text === "string"
          ) {
            chunks.push(part.text);
          }
        }
      } else if (
        (item?.type === "output_text" || item?.type === "text") &&
        typeof item.text === "string"
      ) {
        chunks.push(item.text);
      }
    }
    text = chunks.join("");
  }
  const clean = stripJsonFence(text);
  const status = payload?.status;
  const finishReason =
    status === "completed" || (status === undefined && clean.trim().length > 0)
      ? "stop"
      : status || "incomplete";
  const usage = payload?.usage
    ? {
        prompt_tokens: payload.usage.input_tokens,
        completion_tokens: payload.usage.output_tokens,
        ...(payload.usage.credit !== undefined ? { credit: payload.usage.credit } : {}),
      }
    : null;
  return {
    choices: [{ finish_reason: finishReason, message: { content: clean } }],
    usage,
  };
}

export function parseAnthropicPayload(payload) {
  const blocks = Array.isArray(payload?.content) ? payload.content : [];
  const raw = blocks
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
  const finishReason = ["end_turn", "stop_sequence"].includes(payload?.stop_reason)
    ? "stop"
    : payload?.stop_reason || "incomplete";
  const usage = payload?.usage
    ? {
        prompt_tokens: payload.usage.input_tokens,
        completion_tokens: payload.usage.output_tokens,
        ...(payload.usage.credit !== undefined ? { credit: payload.usage.credit } : {}),
      }
    : null;
  return {
    choices: [{ finish_reason: finishReason, message: { content: stripJsonFence(raw) } }],
    usage,
  };
}

async function readErrorSnippet(response, timeoutMs = 3000) {
  let timer;
  try {
    const readTask = (async () => {
      const reader = response.body?.getReader();
      if (!reader) {
        return new TextDecoder().decode(
          new Uint8Array(await response.arrayBuffer()).slice(0, 16384),
        );
      }
      const chunks = [];
      let total = 0;
      while (total < 16384) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
      await reader.cancel().catch(() => {});
      const bytes = new Uint8Array(Math.min(total, 16384));
      let offset = 0;
      for (const chunk of chunks) {
        const slice = chunk.subarray(0, bytes.length - offset);
        bytes.set(slice, offset);
        offset += slice.byteLength;
      }
      return new TextDecoder().decode(bytes);
    })();
    const timeoutTask = new Promise((resolve) => {
      timer = setTimeout(() => resolve(""), timeoutMs);
    });
    return await Promise.race([readTask, timeoutTask]);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function attemptSignal(timeoutMs, externalSignal) {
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

export async function executeGatewayRequest(
  fetcher,
  request,
  config,
  key,
  { review = false, signal, timeoutMs = 120000 } = {},
) {
  const headers = gatewayHeaders(config, key);
  const send = (path, body) =>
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
    return { ok: true, payload: parseAnthropicPayload(JSON.parse(body)) };
  }

  const runResponses = async ({ stream = false, includeReasoning = review } = {}) => {
    const reqBody = {
      ...gatewayResponsesRequest(request, config, includeReasoning),
      stream,
    };
    const response = await send("/responses", reqBody);
    if (!response.ok) {
      if (response.status === 400) {
        const snippet = await readErrorSnippet(response);
        if (!stream && shouldRetryResponsesStream(response.status, snippet)) {
          return runResponses({ stream: true, includeReasoning });
        }
        if (includeReasoning && shouldRetryWithoutReasoning(response.status, snippet, true)) {
          return runResponses({ stream, includeReasoning: false });
        }
      }
      return { ok: false, status: response.status };
    }
    const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
    const contentType = response.headers?.get("content-type") || "";
    const payload =
      stream || looksLikeEventStream(contentType, body)
        ? parseResponsesStream(body)
        : parseResponsesPayload(JSON.parse(body));
    return { ok: true, payload };
  };

  if (config.endpoint === "responses") {
    return runResponses();
  }

  const response = await send("/chat/completions", gatewayRequest(request, config, review));
  if (!response.ok) {
    if ([400, 404, 422, 501].includes(response.status)) {
      const snippet = await readErrorSnippet(response);
      if (shouldFallbackToResponses(response.status, snippet)) {
        return runResponses();
      }
    }
    return { ok: false, status: response.status };
  }
  const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
  const contentType = response.headers?.get("content-type") || "";
  const payload = looksLikeEventStream(contentType, body)
    ? parseCompletionStream(body)
    : JSON.parse(body);
  if (
    request.response_format?.type === "json_object" &&
    typeof payload?.choices?.[0]?.message?.content === "string"
  ) {
    payload.choices[0].message.content = stripJsonFence(payload.choices[0].message.content);
  }
  return { ok: true, payload };
}

export function gatewayUsage(raw) {
  if (!raw) {
    return null;
  }
  const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const credit = Number.isFinite(raw.credit) && raw.credit >= 0 ? raw.credit : null;
  return {
    promptTokens: count(raw.prompt_tokens),
    outputTokens: count(raw.completion_tokens),
    credit,
    costCny: null,
    provider: "compatible",
  };
}
