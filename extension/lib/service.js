import { PROMPT_VERSION } from "./constants.js";
import { gatewayConfig } from "./gateway.js";
import { validateConfirmedLabels, TWO_TIER_PROMPT_VERSION } from "./two-tier.js";
import { AppError, identity, safeError, validateLabels } from "./core.js";
import {
  findLocalRecord,
  findManualRecord,
  findRecord,
  makeRecord,
  makeSharedRecord,
  manualContext,
  manualRecordKey,
  manualResult,
  recordTimestamp,
  sharedRecordKey,
  validateConfirmedSegments,
  validateManualRecord
} from "./service-cache.js";
import { updateRecordSegments } from "./service-segments.js";
import { loadContext } from "./service-load.js";
import { performAnalysis, uploadSavedRecord, uploadTranscriptRecord } from "./service-analysis.js";
class AnalysisService {
  db;
  bili;
  model;
  shared;
  settings;
  asr;
  notify;
  taskLock;
  gatewayPermission;
  twoTier;
  localOnly;
  promptVersion;
  validate;
  contexts;
  loading;
  inflight;
  controllers;
  resources;
  resourceHolders;
  resourceQueues;
  constructor({
    db,
    bili,
    model,
    shared,
    settings,
    asr,
    notify = () => {
    },
    taskLock = (_name, task) => task(),
    gatewayPermission = async () => false
  }) {
    this.db = db;
    this.bili = bili;
    this.model = model;
    this.shared = shared;
    this.settings = settings;
    this.asr = asr;
    this.notify = notify;
    this.taskLock = taskLock;
    this.gatewayPermission = gatewayPermission;
    this.twoTier = model.decisionMode === "two-tier";
    this.localOnly = model.localOnly === true;
    this.promptVersion = model.promptVersion || (this.twoTier ? TWO_TIER_PROMPT_VERSION : PROMPT_VERSION);
    this.validate = this.twoTier ? validateConfirmedLabels : validateLabels;
    if (this.localOnly) {
      this.settings = async () => ({
        ...await settings(),
        sharedRead: false,
        sharedUpload: false,
        autoUpload: false,
        asrUpload: false
      });
    }
    this.contexts = /* @__PURE__ */ new Map();
    this.loading = /* @__PURE__ */ new Map();
    this.inflight = /* @__PURE__ */ new Map();
    this.controllers = /* @__PURE__ */ new Map();
    this.resources = /* @__PURE__ */ new Set();
    this.resourceHolders = /* @__PURE__ */ new Map();
    this.resourceQueues = /* @__PURE__ */ new Map();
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
    const cancelledError = () => signal?.reason instanceof AppError ? signal.reason : new AppError("CANCELLED", "已停止广告识别，可随时重新开始。");
    if (signal?.aborted) {
      throw cancelledError();
    }
    const wakeNext = () => {
      const queue = this.resourceQueues.get(name);
      if (queue?.length) {
        const next = queue.shift();
        if (!queue.length) {
          this.resourceQueues.delete(name);
        }
        next.resolve();
      }
    };
    const waitForTurn = () => new Promise((resolve, reject) => {
      let queue = this.resourceQueues.get(name);
      if (!queue) {
        queue = [];
        this.resourceQueues.set(name, queue);
      }
      const waiter = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }
      };
      const onAbort = () => {
        const idx = queue.indexOf(waiter);
        if (idx !== -1) {
          queue.splice(idx, 1);
          if (!queue.length) {
            this.resourceQueues.delete(name);
          }
        }
        reject(cancelledError());
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      queue.push(waiter);
    });
    while (this.resources.has(name)) {
      await waitForTurn();
      if (signal?.aborted) {
        if (!this.resources.has(name)) {
          wakeNext();
        }
        throw cancelledError();
      }
    }
    let release;
    const done = new Promise((resolve) => {
      release = resolve;
    });
    this.resources.add(name);
    this.resourceHolders.set(name, { signal, done });
    try {
      return await this.taskLock(name, task, signal);
    } finally {
      this.resources.delete(name);
      if (this.resourceHolders.get(name)?.done === done) {
        this.resourceHolders.delete(name);
      }
      release();
      wakeNext();
    }
  }
  noSubtitleContext(video) {
    return {
      version: 1,
      video,
      cues: [],
      source: "",
      video_key: `${video.bvid}:p${video.page}:${video.cid}`,
      transcript_sha256: ""
    };
  }
  manualRecordKey(input) {
    return manualRecordKey(this.route.bind(this), input);
  }
  manualContext(record) {
    return manualContext(this.route.bind(this), record);
  }
  recordTimestamp(record) {
    return recordTimestamp(record);
  }
  validateManualRecord(ref, cached, expectedDuration = null) {
    return validateManualRecord(this.route.bind(this), ref, cached, expectedDuration);
  }
  findManualRecord(input) {
    return findManualRecord(this, input);
  }
  manualResult(ref, cached, warning = "", expectedDuration = null) {
    return manualResult(this, ref, cached, warning, expectedDuration);
  }
  sharedRecordKey(context, tsha = null) {
    return sharedRecordKey(context, tsha);
  }
  validateConfirmedSegments(video, segments) {
    return validateConfirmedSegments(video, segments);
  }
  load(input, reuse = false, allowAsr = false, automatic = false, ...extra) {
    const cacheOnly = extra[0] ?? false;
    const options = extra[1] ?? {};
    return loadContext(this, input, {
      reuse,
      allowAsr,
      automatic,
      cacheOnly,
      ...options
    });
  }
  contextInfo(context) {
    return {
      video: context.video,
      video_key: context.video_key,
      transcript_sha256: context.transcript_sha256,
      cueCount: context.cues.length,
      subtitleSource: context.source,
      exempt: Boolean(context.exempt),
      asrRequired: Boolean(context.asrRequired)
    };
  }
  async metrics(context) {
    const events = (await this.db.all("events")).filter((row) => row.route === context.video_key);
    return {
      apiCalls: events.filter((row) => row.type === "api-call").length,
      cacheHits: events.filter((row) => row.type === "cache-hit").length
    };
  }
  makeRecord(context, labels, details = {}) {
    return makeRecord(this, context, labels, details);
  }
  makeSharedRecord(context, matched, existing = null) {
    return makeSharedRecord(context, matched, existing);
  }
  findLocalRecord(context, _gateway, ns) {
    return findLocalRecord(this, context, ns);
  }
  findRecord(context, allowShared = true, preferShared = false) {
    return findRecord(this, context, allowShared, preferShared);
  }
  cacheOnlyNotice(settings, found) {
    const cacheOnly = !this.hasModelAccess(settings) || !settings.consent;
    if (!cacheOnly || found.record || found.warning) {
      return "";
    }
    if (this.localOnly) {
      return "未配置 API Key，请在设置中填写后识别";
    }
    return settings.sharedRead ? "线上暂无该视频缓存，配置 API Key 可直接识别" : "本地暂无记录，可在设置中开启共享缓存或填写 API Key";
  }
  async buildManualPreparePayload(input, manual, warning = "", expectedDuration = null) {
    const local = await this.manualResult(input, manual, warning, expectedDuration);
    return {
      ...this.contextInfo(local.context),
      record: local.record,
      warning: local.warning,
      notice: "",
      job: await this.db.get("jobs", this.route(input)),
      metrics: await this.metrics(local.context)
    };
  }
  async finalizePrepareContext(input, context, preferShared, manualFallback) {
    if (context.exempt || context.asrRequired) {
      if (manualFallback) {
        return this.buildManualPreparePayload(
          input,
          manualFallback,
          preferShared ? context.notice || "" : "",
          context.video?.duration ?? null
        );
      }
      return { ...this.contextInfo(context), record: null, notice: context.notice };
    }
    const found = context.preloadedShared || await this.findRecord(context, true, preferShared);
    const settings = await this.settings();
    return {
      ...this.contextInfo(context),
      ...found,
      warning: found.warning || context.asrUploadWarning || "",
      notice: this.cacheOnlyNotice(settings, found),
      job: await this.db.get("jobs", this.route(input)),
      metrics: await this.metrics(context)
    };
  }
  async prepare(input, {
    preferShared = false,
    transcribeForCache = false
  } = {}) {
    const { manual, isLatest } = await this.findManualRecord(input);
    const manualFallback = manual && !transcribeForCache ? manual : null;
    if (manualFallback && isLatest && !preferShared) {
      return this.buildManualPreparePayload(input, manualFallback);
    }
    let context;
    try {
      context = await this.load(input, false, transcribeForCache, false, transcribeForCache, {
        checkNoSubtitleShared: !transcribeForCache,
        preferShared
      });
    } catch (error) {
      if (manualFallback) {
        return this.buildManualPreparePayload(
          input,
          manualFallback,
          preferShared ? safeError(error).message : ""
        );
      }
      throw error;
    }
    return this.finalizePrepareContext(input, context, preferShared, manualFallback);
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
  perform(input, options = {}) {
    return performAnalysis(this, input, options);
  }
  uploadTranscript(context) {
    return uploadTranscriptRecord(this, context);
  }
  upload(key, options = {}) {
    return uploadSavedRecord(this, key, options);
  }
  updateSegments(ref, input = {}) {
    return updateRecordSegments(this, ref, input);
  }
}
export {
  AnalysisService
};
