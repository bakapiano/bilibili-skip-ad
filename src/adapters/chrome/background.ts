import { BILIBILI_PAGE_MATCHES, SETTINGS_VERSION } from "../../core/constants.js";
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
} from "../../core/core.js";
import { LocalDB } from "../../core/db.js";
import { createAnalysisService } from "../../core/create-service.js";
import { OffscreenAsr } from "../../core/offscreen-asr.js";
import { publicSettings, trustedUI, verifyPage, verifyPageSource } from "../../core/messaging.js";
import { PET_DIALOGUE_VERSION } from "../../core/pet-config.js";
import { gatewayHostPattern } from "../../core/gateway.js";
import { listGatewayModels, testGatewayConnection } from "../../core/gateway-probe.js";
import { listAsrApiModels, testAsrApiConnection } from "../../core/asr-api.js";
import {
  applyChromeSecretChanges,
  buildFullChromeSettings,
  prepareSettingsSave,
} from "../../core/chrome-background-settings.js";
import {
  ensureChromeBsbUserId,
  handleCheckBsbPermission,
  handleListBsbServers,
  handleSubmitBsb,
} from "./background-bsb.js";
import { generateBsbUserId } from "../../core/bsb.js";
import type { AnyRecord } from "../../core/types.js";

const db = new LocalDB();
let asr: OffscreenAsr | undefined;
const subscribers = new Map<string, Set<number>>();
const tabRoutes = new Map<number, { current: string; previous: string | null }>();
let settingsWrite: Promise<unknown> = Promise.resolve();

function serializeSettings<T>(task: () => Promise<T>): Promise<T> {
  const pending = settingsWrite.then(task);
  settingsWrite = pending.catch(() => {});
  return pending;
}

const ready = (async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const saved = (await chrome.storage.local.get([
    "settings",
    "settingsVersion",
    "sharedTokenOrigin",
  ])) as { settings?: AnyRecord; settingsVersion?: number; sharedTokenOrigin?: string };
  if (
    saved.settingsVersion !== SETTINGS_VERSION ||
    saved.settings?.petDialogueVersion !== PET_DIALOGUE_VERSION
  ) {
    const migrated = migrateSharedSettings(saved.settings || {}, saved.settingsVersion || 0);
    if (!migrated.bsbUserId) {
      migrated.bsbUserId = generateBsbUserId();
    }
    await chrome.storage.local.set({
      settings: migrated,
      settingsVersion: SETTINGS_VERSION,
      sharedTokenOrigin: saved.sharedTokenOrigin || (saved.settings?.sharedBaseUrl as string) || "",
    });
  } else if (!saved.settings?.bsbUserId) {
    await ensureChromeBsbUserId(saved.settings || {});
  }
  await db.open();
  await db.recoverJobs();
})();

async function fullSettings(): Promise<AnyRecord> {
  const data = await chrome.storage.local.get([
    "settings",
    "deepseekKey",
    "gatewaySecret",
    "asrApiSecret",
    "sharedToken",
    "sharedTokenOrigin",
  ]);
  const rawSettings = (data.settings as AnyRecord) || {};
  if (!rawSettings.bsbUserId) {
    const bsbUserId = await ensureChromeBsbUserId(rawSettings);
    data.settings = { ...rawSettings, bsbUserId };
  }
  return buildFullChromeSettings(data as Parameters<typeof buildFullChromeSettings>[0]);
}

const service = createAnalysisService({
  db,
  fetcher: fetch,
  keepAlive: () => chrome.storage.local.get(["settingsVersion"]),
  stream: true,
  asr: {
    transcribe(...args: unknown[]) {
      asr ||= new OffscreenAsr();
      return (asr.transcribe as (...a: unknown[]) => Promise<unknown>)(...args);
    },
  },
  settings: fullSettings,
  gatewayPermission: ({ base }) =>
    chrome.permissions.contains({ origins: [gatewayHostPattern(base)] }),
  sharedPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
  bsbPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
  notify(route, payload) {
    for (const tabId of subscribers.get(route) || []) {
      chrome.tabs
        .sendMessage(tabId, { type: "BILISKIP_PROGRESS", route, ...payload })
        .catch(() => {});
    }
  },
});

async function pageIdentity(sender: chrome.runtime.MessageSender, input: unknown) {
  verifyPageSource(sender, chrome.runtime.id);
  const tabId = sender.tab!.id!;
  const current = await chrome.tabs.get(tabId);
  const requested = verifyPage(sender, input, chrome.runtime.id, current.url);
  const route = service.route(requested);
  for (const [key, tabs] of subscribers) {
    tabs.delete(tabId);
    if (!tabs.size) {
      subscribers.delete(key);
    }
  }
  if (!subscribers.has(route)) {
    subscribers.set(route, new Set());
  }
  subscribers.get(route)!.add(tabId);
  const prev = tabRoutes.get(tabId);
  if (!prev || prev.current !== route) {
    tabRoutes.set(tabId, { current: route, previous: prev?.current || null });
  }
  return requested;
}

async function abortIdentity(sender: chrome.runtime.MessageSender, input: unknown) {
  verifyPageSource(sender, chrome.runtime.id);
  const tabId = sender.tab!.id!;
  const requested = identity(input);
  const route = service.route(requested);
  const current = await chrome.tabs.get(tabId);
  const actual = fromUrl(current?.url || "");
  const history = tabRoutes.get(tabId);
  const ownedByTab =
    (actual && actual.bvid === requested.bvid && actual.page === requested.page) ||
    history?.current === route ||
    history?.previous === route ||
    Boolean(subscribers.get(route)?.has(tabId));
  assert(ownedByTab, "SENDER", "视频页面已经切换，请等待新页面就绪。");
  return requested;
}

async function broadcastSettings() {
  const settings = publicSettings(await fullSettings());
  for (const tab of await chrome.tabs.query({ url: [...BILIBILI_PAGE_MATCHES] })) {
    if (tab.id !== undefined) {
      chrome.tabs.sendMessage(tab.id, { type: "BILISKIP_SETTINGS", settings }).catch(() => {});
    }
  }
}

async function handleSaveSettings(message: AnyRecord) {
  const current = await fullSettings();
  const settings = prepareSettingsSave(current, (message.settings as AnyRecord) || {});
  if (settings.sharedRead || settings.sharedUpload || settings.asrUpload) {
    assert(
      await chrome.permissions.contains({ origins: [`${settings.sharedBaseUrl}/*`] }),
      "SHARED_PERMISSION",
      "请先为共享域名授权。",
    );
  }
  const changes: AnyRecord = { settings };
  await applyChromeSecretChanges(
    message,
    current,
    settings,
    changes,
    async (keys) =>
      (await chrome.storage.local.get<Record<string, unknown>>(keys)) as Parameters<
        typeof buildFullChromeSettings
      >[0],
  );
  await chrome.storage.local.set(changes);
  await broadcastSettings();
  return publicSettings(await fullSettings());
}

async function handleUiMessage(message: AnyRecord) {
  if (message.type === "LIST_GATEWAY_MODELS") {
    const { gatewaySecret: previous } = (await chrome.storage.local.get(["gatewaySecret"])) as {
      gatewaySecret?: { base?: string; key?: string } | null;
    };
    return listGatewayModels(
      message.draft as AnyRecord,
      previous,
      fetch,
      service.gatewayPermission,
    );
  }
  if (message.type === "LIST_ASR_MODELS") {
    const { asrApiSecret: previous } = (await chrome.storage.local.get(["asrApiSecret"])) as {
      asrApiSecret?: { base?: string; key?: string } | null;
    };
    return listAsrApiModels(message.draft as AnyRecord, previous, fetch, service.gatewayPermission);
  }
  if (message.type === "TEST_GATEWAY") {
    const { deepseekKey, gatewaySecret: previous } = (await chrome.storage.local.get([
      "deepseekKey",
      "gatewaySecret",
    ])) as { deepseekKey?: string; gatewaySecret?: { base?: string; key?: string } | null };
    return testGatewayConnection(
      message.draft as AnyRecord,
      { deepseekKey, gatewaySecret: previous },
      fetch,
      service.gatewayPermission,
    );
  }
  if (message.type === "TEST_ASR_API") {
    const { asrApiSecret: previous } = (await chrome.storage.local.get(["asrApiSecret"])) as {
      asrApiSecret?: { base?: string; key?: string } | null;
    };
    return testAsrApiConnection(
      message.draft as AnyRecord,
      previous,
      fetch,
      service.gatewayPermission,
    );
  }
  if (message.type === "GET_SETTINGS") {
    return publicSettings(await fullSettings());
  }
  if (message.type === "SAVE_SETTINGS") {
    return handleSaveSettings(message);
  }
  if (message.type === "GET_CACHE") {
    const records = (await db.all("records"))
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      .map((row) => publicRecord(row));
    return { records, stats: await db.stats(), events: (await db.all("events")).slice(-30) };
  }
  if (message.type === "CLEAR_CACHE") {
    await db.clearRecords();
    return {};
  }
  if (message.type === "DELETE_RECORD") {
    assert(typeof message.key === "string" && message.key.length < 500, "CACHE", "缓存标识异常。");
    await db.remove("records", message.key);
    return {};
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return {
    tabId: tab?.id,
    video: fromUrl(tab?.url || ""),
    settings: publicSettings(await fullSettings()),
    stats: await db.stats(),
  };
}

const UI_ONLY_TYPES = new Set([
  "LIST_GATEWAY_MODELS",
  "LIST_ASR_MODELS",
  "TEST_GATEWAY",
  "TEST_ASR_API",
  "LIST_BSB_SERVERS",
  "GET_SETTINGS",
  "SAVE_SETTINGS",
  "GET_CACHE",
  "DELETE_RECORD",
  "CLEAR_CACHE",
  "GET_ACTIVE",
]);

async function handleGetPageState(message: AnyRecord, sender: chrome.runtime.MessageSender) {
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
    return {
      record: null,
      cueCount: 0,
      error: safeError(error),
      settings: publicSettings(await fullSettings()),
    };
  }
}

async function handleAbortAnalyze(message: AnyRecord, sender: chrome.runtime.MessageSender) {
  const ref = await abortIdentity(sender, message.video);
  const route = service.route(ref);
  const subs = subscribers.get(route);
  if (subs) {
    subs.delete(sender.tab!.id!);
    if (!subs.size) {
      subscribers.delete(route);
    }
  }
  if ((subscribers.get(route)?.size || 0) > 0) {
    return { aborted: false };
  }
  return { aborted: service.abort(ref) };
}

async function handlePageMessage(
  message: AnyRecord,
  sender: chrome.runtime.MessageSender,
  ui: boolean,
) {
  if (message.type === "GET_PAGE_STATE") {
    return handleGetPageState(message, sender);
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
    return handleAbortAnalyze(message, sender);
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
      ...(await service.updateSegments(
        ref,
        message as Parameters<typeof service.updateSegments>[1],
      )),
      settings: publicSettings(await fullSettings()),
    };
  }
  if (message.type === "UPLOAD") {
    if (!ui) {
      const ref = await pageIdentity(sender, message.video);
      const row = (await db.get("records", message.key as string)) as AnyRecord | undefined;
      const rowVideo = row?.video as { bvid?: string; page?: number } | undefined;
      assert(
        row && rowVideo?.bvid === ref.bvid && rowVideo?.page === ref.page,
        "CACHE",
        "上传记录与页面不匹配。",
      );
    }
    return service.upload(message.key as string);
  }
  throw new AppError("MESSAGE", "请求类型异常。");
}

async function handle(message: AnyRecord, sender: chrome.runtime.MessageSender) {
  await ready;
  assert(message && typeof message.type === "string", "MESSAGE", "请求格式异常。");
  const ui = trustedUI(sender, chrome.runtime);
  if (message.type === "LIST_BSB_SERVERS") {
    assert(ui, "SENDER", "仅允许扩展设置页执行该操作。");
    return handleListBsbServers(service, await fullSettings());
  }
  if (message.type === "CHECK_BSB_PERMISSION") {
    return handleCheckBsbPermission(message, await fullSettings());
  }
  if (message.type === "SUBMIT_BSB") {
    const ref = ui ? identity(message.video) : await pageIdentity(sender, message.video);
    return handleSubmitBsb(service, ref, message);
  }
  if (message.type === "OPEN_OPTIONS") {
    assert(
      ui ||
        (sender.id === chrome.runtime.id &&
          sender.frameId === 0 &&
          isPlaybackPageUrl(sender.url || "")),
      "SENDER",
      "请求来源异常。",
    );
    await chrome.runtime.openOptionsPage();
    return {};
  }
  if (UI_ONLY_TYPES.has(message.type)) {
    assert(ui, "SENDER", "仅允许扩展设置页执行该操作。");
    return handleUiMessage(message);
  }
  return handlePageMessage(message, sender, ui);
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
    (error: unknown) => {
      if (!(error instanceof AppError)) {
        console.error(
          "[BiliSkip]",
          message?.type || "UNKNOWN",
          (error as { name?: string })?.name || "Error",
        );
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
