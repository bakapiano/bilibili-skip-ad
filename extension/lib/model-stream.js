import { assert } from "./core.js";

// Reassemble bounded SSE data into the same envelope as the non-streaming experiment.
// Support both usage-on-final-choice and older usage-only final frames.
export function parseCompletionStream(text) {
  let content = "";
  let reasoning = "";
  let usage;
  let finish = null;
  let done = false;
  let hasTools = false;
  for (const event of text.replaceAll("\r\n", "\n").split("\n\n")) {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) {
      continue;
    }
    assert(!done, "DEEPSEEK_RESPONSE", "模型流在结束后仍返回数据。");
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      assert(false, "DEEPSEEK_RESPONSE", "模型流格式不完整。");
    }
    assert(
      Array.isArray(frame.choices) && frame.choices.length <= 1,
      "DEEPSEEK_RESPONSE",
      "模型流选项异常。",
    );
    if (frame.usage) {
      usage = frame.usage;
    }
    if (!frame.choices.length) {
      assert(frame.usage, "DEEPSEEK_RESPONSE", "模型流为空。");
      continue;
    }
    const choice = frame.choices[0];
    assert(choice.index === 0 && !finish, "DEEPSEEK_RESPONSE", "模型流顺序异常。");
    for (const field of ["content", "reasoning_content"]) {
      assert(
        choice.delta?.[field] === null ||
          choice.delta?.[field] === undefined ||
          typeof choice.delta[field] === "string",
        "DEEPSEEK_RESPONSE",
        "模型流文本类型异常。",
      );
    }
    content += choice.delta?.content || "";
    reasoning += choice.delta?.reasoning_content || "";
    hasTools ||= Boolean(choice.delta?.tool_calls?.length);
    finish = choice.finish_reason || null;
  }
  return {
    usage,
    streamComplete: done,
    choices: [
      {
        finish_reason: finish,
        message: {
          content,
          reasoning_content: reasoning,
          ...(hasTools ? { tool_calls: [{}] } : {}),
        },
      },
    ],
  };
}
