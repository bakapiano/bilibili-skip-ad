import { assert } from "./core.js";
function parseFrameJson(data) {
  let frame;
  try {
    frame = JSON.parse(data);
  } catch {
    assert(false, "DEEPSEEK_RESPONSE", "模型流格式不完整。");
  }
  assert(
    Array.isArray(frame.choices) && frame.choices.length <= 1,
    "DEEPSEEK_RESPONSE",
    "模型流选项异常。"
  );
  return frame;
}
function validateDeltaFields(delta) {
  for (const field of ["content", "reasoning_content"]) {
    const val = delta?.[field];
    assert(
      val === null || val === void 0 || typeof val === "string",
      "DEEPSEEK_RESPONSE",
      "模型流文本类型异常。"
    );
  }
}
function extractSseData(event) {
  return event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
}
function applyStreamFrame(acc, data) {
  const frame = parseFrameJson(data);
  acc.usage = frame.usage ?? acc.usage;
  if (!frame.choices.length) {
    assert(frame.usage, "DEEPSEEK_RESPONSE", "模型流为空。");
    return;
  }
  const choice = frame.choices[0];
  assert(choice.index === 0 && !acc.finish, "DEEPSEEK_RESPONSE", "模型流顺序异常。");
  validateDeltaFields(choice.delta);
  acc.content += choice.delta?.content || "";
  acc.reasoning += choice.delta?.reasoning_content || "";
  acc.hasTools ||= Boolean(choice.delta?.tool_calls?.length);
  acc.finish = choice.finish_reason || null;
}
function parseCompletionStream(text) {
  const acc = {
    content: "",
    reasoning: "",
    usage: void 0,
    finish: null,
    hasTools: false
  };
  let done = false;
  for (const event of text.replaceAll("\r\n", "\n").split("\n\n")) {
    const data = extractSseData(event);
    if (!data) {
      continue;
    }
    assert(!done, "DEEPSEEK_RESPONSE", "模型流在结束后仍返回数据。");
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    applyStreamFrame(acc, data);
  }
  return {
    usage: acc.usage,
    streamComplete: done,
    choices: [
      {
        finish_reason: acc.finish,
        message: {
          content: acc.content,
          reasoning_content: acc.reasoning,
          ...acc.hasTools ? { tool_calls: [{}] } : {}
        }
      }
    ]
  };
}
export {
  parseCompletionStream
};
