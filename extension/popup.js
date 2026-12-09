import { gatewayHostPattern } from "./lib/gateway.js";

const unmount = globalThis.BiliSkipPopup({
  root: document,
  async background(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) {
      throw new Error(result?.error?.message || "扩展请求未完成。");
    }
    return result.data;
  },
  command: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  openOptions: () => chrome.runtime.openOptionsPage(),
  authorizeGateway: async (gatewayUrl) => {
    const urls = Array.isArray(gatewayUrl) ? gatewayUrl : [gatewayUrl];
    const origins = [...new Set(urls.filter(Boolean).map((url) => gatewayHostPattern(url)))];
    if (!origins.length) {
      return false;
    }
    return Boolean(await chrome.permissions.request({ origins }));
  },
});
window.addEventListener("pagehide", unmount, { once: true });
