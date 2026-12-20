import { MODEL, INSTRUCTIONS, MAX_BYTES } from "./constants.js";
import { AppError, assert, usageCost } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { compactPromptData } from "./prompt.js";
import { executeGatewayRequest, gatewayUsage } from "./gateway.js";
import { parseModelOutput, parseAdBlocksOutput } from "./model-output.js";
import { SharedClient } from "./providers-shared.js";
function deepseekRequest(context, { protocol = "json" } = {}) {
  return {
    model: MODEL,
    messages: [
      { role: "system", content: INSTRUCTIONS },
      { role: "user", content: compactPromptData(context) }
    ],
    thinking: { type: "disabled" },
    temperature: 0,
    max_tokens: protocol === "pipe" ? 2048 : 8192,
    ...protocol === "pipe" ? {} : { response_format: { type: "json_object" } },
    stream: false
  };
}
class DeepSeekClient {
  fetcher;
  protocol;
  clock;
  constructor(fetcher = fetch, { protocol = "json", clock = Date.now } = {}) {
    this.fetcher = fetcher.bind(globalThis);
    assert(["json", "pipe"].includes(protocol), "OUTPUT", "模型输出协议异常。");
    this.protocol = protocol;
    this.clock = clock;
  }
  async sendDirect(request, key, signal) {
    const timerSignal = AbortSignal.timeout(25e3);
    const combinedSignal = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([timerSignal, signal]) : timerSignal;
    const response = await this.fetcher("https://api.deepseek.com/chat/completions", {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      signal: combinedSignal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(request)
    });
    const messages = {
      401: "DeepSeek Key 验证失败，请更新设置。",
      402: "DeepSeek 可用额度不足，请检查账户额度。",
      403: "DeepSeek 拒绝本次请求，请检查服务访问状态。",
      429: "DeepSeek 请求频率较高，请稍后手动重试。"
    };
    assert(
      response.ok,
      "DEEPSEEK_HTTP",
      messages[response.status] || `模型接口返回 HTTP ${response.status}，请稍后重试`
    );
    return JSON.parse(
      new TextDecoder().decode(await boundedBody(response, MAX_BYTES))
    );
  }
  wrapAnalyzeError(error, usage, start, signal) {
    const details = { usage, elapsedMs: Math.round(performance.now() - start) };
    if (error instanceof AppError) {
      error.details = details;
      throw error;
    }
    if (signal?.aborted) {
      throw new AppError("CANCELLED", "已停止广告识别，可随时重新开始。", details);
    }
    const errName = error?.name;
    const timeout = errName === "TimeoutError" || errName === "AbortError";
    throw new AppError(
      timeout ? "TIMEOUT" : "DEEPSEEK_NETWORK",
      timeout ? "模型请求超过 25 秒，已停止等待。此前可能产生用量，重试会发起新请求。" : "DeepSeek 请求或响应解析未完成，请手动重试。",
      details
    );
  }
  assertAnalyzeKey(key, gateway) {
    if (!gateway?.noKey) {
      assert(
        typeof key === "string" && key.trim().length >= (gateway ? 1 : 12) && !/\s/.test(key),
        "KEY",
        "请先在设置中配置 DeepSeek API Key。"
      );
    }
  }
  async fetchAnalyzePayload(request, key, gateway, onGatewayRequest, signal) {
    if (!gateway) {
      return this.sendDirect(request, key, signal);
    }
    await onGatewayRequest();
    const result = await executeGatewayRequest(this.fetcher, request, gateway, key, {
      review: false,
      signal,
      timeoutMs: 12e4
    });
    assert(
      result.ok,
      "DEEPSEEK_HTTP",
      `模型接口返回 HTTP ${result.status}，请检查地址、Key 和模型名`
    );
    return result.payload;
  }
  extractChoiceContent(payload) {
    assert(
      Array.isArray(payload.choices) && payload.choices.length === 1,
      "OUTPUT",
      "DeepSeek 返回的选项格式异常。"
    );
    const choice = payload.choices[0];
    assert(
      choice.finish_reason === "stop" && !choice.message?.tool_calls?.length,
      "OUTPUT",
      "本轮输出未完整结束，用量已记录，请手动重试。"
    );
    return choice.message?.content || "";
  }
  async analyze(context, key, {
    gateway = null,
    onGatewayRequest = async () => {
    },
    signal
  } = {}) {
    this.assertAnalyzeKey(key, gateway);
    const requestContext = structuredClone(context);
    const start = performance.now();
    let usage;
    try {
      signal?.throwIfAborted();
      const request = deepseekRequest(requestContext, { protocol: this.protocol });
      const payload = await this.fetchAnalyzePayload(
        request,
        key,
        gateway,
        onGatewayRequest,
        signal
      );
      usage = gateway ? gatewayUsage(payload.usage) : usageCost(payload.usage, this.clock());
      const content = this.extractChoiceContent(payload);
      const parse = this.protocol === "pipe" ? parseModelOutput : parseAdBlocksOutput;
      const result = parse(requestContext, content);
      return {
        ...result,
        usage,
        elapsedMs: Math.round(performance.now() - start),
        model: gateway?.model || MODEL
      };
    } catch (error) {
      this.wrapAnalyzeError(error, usage, start, signal);
    }
  }
}
export {
  DeepSeekClient,
  SharedClient,
  deepseekRequest
};
