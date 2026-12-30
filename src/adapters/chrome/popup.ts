import { gatewayHostPattern } from "../../../extension/lib/gateway.js";

interface RuntimeResponse<T> {
  ok?: boolean;
  data?: T;
  error?: { message?: string };
}

interface PopupBridgeOptions {
  root: Document;
  background: (message: Record<string, unknown>) => Promise<unknown>;
  command: (tabId: number, message: Record<string, unknown>) => Promise<unknown>;
  openOptions: () => Promise<void>;
  authorizeGateway: (gatewayUrl: string | string[]) => Promise<boolean>;
  authorizeBsb: (origin: string) => Promise<boolean>;
}

const popupFactory = (
  globalThis as unknown as {
    BiliSkipPopup: (options: PopupBridgeOptions) => () => void;
  }
).BiliSkipPopup;

const unmount = popupFactory({
  root: document,
  async background(message: Record<string, unknown>): Promise<unknown> {
    const result = (await chrome.runtime.sendMessage(message)) as
      RuntimeResponse<unknown> | undefined;
    if (!result?.ok) {
      throw new Error(result?.error?.message || "扩展请求未完成。");
    }
    return result.data;
  },
  command: (tabId: number, message: Record<string, unknown>) =>
    chrome.tabs.sendMessage(tabId, message),
  openOptions: () => chrome.runtime.openOptionsPage(),
  authorizeGateway: async (gatewayUrl: string | string[]): Promise<boolean> => {
    const urls = Array.isArray(gatewayUrl) ? gatewayUrl : [gatewayUrl];
    const origins = [...new Set(urls.filter(Boolean).map((url) => gatewayHostPattern(url)))];
    if (!origins.length) {
      return false;
    }
    return Boolean(await chrome.permissions.request({ origins }));
  },
  authorizeBsb: async (origin: string): Promise<boolean> => {
    if (!origin) {
      return false;
    }
    return Boolean(await chrome.permissions.request({ origins: [`${origin}/*`] }));
  },
});

window.addEventListener("pagehide", unmount, { once: true });
