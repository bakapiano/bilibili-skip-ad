import { BUILD_VERSION } from "./lib/constants.js";
import { gatewayHostPattern } from "./lib/gateway.js";
import { AsrModelCache } from "./lib/asr-model.js";
import { modelSource } from "./lib/asr-config.js";
import { mountSettingsApp } from "./settings-ui.js";

const modelCache = new AsrModelCache();

async function call(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) {
    throw new Error(result?.error?.message || "扩展请求未完成。");
  }
  return result.data;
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
  if (
    !(await chrome.permissions.contains(permission)) &&
    !(await chrome.permissions.request(permission))
  ) {
    throw new Error("请授权所选下载源的域名后重试，或选择 BiliSkip 本站");
  }
}

async function ensureOriginPermission(origin) {
  const permission = { origins: [`${origin}/*`] };
  if (await chrome.permissions.contains(permission)) {
    return true;
  }
  return Boolean(await chrome.permissions.request(permission));
}

const app = mountSettingsApp(document.getElementById("app"), {
  mode: "page",
  version: BUILD_VERSION,
  brandIconSrc: "icons/icon.svg",
  loadSettings: () => call({ type: "GET_SETTINGS" }),
  saveSettings: (payload) => call({ type: "SAVE_SETTINGS", ...payload }),
  authorizeGateway: async (base) => {
    const permission = { origins: [gatewayHostPattern(base)] };
    if (await chrome.permissions.contains(permission)) {
      return true;
    }
    return Boolean(await chrome.permissions.request(permission));
  },
  authorizeShared: ensureOriginPermission,
  listGatewayModels: (draft) => call({ type: "LIST_GATEWAY_MODELS", draft }),
  modelCache,
  beforeModelDownload: ensureModelPermission,
  loadCache: () => call({ type: "GET_CACHE" }),
  deleteCacheRecord: (key) => call({ type: "DELETE_RECORD", key }),
  clearCache: () => call({ type: "CLEAR_CACHE" }),
});

window.addEventListener("pagehide", () => app.destroy(), { once: true });
