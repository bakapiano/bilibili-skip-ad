import { DEFAULT_CDN_URL, DEFAULT_SHARED_URL } from "../../core/constants.js";
import { bsbOrigin, DEFAULT_BSB_SERVER } from "../../core/bsb.js";
import { submitRecordToBsb } from "../../core/bsb-submit.js";
import {
  AppError,
  assert,
  fromUrl,
  identity,
  safeError,
  validateSettings,
} from "../../core/core.js";
import { publicSettings } from "../../core/messaging.js";
import { createAnalysisService } from "../../core/create-service.js";
import { listGatewayModels, testGatewayConnection } from "../../core/gateway-probe.js";
import { asrApiConfig, listAsrApiModels, testAsrApiConnection } from "../../core/asr-api.js";
import { gatewayBase, gatewayConfig } from "../../core/gateway.js";
import { GMStore } from "./storage.js";
import { createGMFetch, type GMFetcher } from "./network.js";
import {
  KEY_NAME,
  SETTINGS_KEY,
  loadRuntimeSettings,
  persistRuntimeSettings,
  type AsrSaveOptions,
} from "./runtime-settings.js";
import type { RuntimeMessage, RuntimeResponse, Settings, VideoRef } from "../../types/domain.js";
import type { GMApi } from "../../types/globals.js";
import type { UserscriptAsrEngine } from "./asr.js";

export { SETTINGS_KEY };

export interface UserscriptRuntimeOptions {
  gm: GMApi;
  location: { href: string };
  locks?: LockManager;
  openOptions: () => void | Promise<void>;
  asr?: UserscriptAsrEngine;
  fetcher?: GMFetcher;
}

export class UserscriptRuntime {
  readonly gm: GMApi;
  readonly location: { href: string };
  readonly locks?: LockManager;
  readonly openOptions: () => void | Promise<void>;
  readonly fetcher: GMFetcher;
  readonly asr?: UserscriptAsrEngine;
  readonly listeners: Set<(payload: RuntimeMessage) => void>;
  readonly waitAborts: Map<string, AbortController>;
  readonly db: GMStore;
  readonly service: ReturnType<typeof createAnalysisService>;

  constructor({
    gm,
    location,
    locks,
    openOptions,
    asr,
    fetcher = createGMFetch(gm, async () => {
      const saved = await gm.getValue(SETTINGS_KEY, {});
      return {
        gateway: gatewayConfig(saved),
        asrApi: asrApiConfig(saved),
        bsb: (saved as { bsbServerUrl?: string })?.bsbServerUrl || DEFAULT_BSB_SERVER,
      };
    }),
  }: UserscriptRuntimeOptions) {
    this.gm = gm;
    this.location = location;
    this.locks = locks;
    this.openOptions = openOptions;
    this.fetcher = fetcher;
    this.asr = asr;
    this.listeners = new Set();
    this.waitAborts = new Map();
    this.db = new GMStore(gm);
    this.service = createAnalysisService({
      db: this.db,
      fetcher,
      stream: false,
      asr,
      sharedPermission: async (origin: string) =>
        origin === `${DEFAULT_SHARED_URL}/*` || origin === `${DEFAULT_CDN_URL}/*`,
      bsbPermission: async (origin: string) => {
        try {
          return Boolean(bsbOrigin(origin.replace(/\/\*$/, "")));
        } catch {
          return false;
        }
      },
      settings: () => this.settings(),
      taskLock: (name, task, signal) => this.exclusive(name, task, signal ?? null),
      gatewayPermission: async ({ base }: { base: string }) => {
        try {
          return Boolean(gatewayBase(base));
        } catch {
          return false;
        }
      },
      notify: (route: string, payload: Record<string, unknown>) =>
        this.emit({ type: "BILISKIP_PROGRESS", route, ...payload }),
    });
    const upload = this.service.upload.bind(this.service);
    this.service.upload = (key, options) => this.exclusive("upload", () => upload(key, options));
    const uploadTranscript = this.service.uploadTranscript.bind(this.service);
    this.service.uploadTranscript = async (context) => {
      if (!(await this.settings()).asrUpload) {
        return null;
      }
      return this.exclusive("upload", () => uploadTranscript(context));
    };
  }

  async exclusive<T>(
    name: string,
    callback: () => Promise<T> | T,
    signal: AbortSignal | null = null,
  ): Promise<T> {
    assert(this.locks?.request, "LOCK", "请使用具备 Web Locks 的现代浏览器执行分析与上传。");
    const cancelled = (): AppError =>
      signal?.reason instanceof AppError
        ? signal.reason
        : new AppError("CANCELLED", "已停止广告识别，可随时重新开始。");
    if (signal?.aborted) {
      throw cancelled();
    }
    const options: LockOptions = signal ? { signal } : {};
    try {
      return await this.locks.request(`biliskip:userscript:${name}`, options, (lock) => {
        assert(lock, "BUSY", "另一个 BiliSkip 标签页正在处理此任务，请稍后读取缓存。");
        if (signal?.aborted) {
          throw cancelled();
        }
        return callback();
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (signal?.aborted || (error as { name?: string })?.name === "AbortError") {
        throw cancelled();
      }
      throw error;
    }
  }

  async settings(): Promise<Settings> {
    return loadRuntimeSettings(this.gm);
  }

  async saveSettings(
    patch: Partial<Settings>,
    gatewayKey?: string,
    clearBase?: string,
    asrOptions: AsrSaveOptions = {},
  ): Promise<ReturnType<typeof publicSettings>> {
    return this.exclusive("settings", async () => {
      const current = await this.settings();
      await persistRuntimeSettings({
        gm: this.gm,
        gatewayPermission: this.service.gatewayPermission,
        current,
        patch,
        gatewayKey,
        clearBase,
        asrOptions,
      });
      await this.broadcastSettings();
      return publicSettings(await this.settings());
    });
  }

  async saveKey(value: string): Promise<void> {
    assert(
      typeof value === "string" &&
        (value === "" || (value.length >= 12 && value.length <= 2048 && !/\s/.test(value))),
      "KEY",
      "密钥格式异常。",
    );
    await this.exclusive("settings", async () => {
      if (!value) {
        const settings = validateSettings(await this.gm.getValue(SETTINGS_KEY, {}));
        if (settings.modelProvider === "deepseek" && settings.autoAnalyze) {
          await this.gm.setValue(SETTINGS_KEY, { ...settings, autoAnalyze: false });
        }
      }
      await this.gm.setValue(KEY_NAME, value);
    });
    await this.broadcastSettings();
  }

  async listGatewayModels(draft: {
    base?: string;
  }): Promise<{ models: string[]; endpoints: Record<string, string> }> {
    const previous = await this.gm.getValue("biliskip:v1:gatewaySecret", null);
    const fetcher = createGMFetch(this.gm, async () => ({ base: draft.base, directoryOnly: true }));
    try {
      return await listGatewayModels(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }

  async listAsrModels(draft: { base?: string }): Promise<{ models: string[] }> {
    const previous = await this.gm.getValue("biliskip:v1:asrApiSecret", null);
    const fetcher = createGMFetch(this.gm, async () => ({
      asrApi: { base: draft?.base, directoryOnly: true },
    }));
    try {
      return await listAsrApiModels(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }

  async testGateway(draft: {
    provider?: string;
    protocol?: string;
    base?: string;
  }): Promise<Record<string, unknown>> {
    const isDeepSeek = draft?.provider === "deepseek";
    const [deepseekKey, gatewaySecret] = await Promise.all([
      this.gm.getValue<string>(KEY_NAME, ""),
      this.gm.getValue("biliskip:v1:gatewaySecret", null),
    ]);
    const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
    const paths = protocol === "anthropic" ? ["/messages"] : ["/chat/completions", "/responses"];
    const fetcher = createGMFetch(this.gm, async () =>
      isDeepSeek ? null : { gateway: { base: draft?.base, paths } },
    );
    try {
      return await testGatewayConnection(
        draft,
        { deepseekKey, gatewaySecret },
        fetcher,
        this.service.gatewayPermission,
      );
    } finally {
      fetcher.dispose();
    }
  }

  async testAsrApi(draft: { protocol?: string; base?: string }): Promise<Record<string, unknown>> {
    const previous = await this.gm.getValue("biliskip:v1:asrApiSecret", null);
    const protocol = draft?.protocol === "chat_audio" ? "chat_audio" : "openai_audio";
    const paths = protocol === "chat_audio" ? ["/chat/completions"] : ["/audio/transcriptions"];
    const fetcher = createGMFetch(this.gm, async () => ({
      asrApi: { base: draft?.base, paths },
    }));
    try {
      return await testAsrApiConnection(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }

  async broadcastSettings(): Promise<void> {
    this.emit({ type: "BILISKIP_SETTINGS", settings: publicSettings(await this.settings()) });
  }

  subscribe(listener: (payload: RuntimeMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(payload: RuntimeMessage): void {
    for (const listener of this.listeners) {
      listener(payload);
    }
  }

  verify(input: unknown): VideoRef {
    const actual = fromUrl(this.location.href);
    const requested = identity(input);
    assert(
      actual && actual.bvid === requested.bvid && actual.page === requested.page,
      "SENDER",
      "视频已切换，请等待面板更新后重试。",
    );
    return requested;
  }

  async request(message: RuntimeMessage): Promise<RuntimeResponse> {
    try {
      return { ok: true, data: await this.handle(message) };
    } catch (error) {
      return { ok: false, error: safeError(error) };
    }
  }

  private handleAbortAnalyze(video: unknown): { aborted: boolean } {
    const ref = identity(video);
    const route = this.service.route(ref);
    const waiting = this.waitAborts.get(route);
    let aborted = false;
    if (waiting) {
      waiting.abort(new AppError("CANCELLED", "已停止广告识别，可随时重新开始。"));
      this.waitAborts.delete(route);
      aborted = true;
    }
    if (this.service.abort(ref)) {
      aborted = true;
    }
    return { aborted };
  }

  private async handlePageState(
    ref: VideoRef,
    message: RuntimeMessage,
  ): Promise<Record<string, unknown>> {
    assert(
      message.transcribeForCache === undefined || typeof message.transcribeForCache === "boolean",
      "MESSAGE",
      "缓存转写参数异常。",
    );
    let result: Record<string, unknown>;
    try {
      const prepare = (): Promise<Record<string, unknown>> =>
        this.service.prepare(ref, {
          preferShared: message.preferShared === true,
          transcribeForCache: message.transcribeForCache === true,
        });
      result = message.transcribeForCache
        ? await this.exclusive(`analysis:${this.service.route(ref)}`, prepare)
        : await prepare();
    } catch (error) {
      result = { record: null, cueCount: 0, error: safeError(error) };
    }
    return { ...result, settings: publicSettings(await this.settings()) };
  }

  private async handleAnalyze(
    ref: VideoRef,
    message: RuntimeMessage,
  ): Promise<Record<string, unknown>> {
    assert(
      typeof message.force === "boolean" && typeof message.automatic === "boolean",
      "MESSAGE",
      "分析参数异常。",
    );
    const route = this.service.route(ref);
    const waitAbort = new AbortController();
    this.waitAborts.set(route, waitAbort);
    let result: Record<string, unknown>;
    try {
      result = await this.exclusive(
        `analysis:${route}`,
        () => {
          if (this.waitAborts.get(route) === waitAbort) {
            this.waitAborts.delete(route);
          }
          return this.service.analyze(ref, {
            force: message.force as boolean,
            automatic: message.automatic as boolean,
          });
        },
        waitAbort.signal,
      );
    } finally {
      if (this.waitAborts.get(route) === waitAbort) {
        this.waitAborts.delete(route);
      }
    }
    return { ...result, settings: publicSettings(await this.settings()) };
  }

  private async handleBsbMeta(type: string, message: RuntimeMessage): Promise<unknown> {
    const settings = await this.settings();
    if (type === "CHECK_BSB_PERMISSION") {
      return {
        origin: String(message.origin || settings.bsbServerUrl || DEFAULT_BSB_SERVER),
        granted: true,
      };
    }
    const directory = this.service.bsb?.listServers
      ? await this.service.bsb.listServers(settings)
      : { source: "fallback", servers: [] };
    return {
      ...(directory as Record<string, unknown>),
      currentOrigin: settings.bsbServerUrl || DEFAULT_BSB_SERVER,
      granted: true,
    };
  }

  async handle(message: RuntimeMessage): Promise<unknown> {
    if (message.type === "OPEN_OPTIONS") {
      await this.openOptions();
      return {};
    }
    if (message.type === "GET_ACTIVE") {
      return {
        video: fromUrl(this.location.href),
        settings: publicSettings(await this.settings()),
        stats: await this.db.stats(),
      };
    }
    if (message.type === "LIST_BSB_SERVERS" || message.type === "CHECK_BSB_PERMISSION") {
      return this.handleBsbMeta(message.type, message);
    }
    if (message.type === "ABORT_ANALYZE") {
      return this.handleAbortAnalyze(message.video);
    }
    const ref = this.verify(message.video);
    if (message.type === "SUBMIT_BSB") {
      return this.exclusive("upload", () =>
        submitRecordToBsb(this.service, ref, {
          key: message.key,
          segments: message.segments,
        }),
      );
    }
    if (message.type === "GET_PAGE_STATE") {
      return this.handlePageState(ref, message);
    }
    if (message.type === "SET_AUTO_SKIP") {
      assert(typeof message.enabled === "boolean", "SETTINGS", "开关状态异常。");
      return this.saveSettings({ autoSkip: message.enabled });
    }
    if (message.type === "ANALYZE") {
      return this.handleAnalyze(ref, message);
    }
    if (message.type === "UPDATE_RECORD_SEGMENTS") {
      return {
        ...(await this.service.updateSegments(ref, {
          key: message.key as string | undefined,
          action: message.action as string | undefined,
          index: message.index as number | undefined,
          start: message.start as number | undefined,
          end: message.end as number | undefined,
          brand: message.brand as string | undefined,
          duration: message.duration as number | undefined,
          title: message.title as string | undefined,
        })),
        settings: publicSettings(await this.settings()),
      };
    }
    if (message.type === "UPLOAD") {
      const row = await this.db.get<{ video: VideoRef }>("records", String(message.key || ""));
      assert(
        row && row.video.bvid === ref.bvid && row.video.page === ref.page,
        "CACHE",
        "上传记录与页面不匹配。",
      );
      return this.service.upload(String(message.key));
    }
    throw new AppError("MESSAGE", "请求类型异常。");
  }
}
