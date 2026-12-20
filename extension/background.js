import { BILIBILI_PAGE_MATCHES, DEFAULT_SETTINGS, SETTINGS_VERSION } from "./lib/constants.js";
import {
  AppError,
  assert,
  fromUrl,
  identity,
  isPlaybackPageUrl,
  safeError,
  validateSettings,
  publicRecord,
  migrateSharedSettings,
} from "./lib/core.js";
import { BilibiliClient } from "./lib/bilibili.js";
import { LocalDB } from "./lib/db.js";
import { SharedClient } from "./lib/providers.js";
import { TwoTierClient } from "./lib/two-tier-client.js";
import { TWO_TIER_PROMPT_VERSION } from "./lib/two-tier.js";
import { AnalysisService } from "./lib/service.js";
import { OffscreenAsr } from "./lib/offscreen-asr.js";
import { publicSettings, trustedUI, verifyPage, verifyPageSource } from "./lib/messaging.js";
import { PET_DIALOGUE_VERSION } from "./lib/pet-config.js";
import {
  gatewayConfig,
  gatewayKeyFor,
  gatewaySecret,
  gatewayNamespace,
  gatewayHostPattern,
} from "./lib/gateway.js";
import { listGatewayModels, testGatewayConnection } from "./lib/gateway-probe.js";
import { asrApiConfig, listAsrApiModels, testAsrApiConnection } from "./lib/asr-api.js";
import { prefetchVideos } from "./lib/prefetch.js";

const db = new LocalDB();
let asr;
const subscribers = new Map();
const tabRoutes = new Map();
let settingsWrite = Promise.resolve();
function serializeSettings(task) {
  const pending = settingsWrite.then(task);
  settingsWrite = pending.catch(() => {});
  return pending;
}
async function waitForStorage(timeoutMs = 4000) {
  const started = Date.now();
  while (typeof chrome.storage?.local?.get !== "function") {
    if (Date.now() - started > timeoutMs) {
      throw new Error("浏览器未提供 chrome.storage 接口。");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return chrome.storage;
}
const ready = (async () => {
  // 部分 Chromium 分支（如 CentBrowser）在模块 Service Worker 启动早期只暴露截断的 chrome 对象，
  // setAccessLevel 此时不存在；API 收紧只是加固，不能在初始化阶段把 ready 打断。
  const storage = await waitForStorage();
  for (const area of [storage.local, storage.session]) {
    if (typeof area?.setAccessLevel !== "function") {
      continue;
    }
    try {
      await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch {
      // 个别浏览器拒绝收紧访问级别时忽略，不影响后续读写。
    }
  }
  const saved = await storage.local.get(["settings", "settingsVersion", "sharedTokenOrigin"]);
  if (
    saved.settingsVersion !== SETTINGS_VERSION ||
    saved.settings?.petDialogueVersion !== PET_DIALOGUE_VERSION
  ) {
    await storage.local.set({
      settings: migrateSharedSettings(saved.settings || {}, saved.settingsVersion || 0),
      settingsVersion: SETTINGS_VERSION,
      sharedTokenOrigin: saved.sharedTokenOrigin || saved.settings?.sharedBaseUrl || "",
    });
  }
  await db.open();
  await db.recoverJobs();
})();
async function fullSettings() {
  const data = await chrome.storage.local.get([
    "settings",
    "deepseekKey",
    "gatewaySecret",
    "asrApiSecret",
    "sharedToken",
    "sharedTokenOrigin",
  ]);
  const settings = validateSettings(data.settings || DEFAULT_SETTINGS);
  const gateway = gatewayConfig(settings);
  const savedGatewayKey = gateway ? gatewayKeyFor(data.gatewaySecret, { base: gateway.base }) : "";
  const gatewayReady = Boolean(gateway && gateway.model && (gateway.noKey || savedGatewayKey));
  const asrApi = asrApiConfig(settings);
  const savedAsrApiKey = asrApi ? gatewayKeyFor(data.asrApiSecret, { base: asrApi.base }) : "";
  const asrApiKey = asrApi && !asrApi.noKey ? savedAsrApiKey : "";
  const modelReady =
    settings.modelProvider === "compatible" ? gatewayReady : Boolean(data.deepseekKey);
  const apiKey =
    settings.modelProvider === "compatible"
      ? gatewayReady && !gateway.noKey
        ? savedGatewayKey
        : ""
      : data.deepseekKey || "";
  return {
    ...settings,
    promptVersion: TWO_TIER_PROMPT_VERSION,
    apiKey,
    modelReady,
    hasGatewayKey: Boolean(savedGatewayKey),
    asrApiKey,
    hasAsrApiKey: Boolean(savedAsrApiKey),
    consent: modelReady,
    autoAnalyze: Boolean(modelReady && settings.autoAnalyze),
    sharedToken: data.sharedTokenOrigin === settings.sharedBaseUrl ? data.sharedToken || "" : "",
  };
}
const service = new AnalysisService({
  db,
  bili: new BilibiliClient(),
  model: new TwoTierClient(fetch, {
    keepAlive: () => chrome.storage.local.get(["settingsVersion"]),
  }),
  asr: {
    transcribe(...args) {
      asr ||= new OffscreenAsr();
      return asr.transcribe(...args);
    },
  },
  settings: fullSettings,
  gatewayPermission: ({ base }) =>
    chrome.permissions.contains({ origins: [gatewayHostPattern(base)] }),
  shared: new SharedClient(fetch, (origin) => chrome.permissions.contains({ origins: [origin] })),
  notify(route, payload) {
    for (const tabId of subscribers.get(route) || []) {
      chrome.tabs
        .sendMessage(tabId, { type: "BILISKIP_PROGRESS", route, ...payload })
        .catch(() => {});
    }
  },
});
async function pageIdentity(sender, input) {
  verifyPageSource(sender, chrome.runtime.id);
  // A content script survives SPA navigation; sender.url can retain its original
  // document URL. Chrome's current tab URL is the authority for the requested BV/P.
  const current = await chrome.tabs.get(sender.tab.id);
  const requested = verifyPage(sender, input, chrome.runtime.id, current.url);
  const route = service.route(requested);
  for (const [key, tabs] of subscribers) {
    tabs.delete(sender.tab.id);
    if (!tabs.size) {
      subscribers.delete(key);
    }
  }
  if (!subscribers.has(route)) {
    subscribers.set(route, new Set());
  }
  subscribers.get(route).add(sender.tab.id);
  const prev = tabRoutes.get(sender.tab.id);
  if (!prev || prev.current !== route) {
    tabRoutes.set(sender.tab.id, {
      current: route,
      previous: prev?.current || null,
    });
  }
  return requested;
}
async function abortIdentity(sender, input) {
  verifyPageSource(sender, chrome.runtime.id);
  const requested = identity(input);
  const route = service.route(requested);
  const current = await chrome.tabs.get(sender.tab.id);
  const actual = fromUrl(current?.url || "");
  const history = tabRoutes.get(sender.tab.id);
  const ownedByTab =
    (actual && actual.bvid === requested.bvid && actual.page === requested.page) ||
    history?.current === route ||
    history?.previous === route ||
    Boolean(subscribers.get(route)?.has(sender.tab.id));
  assert(ownedByTab, "SENDER", "视频页面已经切换，请等待新页面就绪。");
  return requested;
}
async function broadcastSettings() {
  const settings = publicSettings(await fullSettings());
  for (const tab of await chrome.tabs.query({ url: [...BILIBILI_PAGE_MATCHES] })) {
    chrome.tabs.sendMessage(tab.id, { type: "BILISKIP_SETTINGS", settings }).catch(() => {});
  }
}
async function handle(message, sender) {
  await ready;
  assert(message && typeof message.type === "string", "MESSAGE", "请求格式异常。");
  const ui = trustedUI(sender, chrome.runtime);
  if (message.type === "LIST_GATEWAY_MODELS") {
    assert(ui, "SENDER", "只允许扩展设置页测试网关。");
    const { gatewaySecret: previous } = await chrome.storage.local.get(["gatewaySecret"]);
    return listGatewayModels(message.draft, previous, fetch, service.gatewayPermission);
  }
  if (message.type === "LIST_ASR_MODELS") {
    assert(ui, "SENDER", "只允许扩展设置页测试语音转写接口。");
    const { asrApiSecret: previous } = await chrome.storage.local.get(["asrApiSecret"]);
    return listAsrApiModels(message.draft, previous, fetch, service.gatewayPermission);
  }
  if (message.type === "TEST_GATEWAY") {
    assert(ui, "SENDER", "只允许扩展设置页测试模型连接。");
    const { deepseekKey, gatewaySecret: previous } = await chrome.storage.local.get([
      "deepseekKey",
      "gatewaySecret",
    ]);
    return testGatewayConnection(
      message.draft,
      { deepseekKey, gatewaySecret: previous },
      fetch,
      service.gatewayPermission,
    );
  }
  if (message.type === "TEST_ASR_API") {
    assert(ui, "SENDER", "只允许扩展设置页测试语音转写接口。");
    const { asrApiSecret: previous } = await chrome.storage.local.get(["asrApiSecret"]);
    return testAsrApiConnection(message.draft, previous, fetch, service.gatewayPermission);
  }
  if (message.type === "GET_SETTINGS") {
    assert(ui, "SENDER", "设置仅供扩展页面读取。");
    return publicSettings(await fullSettings());
  }
  if (message.type === "OPEN_OPTIONS") {
    assert(
      ui ||
        (sender.id === chrome.runtime.id && sender.frameId === 0 && isPlaybackPageUrl(sender.url)),
      "SENDER",
      "请求来源异常。",
    );
    await chrome.runtime.openOptionsPage();
    return {};
  }
  if (message.type === "SAVE_SETTINGS") {
    assert(ui, "SENDER", "设置仅供扩展页面修改。");
    const current = await fullSettings();
    const settings = validateSettings({ ...current, ...message.settings });
    const gateway = gatewayConfig(settings);
    if (gatewayNamespace(gateway) !== gatewayNamespace(gatewayConfig(current))) {
      settings.consent = false;
      settings.autoAnalyze = false;
    }
    if (settings.sharedRead || settings.sharedUpload || settings.asrUpload) {
      assert(
        await chrome.permissions.contains({ origins: [`${settings.sharedBaseUrl}/*`] }),
        "SHARED_PERMISSION",
        "请先为共享域名授权。",
      );
    }
    const changes = { settings };
    if (message.gatewayKey !== undefined) {
      assert(gateway, "SETTINGS", "请先选择兼容网关。");
      const previous = await chrome.storage.local.get("gatewaySecret");
      try {
        changes.gatewaySecret = gatewaySecret(
          gateway.base,
          message.gatewayKey,
          previous.gatewaySecret,
        );
      } catch (error) {
        throw error instanceof AppError
          ? error
          : new AppError("SETTINGS", error?.message || "网关 Key 格式异常。");
      }
    }
    if (message.clearGatewayKey === true) {
      assert(
        gateway &&
          message.gatewayBase === gateway.base &&
          gatewayConfig(current)?.base === gateway.base,
        "SETTINGS",
        "网关地址已变化，请刷新后重试。",
      );
      changes.gatewaySecret = null;
      settings.autoAnalyze = false;
    }
    const asrApi = asrApiConfig(settings);
    if (message.asrApiKey !== undefined) {
      assert(asrApi, "SETTINGS", "请先填写语音转写接口地址。");
      const previous = await chrome.storage.local.get(["asrApiSecret"]);
      try {
        changes.asrApiSecret = gatewaySecret(asrApi.base, message.asrApiKey, previous.asrApiSecret);
      } catch (error) {
        throw error instanceof AppError
          ? error
          : new AppError("SETTINGS", error?.message || "语音转写 API Key 格式异常。");
      }
    }
    if (message.clearAsrApiKey === true) {
      assert(
        asrApi && message.asrApiBase === asrApi.base && asrApiConfig(current)?.base === asrApi.base,
        "SETTINGS",
        "语音转写接口地址已变化，请刷新后重试。",
      );
      changes.asrApiSecret = null;
    }
    for (const [field, incoming] of [
      ["deepseekKey", message.apiKey],
      ["sharedToken", message.sharedToken],
    ]) {
      if (incoming !== undefined && incoming !== "") {
        assert(
          typeof incoming === "string" &&
            incoming.length >= 8 &&
            incoming.length <= 2048 &&
            !/\s/.test(incoming),
          "KEY",
          "密钥格式异常。",
        );
        changes[field] = incoming;
        if (field === "sharedToken") {
          changes.sharedTokenOrigin = settings.sharedBaseUrl;
        }
      }
    }
    if (message.clearKey === true) {
      changes.deepseekKey = "";
      if (!gateway) {
        settings.autoAnalyze = false;
      }
    }
    if (message.clearSharedToken === true) {
      changes.sharedToken = "";
      changes.sharedTokenOrigin = "";
    }
    await chrome.storage.local.set(changes);
    await broadcastSettings();
    return publicSettings(await fullSettings());
  }
  if (message.type === "GET_CACHE") {
    assert(ui, "SENDER", "缓存管理仅供扩展页面读取。");
    const records = (await db.all("records"))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => publicRecord(row));
    return { records, stats: await db.stats(), events: (await db.all("events")).slice(-30) };
  }
  if (message.type === "DELETE_RECORD" || message.type === "CLEAR_CACHE") {
    assert(ui, "SENDER", "缓存管理仅供扩展页面操作。");
    if (message.type === "CLEAR_CACHE") {
      await db.clearRecords();
    } else {
      assert(
        typeof message.key === "string" && message.key.length < 500,
        "CACHE",
        "缓存标识异常。",
      );
      await db.remove("records", message.key);
    }
    return {};
  }
  if (message.type === "GET_ACTIVE") {
    assert(ui, "SENDER", "请求来源异常。");
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return {
      tabId: tab?.id,
      video: fromUrl(tab?.url || ""),
      settings: publicSettings(await fullSettings()),
      stats: await db.stats(),
    };
  }
  if (message.type === "GET_PAGE_STATE") {
    const ref = await pageIdentity(sender, message.video);
    assert(
      message.preferShared === undefined || typeof message.preferShared === "boolean",
      "MESSAGE",
      "线上读取参数异常。",
    );
    assert(
      message.transcribeForCache === undefined || typeof message.transcribeForCache === "boolean",
      "MESSAGE",
      "缓存转写参数异常。",
    );
    try {
      return {
        ...(await service.prepare(ref, {
          preferShared: message.preferShared === true,
          transcribeForCache: message.transcribeForCache === true,
        })),
        settings: publicSettings(await fullSettings()),
      };
    } catch (error) {
      // Keep configured-key/consent state visible even when subtitle loading fails.
      return {
        record: null,
        cueCount: 0,
        error: safeError(error),
        settings: publicSettings(await fullSettings()),
      };
    }
  }
  if (message.type === "ANALYZE") {
    const ref = await pageIdentity(sender, message.video);
    assert(
      typeof message.force === "boolean" && typeof message.automatic === "boolean",
      "MESSAGE",
      "分析参数异常。",
    );
    return {
      ...(await service.analyze(ref, { force: message.force, automatic: message.automatic })),
      settings: publicSettings(await fullSettings()),
    };
  }
  if (message.type === "ABORT_ANALYZE") {
    const ref = await abortIdentity(sender, message.video);
    return { aborted: service.abort(ref) };
  }
  if (message.type === "PREFETCH") {
    await pageIdentity(sender, message.video);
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
        (typeof message.remainingSeconds === "number" && Number.isFinite(message.remainingSeconds)),
      "MESSAGE",
      "预读参数异常。",
    );

    return prefetchVideos(service, message.videos, {
      transcribe: message.transcribe,
      analyze: message.analyze === true,
      unlimited: message.unlimited === true,
      remainingSeconds: message.remainingSeconds,
      // 逐条回报，面板不必等整个预读结束。
      onProgress: (summary) => service.notify(service.route(message.video), { prefetch: summary }),
    });
  }
  if (message.type === "SET_AUTO_SKIP") {
    await pageIdentity(sender, message.video);
    assert(typeof message.enabled === "boolean", "SETTINGS", "开关状态异常。");
    const settings = validateSettings({ ...(await fullSettings()), autoSkip: message.enabled });
    await chrome.storage.local.set({ settings });
    await broadcastSettings();
    return publicSettings(await fullSettings());
  }
  if (message.type === "UPDATE_RECORD_SEGMENTS") {
    const ref = await pageIdentity(sender, message.video);
    return {
      ...(await service.updateSegments(ref, {
        key: message.key,
        action: message.action,
        index: message.index,
        start: message.start,
        end: message.end,
        brand: message.brand,
        duration: message.duration,
        title: message.title,
      })),
      settings: publicSettings(await fullSettings()),
    };
  }
  if (message.type === "UPLOAD") {
    if (!ui) {
      const ref = await pageIdentity(sender, message.video);
      const row = await db.get("records", message.key);
      assert(
        row && row.video.bvid === ref.bvid && row.video.page === ref.page,
        "CACHE",
        "上传记录与页面不匹配。",
      );
    }
    return service.upload(message.key);
  }
  throw new AppError("MESSAGE", "请求类型异常。");
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type?.startsWith("ASR_")) {
    return false;
  }
  const result = ["SAVE_SETTINGS", "SET_AUTO_SKIP"].includes(message?.type)
    ? serializeSettings(() => handle(message, sender))
    : handle(message, sender);
  result.then(
    (data) => sendResponse({ ok: true, data }),
    (error) => {
      if (!(error instanceof AppError)) {
        console.error("[BiliSkip]", message?.type || "UNKNOWN", error?.name || "Error");
      }
      sendResponse({ ok: false, error: safeError(error) });
    },
  );
  return true;
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabRoutes.delete(tabId);
  for (const set of subscribers.values()) {
    set.delete(tabId);
  }
});
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    ready.then(() => chrome.runtime.openOptionsPage()).catch(() => {});
  }
});
