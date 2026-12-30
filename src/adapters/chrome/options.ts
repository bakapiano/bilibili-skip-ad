import { modelSource } from "../../../extension/lib/asr-config.js";
import { AsrModelCache } from "../../../extension/lib/asr-model.js";
import { BUILD_VERSION } from "../../../extension/lib/constants.js";
import { gatewayHostPattern } from "../../../extension/lib/gateway.js";
import { mountSettingsApp } from "../../ui/settings/index";
import type {
  CacheEventItem,
  CacheRecordItem,
  CacheStatsModel,
  SettingsModel,
} from "../../ui/types";

interface RuntimeResponse<T> {
  ok?: boolean;
  data?: T;
  error?: { message?: string };
}

const modelCache = new AsrModelCache();

async function call<T>(message: Record<string, unknown>): Promise<T> {
  let result: RuntimeResponse<T> | undefined;
  try {
    result = (await chrome.runtime.sendMessage(message)) as RuntimeResponse<T> | undefined;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error || "");
    if (/context invalidated|receiving end does not exist/i.test(errMsg)) {
      throw new Error("扩展刚刚更新，请刷新设置页后重试。", { cause: error });
    }
    throw error;
  }
  if (!result?.ok) {
    throw new Error(result?.error?.message || "扩展请求未完成。");
  }
  return result.data as T;
}

async function requestPermissionSafely(
  permission: chrome.permissions.Permissions,
): Promise<boolean> {
  if (await chrome.permissions.contains(permission)) {
    return true;
  }
  try {
    return Boolean(await chrome.permissions.request(permission));
  } catch {
    return false;
  }
}

async function ensureModelPermission(sourceId: string): Promise<void> {
  const source = modelSource(sourceId);
  if (!source) {
    throw new Error("请选择内置模型下载源");
  }
  if (!source.origins.length || (await modelCache.status()).cached) {
    return;
  }
  const permission: chrome.permissions.Permissions = { origins: source.origins };
  if (!(await requestPermissionSafely(permission))) {
    throw new Error("请授权所选下载源的域名后重试，或选择 BiliSkip 本站");
  }
}

async function ensureOriginPermission(origin: string): Promise<boolean> {
  return requestPermissionSafely({ origins: [`${origin}/*`] });
}

async function ensureGatewayPermission(base: string): Promise<boolean> {
  return requestPermissionSafely({ origins: [gatewayHostPattern(base)] });
}

const app = mountSettingsApp(document.getElementById("app"), {
  mode: "page",
  version: BUILD_VERSION,
  brandIconSrc: "icons/icon.svg",
  loadSettings: () => call<SettingsModel>({ type: "GET_SETTINGS" }),
  saveSettings: (payload) => call<SettingsModel>({ type: "SAVE_SETTINGS", ...payload }),
  authorizeGateway: ensureGatewayPermission,
  authorizeAsrGateway: ensureGatewayPermission,
  authorizeShared: ensureOriginPermission,
  authorizeBsb: ensureOriginPermission,
  checkBsbPermission: async (origin) => chrome.permissions.contains({ origins: [`${origin}/*`] }),
  listBsbServers: () => call({ type: "LIST_BSB_SERVERS" }),
  listGatewayModels: (draft) =>
    call<{ models?: string[]; endpoints?: Record<string, string> }>({
      type: "LIST_GATEWAY_MODELS",
      draft,
    }),
  listAsrModels: (draft) => call<{ models?: string[] }>({ type: "LIST_ASR_MODELS", draft }),
  testGateway: (draft) =>
    call<{ elapsedMs?: number; detail?: string; endpoint?: string }>({
      type: "TEST_GATEWAY",
      draft,
    }),
  testAsrApi: (draft) =>
    call<{ elapsedMs?: number; detail?: string; text?: string }>({
      type: "TEST_ASR_API",
      draft,
    }),
  modelCache,
  beforeModelDownload: ensureModelPermission,
  loadCache: () =>
    call<{
      records?: CacheRecordItem[];
      stats?: CacheStatsModel;
      events?: CacheEventItem[];
    }>({ type: "GET_CACHE" }),
  deleteCacheRecord: (key) => call<void>({ type: "DELETE_RECORD", key }),
  clearCache: () => call<void>({ type: "CLEAR_CACHE" }),
});

window.addEventListener("pagehide", () => app.destroy(), { once: true });
