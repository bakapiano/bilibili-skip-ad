import type { RuntimeMessage, RuntimeResponse } from "../../types/domain.js";
import type { PlayerError } from "../../player/types.js";

globalThis.__biliskipV1?.destroy();
const lifetime = new AbortController();
let cleanup: (() => void) | undefined;

function boot(): void {
  cleanup?.();
  const createContent = globalThis.BiliSkipContent;
  const createPanel = globalThis.BiliSkipPlayerPanel;
  if (!createContent || !createPanel) {
    return;
  }
  const controller = createContent({
    hostId: "biliskip-extension-root",
    request: (payload: RuntimeMessage): Promise<RuntimeResponse> =>
      chrome.runtime.sendMessage(payload),
    subscribe(listener: (data: RuntimeMessage) => void): () => void {
      const receive = (data: RuntimeMessage, sender: chrome.runtime.MessageSender): void => {
        if (sender.id === chrome.runtime.id) {
          listener(data);
        }
      };
      chrome.runtime.onMessage.addListener(receive);
      return () => chrome.runtime.onMessage.removeListener(receive);
    },
  });

  const panel = createPanel({
    id: "biliskip-extension-panel",
    mount(root: ShadowRoot) {
      const mountPopup = globalThis.BiliSkipPopup;
      if (!mountPopup) {
        return { destroy() {} };
      }
      const unmount = mountPopup({
        root,
        async background(message) {
          if (message?.type === "SUBMIT_BSB" || message?.type === "CHECK_BSB_PERMISSION") {
            const result = (await chrome.runtime.sendMessage(message)) as RuntimeResponse;
            if (!result?.ok) {
              throw Object.assign(new Error(result?.error?.message || "扩展请求未完成。"), {
                code: result?.error?.code || "MESSAGE",
              });
            }
            return result.data;
          }
          // Public in-page snapshot only; credentials and settings writes stay in options.html.
          const state = controller.control({ action: "state" });
          return { video: state.video, settings: state.settings };
        },
        command(_tabId, data) {
          try {
            return { ok: true, data: controller.control(data) };
          } catch (error) {
            const err = error as PlayerError;
            return {
              ok: false,
              error: { code: err.code || "MESSAGE", message: err.message },
            };
          }
        },
        openOptions: () => {
          void chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" });
        },
      });
      return { destroy: unmount };
    },
  });

  const notice = globalThis.BiliSkipNotice?.({
    observe: controller.observe,
    control: (data) => controller.control(data),
    openOptions: () => {
      void chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" });
    },
    id: "biliskip-extension-notice",
  });

  const pet = globalThis.BiliSkipPet?.({
    observe: controller.observe,
    openPanel: () => panel.open(),
    id: "biliskip-extension-pet",
  });

  const onControl = (
    data: Record<string, unknown>,
    sender: chrome.runtime.MessageSender,
    respond: (response: RuntimeResponse) => void,
  ): void => {
    if (sender.id !== chrome.runtime.id || data.type !== "BILISKIP_CONTROL") {
      return;
    }
    if (sender.url !== chrome.runtime.getURL("popup.html")) {
      respond({ ok: false, error: { code: "SENDER", message: "操作来源应为扩展弹窗。" } });
      return;
    }
    try {
      respond({ ok: true, data: controller.control(data) });
    } catch (error) {
      const err = error as PlayerError;
      respond({ ok: false, error: { code: err.code || "MESSAGE", message: err.message } });
    }
  };
  chrome.runtime.onMessage.addListener(onControl);

  cleanup = () => {
    notice?.destroy();
    pet?.destroy();
    panel.destroy();
    chrome.runtime.onMessage.removeListener(onControl);
    controller.destroy();
  };
}

window.addEventListener("pagehide", () => cleanup?.(), { signal: lifetime.signal });
window.addEventListener(
  "pageshow",
  (event) => {
    if (event.persisted) {
      boot();
    }
  },
  { signal: lifetime.signal },
);

globalThis.__biliskipV1 = {
  destroy() {
    lifetime.abort();
    cleanup?.();
  },
};

boot();
