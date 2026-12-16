import { createServer } from "node:http";
import { once } from "node:events";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

export const MOCK_MODELS = Object.freeze([
  Object.freeze({ id: "mock-chat-model", object: "model" }),
  Object.freeze({
    id: "mock-responses-only",
    object: "model",
    supported_endpoints: Object.freeze(["/responses"]),
  }),
  Object.freeze({ id: "mock-invalid-json", object: "model" }),
  Object.freeze({ id: "Qwen/Qwen3-ASR-0.6B", object: "model" }),
  Object.freeze({ id: "whisper-large-v3-turbo", object: "model" }),
]);

export const MOCK_AD_RESULT = Object.freeze({
  topic: "显示器色域科普与日常护眼设置",
  blocks: Object.freeze([
    Object.freeze({
      start: 2,
      end: 3,
      type: "ad",
      subject: "星云快充",
      reason: "赞助商口播推广氮化镓充电头并引导评论区领券",
    }),
  ]),
});

export const MOCK_ASR_TEXT = "搓了一个小插件。";
export const MOCK_CHAT_AUDIO_CONTENT = `language Chinese<asr_text>${MOCK_ASR_TEXT}`;

export function isValidWavBuffer(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 44 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE"
  );
}

function extractBoundary(contentType) {
  if (typeof contentType !== "string") {
    return "";
  }
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? (match[1] || match[2] || "").trim() : "";
}

// Binary-safe RFC 7578 multipart/form-data parser so raw WAV bytes are never corrupted by UTF-8 decoding.
export function parseMultipartFormData(rawBuffer, contentType) {
  const boundary = extractBoundary(contentType);
  if (!boundary || !Buffer.isBuffer(rawBuffer)) {
    return null;
  }
  const delimiter = Buffer.from(`--${boundary}`, "latin1");
  const headerSeparator = Buffer.from("\r\n\r\n", "latin1");
  const fields = {};
  const files = {};

  let cursor = rawBuffer.indexOf(delimiter);
  if (cursor < 0) {
    return null;
  }

  while (cursor >= 0) {
    const afterDelimiter = cursor + delimiter.length;
    if (
      afterDelimiter + 1 < rawBuffer.length &&
      rawBuffer[afterDelimiter] === 0x2d &&
      rawBuffer[afterDelimiter + 1] === 0x2d
    ) {
      break;
    }

    let partStart = afterDelimiter;
    if (
      partStart + 1 < rawBuffer.length &&
      rawBuffer[partStart] === 0x0d &&
      rawBuffer[partStart + 1] === 0x0a
    ) {
      partStart += 2;
    } else if (partStart < rawBuffer.length && rawBuffer[partStart] === 0x0a) {
      partStart += 1;
    }

    const nextDelimiter = rawBuffer.indexOf(delimiter, partStart);
    if (nextDelimiter < 0) {
      break;
    }

    let partEnd = nextDelimiter;
    if (
      partEnd >= partStart + 2 &&
      rawBuffer[partEnd - 2] === 0x0d &&
      rawBuffer[partEnd - 1] === 0x0a
    ) {
      partEnd -= 2;
    } else if (partEnd >= partStart + 1 && rawBuffer[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    const part = rawBuffer.subarray(partStart, partEnd);
    const sepIndex = part.indexOf(headerSeparator);
    if (sepIndex >= 0) {
      const headerText = part.subarray(0, sepIndex).toString("utf8");
      const bodyBuffer = part.subarray(sepIndex + headerSeparator.length);
      const dispositionLine = headerText
        .split(/\r?\n/)
        .find((line) => /^content-disposition:/i.test(line));
      if (dispositionLine) {
        const nameMatch = dispositionLine.match(/\bname="([^"]+)"/i);
        const filenameMatch = dispositionLine.match(/\bfilename="([^"]*)"/i);
        if (nameMatch) {
          const fieldName = nameMatch[1];
          if (filenameMatch) {
            files[fieldName] = {
              filename: filenameMatch[1],
              data: Buffer.from(bodyBuffer),
            };
          } else {
            fields[fieldName] = bodyBuffer.toString("utf8");
          }
        }
      }
    }

    cursor = nextDelimiter;
  }

  return { fields, files };
}

function readRawBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error("BODY_TOO_LARGE"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => resolve(Buffer.concat(chunks)));
    request.once("error", reject);
  });
}

function findInputAudioPart(messages) {
  if (!Array.isArray(messages)) {
    return null;
  }
  for (const message of messages) {
    if (!Array.isArray(message?.content)) {
      continue;
    }
    for (const part of message.content) {
      if (part?.type === "input_audio") {
        return part;
      }
    }
  }
  return null;
}

function decodeBase64Wav(value) {
  if (typeof value !== "string") {
    return { valid: false, buffer: null };
  }
  const normalized = value.replace(/\s+/g, "");
  if (!normalized || normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]+=*$/.test(normalized)) {
    return { valid: false, buffer: null };
  }
  const buffer = Buffer.from(normalized, "base64");
  return { valid: isValidWavBuffer(buffer), buffer };
}

function promptRequestsConfidence(payload) {
  if (!payload || typeof payload !== "object") {
    return false;
  }
  if (typeof payload.system === "string" && payload.system.includes('"confidence"')) {
    return true;
  }
  if (typeof payload.instructions === "string" && payload.instructions.includes('"confidence"')) {
    return true;
  }
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (
        msg?.role === "system" &&
        typeof msg.content === "string" &&
        msg.content.includes('"confidence"')
      ) {
        return true;
      }
    }
  }
  return false;
}

function serializeAdContent(model, behavior, payload = null) {
  if (model === "mock-invalid-json") {
    return "not valid json output";
  }
  if (behavior.adResult !== undefined) {
    return typeof behavior.adResult === "string"
      ? behavior.adResult
      : JSON.stringify(behavior.adResult);
  }
  if (promptRequestsConfidence(payload)) {
    return JSON.stringify({
      ...MOCK_AD_RESULT,
      blocks: MOCK_AD_RESULT.blocks.map((block) => ({ ...block, confidence: 0.96 })),
    });
  }
  return JSON.stringify(MOCK_AD_RESULT);
}

function setCorsHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, x-api-key, anthropic-version",
  );
  response.setHeader("Access-Control-Max-Age", "600");
  response.setHeader("Cache-Control", "no-store");
}

function sendJson(response, status, body) {
  if (response.destroyed) {
    return;
  }
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

export async function startMockGatewayServer(options = {}) {
  const host = options.host || "127.0.0.1";
  const port = Number.isInteger(options.port) ? options.port : 0;
  const requests = [];
  let behavior = options.behavior ? { ...options.behavior } : {};

  const server = createServer(async (request, response) => {
    setCorsHeaders(response);

    if (request.method === "OPTIONS") {
      response.statusCode = 204;
      response.end();
      return;
    }

    const url = new URL(request.url || "/", `http://${host}`);
    const pathname = url.pathname;
    const method = request.method || "GET";
    const headers = { ...request.headers };
    const authHeader =
      typeof headers.authorization === "string" ? headers.authorization.trim() : "";
    const apiKeyHeader =
      typeof headers["x-api-key"] === "string" ? headers["x-api-key"].trim() : "";
    const hasAuth = Boolean(authHeader || apiKeyHeader);

    const record = {
      method,
      path: pathname,
      headers,
      model: null,
      kind: "unknown",
      responseFormat: null,
      payloadMode: null,
      status: 200,
      wavValid: null,
      wavBytes: null,
      userText: null,
      hasAuth,
    };

    try {
      const rawBody = method === "POST" ? await readRawBody(request) : Buffer.alloc(0);

      if (behavior.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
      }

      let status = 404;
      let body = { error: { message: `Not found: ${method} ${pathname}`, code: "not_found" } };

      if (behavior.requireAuth && !hasAuth) {
        status = 401;
        body = { error: { message: "Unauthorized", code: "unauthorized" } };
      } else if (method === "GET" && pathname === "/v1/models") {
        record.kind = "models";
        status = 200;
        body = {
          object: "list",
          data: behavior.models || MOCK_MODELS,
        };
      } else if (method === "POST" && pathname === "/v1/chat/completions") {
        let payload;
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          payload = null;
        }
        if (!payload || typeof payload !== "object") {
          record.kind = "chat_llm";
          status = 400;
          body = { error: { message: "Invalid JSON body", code: "invalid_json" } };
        } else {
          record.model = typeof payload.model === "string" ? payload.model : null;
          const audioPart = findInputAudioPart(payload.messages);
          if (audioPart) {
            record.kind = "chat_audio";
            const rawData =
              typeof audioPart.input_audio?.data === "string" ? audioPart.input_audio.data : "";
            if (rawData.startsWith("data:")) {
              record.payloadMode = "data_uri";
              status = 400;
              body = {
                error: {
                  message: "Incorrect padding",
                  type: "BadRequestError",
                  code: 400,
                },
              };
            } else {
              record.payloadMode = "raw_b64";
              const decoded = decodeBase64Wav(rawData);
              record.wavValid = decoded.valid;
              record.wavBytes = decoded.buffer ? decoded.buffer.length : 0;
              if (decoded.valid) {
                status = 200;
                const content =
                  behavior.chatAudioContent ??
                  (behavior.asrText
                    ? `language Chinese<asr_text>${behavior.asrText}`
                    : MOCK_CHAT_AUDIO_CONTENT);
                body = {
                  id: "chatcmpl-mock-audio",
                  object: "chat.completion",
                  model: record.model || "Qwen/Qwen3-ASR-0.6B",
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 32, completion_tokens: 12, total_tokens: 44 },
                };
              } else {
                status = 400;
                body = {
                  error: {
                    message: "Invalid WAV base64 audio payload",
                    type: "BadRequestError",
                    code: 400,
                  },
                };
              }
            }
          } else {
            record.kind = "chat_llm";
            const userMessage = Array.isArray(payload.messages)
              ? payload.messages.find((msg) => msg?.role === "user")
              : null;
            record.userText = typeof userMessage?.content === "string" ? userMessage.content : null;
            if (record.model === "mock-responses-only") {
              status = 400;
              body = {
                error: {
                  code: "unsupported_api_for_model",
                  message: "Model requires /responses endpoint",
                },
              };
            } else {
              status = 200;
              body = {
                id: "chatcmpl-mock-llm",
                object: "chat.completion",
                model: record.model || "mock-chat-model",
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      content: serializeAdContent(record.model, behavior, payload),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 180, completion_tokens: 48, total_tokens: 228 },
              };
            }
          }
        }
      } else if (method === "POST" && pathname === "/v1/responses") {
        record.kind = "responses_llm";
        let payload;
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          payload = null;
        }
        if (!payload || typeof payload !== "object") {
          status = 400;
          body = { error: { message: "Invalid JSON body", code: "invalid_json" } };
        } else {
          record.model = typeof payload.model === "string" ? payload.model : null;
          status = 200;
          body = {
            id: "resp-mock-1",
            object: "response",
            status: "completed",
            model: record.model || "mock-responses-only",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "output_text",
                    text: serializeAdContent(record.model, behavior, payload),
                  },
                ],
              },
            ],
            usage: { input_tokens: 180, output_tokens: 48, total_tokens: 228 },
          };
        }
      } else if (method === "POST" && pathname === "/v1/messages") {
        record.kind = "anthropic_llm";
        let payload;
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          payload = null;
        }
        const versionHeader =
          typeof headers["anthropic-version"] === "string"
            ? headers["anthropic-version"].trim()
            : "";
        if (!versionHeader) {
          status = 400;
          body = {
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "Missing anthropic-version header",
            },
          };
        } else if (!payload || typeof payload !== "object") {
          status = 400;
          body = {
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "Invalid JSON body",
            },
          };
        } else {
          record.model = typeof payload.model === "string" ? payload.model : null;
          status = 200;
          body = {
            id: "msg-mock-1",
            type: "message",
            role: "assistant",
            model: record.model || "mock-chat-model",
            content: [
              {
                type: "text",
                text: serializeAdContent(record.model, behavior, payload),
              },
            ],
            stop_reason: "end_turn",
            usage: { input_tokens: 180, output_tokens: 48 },
          };
        }
      } else if (method === "POST" && pathname === "/v1/audio/transcriptions") {
        record.kind = "openai_audio";
        const parsed = parseMultipartFormData(rawBody, headers["content-type"] || "");
        if (!parsed) {
          record.wavValid = false;
          status = 400;
          body = { error: { message: "Invalid multipart/form-data payload" } };
        } else {
          record.model = parsed.fields.model || null;
          record.responseFormat = parsed.fields.response_format || null;
          const fileEntry = parsed.files.file || null;
          record.wavBytes = fileEntry ? fileEntry.data.length : 0;
          record.wavValid = Boolean(fileEntry && isValidWavBuffer(fileEntry.data));
          if (record.responseFormat === "verbose_json") {
            status = 400;
            body = {
              error: {
                message: "Currently do not support verbose_json",
              },
            };
          } else if (!record.wavValid) {
            status = 400;
            body = {
              error: {
                message: "Invalid or missing WAV file",
              },
            };
          } else {
            status = 200;
            body = {
              text: behavior.asrText ?? MOCK_ASR_TEXT,
              usage: { type: "duration", seconds: 1.45 },
            };
          }
        }
      }

      if (behavior.forceStatus) {
        if (typeof behavior.forceStatus === "number") {
          status = behavior.forceStatus;
          body = behavior.forceBody ?? { error: { message: `Forced HTTP ${status}` } };
        } else if (typeof behavior.forceStatus === "object" && behavior.forceStatus[pathname]) {
          status = behavior.forceStatus[pathname];
          body = behavior.forceBody ?? { error: { message: `Forced HTTP ${status}` } };
        }
      }

      if (typeof behavior.handler === "function") {
        const custom = await behavior.handler(record, { status, body, rawBody, request, response });
        if (custom && typeof custom === "object") {
          if (Number.isInteger(custom.status)) {
            status = custom.status;
          }
          if ("body" in custom) {
            body = custom.body;
          }
        }
      }

      record.status = status;
      requests.push(record);
      sendJson(response, status, body);
    } catch (error) {
      record.status = error?.message === "BODY_TOO_LARGE" ? 413 : 500;
      requests.push(record);
      sendJson(response, record.status, {
        error: { message: error?.message || "Mock gateway internal error" },
      });
    }
  });

  server.listen(port, host);
  await once(server, "listening");
  const address = server.address();
  const baseUrl = `http://${host}:${address.port}/v1`;

  return {
    baseUrl,
    port: address.port,
    requests,
    reset() {
      requests.length = 0;
      behavior = options.behavior ? { ...options.behavior } : {};
    },
    setBehavior(overrides) {
      behavior = overrides ? { ...behavior, ...overrides } : {};
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
