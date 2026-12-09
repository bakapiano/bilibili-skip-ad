import settingsCss from "../ui/settings.css";
import petSettingsCss from "../extension/pet-settings.css";
import { BUILD_VERSION } from "../extension/lib/constants.js";
import { publicSettings } from "../extension/lib/messaging.js";
import { mountSettingsApp } from "../ui/settings-app.jsx";

export function createPanel({ runtime, control, configureKey, enabled }) {
  return globalThis.BiliSkipPlayerPanel({
    id: "biliskip-userscript-panel",
    enabled,
    extraHtml: '<div id="settings-mount" hidden></div>',
    extraCss: `${settingsCss}\n${petSettingsCss}`,
    mount(root) {
      const mountNode = root.getElementById("settings-mount");
      const scrollContainer = root.querySelector(".drawer-scroll");
      let closed = false;

      const setSettingsVisible = (visible) => {
        mountNode.hidden = !visible;
        const panel = root.getElementById("settings-panel");
        if (panel) {
          panel.hidden = !visible;
        }
      };

      const showVideo = () => {
        setSettingsVisible(false);
        root.querySelector("main").hidden = false;
        scrollContainer.scrollTop = 0;
      };

      const settingsApp = mountSettingsApp(mountNode, {
        mode: "drawer",
        version: `${BUILD_VERSION}.1`,
        brandIconHtml: globalThis.BiliSkipPlayerAssets?.brandIcon || "",
        onBack: showVideo,
        onThemeResolved(resolved) {
          if (root.host) {
            root.host.dataset.theme = resolved;
          }
        },
        loadSettings: async () => publicSettings(await runtime.settings()),
        saveSettings: async (payload) =>
          runtime.saveSettings(
            payload.settings || {},
            payload.gatewayKey,
            payload.clearGatewayKey ? payload.gatewayBase : undefined,
            {
              asrApiKey: payload.asrApiKey,
              clearAsrApiBase: payload.clearAsrApiKey ? payload.asrApiBase : undefined,
            },
          ),
        authorizeGateway: async () => true,
        authorizeAsrGateway: async () => true,
        authorizeShared: async () => true,
        listGatewayModels: (draft) => runtime.listGatewayModels(draft),
        listAsrModels: (draft) => runtime.listAsrModels(draft),
        testGateway: (draft) => runtime.testGateway(draft),
        testAsrApi: (draft) => runtime.testAsrApi(draft),
        configureDeepSeekKey: configureKey,
        clearDeepSeekKey: () => runtime.saveKey(""),
        modelCache: runtime.asr.models,
        beforeModelDownload: () => runtime.asr.ensureAvailable(),
        asrAvailability: runtime.asr.availability,
        loadCache: async () => ({ records: [], stats: await runtime.db.stats() }),
        clearCache: async () => {
          if (control({ action: "state" }).busy) {
            throw new Error("当前任务正在进行，请完成后再清空缓存");
          }
          await runtime.exclusive("analysis", () =>
            runtime.exclusive("upload", () => runtime.db.clearRecords()),
          );
        },
      });

      setSettingsVisible(false);

      const showSettings = () => {
        setSettingsVisible(true);
        root.querySelector("main").hidden = true;
        scrollContainer.scrollTop = 0;
        if (!closed) {
          void settingsApp.reload();
        }
      };

      const unmountPopup = globalThis.BiliSkipPopup({
        root,
        background: (message) => runtime.handle(message),
        command(_tabId, data) {
          try {
            return { ok: true, data: control(data) };
          } catch (error) {
            return { ok: false, error: { code: error.code || "MESSAGE", message: error.message } };
          }
        },
        openOptions: showSettings,
      });

      const unsubscribe = runtime.subscribe((message) => {
        if (!closed && message.type === "BILISKIP_SETTINGS") {
          void settingsApp.reload();
        }
      });

      return {
        showSettings,
        ready: settingsApp.reload(),
        destroy() {
          closed = true;
          unsubscribe();
          settingsApp.destroy();
          unmountPopup();
        },
      };
    },
  });
}
