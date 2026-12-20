const GATEWAY_PRESETS = Object.freeze([
  {
    id: "openai",
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "claude",
    label: "Claude",
    url: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    noKey: false
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    url: "https://open.bigmodel.cn/api/paas/v4",
    protocol: "openai",
    noKey: false
  },
  {
    id: "kimi",
    label: "Kimi",
    url: "https://api.moonshot.cn/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "minimax",
    label: "MiniMax",
    url: "https://api.minimaxi.com/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    url: "https://api.siliconflow.cn/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "dashscope",
    label: "阿里百炼",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "volcengine",
    label: "火山方舟",
    url: "https://ark.cn-beijing.volces.com/api/v3",
    protocol: "openai",
    noKey: false
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    protocol: "openai",
    noKey: false
  },
  {
    id: "ollama",
    label: "Ollama",
    url: "http://127.0.0.1:11434/v1",
    protocol: "openai",
    noKey: true
  }
]);
function shouldFallbackToResponses(status, bodyText) {
  if (![400, 404, 422, 501].includes(status) || typeof bodyText !== "string") {
    return false;
  }
  return /\/responses|unsupported_api_for_model|v1\/responses/i.test(bodyText);
}
function shouldRetryResponsesStream(status, bodyText) {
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
    bodyText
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
function parseSseBlock(block) {
  let eventName = "";
  const dataLines = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  return { eventName, rawData: dataLines.join("\n").trim() };
}
function applyResponsesFrame(state, type, frame) {
  if (type === "response.output_text.delta" && typeof frame.delta === "string") {
    state.deltaText += frame.delta;
  } else if (type === "response.output_text.done" && !state.deltaText && typeof frame.text === "string") {
    state.deltaText = frame.text;
  } else if ((type === "response.completed" || type === "response.incomplete") && frame.response) {
    state.completedResponse = frame.response;
  } else if (type === "response.failed") {
    state.failedStatus = "failed";
    if (frame.response) {
      state.completedResponse = frame.response;
    }
  }
}
function parseResponsesStream(text) {
  const state = {
    deltaText: "",
    completedResponse: null,
    failedStatus: null
  };
  for (const block of String(text || "").replaceAll("\r\n", "\n").split("\n\n")) {
    const { eventName, rawData } = parseSseBlock(block);
    if (!rawData || rawData === "[DONE]") {
      continue;
    }
    let frame;
    try {
      frame = JSON.parse(rawData);
    } catch {
      continue;
    }
    applyResponsesFrame(state, frame?.type || eventName, frame);
  }
  if (state.completedResponse) {
    const parsed = parseResponsesPayload(state.completedResponse);
    if (!parsed.choices[0].message.content && state.deltaText) {
      parsed.choices[0].message.content = stripJsonFence(state.deltaText);
    }
    return parsed;
  }
  return {
    choices: [
      {
        finish_reason: state.failedStatus || (state.deltaText.trim() ? "stop" : "incomplete"),
        message: { content: stripJsonFence(state.deltaText) }
      }
    ],
    usage: null
  };
}
function isTextPart(part) {
  return Boolean(
    part && (part.type === "output_text" || part.type === "text") && typeof part.text === "string"
  );
}
function collectResponsesText(output) {
  const chunks = [];
  for (const rawItem of output) {
    const item = rawItem;
    if (item?.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (isTextPart(part)) {
          chunks.push(part.text);
        }
      }
    } else if (isTextPart(item)) {
      chunks.push(item.text);
    }
  }
  return chunks.join("");
}
function parseResponsesPayload(payload) {
  let text = typeof payload?.output_text === "string" ? payload.output_text : "";
  if (!text && Array.isArray(payload?.output)) {
    text = collectResponsesText(payload.output);
  }
  const clean = stripJsonFence(text);
  const status = payload?.status;
  const finishReason = status === "completed" || status === void 0 && clean.trim().length > 0 ? "stop" : status || "incomplete";
  const rawUsage = payload?.usage;
  const usage = rawUsage ? {
    prompt_tokens: rawUsage.input_tokens,
    completion_tokens: rawUsage.output_tokens,
    ...rawUsage.credit !== void 0 ? { credit: rawUsage.credit } : {}
  } : null;
  return {
    choices: [{ finish_reason: finishReason, message: { content: clean } }],
    usage
  };
}
function parseAnthropicPayload(payload) {
  const blocks = Array.isArray(payload?.content) ? payload.content : [];
  const raw = blocks.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("");
  const stopReason = payload?.stop_reason;
  const finishReason = ["end_turn", "stop_sequence"].includes(stopReason || "") ? "stop" : stopReason || "incomplete";
  const rawUsage = payload?.usage;
  const usage = rawUsage ? {
    prompt_tokens: rawUsage.input_tokens,
    completion_tokens: rawUsage.output_tokens,
    ...rawUsage.credit !== void 0 ? { credit: rawUsage.credit } : {}
  } : null;
  return {
    choices: [{ finish_reason: finishReason, message: { content: stripJsonFence(raw) } }],
    usage
  };
}
async function readErrorSnippet(response, timeoutMs = 3e3) {
  let timer;
  try {
    const readTask = (async () => {
      const reader = response.body?.getReader();
      if (!reader) {
        return new TextDecoder().decode(
          new Uint8Array(await response.arrayBuffer()).slice(0, 16384)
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
      await reader.cancel().catch(() => {
      });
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
    if (timer !== void 0) {
      clearTimeout(timer);
    }
  }
}
export {
  GATEWAY_PRESETS,
  looksLikeEventStream,
  parseAnthropicPayload,
  parseResponsesPayload,
  parseResponsesStream,
  readErrorSnippet,
  shouldFallbackToResponses,
  shouldRetryResponsesStream,
  shouldRetryWithoutReasoning,
  stripJsonFence
};
