import { MODEL, PROMPT_VERSION } from "./constants.js";
import { ASR_VERSION, exemptVideo } from "./asr-config.js";
import { asrApiConfig } from "./asr-api.js";
import { gatewayConfig, gatewayNamespace } from "./gateway.js";
import { audioTrack } from "./audio.js";
import { validateConfirmedLabels, TWO_TIER_PROMPT_VERSION } from "./two-tier.js";
import { whitelistMatch, whitelistNotice, whitelistRules, whitelistSubjects } from "./whitelist.js";
import {
  AppError,
  assert,
  cacheKey,
  identity,
  isNumber,
  publicRecord,
  safeError,
  sharedOrigin,
  validateLabels,
  canonical,
  normalize,
  hash,
} from "./core.js";

export class AnalysisService {
  constructor({
    db,
    bili,
    model,
    shared,
    settings,
    asr,
    notify = () => {},
    taskLock = (_name, task) => task(),
    gatewayPermission = async () => false,
  }) {
    Object.assign(this, { db, bili, model, shared, settings, asr, notify, taskLock });
    this.gatewayPermission = gatewayPermission;
    this.twoTier = model.decisionMode === "two-tier";
    this.localOnly = model.localOnly === true;
    this.promptVersion =
      model.promptVersion || (this.twoTier ? TWO_TIER_PROMPT_VERSION : PROMPT_VERSION);
    this.validate = this.twoTier ? validateConfirmedLabels : validateLabels;
    if (this.localOnly) {
      // Runtime gates override saved sharing preferences without destroying them.
      this.settings = async () => ({
        ...(await settings()),
        sharedRead: false,
        sharedUpload: false,
        autoUpload: false,
        asrUpload: false,
      });
    }
    this.contexts = new Map();
    this.loading = new Map();
    this.inflight = new Map();
    this.controllers = new Map();
    this.resources = new Set();
    this.resourceHolders = new Map();
  }
  abort(input) {
    const route = this.route(input);
    const controller = this.controllers.get(route);
    if (controller) {
      controller.abort(new AppError("CANCELLED", "已停止广告识别，可随时重新开始。"));
      this.controllers.delete(route);
      return true;
    }
    return false;
  }
  route(input) {
    const id = identity(input);
    return `${id.bvid}:p${id.page}`;
  }
  hasModelAccess(settings, gateway = gatewayConfig(settings)) {
    if (settings.modelProvider === "compatible") {
      return Boolean(gateway && gateway.model && (gateway.noKey || settings.apiKey));
    }
    return Boolean(settings.apiKey);
  }
  async withResource(name, task, signal = null) {
    while (this.resources.has(name)) {
      const holder = this.resourceHolders.get(name);
      if (holder?.signal?.aborted) {
        await holder.done;
        continue;
      }
      throw new AppError(
        "BUSY",
        name === "asr"
          ? "另一个视频正在本地转写，请完成后重试。"
          : "另一个视频正在请求 DeepSeek，请完成后重试。",
      );
    }
    if (signal?.aborted) {
      throw signal.reason || new AppError("CANCELLED", "已停止广告识别，可随时重新开始。");
    }
    let release;
    const done = new Promise((resolve) => {
      release = resolve;
    });
    this.resources.add(name);
    this.resourceHolders.set(name, { signal, done });
    try {
      return await this.taskLock(name, task);
    } finally {
      this.resources.delete(name);
      if (this.resourceHolders.get(name)?.done === done) {
        this.resourceHolders.delete(name);
      }
      release();
    }
  }
  noSubtitleContext(video) {
    return {
      version: 1,
      video,
      cues: [],
      source: "",
      video_key: `${video.bvid}:p${video.page}:${video.cid}`,
      transcript_sha256: "",
    };
  }
  manualRecordKey(input) {
    return `manual:${this.route(input)}`;
  }
  manualContext(record) {
    return {
      version: 1,
      video: record.video,
      cues: [],
      source: "",
      video_key: record.video_key || `${this.route(record.video)}:manual`,
      transcript_sha256: "",
    };
  }
  recordTimestamp(record) {
    return record?.updatedAt || record?.savedAt || record?.createdAt || 0;
  }
  validateManualRecord(ref, cached, expectedDuration = null) {
    const id = identity(ref);
    assert(
      cached &&
        cached.source === "manual" &&
        cached.video?.bvid === id.bvid &&
        cached.video?.page === id.page &&
        isNumber(cached.video?.duration) &&
        cached.video.duration > 1 &&
        (expectedDuration === null || Math.abs(cached.video.duration - expectedDuration) <= 2),
      "CACHE",
      "本地手动标记与当前视频不匹配。",
    );
    const duration = expectedDuration ?? cached.video.duration;
    const video = { ...cached.video, ...id, duration };
    const segments = this.validateConfirmedSegments(video, cached.segments);
    return {
      ...cached,
      video,
      video_key: cached.video_key || `${this.route(id)}:manual`,
      segments,
    };
  }
  async findManualRecord(input) {
    const id = identity(input);
    const key = this.manualRecordKey(id);
    const manual = await this.db.get("records", key);
    if (!manual || manual.source !== "manual") {
      return { manual: null, isLatest: false };
    }
    const manualTs = this.recordTimestamp(manual);
    const rows = typeof this.db.all === "function" ? await this.db.all("records") : [];
    const hasNewer = rows.some(
      (row) =>
        row &&
        row.key !== key &&
        row.video?.bvid === id.bvid &&
        row.video?.page === id.page &&
        this.recordTimestamp(row) > manualTs,
    );
    return { manual, isLatest: !hasNewer };
  }
  async manualResult(ref, cached, warning = "", expectedDuration = null) {
    const validated = this.validateManualRecord(ref, cached, expectedDuration);
    const context = this.manualContext(validated);
    await this.db.log({ type: "cache-hit", route: context.video_key });
    return {
      context,
      record: publicRecord(validated, "manual"),
      warning,
    };
  }
  sharedRecordKey(context, tsha = null) {
    return `v2:shared:${context.video_key}:${tsha || "bsbsb"}`;
  }
  validateConfirmedSegments(video, segments) {
    assert(
      Array.isArray(segments) && segments.length <= 50,
      "CACHE",
      "本地共享标记格式异常，请重新获取。",
    );
    return segments.map((segment) => {
      assert(
        segment &&
          isNumber(segment.start) &&
          isNumber(segment.end) &&
          segment.start >= 0 &&
          segment.start < segment.end &&
          segment.end <= video.duration + 2,
        "CACHE",
        "本地共享标记时间越界，请重新获取。",
      );
      return {
        ...segment,
        end: Math.round(Math.min(segment.end, video.duration) * 1000) / 1000,
      };
    });
  }
  async load(
    input,
    reuse = false,
    allowAsr = false,
    automatic = false,
    cacheOnly = false,
    { checkNoSubtitleShared = false, preferShared = false, signal = null } = {},
  ) {
    const route = this.route(input);
    const settings = await this.settings();
    const isApiAsr = settings.asrProvider === "api";
    const asrApi = isApiAsr ? asrApiConfig(settings) : null;
    const asrTag =
      isApiAsr && asrApi?.model ? `api-asr:${asrApi.protocol}:${asrApi.model}` : ASR_VERSION;
    const asrSourceTag = isApiAsr ? asrTag : `local-asr:${ASR_VERSION}`;
    const policy = JSON.stringify([
      settings.asrEnabled,
      settings.asrProvider || "local",
      settings.asrApiUrl || "",
      settings.asrApiProtocol || "openai_audio",
      settings.asrApiModel || "",
      Boolean(settings.asrApiNoKey),
      settings.shortVideoExempt,
      settings.shortVideoMinutes,
      settings.whitelist || "",
    ]);
    const cached = this.contexts.get(route);
    if (
      reuse &&
      cached &&
      cached.policy === policy &&
      !cached.context.asrRequired &&
      !cached.context.preloadedShared &&
      Date.now() - cached.fetchedAt < 60000
    ) {
      return cached.context;
    }
    const taskKey = `${route}:${allowAsr}:${cacheOnly}:${checkNoSubtitleShared}:${preferShared}:${policy}`;
    if (this.loading.has(taskKey)) {
      return this.loading.get(taskKey);
    }
    const progress = (stage, message) => this.notify(route, { stage, message });
    const promise = (async () => {
      const metadata = this.bili.metadata ? await this.bili.metadata(input) : null;
      const whitelisted = metadata
        ? whitelistMatch(whitelistSubjects(metadata), whitelistRules(settings))
        : null;
      if (whitelisted) {
        // 识别白名单只比对公共结果：有官方字幕时读取后查询共享缓存，
        // 但不转写、不调用模型；没有官方字幕时也不为它消耗转写算力。
        try {
          const context = await this.bili.load(identity(input), progress, metadata);
          return { ...context, whitelist: whitelisted };
        } catch (error) {
          if (error.code !== "NO_SUBTITLE") {
            throw error;
          }
          return {
            video: metadata.video,
            whitelist: whitelisted,
            asrRequired: true,
            cues: [],
            source: "",
            notice: whitelistNotice(whitelisted),
          };
        }
      }
      if (metadata && exemptVideo(metadata.video, settings)) {
        return {
          video: metadata.video,
          exempt: true,
          cues: [],
          source: "",
          notice: `视频短于 ${settings.shortVideoMinutes} 分钟，已按设置跳过识别`,
        };
      }
      try {
        return await this.bili.load(identity(input), progress, metadata);
      } catch (error) {
        if (error.code !== "NO_SUBTITLE" || !metadata) {
          throw error;
        }
        if (settings.asrEnabled && this.asr && (!isApiAsr || Boolean(asrApi?.model))) {
          const key = await hash({ video: metadata.video, asr: asrTag });
          const saved = await this.db.get("transcripts", key);
          if (saved) {
            const context = await normalize(metadata.video, saved.context.cues, asrSourceTag);
            assert(
              context.transcript_sha256 === saved.context.transcript_sha256,
              "ASR_CACHE",
              "语音转写缓存校验失败，请重试",
            );
            return context;
          }
        }
        if (checkNoSubtitleShared && !cacheOnly) {
          const noSub = this.noSubtitleContext(metadata.video);
          try {
            const found = await this.findRecord(noSub, true, preferShared);
            if (found.record) {
              return { ...noSub, preloadedShared: found };
            }
          } catch {
            // Best-effort BSBSB lookup must not block local ASR or mask NO_SUBTITLE.
          }
        }
        if (!settings.asrEnabled || !this.asr) {
          throw error;
        }
        if (!isApiAsr) {
          // Optional platform dependencies gate fresh local ASR only; saved transcripts remain reusable.
          await this.asr.ensureAvailable?.();
        }
        if (!allowAsr) {
          const readyForModel = this.hasModelAccess(settings) && settings.consent;
          if (isApiAsr) {
            const asrApiReady = Boolean(
              asrApi && asrApi.model && (asrApi.noKey || settings.asrApiKey),
            );
            return {
              video: metadata.video,
              cues: [],
              asrRequired: true,
              source: "",
              notice: !asrApiReady
                ? "当前视频无字幕，请在设置中完成 API 语音转写接口与模型配置"
                : this.localOnly && !readyForModel
                  ? "当前视频无字幕，配置模型 API Key 后可通过 API 语音转写识别"
                  : !readyForModel
                    ? settings.sharedRead
                      ? "当前视频无字幕，可通过 API 语音转写后查询共享缓存"
                      : "当前视频无字幕，开启共享缓存或配置模型 API Key 后可通过 API 语音转写识别"
                    : "当前视频无字幕，可通过 API 语音转写识别",
            };
          }
          return {
            video: metadata.video,
            cues: [],
            asrRequired: true,
            source: "",
            notice:
              this.localOnly && !readyForModel
                ? "当前视频无字幕，配置 API Key 后可本地转写识别"
                : !readyForModel
                  ? settings.sharedRead
                    ? "当前视频无字幕，可本地转写后查询共享缓存（首次需下载约 239MB 模型）"
                    : "当前视频无字幕，开启共享缓存或配置 API Key 后可本地转写识别"
                  : "当前视频无字幕，可本地语音转写识别（首次需下载约 239MB 模型）",
          };
        }
        if (cacheOnly) {
          assert(settings.sharedRead, "SHARED_DISABLED", "请先在设置中开启共享缓存查询");
        } else {
          assert(
            settings.consent && this.hasModelAccess(settings),
            "CONSENT",
            "请先配置 API Key 并同意发送字幕给模型",
          );
        }
        assert(!automatic || settings.autoAnalyze, "CONSENT", "已关闭自动识别，可手动点击重新识别");
        if (isApiAsr) {
          assert(
            asrApi && asrApi.model,
            "SETTINGS",
            "请先在设置中配置 API 语音转写接口地址和模型。",
          );
          assert(
            asrApi.noKey || settings.asrApiKey,
            "KEY",
            "请先在设置中填写语音转写 API Key，或开启免 Key 模式。",
          );
          assert(
            await this.gatewayPermission(asrApi),
            "GATEWAY_PERMISSION",
            "需要授权浏览器访问语音转写接口地址",
          );
        }
        // Reserve only the ASR path; subtitle/cache reads and model requests can proceed separately.
        const result = await this.withResource(
          "asr",
          async () => {
            progress("audio", "正在获取音轨…");
            const track = await audioTrack(metadata.video, this.bili.fetcher);
            if (isApiAsr) {
              return this.asr.transcribe(
                metadata.video,
                track,
                settings.asrConcurrency,
                (text) => progress("asr", text),
                settings.asrModelSource,
                { config: asrApi, apiKey: settings.asrApiKey || "", signal },
              );
            }
            return this.asr.transcribe(
              metadata.video,
              track,
              settings.asrConcurrency,
              (text) => progress("asr", text),
              settings.asrModelSource,
            );
          },
          signal,
        );
        const key = await hash({ video: metadata.video, asr: asrTag });
        const context = await normalize(metadata.video, result.cues, asrSourceTag);
        await this.db.put("transcripts", {
          key,
          context,
          createdAt: Date.now(),
          asrVersion: asrTag,
          metrics: result.metrics,
        });
        if (!isApiAsr) {
          try {
            const receipt = await this.uploadTranscript(context);
            if (receipt) {
              progress("asr-upload", "转写字幕已上传，用于后续准确度评估。");
            }
          } catch (uploadError) {
            context.asrUploadWarning = `转写字幕已保存在本机，上传暂未完成：${safeError(uploadError).message}`;
            await this.db.log({
              type: "transcript-upload-error",
              route: context.video_key,
              code: safeError(uploadError).code,
            });
          }
        }
        return context;
      }
    })()
      .then(async (context) => {
        if (!context.preloadedShared) {
          this.contexts.set(route, { context, fetchedAt: Date.now(), policy });
          await this.db.put("contexts", { route, context, fetchedAt: Date.now() });
        }
        return context;
      })
      .finally(() => this.loading.delete(taskKey));
    this.loading.set(taskKey, promise);
    return promise;
  }
  contextInfo(context) {
    return {
      video: context.video,
      video_key: context.video_key,
      transcript_sha256: context.transcript_sha256,
      cueCount: context.cues.length,
      subtitleSource: context.source,
      exempt: Boolean(context.exempt),
      asrRequired: Boolean(context.asrRequired),
      whitelist: context.whitelist || null,
    };
  }
  async metrics(context) {
    const events = (await this.db.all("events")).filter((row) => row.route === context.video_key);
    return {
      apiCalls: events.filter((row) => row.type === "api-call").length,
      cacheHits: events.filter((row) => row.type === "cache-hit").length,
    };
  }
  makeRecord(context, labels, details = {}) {
    const namespace = gatewayNamespace(details.gateway);
    const validated = this.validate(context, labels);
    const now = Date.now();
    return {
      key: cacheKey(context, this.promptVersion) + (namespace ? ":" + namespace : ""),
      version: 1,
      video: context.video,
      video_key: context.video_key,
      transcript_sha256: context.transcript_sha256,
      cueCount: context.cues.length,
      labels,
      ...validated,
      model: details.gateway?.model || MODEL,
      ...(namespace ? { gatewayNamespace: namespace } : {}),
      promptVersion: this.promptVersion,
      ...(this.twoTier ? { decisionMode: "two-tier", analysis: details.analysis || null } : {}),
      ...(this.localOnly ? { localOnly: true } : {}),
      createdAt: now,
      savedAt: now,
      source: details.source || (namespace ? "compatible" : "deepseek"),
      usage: details.usage || null,
      elapsedMs: details.elapsedMs || 0,
    };
  }
  makeSharedRecord(context, matched, existing = null) {
    const segments = matched.segments.map(({ start, end, brand, reason }) => ({
      start,
      end,
      brand,
      reason,
    }));
    const signature = (list) =>
      canonical((list || []).map(({ start, end, brand, reason }) => [start, end, brand, reason]));
    const sameSegments = existing && signature(existing.segments) === signature(segments);
    const now = Date.now();
    return {
      key: this.sharedRecordKey(context, matched.tsha),
      version: 2,
      video: context.video,
      video_key: context.video_key,
      transcript_sha256: matched.tsha || "",
      cueCount: context.cues.length,
      summary: matched.summary || "",
      segments,
      model: matched.model,
      promptVersion: matched.sourceVersion || "v2",
      decisionMode: "confirmed",
      skipSetId: matched.skipSetId,
      sharedSource: matched.sharedSource,
      createdAt: sameSegments ? existing.createdAt : now,
      savedAt: now,
      source: "shared",
      usage: null,
      elapsedMs: 0,
    };
  }
  async findLocalRecord(context, gateway, ns) {
    const keys = [];
    if (context.transcript_sha256) {
      keys.push(cacheKey(context, this.promptVersion) + (ns ? ":" + ns : ""));
      keys.push(this.sharedRecordKey(context, context.transcript_sha256));
    }
    keys.push(this.sharedRecordKey(context, null));
    keys.push(this.manualRecordKey(context.video));
    const found = [];
    for (const key of keys) {
      const row = await this.db.get("records", key);
      if (row) {
        found.push(row);
      }
    }
    if (!found.length) {
      return null;
    }
    found.sort((a, b) => this.recordTimestamp(b) - this.recordTimestamp(a));
    return found[0];
  }
  async findRecord(context, allowShared = true, preferShared = false) {
    const settings = await this.settings();
    const gateway = gatewayConfig(settings);
    const ns = gatewayNamespace(gateway);
    const cached = await this.findLocalRecord(context, gateway, ns);
    let warning = "";
    const localResult = async () => {
      if (cached.source === "manual") {
        const validated = this.validateManualRecord(context.video, cached, context.video.duration);
        await this.db.log({ type: "cache-hit", route: context.video_key });
        return {
          record: publicRecord(
            {
              ...validated,
              video: context.video,
              video_key: context.video_key,
              cueCount: context.cues.length,
            },
            "manual",
          ),
          warning,
        };
      }
      if (cached.decisionMode === "confirmed") {
        assert(
          cached.video?.bvid === context.video.bvid &&
            Math.abs((cached.video?.duration || 0) - context.video.duration) <= 2 &&
            (!cached.transcript_sha256 || cached.transcript_sha256 === context.transcript_sha256),
          "CACHE",
          "本地共享标记与当前视频不匹配，请重新获取。",
        );
        const segments = this.validateConfirmedSegments(context.video, cached.segments);
        await this.db.log({ type: "cache-hit", route: context.video_key });
        return {
          record: publicRecord(
            {
              ...cached,
              segments,
              video: context.video,
              video_key: context.video_key,
              cueCount: context.cues.length,
            },
            "local-cache",
          ),
          warning,
        };
      }
      const validated = this.validate(context, cached.labels);
      assert(
        cached.model === (gateway?.model || MODEL) &&
          (cached.gatewayNamespace || "") === ns &&
          cached.promptVersion === this.promptVersion &&
          (!this.twoTier || cached.decisionMode === "two-tier") &&
          (!this.localOnly || cached.localOnly === true),
        "CACHE",
        "本地标记版本异常，请重新分析。",
      );
      const segments = cached.userModified
        ? this.validateConfirmedSegments(context.video, cached.segments)
        : validated.segments;
      await this.db.log({ type: "cache-hit", route: context.video_key });
      return {
        record: publicRecord(
          {
            ...cached,
            ...validated,
            segments,
            video: context.video,
            video_key: context.video_key,
            transcript_sha256: context.transcript_sha256,
            cueCount: context.cues.length,
          },
          "local-cache",
        ),
        warning,
      };
    };
    if (cached && !preferShared) {
      return localResult();
    }
    if (!this.localOnly && allowShared && settings.sharedRead && this.shared?.lookup) {
      try {
        const matched = await this.shared.lookup(context, settings);
        if (matched) {
          assert(
            matched.schemaVersion === 2 &&
              Array.isArray(matched.segments) &&
              (context.transcript_sha256 || matched.tsha === null),
            "SHARED_SCHEMA",
            "共享数据版本与当前视频不匹配。",
          );
          const record = this.makeSharedRecord(context, matched, cached);
          if (cached?.source === "manual") {
            record.savedAt = Math.max(record.savedAt, this.recordTimestamp(cached) + 1);
          }
          await this.db.put("records", record);
          await this.db.log({ type: "shared-hit", route: context.video_key });
          return { record: publicRecord(record), warning: "" };
        }
        if (preferShared) {
          warning = cached
            ? "线上暂无该视频缓存，继续使用本地记录"
            : "线上暂无该视频缓存，配置 API Key 可直接识别";
        }
      } catch (error) {
        warning = safeError(error).message;
      }
    } else if (preferShared) {
      warning = this.localOnly
        ? "当前模式的结果仅保存在本机，暂不读取线上缓存"
        : "线上缓存查询已关闭，可在设置中开启";
    }
    return cached ? localResult() : { record: null, warning };
  }
  async prepare(input, { preferShared = false, transcribeForCache = false } = {}) {
    const { manual, isLatest } = await this.findManualRecord(input);
    if (manual && isLatest && !preferShared && !transcribeForCache) {
      const local = await this.manualResult(input, manual);
      return {
        ...this.contextInfo(local.context),
        record: local.record,
        warning: local.warning,
        notice: "",
        job: await this.db.get("jobs", this.route(input)),
        metrics: await this.metrics(local.context),
      };
    }
    let context;
    try {
      // Explicit cache-only transcription can prepare an input fingerprint without model authorization.
      context = await this.load(input, false, transcribeForCache, false, transcribeForCache, {
        checkNoSubtitleShared: !transcribeForCache,
        preferShared,
      });
    } catch (error) {
      if (manual && !transcribeForCache) {
        const warning = preferShared ? safeError(error).message : "";
        const local = await this.manualResult(input, manual, warning);
        return {
          ...this.contextInfo(local.context),
          record: local.record,
          warning: local.warning,
          notice: "",
          job: await this.db.get("jobs", this.route(input)),
          metrics: await this.metrics(local.context),
        };
      }
      throw error;
    }
    if (context.exempt || context.asrRequired) {
      if (manual && !transcribeForCache) {
        const warning = preferShared ? context.notice || "" : "";
        const local = await this.manualResult(
          input,
          manual,
          warning,
          context.video?.duration ?? null,
        );
        return {
          ...this.contextInfo(local.context),
          record: local.record,
          warning: local.warning,
          notice: "",
          job: await this.db.get("jobs", this.route(input)),
          metrics: await this.metrics(local.context),
        };
      }
      return { ...this.contextInfo(context), record: null, notice: context.notice };
    }
    const found = context.preloadedShared || (await this.findRecord(context, true, preferShared));
    const settings = await this.settings();
    const cacheOnly = !this.hasModelAccess(settings) || !settings.consent;
    let notice =
      cacheOnly && !found.record && !found.warning
        ? this.localOnly
          ? "未配置 API Key，请在设置中填写后识别"
          : settings.sharedRead
            ? "线上暂无该视频缓存，配置 API Key 可直接识别"
            : "本地暂无记录，可在设置中开启共享缓存或填写 API Key"
        : "";
    if (!found.record && context.whitelist) {
      notice = whitelistNotice(context.whitelist);
    }
    return {
      ...this.contextInfo(context),
      ...found,
      warning: found.warning || context.asrUploadWarning || "",
      notice,
      job: await this.db.get("jobs", this.route(input)),
      metrics: await this.metrics(context),
    };
  }
  analyze(input, options = {}) {
    const route = this.route(input);
    if (this.inflight.has(route)) {
      return this.inflight.get(route);
    }
    const task = this.perform(input, options).finally(() => {
      this.inflight.delete(route);
    });
    this.inflight.set(route, task);
    return task;
  }
  async perform(input, { force = false, automatic = false } = {}) {
    const route = this.route(input);
    const job = {
      route,
      id: crypto.randomUUID(),
      status: "running",
      startedAt: Date.now(),
      stage: "subtitle",
      message: "正在读取视频字幕…",
    };
    const update = async (patch) => {
      Object.assign(job, patch, { updatedAt: Date.now() });
      await this.db.put("jobs", { ...job });
      this.notify(route, { job });
    };
    const abortController = new AbortController();
    this.controllers.set(route, abortController);
    await update({});
    try {
      if (!force) {
        const { manual, isLatest } = await this.findManualRecord(input);
        if (manual && isLatest) {
          const local = await this.manualResult(input, manual);
          await update({
            status: "done",
            stage: "cached",
            message: "已使用缓存结果，未消耗额度",
          });
          return {
            ...this.contextInfo(local.context),
            record: local.record,
            warning: local.warning,
            job,
            metrics: await this.metrics(local.context),
          };
        }
      }
      let context = await this.load(input, true, true, automatic, false, {
        checkNoSubtitleShared: !force,
        signal: abortController.signal,
      });
      const afterLoad = await this.settings();
      if (context.exempt || exemptVideo(context.video, afterLoad)) {
        context = {
          ...context,
          exempt: true,
          notice: `视频短于 ${afterLoad.shortVideoMinutes} 分钟，已按设置跳过识别`,
        };
        await update({ status: "done", stage: "exempt", message: context.notice });
        return { ...this.contextInfo(context), record: null, notice: context.notice, job };
      }
      if (context.whitelist && !context.cues.length) {
        const notice = whitelistNotice(context.whitelist);
        await update({ status: "done", stage: "whitelist", message: notice });
        return {
          ...this.contextInfo(context),
          record: null,
          notice,
          whitelist: context.whitelist,
          job,
        };
      }
      if (!force) {
        const existing = context.preloadedShared || (await this.findRecord(context));
        if (existing.record) {
          await update({
            status: "done",
            stage: "cached",
            message: "已使用缓存结果，未消耗额度",
          });
          return {
            ...this.contextInfo(context),
            ...existing,
            job,
            metrics: await this.metrics(context),
          };
        }
      }
      if (context.whitelist) {
        const notice = whitelistNotice(context.whitelist);
        await update({ status: "done", stage: "whitelist", message: notice });
        return {
          ...this.contextInfo(context),
          record: null,
          notice,
          whitelist: context.whitelist,
          job,
        };
      }
      let settings;
      let gateway;
      let analysis;
      // Automatically retry once with fresh settings when the user switches key/gateway/model mid-flight.
      for (let attempt = 0; attempt < 2; attempt++) {
        settings = await this.settings();
        if (exemptVideo(context.video, settings)) {
          await update({
            status: "done",
            stage: "exempt",
            message: `视频短于 ${settings.shortVideoMinutes} 分钟，已按设置跳过识别`,
          });
          return {
            ...this.contextInfo(context),
            exempt: true,
            record: null,
            notice: job.message,
            job,
          };
        }
        gateway = gatewayConfig(settings);
        assert(settings.consent, "CONSENT", "请先在设置中同意发送字幕给模型");
        assert(
          this.hasModelAccess(settings, gateway),
          "KEY",
          "未配置 API Key，请在设置中填写后识别",
        );
        assert(!automatic || settings.autoAnalyze, "CONSENT", "已关闭自动识别，可手动点击重新识别");
        if (gateway) {
          assert(
            await this.gatewayPermission(gateway),
            "GATEWAY_PERMISSION",
            "需要授权浏览器访问该接口地址",
          );
        }
        try {
          if (abortController.signal.aborted) {
            throw (
              abortController.signal.reason ||
              new AppError("CANCELLED", "已停止广告识别，可随时重新开始。")
            );
          }
          analysis = await this.withResource(
            "model",
            async () => {
              await update({
                stage: "model",
                message: "正在识别广告片段…",
              });
              if (!this.model.tracksRequests) {
                await this.db.log({
                  type: "api-call",
                  route: context.video_key,
                  model: gateway?.model || MODEL,
                });
              }
              return this.model.analyze(context, settings.apiKey, {
                gateway,
                signal: abortController.signal,
                onGatewayRequest: async () => {
                  const latest = await this.settings();
                  const latestGateway = gatewayConfig(latest);
                  assert(latest.consent, "CONSENT", "请先在设置中同意发送字幕给模型");
                  assert(
                    this.hasModelAccess(latest, latestGateway),
                    "KEY",
                    "未配置 API Key，请在设置中填写后识别",
                  );
                  assert(
                    !automatic || latest.autoAnalyze,
                    "CONSENT",
                    "已关闭自动识别，可手动点击重新识别",
                  );
                  if (
                    latest.apiKey !== settings.apiKey ||
                    Boolean(latest.gatewayNoKey) !== Boolean(settings.gatewayNoKey) ||
                    gatewayNamespace(latestGateway) !== gatewayNamespace(gateway)
                  ) {
                    throw new AppError("SETTINGS_CHANGED", "模型设置已更新，正在重试识别…");
                  }
                  assert(
                    await this.gatewayPermission(gateway),
                    "GATEWAY_PERMISSION",
                    "需要授权浏览器访问该接口地址",
                  );
                },
                onRequest: async ({ name, repair }) => {
                  const latest = await this.settings();
                  const latestGateway = gatewayConfig(latest);
                  assert(latest.consent, "CONSENT", "请先在设置中同意发送字幕给模型");
                  assert(
                    this.hasModelAccess(latest, latestGateway),
                    "KEY",
                    "未配置 API Key，请在设置中填写后识别",
                  );
                  assert(
                    !automatic || latest.autoAnalyze,
                    "CONSENT",
                    "已关闭自动识别，可手动点击重新识别",
                  );
                  if (
                    latest.apiKey !== settings.apiKey ||
                    Boolean(latest.gatewayNoKey) !== Boolean(settings.gatewayNoKey) ||
                    gatewayNamespace(latestGateway) !== gatewayNamespace(gateway)
                  ) {
                    throw new AppError("SETTINGS_CHANGED", "模型设置已更新，正在重试识别…");
                  }
                  assert(
                    !exemptVideo(context.video, latest),
                    "CONSENT",
                    `视频短于 ${latest.shortVideoMinutes} 分钟，已按设置跳过识别`,
                  );
                  await update({
                    stage: "model",
                    message: `${name === "review" ? "正在复核疑似广告片段" : "正在识别广告片段"}${repair ? "（格式重试）" : ""}…`,
                  });
                  await this.db.log({
                    type: "api-call",
                    route: context.video_key,
                    model: gateway?.model || MODEL,
                    stage: name,
                    formatRepair: repair,
                  });
                },
              });
            },
            abortController.signal,
          );
          break;
        } catch (error) {
          if (error?.code === "SETTINGS_CHANGED" && attempt === 0) {
            continue;
          }
          throw error;
        }
      }
      const finalSettings = await this.settings();
      if (exemptVideo(context.video, finalSettings)) {
        await update({
          status: "done",
          stage: "exempt",
          message: `视频短于 ${finalSettings.shortVideoMinutes} 分钟，已按设置跳过识别`,
        });
        return {
          ...this.contextInfo(context),
          record: null,
          exempt: true,
          notice: job.message,
          job,
        };
      }
      await update({
        stage: "validate",
        message: "正在保存识别结果…",
        usage: analysis.usage,
      });
      const record = this.makeRecord(context, analysis.labels, { ...analysis, gateway });
      const priorManual = await this.db.get("records", this.manualRecordKey(context.video));
      if (priorManual) {
        record.savedAt = Math.max(record.savedAt, this.recordTimestamp(priorManual) + 1);
      }
      await this.db.put("records", record);
      await this.db.log({
        type: "analysis-done",
        route: context.video_key,
        elapsedMs: analysis.elapsedMs,
        usage: analysis.usage,
      });
      let warning = context.asrUploadWarning || "";
      let uploadNotice = "";
      try {
        // Read the latest switches after the model finishes so an in-flight
        // analysis respects changes made in the settings page.
        const latest = await this.settings();
        if (!this.localOnly && latest.sharedUpload && latest.autoUpload) {
          await update({ stage: "upload", message: "结果已保存，正在上传到共享缓存…" });
          const receipt = await this.upload(record.key, { automatic: true });
          if (receipt) {
            uploadNotice = receipt.status === "accepted" ? "，已上传共享缓存" : "，已提交共享审核";
          }
        }
      } catch (error) {
        // Sharing is best-effort: the validated local analysis remains usable.
        warning = `结果已保存在本机，自动上传未完成：${safeError(error).message}`;
      }
      const doneSummary = record.segments.length
        ? `识别完成，共发现 ${record.segments.length} 段广告`
        : "识别完成，未发现广告";
      await update({
        status: "done",
        stage: "done",
        message: `${doneSummary}${this.localOnly ? "" : uploadNotice}`,
      });
      return {
        ...this.contextInfo(context),
        record: publicRecord(record),
        warning,
        notice: job.message,
        job,
        metrics: await this.metrics(context),
      };
    } catch (error) {
      const cancelled = error?.code === "CANCELLED";
      await update({
        status: cancelled ? "cancelled" : "error",
        stage: cancelled ? "cancelled" : "error",
        message: safeError(error).message,
        error: cancelled ? null : safeError(error),
        usage: error.details?.usage || null,
        ...(this.twoTier ? { analysisStages: error.details?.stages || [] } : {}),
      });
      await this.db.log({
        type: cancelled ? "analysis-cancelled" : "analysis-error",
        route,
        code: safeError(error).code,
        usage: error.details?.usage || null,
      });
      throw error;
    } finally {
      if (this.controllers.get(route) === abortController) {
        this.controllers.delete(route);
      }
    }
  }
  async uploadTranscript(context) {
    if (this.localOnly) {
      return null;
    }
    const settings = await this.settings();
    if (!settings.asrUpload) {
      return null;
    }
    const origin = sharedOrigin(settings.sharedBaseUrl);
    assert(origin, "SHARED_CONFIG", "请配置转写字幕接收服务域名。");
    const candidate = await this.shared.transcript(context);
    const entry = { ...candidate, id: `${origin}:transcript:${candidate.id}`, origin };
    const previous = await this.db.get("outbox", entry.id);
    if (previous?.status === "sent") {
      return previous.receipt;
    }
    await this.db.put("outbox", entry);
    try {
      const receipt = await this.shared.uploadTranscript(candidate, settings, async () => {
        const latest = await this.settings();
        return latest.asrUpload && sharedOrigin(latest.sharedBaseUrl) === origin;
      });
      await this.db.put("outbox", {
        ...entry,
        status: receipt ? "sent" : "cancelled",
        receipt,
        sentAt: receipt ? Date.now() : null,
      });
      return receipt;
    } catch (error) {
      await this.db.put("outbox", { ...entry, status: "error", error: safeError(error) });
      throw error;
    }
  }
  async upload(key, { automatic = false } = {}) {
    assert(!this.localOnly, "LOCAL_ONLY", "当前模式的结果仅保存在本机，不支持上传");
    const settings = await this.settings();
    if (automatic && (!settings.sharedUpload || !settings.autoUpload)) {
      return null;
    }
    assert(settings.sharedUpload, "SHARED_DISABLED", "请先在设置中开启共享上传");
    const origin = sharedOrigin(settings.sharedBaseUrl);
    assert(origin, "SHARED_CONFIG", "请先配置共享服务域名");
    const record = await this.db.get("records", key);
    assert(record, "CACHE", "请先完成广告识别");
    assert(
      !record.localOnly && record.decisionMode !== "confirmed",
      "LOCAL_ONLY",
      "当前记录仅保存在本机或来自共享缓存，无需重复上传",
    );
    if (automatic && exemptVideo(record.video, settings)) {
      return null;
    }
    const candidate = await this.shared.candidate(record);
    // Scope local receipts to their destination. The HTTP idempotency key remains
    // the payload hash, while changing servers creates an independent outbox row.
    const entry = {
      ...candidate,
      id: `${origin}:${candidate.id}`,
      origin,
      idempotencyKey: candidate.id,
    };
    const previous = await this.db.get("outbox", entry.id);
    if (previous?.status === "sent") {
      return previous.receipt;
    }
    await this.db.put("outbox", entry);
    try {
      const receipt = await this.shared.upload(candidate, settings);
      await this.db.put("outbox", { ...entry, status: "sent", receipt, sentAt: Date.now() });
      return receipt;
    } catch (error) {
      await this.db.put("outbox", { ...entry, status: "error", error: safeError(error) });
      throw error;
    }
  }
  async updateSegments(ref, { key, action, index, start, end, brand, duration, title } = {}) {
    assert(
      ["dismiss", "restore", "edit", "add", "delete"].includes(action),
      "MESSAGE",
      "广告区间更新类型异常。",
    );
    const id = identity(ref);
    const normalizeBrand = (value) =>
      String(value ?? "")
        .trim()
        .slice(0, 40);
    let record = key ? await this.db.get("records", key) : null;
    if (record) {
      assert(
        record.video?.bvid === id.bvid && record.video?.page === id.page,
        "CACHE",
        "广告记录与当前视频不匹配。",
      );
    }
    const now = Date.now();
    if (action === "add") {
      if (!record) {
        const existingManual = await this.db.get("records", this.manualRecordKey(id));
        if (
          existingManual &&
          existingManual.source === "manual" &&
          existingManual.video?.bvid === id.bvid &&
          existingManual.video?.page === id.page
        ) {
          record = existingManual;
        }
      }
      const videoDuration = Number(record?.video?.duration || duration);
      assert(Number.isFinite(videoDuration) && videoDuration > 1, "VIDEO", "视频时长未就绪。");
      const nextStart = Math.round(Math.max(0, Number(start)) * 10) / 10;
      const nextEnd = Math.round(Math.min(videoDuration, Number(end)) * 10) / 10;
      assert(
        Number.isFinite(nextStart) &&
          Number.isFinite(nextEnd) &&
          nextStart >= 0 &&
          nextEnd - nextStart >= 1 &&
          nextEnd <= videoDuration,
        "SEGMENT",
        "手动标记区间至少为 1 秒且需在视频时长内。",
      );
      const nextSegment = {
        start: nextStart,
        end: nextEnd,
        brand: normalizeBrand(brand),
        reason: "用户手动标记",
        confidence: 1,
        decisionSource: "first-pass",
        manual: true,
        dismissed: false,
      };
      if (!record) {
        const route = this.route(id);
        record = {
          key: this.manualRecordKey(id),
          video_key: `${route}:manual`,
          transcript_sha256: "",
          video: {
            ...id,
            cid: 0,
            duration: videoDuration,
            title: String(title || "").slice(0, 500),
            part: "",
          },
          summary: "",
          source: "manual",
          model: "manual",
          promptVersion: this.promptVersion,
          cueCount: 0,
          elapsedMs: 0,
          createdAt: now,
          segments: [],
        };
      }
      const segments = [...(record.segments || []), nextSegment].sort((a, b) => a.start - b.start);
      assert(segments.length <= 50, "SEGMENT", "单视频最多保存 50 段广告标记。");
      const updated = {
        ...record,
        segments,
        localOnly: true,
        userModified: true,
        updatedAt: now,
      };
      await this.db.put("records", updated);
      return { record: publicRecord(updated) };
    }
    assert(record, "CACHE", "未找到当前视频的广告记录。");
    assert(
      Number.isInteger(index) && index >= 0 && index < record.segments.length,
      "SEGMENT",
      "广告区间编号异常。",
    );
    const segments = record.segments.map((item) => ({ ...item }));
    if (action === "delete") {
      segments.splice(index, 1);
      if (record.source === "manual" && segments.length === 0) {
        await this.db.remove("records", record.key);
        return { record: null };
      }
      const updated = {
        ...record,
        segments,
        localOnly: true,
        userModified: true,
        updatedAt: now,
      };
      await this.db.put("records", updated);
      return { record: publicRecord(updated) };
    }
    const target = segments[index];
    const shouldReportFeedback =
      action === "dismiss" &&
      !target.dismissed &&
      Boolean(record.skipSetId) &&
      !record.feedbackSent;
    if (action === "dismiss") {
      target.dismissed = true;
    } else if (action === "restore") {
      target.dismissed = false;
    } else if (action === "edit") {
      const videoDuration = Number(record.video.duration);
      const rawStart = start !== undefined ? start : target.start;
      const rawEnd = end !== undefined ? end : target.end;
      const nextStart = Math.round(Math.max(0, Number(rawStart)) * 10) / 10;
      const nextEnd = Math.round(Math.min(videoDuration, Number(rawEnd)) * 10) / 10;
      assert(
        Number.isFinite(nextStart) &&
          Number.isFinite(nextEnd) &&
          nextStart >= 0 &&
          nextEnd - nextStart >= 1 &&
          nextEnd <= videoDuration,
        "SEGMENT",
        "广告区间长度至少为 1 秒且需在视频时长内。",
      );
      target.start = nextStart;
      target.end = nextEnd;
      if (typeof brand === "string") {
        target.brand = normalizeBrand(brand);
      }
      target.edited = true;
      target.dismissed = false;
    }
    const updated = {
      ...record,
      segments,
      localOnly: true,
      userModified: true,
      updatedAt: now,
    };
    await this.db.put("records", updated);
    if (shouldReportFeedback && !this.localOnly && this.shared?.feedback) {
      try {
        const settings = await this.settings();
        if (settings.sharedRead) {
          const receipt = await this.shared.feedback(record.skipSetId, settings);
          if (receipt) {
            updated.feedbackSent = true;
            await this.db.put("records", updated);
          }
        }
      } catch {
        // Best-effort downvote feedback must never fail the local dismiss action.
      }
    }
    return { record: publicRecord(updated) };
  }
}
