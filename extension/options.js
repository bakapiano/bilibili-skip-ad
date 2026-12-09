import { BUILD_VERSION } from "./lib/constants.js";
import { gatewayHostPattern } from "./lib/gateway.js";
import { AsrModelCache } from "./lib/asr-model.js";
import { modelSource } from "./lib/asr-config.js";
import { mountSettingsApp } from "./settings-ui.js";

const modelCache = new AsrModelCache();

async function call(message) {
  let result;
  try {
    result = await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (/context invalidated|receiving end does not exist/i.test(error?.message || "")) {
      throw new Error("扩展刚刚更新，请刷新设置页后重试。", { cause: error });
    }
    throw error;
  }
  if (!result?.ok) {
    throw new Error(result?.error?.message || "扩展请求未完成。");
  }
  return result.data;
}

async function requestPermissionSafely(permission) {
  if (await chrome.permissions.contains(permission)) {
    return true;
  }
  try {
    return Boolean(await chrome.permissions.request(permission));
  } catch {
    return false;
  }
}

async function ensureModelPermission(sourceId) {
  const source = modelSource(sourceId);
  if (!source) {
    throw new Error("请选择内置模型下载源");
  }
  if (!source.origins.length || (await modelCache.status()).cached) {
    return;
  }
  const permission = { origins: source.origins };
  if (!(await requestPermissionSafely(permission))) {
    throw new Error("请授权所选下载源的域名后重试，或选择 BiliSkip 本站");
  }
}

async function ensureOriginPermission(origin) {
  return requestPermissionSafely({ origins: [`${origin}/*`] });
}

async function ensureGatewayPermission(base) {
  return requestPermissionSafely({ origins: [gatewayHostPattern(base)] });
}

const app = mountSettingsApp(document.getElementById("app"), {
  mode: "page",
  version: BUILD_VERSION,
  brandIconSrc: "icons/icon.svg",
  loadSettings: () => call({ type: "GET_SETTINGS" }),
  saveSettings: (payload) => call({ type: "SAVE_SETTINGS", ...payload }),
  authorizeGateway: ensureGatewayPermission,
  authorizeAsrGateway: ensureGatewayPermission,
  authorizeShared: ensureOriginPermission,
  listGatewayModels: (draft) => call({ type: "LIST_GATEWAY_MODELS", draft }),
  listAsrModels: (draft) => call({ type: "LIST_ASR_MODELS", draft }),
  testGateway: (draft) => call({ type: "TEST_GATEWAY", draft }),
  testAsrApi: (draft) => call({ type: "TEST_ASR_API", draft }),
  modelCache,
  beforeModelDownload: ensureModelPermission,
  loadCache: () => call({ type: "GET_CACHE" }),
  deleteCacheRecord: (key) => call({ type: "DELETE_RECORD", key }),
  clearCache: () => call({ type: "CLEAR_CACHE" }),
});

window.addEventListener("pagehide", () => app.destroy(), { once: true });
