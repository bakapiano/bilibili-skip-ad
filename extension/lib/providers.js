import {
  MODEL,
  INSTRUCTIONS,
  MAX_BYTES,
  BUILD_VERSION,
  DEFAULT_CDN_URL,
  DEFAULT_SHARED_URL,
} from "./constants.js";
import { ASR_VERSION } from "./asr-config.js";
import {
  AppError,
  assert,
  canonical,
  hash,
  isId,
  isNumber,
  sharedOrigin,
  usageCost,
} from "./core.js";
import { boundedBody } from "./bilibili.js";
import { compactPromptData } from "./prompt.js";
import { executeGatewayRequest, gatewayUsage } from "./gateway.js";
import { parseModelOutput, parseAdBlocksOutput } from "./model-output.js";

export function deepseekRequest(context, { protocol = "json" } = {}) {
  return {
    model: MODEL,
    messages: [
      { role: "system", content: INSTRUCTIONS },
      { role: "user", content: compactPromptData(context) },
    ],
    thinking: { type: "disabled" },
    temperature: 0,
    max_tokens: protocol === "pipe" ? 2048 : 8192,
    ...(protocol === "pipe" ? {} : { response_format: { type: "json_object" } }),
    stream: false,
  };
}
export class DeepSeekClient {
  constructor(fetcher = fetch, { protocol = "json", clock = Date.now } = {}) {
    this.fetcher = fetcher.bind(globalThis);
    assert(["json", "pipe"].includes(protocol), "OUTPUT", "模型输出协议异常。");
    this.protocol = protocol;
    this.clock = clock;
  }
  async analyze(context, key, { gateway = null, onGatewayRequest = async () => {}, signal } = {}) {
    if (!gateway?.noKey) {
      assert(
        typeof key === "string" && key.trim().length >= (gateway ? 1 : 12) && !/\s/.test(key),
        "KEY",
        "请先在设置中配置 DeepSeek API Key。",
      );
    }
    const requestContext = structuredClone(context);
    const start = performance.now();
    let usage;
    try {
      signal?.throwIfAborted();
      const request = deepseekRequest(requestContext, { protocol: this.protocol });
      let payload;
      if (gateway) {
        await onGatewayRequest();
        const result = await executeGatewayRequest(this.fetcher, request, gateway, key, {
          review: false,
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
        const timerSignal = AbortSignal.timeout(25000);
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
          body: JSON.stringify(request),
        });
        const messages = {
          401: "DeepSeek Key 验证失败，请更新设置。",
          402: "DeepSeek 可用额度不足，请检查账户额度。",
          403: "DeepSeek 拒绝本次请求，请检查服务访问状态。",
          429: "DeepSeek 请求频率较高，请稍后手动重试。",
        };
        assert(
          response.ok,
          "DEEPSEEK_HTTP",
          messages[response.status] || `模型接口返回 HTTP ${response.status}，请稍后重试`,
        );
        payload = JSON.parse(new TextDecoder().decode(await boundedBody(response, MAX_BYTES)));
      }
      usage = gateway ? gatewayUsage(payload.usage) : usageCost(payload.usage, this.clock());
      assert(
        Array.isArray(payload.choices) && payload.choices.length === 1,
        "OUTPUT",
        "DeepSeek 返回的选项格式异常。",
      );
      const choice = payload.choices[0];
      assert(
        choice.finish_reason === "stop" && !choice.message?.tool_calls?.length,
        "OUTPUT",
        "本轮输出未完整结束，用量已记录，请手动重试。",
      );
      const parse = this.protocol === "pipe" ? parseModelOutput : parseAdBlocksOutput;
      const result = parse(requestContext, choice.message?.content);
      return {
        ...result,
        usage,
        elapsedMs: Math.round(performance.now() - start),
        model: gateway?.model || MODEL,
      };
    } catch (error) {
      if (error instanceof AppError) {
        error.details = { usage, elapsedMs: Math.round(performance.now() - start) };
        throw error;
      }
      if (signal?.aborted) {
        throw new AppError("CANCELLED", "已停止广告识别，可随时重新开始。", {
          usage,
          elapsedMs: Math.round(performance.now() - start),
        });
      }
      const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      throw new AppError(
        timeout ? "TIMEOUT" : "DEEPSEEK_NETWORK",
        timeout
          ? "模型请求超过 25 秒，已停止等待。此前可能产生用量，重试会发起新请求。"
          : "DeepSeek 请求或响应解析未完成，请手动重试。",
        { usage, elapsedMs: Math.round(performance.now() - start) },
      );
    }
  }
}

const V2_SOURCES = new Set(["official", "custom", "bsbsb"]);
const V2_MODEL_PATTERN = /^[A-Za-z0-9._:/@+-]{1,120}$/;
const HEX64_PATTERN = /^[a-f0-9]{64}$/;

function parseV2Segments(rawSegments, videoDuration, entryDuration) {
  assert(
    Array.isArray(rawSegments) && rawSegments.length <= 50,
    "SHARED_SCHEMA",
    "共享广告区间格式异常。",
  );
  let previousEnd = 0;
  let totalAd = 0;
  const segments = rawSegments.map((tuple) => {
    assert(
      Array.isArray(tuple) && tuple.length === 4,
      "SHARED_SCHEMA",
      "共享广告区间条目格式异常。",
    );
    const [rawStart, rawEnd, rawBrand, rawReason] = tuple;
    assert(isNumber(rawStart) && isNumber(rawEnd), "SHARED_SCHEMA", "共享广告区间时间异常。");
    const start = Math.round(rawStart * 1000) / 1000;
    const end = Math.round(Math.min(rawEnd, videoDuration) * 1000) / 1000;
    assert(
      start >= 0 &&
        start >= previousEnd &&
        start < end &&
        rawEnd <= Math.max(videoDuration, entryDuration) + 2,
      "SHARED_SCHEMA",
      "共享广告区间时间越界或重叠。",
    );
    assert(
      typeof rawBrand === "string" &&
        rawBrand.length <= 200 &&
        typeof rawReason === "string" &&
        rawReason.length <= 2000,
      "SHARED_SCHEMA",
      "共享广告品牌或理由异常。",
    );
    previousEnd = end;
    totalAd += end - start;
    return {
      start,
      end,
      brand: rawBrand.trim() || "赞助广告",
      reason: rawReason.trim() || "社区共享标记",
    };
  });
  assert(
    segments.length === 0 || totalAd < videoDuration * 0.5,
    "SHARED_SCHEMA",
    "共享广告总时长超过安全上限。",
  );
  return segments;
}

function validateV2Entry(entry) {
  assert(
    entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      isId(entry.id) &&
      Number.isSafeInteger(entry.cid) &&
      entry.cid >= 0 &&
      isNumber(entry.duration) &&
      entry.duration > 0 &&
      entry.duration <= 86400 &&
      V2_SOURCES.has(entry.source) &&
      typeof entry.source_version === "string" &&
      entry.source_version.length <= 80 &&
      typeof entry.model === "string" &&
      entry.model.length <= 120 &&
      isNumber(entry.priority) &&
      (entry.tsha === null || (typeof entry.tsha === "string" && HEX64_PATTERN.test(entry.tsha))) &&
      typeof entry.summary === "string" &&
      entry.summary.length <= 2000 &&
      Array.isArray(entry.s),
    "SHARED_SCHEMA",
    "共享缓存条目格式异常。",
  );
  return entry;
}

// Self-hosted or default HTTPS shared cache API (v2 prefix lookup, segments upload, feedback, ASR transcripts).
// Authentication is a separate server token; neither Bilibili cookies nor model keys enter these methods.
export class SharedClient {
  constructor(fetcher = fetch, hasPermission = async () => false) {
    this.fetcher = fetcher.bind(globalThis);
    this.hasPermission = hasPermission;
    this.submissionTail = Promise.resolve();
    this.nextSubmissionAt = 0;
  }
  submit(task) {
    const pending = this.submissionTail
      .catch(() => {})
      .then(async () => {
        const delay = this.nextSubmissionAt - Date.now();
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        try {
          return await task();
        } finally {
          // Space from the response, so variable network latency cannot compress server arrivals.
          this.nextSubmissionAt = Date.now() + 1000;
        }
      });
    this.submissionTail = pending.catch(() => {});
    return pending;
  }
  async requestOrigin(origin, path, settings, options = {}) {
    assert(
      await this.hasPermission(`${origin}/*`),
      "SHARED_PERMISSION",
      "请在设置页为共享域名授权。",
    );
    const headers = { Accept: "application/json", ...options.headers };
    if (options.includeToken !== false && settings.sharedToken) {
      headers.Authorization = `Bearer ${settings.sharedToken}`;
    }
    try {
      const response = await this.fetcher(`${origin}${path}`, {
        method: options.method,
        body: options.body,
        headers,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 404 && options.allow404 !== false) {
        return null;
      }
      if (!response.ok) {
        throw new AppError("SHARED_HTTP", `共享服务返回 HTTP ${response.status}。`, {
          status: response.status,
        });
      }
      return JSON.parse(
        new TextDecoder().decode(await boundedBody(response, options.maxBytes || 256 * 1024)),
      );
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError("SHARED_NETWORK", "共享服务暂时不可用，本地数据仍可使用。");
    }
  }
  async request(settings, path, options = {}) {
    const origin = sharedOrigin(settings.sharedBaseUrl);
    assert(origin, "SHARED_CONFIG", "请配置共享服务域名。");
    return this.requestOrigin(origin, path, settings, options);
  }
  async fetchPrefixBucket(prefix4, settings) {
    const origin = sharedOrigin(settings.sharedBaseUrl);
    assert(origin, "SHARED_CONFIG", "请配置共享服务域名。");
    assert(
      await this.hasPermission(`${origin}/*`),
      "SHARED_PERMISSION",
      "请在设置页为共享域名授权。",
    );
    const path = `/v2/skip/${prefix4}`;
    if (origin === DEFAULT_SHARED_URL && (await this.hasPermission(`${DEFAULT_CDN_URL}/*`))) {
      try {
        return await this.requestOrigin(DEFAULT_CDN_URL, path, settings, {
          includeToken: false,
          allow404: false,
          maxBytes: 512 * 1024,
        });
      } catch (error) {
        const status = error.details?.status;
        const fallbackable =
          error.code === "SHARED_NETWORK" ||
          (error.code === "SHARED_HTTP" && (status === 403 || status === 404 || status >= 500));
        if (!fallbackable) {
          throw error;
        }
      }
    }
    return this.requestOrigin(origin, path, settings, {
      includeToken: true,
      allow404: true,
      maxBytes: 512 * 1024,
    });
  }
  async lookup(context, settings) {
    if (!settings.sharedRead) {
      return null;
    }
    const video = context.video;
    const prefix4 = (await hash(video.bvid)).slice(0, 4);
    const payload = await this.fetchPrefixBucket(prefix4, settings);
    if (!payload) {
      return null;
    }
    assert(
      payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        payload.schema_version === 2 &&
        payload.prefix === prefix4 &&
        payload.videos &&
        typeof payload.videos === "object" &&
        !Array.isArray(payload.videos),
      "SHARED_SCHEMA",
      "共享数据版本或结构异常。",
    );
    const entries = payload.videos[video.bvid];
    if (!Array.isArray(entries) || !entries.length) {
      return null;
    }
    const eligible = entries
      .map(validateV2Entry)
      .filter(
        (entry) =>
          (entry.cid === video.cid || entry.cid === 0) &&
          Math.abs(entry.duration - video.duration) <= 2,
      );
    if (!eligible.length) {
      return null;
    }
    const pickBest = (list) =>
      list.find((entry) => entry.cid === video.cid) ||
      list.find((entry) => entry.cid === 0) ||
      null;
    const tsha =
      typeof context.transcript_sha256 === "string" && HEX64_PATTERN.test(context.transcript_sha256)
        ? context.transcript_sha256
        : "";
    const matched =
      (tsha ? pickBest(eligible.filter((entry) => entry.tsha === tsha)) : null) ||
      pickBest(eligible.filter((entry) => entry.tsha === null));
    if (!matched) {
      return null;
    }
    const segments = parseV2Segments(matched.s, video.duration, matched.duration);
    return {
      schemaVersion: 2,
      skipSetId: matched.id,
      sharedSource: matched.source,
      sourceVersion: matched.source_version,
      model: matched.model,
      priority: matched.priority,
      tsha: matched.tsha,
      summary: matched.summary,
      segments,
    };
  }
  async candidate(record) {
    assert(
      !record.localOnly && record.decisionMode !== "confirmed",
      "LOCAL_ONLY",
      "此版本标记不可提交共享缓存。",
    );
    const { bvid, cid, duration } = record.video;
    assert(
      typeof bvid === "string" &&
        /^BV[0-9A-Za-z]{10}$/.test(bvid) &&
        isId(cid) &&
        isNumber(duration) &&
        duration > 0 &&
        duration <= 86400,
      "SHARED_SCHEMA",
      "视频身份或时长不符合共享规范。",
    );
    assert(
      typeof record.transcript_sha256 === "string" && HEX64_PATTERN.test(record.transcript_sha256),
      "SHARED_SCHEMA",
      "字幕指纹不符合共享规范。",
    );
    const source = record.gatewayNamespace ? "custom" : "official";
    const sourceVersion = String(record.promptVersion || "").trim();
    assert(
      sourceVersion.length > 0 && sourceVersion.length <= 80,
      "SHARED_SCHEMA",
      "提示词版本不符合共享规范。",
    );
    const model = String(record.model || "").trim();
    assert(
      V2_MODEL_PATTERN.test(model) && !/:\/\//.test(model) && !/\bsk-/i.test(model),
      "SHARED_SCHEMA",
      "模型名称不符合共享规范。",
    );
    const summary = String(record.summary || "").slice(0, 2000);
    const activeSegments = (record.segments || []).filter((item) => !item.dismissed);
    assert(activeSegments.length <= 50, "SHARED_SCHEMA", "广告区间数量超出共享上限。");
    let previousEnd = 0;
    let totalAd = 0;
    const segments = activeSegments.map((segment) => {
      const start = Math.round(segment.start * 1000) / 1000;
      const end = Math.round(segment.end * 1000) / 1000;
      const brand = String(segment.brand || "").trim();
      const reason = String(segment.reason || "").trim();
      assert(
        isNumber(start) &&
          isNumber(end) &&
          start >= 0 &&
          start >= previousEnd &&
          start < end &&
          end <= duration &&
          brand.length > 0 &&
          brand.length <= 200 &&
          reason.length > 0 &&
          reason.length <= 2000,
        "SHARED_SCHEMA",
        "广告区间字段不符合共享规范。",
      );
      previousEnd = end;
      totalAd += end - start;
      return [start, end, brand, reason];
    });
    assert(
      segments.length === 0 || totalAd < duration * 0.5,
      "SHARED_SCHEMA",
      "广告总时长超出共享安全上限。",
    );
    const payload = {
      schema_version: 2,
      bvid,
      cid,
      duration,
      transcript_sha256: record.transcript_sha256,
      source,
      source_version: sourceVersion,
      model,
      summary,
      segments,
    };
    return {
      id: await hash(canonical(payload)),
      payload,
      status: "pending",
      createdAt: Date.now(),
      recordKey: record.key,
    };
  }
  async upload(candidate, settings) {
    assert(settings.sharedUpload, "SHARED_DISABLED", "共享上传当前处于关闭状态。");
    const body = JSON.stringify(candidate.payload);
    for (const secret of [settings.apiKey, settings.sharedToken]) {
      assert(
        !secret || !body.includes(secret),
        "SHARED_SCHEMA",
        "上传内容包含敏感凭据特征，已中止提交。",
      );
    }
    const result = await this.submit(() =>
      this.request(settings, "/v2/segments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body,
      }),
    );
    assert(
      result?.schema_version === 2 && result.status === "accepted" && isId(result.id),
      "SHARED_SCHEMA",
      "共享服务的上传回执格式异常。",
    );
    return result;
  }
  async feedback(skipSetId, settings) {
    if (!settings.sharedRead) {
      return null;
    }
    assert(isId(skipSetId), "SHARED_SCHEMA", "共享记录编号异常。");
    const result = await this.request(settings, "/v2/feedback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        schema_version: 2,
        skip_set_id: skipSetId,
        vote: "down",
      }),
    });
    assert(
      result?.schema_version === 2 && result.status === "recorded",
      "SHARED_SCHEMA",
      "共享反馈回执格式异常。",
    );
    return result;
  }
  async transcript(context) {
    assert(
      context.source === `local-asr:${ASR_VERSION}`,
      "ASR_UPLOAD",
      "仅上传当前本地ASR生成的字幕。",
    );
    const { bvid, page, cid, duration, title, part } = context.video;
    const payload = {
      schema_version: 1,
      video: { bvid, page, cid, duration, title, part },
      asr_version: ASR_VERSION,
      client_version: BUILD_VERSION,
      transcript_sha256: context.transcript_sha256,
      cues: context.cues.map(({ id, from, to, content }) => ({ id, from, to, content })),
    };
    assert(
      (await hash({ video: payload.video, cues: payload.cues })) === payload.transcript_sha256,
      "ASR_UPLOAD",
      "转写字幕指纹异常。",
    );
    assert(
      new TextEncoder().encode(JSON.stringify(payload)).length <= 512 * 1024,
      "ASR_UPLOAD",
      "转写字幕超过提交上限。",
    );
    return {
      id: await hash(payload),
      payload,
      kind: "transcript",
      status: "pending",
      createdAt: Date.now(),
    };
  }
  async uploadTranscript(candidate, settings, stillEnabled = async () => true) {
    assert(settings.asrUpload, "SHARED_DISABLED", "转写字幕上传开关已关闭。");
    const body = JSON.stringify(candidate.payload);
    for (const secret of [settings.apiKey, settings.sharedToken]) {
      assert(
        !secret || !body.includes(secret),
        "ASR_UPLOAD",
        "字幕包含当前凭据特征，已保留在本地。",
      );
    }
    return this.submit(async () => {
      if (!(await stillEnabled())) {
        return null;
      }
      const result = await this.request(settings, "/v1/transcripts", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": candidate.id },
        body,
      });
      assert(
        result?.schema_version === 1 &&
          result.status === "accepted" &&
          typeof result.submission_id === "string",
        "SHARED_SCHEMA",
        "转写字幕上传回执异常。",
      );
      return result;
    });
  }
}
