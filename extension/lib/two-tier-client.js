import { MODEL, MAX_BYTES } from "./constants.js";
import { AppError, assert, usageCost } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { executeGatewayRequest, gatewayUsage } from "./gateway.js";
import { parseCompletionStream } from "./model-stream.js";
import { TOPIC_AND_QUOTATION_PROMPT } from "./two-tier-prompts.js";
import { TWO_TIER_PROMPT_VERSION, validateConfirmedLabels } from "./two-tier.js";
import { analyzeTwoTierWithFormatRetry } from "./two-tier-format-retry.js";

function totalUsage(stages) {
  const measured = stages.filter((stage) => stage.usage).map((stage) => stage.usage);
  if (!measured.length) {
    return null;
  }
  const sum = (field) => measured.reduce((total, usage) => total + usage[field], 0);
  if (measured[0].provider === "compatible") {
    const knownSum = (field) =>
      measured.length === stages.length && measured.every((u) => Number.isFinite(u[field]))
        ? sum(field)
        : null;
    return {
      provider: "compatible",
      costCny: null,
      credit: knownSum("credit"),
      promptTokens: knownSum("promptTokens"),
      outputTokens: knownSum("outputTokens"),
      apiCalls: stages.length,
    };
  }
  const periods = new Set(measured.map((usage) => usage.pricingPeriod));
  return {
    ...measured.at(-1),
    ...Object.fromEntries(
      ["promptTokens", "outputTokens", "cacheHit", "cacheMiss", "offPeakCny", "peakCny"].map(
        (field) => [field, sum(field)],
      ),
    ),
    costCny: measured.every((usage) => Number.isFinite(usage.costCny)) ? sum("costCny") : null,
    pricingPeriod: periods.size === 1 ? measured[0].pricingPeriod : "mixed",
    pricingTimeBasis: "per-request",
    apiCalls: stages.length,
    unknownUsageCalls: stages.length - measured.length,
  };
}

export class TwoTierClient {
  constructor(fetcher = fetch, { clock = Date.now, keepAlive = null } = {}) {
    this.fetcher = fetcher.bind(globalThis);
    this.clock = clock;
    this.keepAlive = keepAlive;
    this.decisionMode = "two-tier";
    this.promptVersion = TWO_TIER_PROMPT_VERSION;
    this.tracksRequests = true;
  }
  async analyze(
    input,
    key,
    { onRequest = async () => {}, gateway = null, onGatewayRequest = async () => {}, signal } = {},
  ) {
    if (!gateway?.noKey) {
      assert(
        typeof key === "string" && key.trim().length >= (gateway ? 1 : 12) && !/\s/.test(key),
        "KEY",
        "请先配置 DeepSeek API Key。",
      );
    }
    const context = structuredClone(input);
    const started = performance.now();
    const stages = [];
    try {
      const result = await analyzeTwoTierWithFormatRetry(
        context,
        async (request, name, attempt) => {
          signal?.throwIfAborted();
          const stage = {
            name,
            attempt: attempt.attempt,
            formatRepair: attempt.repair,
            issues: attempt.issues,
            status: "running",
          };
          await onRequest({ name, repair: attempt.repair });
          stages.push(stage);
          const start = performance.now();
          // A bounded foreground request may outlast the extension worker's idle window.
          const heartbeat = this.keepAlive
            ? setInterval(() => {
                Promise.resolve()
                  .then(() => this.keepAlive())
                  .catch(() => {});
              }, 20000)
            : null;
          try {
            let payload;
            if (gateway) {
              await onGatewayRequest();
              const result = await executeGatewayRequest(this.fetcher, request, gateway, key, {
                review: name === "review",
                signal,
                timeoutMs: 120000,
              });
              assert(
                result.ok,
                "DEEPSEEK_HTTP",
                `模型接口返回 HTTP ${result.status}，请检查地址、Key 和模型名`,
              );
              payload = result.payload;
            } else {
              const timerSignal = AbortSignal.timeout(name === "review" ? 120000 : 45000);
              const combinedSignal =
                signal && typeof AbortSignal.any === "function"
                  ? AbortSignal.any([timerSignal, signal])
                  : timerSignal;
              const response = await this.fetcher("https://api.deepseek.com/chat/completions", {
                method: "POST",
                redirect: "error",
                credentials: "omit",
                signal: combinedSignal,
                headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                  ...request,
                  stream: true,
                  stream_options: { include_usage: true },
                }),
              });
              assert(
                response.ok,
                "DEEPSEEK_HTTP",
                `模型接口返回 HTTP ${response.status}，请检查地址、Key 和模型名`,
              );
              const body = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
              payload = response.headers.get("content-type")?.includes("text/event-stream")
                ? parseCompletionStream(body)
                : JSON.parse(body);
            }
            stage.usage = gateway
              ? gatewayUsage(payload.usage)
              : usageCost(payload.usage, this.clock());
            assert(
              Array.isArray(payload.choices) && payload.choices.length === 1,
              "DEEPSEEK_RESPONSE",
              "模型响应选项异常，用量已记录。",
            );
            const choice = payload.choices[0];
            stage.rawOutput = choice.message?.content;
            stage.finishReason = choice.finish_reason;
            assert(
              payload.streamComplete !== false &&
                choice.finish_reason === "stop" &&
                !choice.message?.tool_calls?.length,
              "DEEPSEEK_RESPONSE",
              "模型输出未完整结束，用量已记录，请手动重试。",
            );
            assert(
              name !== "review" ||
                (gateway && !/^cn:deepseek-/.test(gateway.model)) ||
                (typeof choice.message?.reasoning_content === "string" &&
                  choice.message.reasoning_content.length > 0),
              "DEEPSEEK_RESPONSE",
              "复核阶段未返回有效内容，请重新识别",
            );
            stage.status = "received";
            return stage.rawOutput;
          } catch (error) {
            stage.status = "error";
            throw error;
          } finally {
            if (heartbeat !== null) {
              clearInterval(heartbeat);
            }
            stage.elapsedMs = Math.round(performance.now() - start);
          }
        },
        { firstPrompt: TOPIC_AND_QUOTATION_PROMPT, version: "topic-quotation-v1" },
      );
      const labels = {
        video_key: result.video_key,
        transcript_sha256: result.transcript_sha256,
        summary: result.first.topic,
        segments: result.segments.map((s) => ({
          start_id: s.start_id,
          end_id: s.end_id,
          brand: s.subject,
          reason: s.reason,
          decisionSource: s.source,
        })),
      };
      return {
        labels,
        ...validateConfirmedLabels(context, labels),
        usage: totalUsage(stages),
        elapsedMs: Math.round(performance.now() - started),
        model: gateway?.model || MODEL,
        analysis: {
          first: result.first,
          decisions: result.decisions,
          formatRetries: result.formatRetries,
          stages,
        },
      };
    } catch (error) {
      const details = {
        usage: totalUsage(stages),
        stages,
        elapsedMs: Math.round(performance.now() - started),
      };
      if (error instanceof AppError) {
        error.details = details;
        throw error;
      }
      if (signal?.aborted) {
        throw new AppError("CANCELLED", "已停止广告识别，可随时重新开始。", details);
      }
      const timeout = ["TimeoutError", "AbortError"].includes(error?.name);
      throw new AppError(
        timeout ? "TIMEOUT" : "DEEPSEEK_NETWORK",
        timeout ? "模型响应超时，已取消等待，可重试" : "模型请求失败，请检查网络后重试",
        details,
      );
    }
  }
}
