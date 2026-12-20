import { DEFAULT_CDN_URL, DEFAULT_SHARED_URL } from "../extension/lib/constants.js";
import {
  AppError,
  assert,
  fromUrl,
  identity,
  safeError,
  validateSettings,
} from "../extension/lib/core.js";
import { publicSettings } from "../extension/lib/messaging.js";
import { BilibiliClient } from "../extension/lib/bilibili.js";
import { DeepSeekClient, SharedClient } from "../extension/lib/providers.js";
import { AnalysisService } from "../extension/lib/service.js";
import { GMStore } from "./storage.js";
import { createGMFetch } from "./network.js";
import { listGatewayModels, testGatewayConnection } from "../extension/lib/gateway-probe.js";
import { asrApiConfig, listAsrApiModels, testAsrApiConnection } from "../extension/lib/asr-api.js";
import { prefetchVideos } from "../extension/lib/prefetch.js";
import {
  gatewayBase,
  gatewayConfig,
  gatewayKeyFor,
  gatewaySecret,
  gatewayNamespace,
} from "../extension/lib/gateway.js";

export const SETTINGS_KEY = "biliskip:v1:settings";
const KEY_NAME = "biliskip:v1:deepseekKey";

export class UserscriptRuntime {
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
      };
    }),
  }) {
    Object.assign(this, { gm, location, locks, openOptions, fetcher, asr });
    this.listeners = new Set();
    this.prefetchByRoute = new Map();
    this.db = new GMStore(gm);
    this.service = new AnalysisService({
      db: this.db,
      bili: new BilibiliClient(fetcher),
      model: new DeepSeekClient(fetcher),
      asr,
      shared: new SharedClient(
        fetcher,
        async (origin) => origin === `${DEFAULT_SHARED_URL}/*` || origin === `${DEFAULT_CDN_URL}/*`,
      ),
      settings: () => this.settings(),
      taskLock: (name, task) => this.exclusive(name, task),
      gatewayPermission: async ({ base }) => {
        try {
          return Boolean(gatewayBase(base));
        } catch {
          return false;
        }
      },
      notify: (route, payload) => {
        if (payload?.prefetch) {
          this.prefetchByRoute.set(route, payload.prefetch);
        }
        this.emit({ type: "BILISKIP_PROGRESS", route, ...payload });
      },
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
  exclusive(name, callback) {
    assert(this.locks?.request, "LOCK", "请使用具备 Web Locks 的现代浏览器执行分析与上传。");
    return this.locks.request(`biliskip:userscript:${name}`, { ifAvailable: true }, (lock) => {
      assert(lock, "BUSY", "另一个 BiliSkip 标签页正在处理此任务，请稍后读取缓存。");
      return callback();
    });
  }
  async settings() {
    const settings = validateSettings(await this.gm.getValue(SETTINGS_KEY, {}));
    assert(settings.sharedBaseUrl === DEFAULT_SHARED_URL, "SETTINGS", "本版使用内置线上共享服务。");
    const gateway = gatewayConfig(settings);
    const savedGatewayKey = gateway
      ? gatewayKeyFor(await this.gm.getValue("biliskip:v1:gatewaySecret", null), {
          base: gateway.base,
        })
      : "";
    const gatewayReady = Boolean(gateway && gateway.model && (gateway.noKey || savedGatewayKey));
    const asrApi = asrApiConfig(settings);
    const savedAsrApiKey = asrApi
      ? gatewayKeyFor(await this.gm.getValue("biliskip:v1:asrApiSecret", null), {
          base: asrApi.base,
        })
      : "";
    const asrApiKey = asrApi && !asrApi.noKey ? savedAsrApiKey : "";
    const deepseekKey = await this.gm.getValue(KEY_NAME, "");
    const modelReady =
      settings.modelProvider === "compatible" ? gatewayReady : Boolean(deepseekKey);
    const apiKey =
      settings.modelProvider === "compatible"
        ? gatewayReady && !gateway.noKey
          ? savedGatewayKey
          : ""
        : deepseekKey;
    return {
      ...settings,
      apiKey,
      modelReady,
      hasGatewayKey: Boolean(savedGatewayKey),
      asrApiKey,
      hasAsrApiKey: Boolean(savedAsrApiKey),
      consent: modelReady,
      autoAnalyze: Boolean(modelReady && settings.autoAnalyze),
      sharedToken: "",
    };
  }
  async saveSettings(patch, gatewayKey, clearBase, asrOptions = {}) {
    return this.exclusive("settings", async () => {
      const current = await this.settings();
      const settings = validateSettings({ ...current, ...patch });
      const gateway = gatewayConfig(settings);
      if (gateway) {
        assert(
          await this.service.gatewayPermission(gateway),
          "HOST",
          "网关地址须为合法的 HTTP 或 HTTPS Base URL。",
        );
      }
      if (gatewayNamespace(gateway) !== gatewayNamespace(gatewayConfig(current))) {
        settings.consent = false;
        settings.autoAnalyze = false;
      }
      if (gatewayKey !== undefined && gateway) {
        const storageKey = "biliskip:v1:gatewaySecret";
        let secret;
        try {
          secret = gatewaySecret(
            gateway.base,
            gatewayKey,
            await this.gm.getValue(storageKey, null),
          );
        } catch (error) {
          throw error instanceof AppError
            ? error
            : new AppError("SETTINGS", error?.message || "网关 Key 格式异常。");
        }
        await this.gm.setValue(storageKey, secret);
      }
      if (clearBase !== undefined) {
        assert(
          gateway && clearBase === gateway.base && gatewayConfig(current)?.base === clearBase,
          "SETTINGS",
          "网关地址已变化。",
        );
        await this.gm.setValue("biliskip:v1:gatewaySecret", null);
        settings.autoAnalyze = false;
      }
      const asrApi = asrApiConfig(settings);
      if (asrApi) {
        assert(
          await this.service.gatewayPermission(asrApi),
          "HOST",
          "语音转写接口地址须为合法的 HTTP 或 HTTPS Base URL。",
        );
      }
      if (asrOptions?.asrApiKey !== undefined) {
        assert(asrApi, "SETTINGS", "请先填写语音转写接口地址。");
        const storageKey = "biliskip:v1:asrApiSecret";
        let secret;
        try {
          secret = gatewaySecret(
            asrApi.base,
            asrOptions.asrApiKey,
            await this.gm.getValue(storageKey, null),
          );
        } catch (error) {
          throw error instanceof AppError
            ? error
            : new AppError("SETTINGS", error?.message || "语音转写 API Key 格式异常。");
        }
        await this.gm.setValue(storageKey, secret);
      }
      if (asrOptions?.clearAsrApiBase !== undefined) {
        assert(
          asrApi &&
            asrOptions.clearAsrApiBase === asrApi.base &&
            asrApiConfig(current)?.base === asrOptions.clearAsrApiBase,
          "SETTINGS",
          "语音转写接口地址已变化。",
        );
        await this.gm.setValue("biliskip:v1:asrApiSecret", null);
      }
      assert(
        settings.sharedBaseUrl === DEFAULT_SHARED_URL,
        "SETTINGS",
        "本版使用内置线上共享服务。",
      );
      await this.gm.setValue(SETTINGS_KEY, settings);
      await this.broadcastSettings();
      return publicSettings(await this.settings());
    });
  }
  async saveKey(value) {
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
  async listGatewayModels(draft) {
    const previous = await this.gm.getValue("biliskip:v1:gatewaySecret", null);
    // This short-lived GM adapter authorizes only the draft directory URL, not inference.
    const fetcher = createGMFetch(this.gm, async () => ({ base: draft.base, directoryOnly: true }));
    try {
      return await listGatewayModels(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }
  async listAsrModels(draft) {
    const previous = await this.gm.getValue("biliskip:v1:asrApiSecret", null);
    // This short-lived GM adapter authorizes only the draft directory URL, not transcription.
    const fetcher = createGMFetch(this.gm, async () => ({
      asrApi: { base: draft?.base, directoryOnly: true },
    }));
    try {
      return await listAsrApiModels(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }
  async testGateway(draft) {
    const isDeepSeek = draft?.provider === "deepseek";
    const [deepseekKey, gatewaySecret] = await Promise.all([
      this.gm.getValue(KEY_NAME, ""),
      this.gm.getValue("biliskip:v1:gatewaySecret", null),
    ]);
    const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
    const paths = protocol === "anthropic" ? ["/messages"] : ["/chat/completions", "/responses"];
    // Scope this short-lived GM adapter strictly to the tested provider's inference endpoint(s).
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
  async testAsrApi(draft) {
    const previous = await this.gm.getValue("biliskip:v1:asrApiSecret", null);
    const protocol = draft?.protocol === "chat_audio" ? "chat_audio" : "openai_audio";
    const paths = protocol === "chat_audio" ? ["/chat/completions"] : ["/audio/transcriptions"];
    // Scope this short-lived GM adapter strictly to the tested ASR endpoint.
    const fetcher = createGMFetch(this.gm, async () => ({
      asrApi: { base: draft?.base, paths },
    }));
    try {
      return await testAsrApiConnection(draft, previous, fetcher, this.service.gatewayPermission);
    } finally {
      fetcher.dispose();
    }
  }
  async broadcastSettings() {
    this.emit({ type: "BILISKIP_SETTINGS", settings: publicSettings(await this.settings()) });
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(payload) {
    for (const listener of this.listeners) {
      listener(payload);
    }
  }
  verify(input) {
    const actual = fromUrl(this.location.href);
    const requested = identity(input);
    assert(
      actual && actual.bvid === requested.bvid && actual.page === requested.page,
      "SENDER",
      "视频已切换，请等待面板更新后重试。",
    );
    return requested;
  }
  async request(message) {
    try {
      return { ok: true, data: await this.handle(message) };
    } catch (error) {
      return { ok: false, error: safeError(error) };
    }
  }
  async handle(message) {
    if (message.type === "OPEN_OPTIONS") {
      await this.openOptions();
      return {};
    }
    if (message.type === "GET_ACTIVE") {
      const video = fromUrl(this.location.href);
      return {
        video,
        settings: publicSettings(await this.settings()),
        stats: await this.db.stats(),
        prefetch: video ? this.prefetchByRoute.get(this.service.route(video)) || null : null,
      };
    }
    if (message.type === "ABORT_ANALYZE") {
      // SPA navigation aborts the previous route's in-flight analysis after location.href
      // has already moved to the next video/part; single-tab controllers scope cancellation.
      return { aborted: this.service.abort(identity(message.video)) };
    }
    const ref = this.verify(message.video);
    if (message.type === "GET_PAGE_STATE") {
      assert(
        message.transcribeForCache === undefined || typeof message.transcribeForCache === "boolean",
        "MESSAGE",
        "缓存转写参数异常。",
      );
      let result;
      try {
        const prepare = () =>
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
    if (message.type === "SET_AUTO_SKIP") {
      assert(typeof message.enabled === "boolean", "SETTINGS", "开关状态异常。");
      return this.saveSettings({ autoSkip: message.enabled });
    }
    if (message.type === "ANALYZE") {
      assert(
        typeof message.force === "boolean" && typeof message.automatic === "boolean",
        "MESSAGE",
        "分析参数异常。",
      );
      // Per-video ownership prevents duplicate charges while ASR/model use separate resource locks.
      const result = await this.exclusive(`analysis:${this.service.route(ref)}`, () =>
        this.service.analyze(ref, {
          force: message.force,
          automatic: message.automatic,
        }),
      );
      return { ...result, settings: publicSettings(await this.settings()) };
    }
    if (message.type === "PREFETCH") {
      assert(typeof message.transcribe === "boolean", "MESSAGE", "预读参数异常。");
      assert(
        message.analyze === undefined || typeof message.analyze === "boolean",
        "MESSAGE",
        "预读参数异常。",
      );
      assert(
        message.unlimited === undefined || typeof message.unlimited === "boolean",
        "MESSAGE",
        "预读参数异常。",
      );
      assert(
        message.remainingSeconds === undefined ||
          (typeof message.remainingSeconds === "number" &&
            Number.isFinite(message.remainingSeconds)),
        "MESSAGE",
        "预读参数异常。",
      );

      // 当前页身份已在 verify 中确认；后续条目逐个用 identity 校验并限制数量。
      return prefetchVideos(this.service, message.videos, {
        transcribe: message.transcribe,
        analyze: message.analyze === true,
        unlimited: message.unlimited === true,
        remainingSeconds: message.remainingSeconds,
        // 逐条回报，面板不必等整个预读结束。
        onProgress: (summary) =>
          this.service.notify(this.service.route(message.video), { prefetch: summary }),
        guard: (target, task) => this.exclusive(`analysis:${this.service.route(target)}`, task),
      });
    }
    if (message.type === "UPDATE_RECORD_SEGMENTS") {
      return {
        ...(await this.service.updateSegments(ref, {
          key: message.key,
          action: message.action,
          index: message.index,
          start: message.start,
          end: message.end,
          brand: message.brand,
          duration: message.duration,
          title: message.title,
        })),
        settings: publicSettings(await this.settings()),
      };
    }
    if (message.type === "UPLOAD") {
      const row = await this.db.get("records", message.key);
      assert(
        row && row.video.bvid === ref.bvid && row.video.page === ref.page,
        "CACHE",
        "上传记录与页面不匹配。",
      );
      return this.service.upload(message.key);
    }
    throw new AppError("MESSAGE", "请求类型异常。");
  }
}
