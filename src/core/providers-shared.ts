import { BUILD_VERSION, DEFAULT_CDN_URL, DEFAULT_SHARED_URL } from "./constants.js";
import { ASR_VERSION } from "./asr-config.js";
import { AppError, assert, canonical, hash, isId, isNumber, sharedOrigin } from "./core.js";
import { boundedBody } from "./bilibili.js";
import {
  HEX64_PATTERN,
  V2_MODEL_PATTERN,
  buildCandidateSegments,
  parseV2Segments,
  selectV2Match,
} from "./providers-v2.js";
import type { Fetcher, VideoContext } from "./types.js";

// Self-hosted or default HTTPS shared cache API (v2 prefix lookup, segments upload, feedback, ASR transcripts).
// Authentication is a separate server token; neither Bilibili cookies nor model keys enter these methods.
export class SharedClient {
  fetcher: Fetcher;
  hasPermission: (origin: string) => Promise<boolean>;
  submissionTail: Promise<unknown>;
  nextSubmissionAt: number;

  constructor(
    fetcher: Fetcher = fetch,
    hasPermission: (origin: string) => Promise<boolean> = async () => false,
  ) {
    this.fetcher = fetcher.bind(globalThis);
    this.hasPermission = hasPermission;
    this.submissionTail = Promise.resolve();
    this.nextSubmissionAt = 0;
  }

  submit<T>(task: () => Promise<T>): Promise<T> {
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

  async requestOrigin(
    origin: string,
    path: string,
    settings: Record<string, unknown>,
    options: {
      method?: string;
      body?: string;
      headers?: Record<string, string>;
      includeToken?: boolean;
      allow404?: boolean;
      maxBytes?: number;
    } = {},
  ) {
    assert(
      await this.hasPermission(`${origin}/*`),
      "SHARED_PERMISSION",
      "请在设置页为共享域名授权。",
    );
    const headers: Record<string, string> = { Accept: "application/json", ...options.headers };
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
      ) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError("SHARED_NETWORK", "共享服务暂时不可用，本地数据仍可使用。");
    }
  }

  async request(
    settings: Record<string, unknown>,
    path: string,
    options: Parameters<SharedClient["requestOrigin"]>[3] = {},
  ) {
    const origin = sharedOrigin(settings.sharedBaseUrl);
    assert(origin, "SHARED_CONFIG", "请配置共享服务域名。");
    return this.requestOrigin(origin, path, settings, options);
  }

  async fetchPrefixBucket(prefix4: string, settings: Record<string, unknown>) {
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
        const err = error as { code?: string; details?: { status?: number } };
        const status = err.details?.status;
        const fallbackable =
          err.code === "SHARED_NETWORK" ||
          (err.code === "SHARED_HTTP" &&
            (status === 403 || status === 404 || (status !== undefined && status >= 500)));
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

  async lookup(context: VideoContext, settings: Record<string, unknown>) {
    if (!settings.sharedRead) {
      return null;
    }
    const video = context.video;
    const prefix4 = (await hash(video.bvid)).slice(0, 4);
    const payload = await this.fetchPrefixBucket(prefix4, settings);
    if (!payload) {
      return null;
    }
    const validVideos =
      payload.videos && typeof payload.videos === "object" && !Array.isArray(payload.videos);
    assert(
      typeof payload === "object" &&
        !Array.isArray(payload) &&
        payload.schema_version === 2 &&
        payload.prefix === prefix4 &&
        validVideos,
      "SHARED_SCHEMA",
      "共享数据版本或结构异常。",
    );
    const entries = (payload.videos as Record<string, unknown>)[video.bvid];
    if (!Array.isArray(entries) || !entries.length) {
      return null;
    }
    const matched = selectV2Match(entries, video, context.transcript_sha256);
    if (!matched) {
      return null;
    }
    const cidFallback =
      matched.tsha !== null &&
      matched.tsha !== context.transcript_sha256 &&
      matched.cid === video.cid;
    const segments = parseV2Segments(matched.s, video.duration, matched.duration);
    return {
      schemaVersion: 2,
      skipSetId: matched.id,
      sharedSource: matched.source,
      sourceVersion: matched.source_version,
      model: matched.model,
      priority: matched.priority,
      tsha: matched.tsha,
      ...(cidFallback ? { cidFallback: true } : {}),
      summary: matched.summary,
      segments,
    };
  }

  private validateCandidateVideo(video: { bvid?: string; cid?: number; duration?: number }) {
    const { bvid, cid, duration } = video;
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
    return { bvid, cid, duration };
  }

  async candidate(record: Record<string, unknown>) {
    assert(
      !record.localOnly && record.decisionMode !== "confirmed",
      "LOCAL_ONLY",
      "此版本标记不可提交共享缓存。",
    );
    const { bvid, cid, duration } = this.validateCandidateVideo(
      record.video as { bvid?: string; cid?: number; duration?: number },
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
    const segments = buildCandidateSegments(
      (record.segments || []) as Parameters<typeof buildCandidateSegments>[0],
      duration,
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

  async upload(candidate: { payload: unknown }, settings: Record<string, unknown>) {
    assert(settings.sharedUpload, "SHARED_DISABLED", "共享上传当前处于关闭状态。");
    const body = JSON.stringify(candidate.payload);
    for (const secret of [settings.apiKey, settings.sharedToken]) {
      assert(
        !secret || !body.includes(String(secret)),
        "SHARED_SCHEMA",
        "上传内容包含敏感凭据特征，已中止提交。",
      );
    }
    const result = await this.submit(() =>
      this.request(settings, "/v2/segments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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

  async feedback(skipSetId: number, settings: Record<string, unknown>) {
    if (!settings.sharedRead) {
      return null;
    }
    assert(isId(skipSetId), "SHARED_SCHEMA", "共享记录编号异常。");
    const result = await this.request(settings, "/v2/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

  async transcript(context: VideoContext) {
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

  async uploadTranscript(
    candidate: { id: string; payload: unknown },
    settings: Record<string, unknown>,
    stillEnabled: () => Promise<boolean> = async () => true,
  ) {
    assert(settings.asrUpload, "SHARED_DISABLED", "转写字幕上传开关已关闭。");
    const body = JSON.stringify(candidate.payload);
    for (const secret of [settings.apiKey, settings.sharedToken]) {
      assert(
        !secret || !body.includes(String(secret)),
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
