import { PROMPT_VERSION } from "./constants.js";
import { gatewayConfig, type GatewayConfig } from "./gateway.js";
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
  validateManualRecord,
} from "./service-cache.js";
import { updateRecordSegments, type SegmentUpdateInput } from "./service-segments.js";
import { loadContext } from "./service-load.js";
import { performAnalysis, uploadSavedRecord, uploadTranscriptRecord } from "./service-analysis.js";
import type {
  AnalysisServiceOptions,
  AnyRecord,
  AsrAdapter,
  BiliAdapter,
  BsbAdapter,
  LabelsPayload,
  ModelAdapter,
  SegmentItem,
  SharedAdapter,
  StoreAdapter,
  VideoContext,
} from "./types.js";

export type {
  AnalysisServiceOptions,
  AsrAdapter,
  BiliAdapter,
  ModelAdapter,
  SharedAdapter,
} from "./types.js";

interface ResourceHolder {
  signal: AbortSignal | null;
  done: Promise<void>;
}

interface QueueWaiter {
  resolve: () => void;
}

export class AnalysisService {
  db: StoreAdapter;
  bili: BiliAdapter;
  model: ModelAdapter;
  shared?: SharedAdapter;
  bsb?: BsbAdapter;
  settings: () => Promise<AnyRecord>;
  asr?: AsrAdapter | null;
  notify: (route: string, payload: AnyRecord) => void;
  taskLock: <T>(name: string, task: () => Promise<T>, signal?: AbortSignal | null) => Promise<T>;
  gatewayPermission: (target: { base: string }) => Promise<boolean>;
  twoTier: boolean;
  localOnly: boolean;
  promptVersion: string;
  validate: (
    context: VideoContext,
    labels: LabelsPayload,
  ) => { summary: string; segments: SegmentItem[] };
  contexts: Map<string, { context: VideoContext; fetchedAt: number; policy: string }>;
  loading: Map<string, Promise<VideoContext>>;
  inflight: Map<string, Promise<AnyRecord>>;
  controllers: Map<string, AbortController>;
  resources: Set<string>;
  resourceHolders: Map<string, ResourceHolder>;
  resourceQueues: Map<string, QueueWaiter[]>;

  constructor({
    db,
    bili,
    model,
    shared,
    bsb,
    settings,
    asr,
    notify = () => {},
    taskLock = (_name, task) => task(),
    gatewayPermission = async () => false,
  }: AnalysisServiceOptions) {
    this.db = db;
    this.bili = bili;
    this.model = model;
    this.shared = shared;
    this.bsb = bsb;
    this.settings = settings;
    this.asr = asr;
    this.notify = notify;
    this.taskLock = taskLock;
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
    this.resourceQueues = new Map();
  }

  abort(input: unknown): boolean {
    const route = this.route(input);
    const controller = this.controllers.get(route);
    if (controller) {
      controller.abort(new AppError("CANCELLED", "已停止广告识别，可随时重新开始。"));
      this.controllers.delete(route);
      return true;
    }
    return false;
  }

  route(input: unknown): string {
    const id = identity(input);
    return `${id.bvid}:p${id.page}`;
  }

  hasModelAccess(
    settings: AnyRecord,
    gateway: GatewayConfig | null = gatewayConfig(settings),
  ): boolean {
    if (settings.modelProvider === "compatible") {
      return Boolean(gateway && gateway.model && (gateway.noKey || settings.apiKey));
    }
    return Boolean(settings.apiKey);
  }

  async withResource<T>(
    name: string,
    task: () => Promise<T>,
    signal: AbortSignal | null = null,
  ): Promise<T> {
    const cancelledError = () =>
      signal?.reason instanceof AppError
        ? signal.reason
        : new AppError("CANCELLED", "已停止广告识别，可随时重新开始。");
    if (signal?.aborted) {
      throw cancelledError();
    }
    const wakeNext = () => {
      const queue = this.resourceQueues.get(name);
      if (queue?.length) {
        const next = queue.shift()!;
        if (!queue.length) {
          this.resourceQueues.delete(name);
        }
        next.resolve();
      }
    };
    const waitForTurn = () =>
      new Promise<void>((resolve, reject) => {
        let queue = this.resourceQueues.get(name);
        if (!queue) {
          queue = [];
          this.resourceQueues.set(name, queue);
        }
        const waiter: QueueWaiter = {
          resolve: () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
        };
        const onAbort = () => {
          const idx = queue!.indexOf(waiter);
          if (idx !== -1) {
            queue!.splice(idx, 1);
            if (!queue!.length) {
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
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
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

  noSubtitleContext(video: VideoContext["video"]): VideoContext {
    return {
      version: 1,
      video,
      cues: [],
      source: "",
      video_key: `${video.bvid}:p${video.page}:${video.cid}`,
      transcript_sha256: "",
    };
  }

  manualRecordKey(input: unknown): string {
    return manualRecordKey(this.route.bind(this), input);
  }

  manualContext(record: AnyRecord): VideoContext {
    return manualContext(this.route.bind(this), record);
  }

  recordTimestamp(record: AnyRecord | null | undefined): number {
    return recordTimestamp(record);
  }

  validateManualRecord(ref: unknown, cached: AnyRecord, expectedDuration: number | null = null) {
    return validateManualRecord(this.route.bind(this), ref, cached, expectedDuration);
  }

  findManualRecord(input: unknown) {
    return findManualRecord(this, input);
  }

  manualResult(
    ref: unknown,
    cached: AnyRecord,
    warning = "",
    expectedDuration: number | null = null,
  ) {
    return manualResult(this, ref, cached, warning, expectedDuration);
  }

  sharedRecordKey(context: VideoContext, tsha: string | null = null): string {
    return sharedRecordKey(context, tsha);
  }

  validateConfirmedSegments(video: { duration: number }, segments: unknown) {
    return validateConfirmedSegments(video, segments);
  }

  load(
    input: unknown,
    reuse = false,
    allowAsr = false,
    automatic = false,
    ...extra: [
      cacheOnly?: boolean,
      options?: {
        checkNoSubtitleShared?: boolean;
        preferShared?: boolean;
        signal?: AbortSignal | null;
      },
    ]
  ) {
    const cacheOnly = extra[0] ?? false;
    const options = extra[1] ?? {};
    return loadContext(this, input, {
      reuse,
      allowAsr,
      automatic,
      cacheOnly,
      ...options,
    });
  }

  contextInfo(context: VideoContext) {
    return {
      video: context.video,
      video_key: context.video_key,
      transcript_sha256: context.transcript_sha256,
      cueCount: context.cues.length,
      subtitleSource: context.source,
      exempt: Boolean(context.exempt),
      asrRequired: Boolean(context.asrRequired),
    };
  }

  async metrics(context: VideoContext) {
    const events = (await this.db.all("events")).filter((row) => row.route === context.video_key);
    return {
      apiCalls: events.filter((row) => row.type === "api-call").length,
      cacheHits: events.filter((row) => row.type === "cache-hit").length,
    };
  }

  makeRecord(context: VideoContext, labels: LabelsPayload, details: AnyRecord = {}) {
    return makeRecord(this, context, labels, details);
  }

  makeSharedRecord(context: VideoContext, matched: AnyRecord, existing: AnyRecord | null = null) {
    return makeSharedRecord(context, matched, existing);
  }

  findLocalRecord(context: VideoContext, _gateway: GatewayConfig | null, ns: string) {
    return findLocalRecord(this, context, ns);
  }

  findRecord(context: VideoContext, allowShared = true, preferShared = false) {
    return findRecord(this, context, allowShared, preferShared);
  }

  cacheOnlyNotice(settings: AnyRecord, found: { record: unknown; warning: string }): string {
    const cacheOnly = !this.hasModelAccess(settings) || !settings.consent;
    if (!cacheOnly || found.record || found.warning) {
      return "";
    }
    if (this.localOnly) {
      return "未配置 API Key，请在设置中填写后识别";
    }
    return settings.sharedRead
      ? "线上暂无该视频缓存，配置 API Key 可直接识别"
      : "本地暂无记录，可在设置中开启共享缓存或填写 API Key";
  }

  private async buildManualPreparePayload(
    input: unknown,
    manual: AnyRecord,
    warning = "",
    expectedDuration: number | null = null,
  ) {
    const local = await this.manualResult(input, manual, warning, expectedDuration);
    return {
      ...this.contextInfo(local.context),
      record: local.record,
      warning: local.warning,
      notice: "",
      job: await this.db.get("jobs", this.route(input)),
      metrics: await this.metrics(local.context),
    };
  }

  private async finalizePrepareContext(
    input: unknown,
    context: VideoContext,
    preferShared: boolean,
    manualFallback: AnyRecord | null,
  ) {
    if (context.exempt || context.asrRequired) {
      if (manualFallback) {
        return this.buildManualPreparePayload(
          input,
          manualFallback,
          preferShared ? context.notice || "" : "",
          context.video?.duration ?? null,
        );
      }
      return { ...this.contextInfo(context), record: null, notice: context.notice };
    }
    const found = context.preloadedShared || (await this.findRecord(context, true, preferShared));
    const settings = await this.settings();
    return {
      ...this.contextInfo(context),
      ...found,
      warning: found.warning || context.asrUploadWarning || "",
      notice: this.cacheOnlyNotice(settings, found),
      job: await this.db.get("jobs", this.route(input)),
      metrics: await this.metrics(context),
    };
  }

  async prepare(
    input: unknown,
    {
      preferShared = false,
      transcribeForCache = false,
    }: { preferShared?: boolean; transcribeForCache?: boolean } = {},
  ) {
    const { manual, isLatest } = await this.findManualRecord(input);
    const manualFallback = manual && !transcribeForCache ? manual : null;
    if (manualFallback && isLatest && !preferShared) {
      return this.buildManualPreparePayload(input, manualFallback);
    }
    let context: VideoContext;
    try {
      context = await this.load(input, false, transcribeForCache, false, transcribeForCache, {
        checkNoSubtitleShared: !transcribeForCache,
        preferShared,
      });
    } catch (error) {
      if (manualFallback) {
        return this.buildManualPreparePayload(
          input,
          manualFallback,
          preferShared ? safeError(error).message : "",
        );
      }
      throw error;
    }
    return this.finalizePrepareContext(input, context, preferShared, manualFallback);
  }

  analyze(input: unknown, options: { force?: boolean; automatic?: boolean } = {}) {
    const route = this.route(input);
    if (this.inflight.has(route)) {
      return this.inflight.get(route)!;
    }
    const task = this.perform(input, options).finally(() => {
      this.inflight.delete(route);
    });
    this.inflight.set(route, task);
    return task;
  }

  perform(input: unknown, options: { force?: boolean; automatic?: boolean } = {}) {
    return performAnalysis(this, input, options);
  }

  uploadTranscript(context: VideoContext) {
    return uploadTranscriptRecord(this, context);
  }

  upload(key: string, options: { automatic?: boolean } = {}) {
    return uploadSavedRecord(this, key, options);
  }

  updateSegments(ref: unknown, input: SegmentUpdateInput = {}) {
    return updateRecordSegments(this, ref, input);
  }
}
