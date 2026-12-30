import settingsCss from "../../ui/settings/settings.css";
import petSettingsCss from "../../../extension/pet-settings.css";
import { BUILD_VERSION } from "../../core/constants.js";
import { publicSettings } from "../../core/messaging.js";
import { mountSettingsApp, type SettingsUiAdapter } from "../../ui/settings/index.js";
import type { PanelState, SettingsSavePayload } from "../../types/domain.js";
import type { BiliSkipPlayerPanelHandle } from "../../types/globals.js";
import type { UserscriptRuntime } from "./runtime.js";

export interface CreatePanelOptions {
  runtime: UserscriptRuntime;
  control: (data: Record<string, unknown>) => PanelState;
  configureKey: () => Promise<void>;
  enabled: () => boolean;
}

function buildSettingsAdapter(
  root: ShadowRoot,
  options: Pick<CreatePanelOptions, "runtime" | "control" | "configureKey">,
  onBack: () => void,
): SettingsUiAdapter {
  const { runtime, control, configureKey } = options;
  return {
    mode: "drawer",
    version: `${BUILD_VERSION}.1`,
    brandIconHtml: globalThis.BiliSkipPlayerAssets?.brandIcon || "",
    onBack,
    onThemeResolved(resolved) {
      const host = root.host as HTMLElement | undefined;
      if (host) {
        host.dataset.theme = resolved;
      }
    },
    loadSettings: async () => publicSettings(await runtime.settings()),
    saveSettings: async (payload: SettingsSavePayload) =>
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
    authorizeBsb: async () => true,
    checkBsbPermission: async () => true,
    listBsbServers: () => runtime.handle({ type: "LIST_BSB_SERVERS" }),
    listGatewayModels: (draft) => runtime.listGatewayModels(draft),
    listAsrModels: (draft) => runtime.listAsrModels(draft),
    testGateway: (draft) => runtime.testGateway(draft),
    testAsrApi: (draft) => runtime.testAsrApi(draft),
    configureDeepSeekKey: configureKey,
    clearDeepSeekKey: () => runtime.saveKey(""),
    modelCache: runtime.asr?.models
      ? {
          status: () => runtime.asr!.models.status(),
          download: async (onProgress, signal, sourceId) => {
            await runtime.asr!.models.download(onProgress, signal, sourceId);
          },
        }
      : undefined,
    beforeModelDownload: async () => {
      await runtime.asr?.ensureAvailable();
    },
    asrAvailability: runtime.asr?.availability,
    loadCache: async () => {
      const stats = await runtime.db.stats();
      return { records: [], stats: { count: stats.records, ...stats } };
    },
    clearCache: async () => {
      if (control({ action: "state" }).busy) {
        throw new Error("当前任务正在进行，请完成后再清空缓存");
      }
      await runtime.exclusive("analysis", () =>
        runtime.exclusive("upload", () => runtime.db.clearRecords()),
      );
    },
  };
}

export function createPanel({
  runtime,
  control,
  configureKey,
  enabled,
}: CreatePanelOptions): BiliSkipPlayerPanelHandle {
  const createPlayerPanel = globalThis.BiliSkipPlayerPanel;
  if (!createPlayerPanel) {
    throw new Error("BiliSkipPlayerPanel is not loaded.");
  }
  return createPlayerPanel({
    id: "biliskip-userscript-panel",
    enabled,
    extraHtml: '<div id="settings-mount" hidden></div>',
    extraCss: `${settingsCss}\n${petSettingsCss}`,
    mount(root: ShadowRoot) {
      const mountNode = root.getElementById("settings-mount") as HTMLElement;
      const scrollContainer = root.querySelector(".drawer-scroll") as HTMLElement;
      let closed = false;

      const setSettingsVisible = (visible: boolean): void => {
        const host = root.host as HTMLElement | undefined;
        if (host) {
          host.dataset.view = visible ? "settings" : "video";
        }
        mountNode.hidden = !visible;
        const panel = root.getElementById("settings-panel") as HTMLElement | null;
        if (panel) {
          panel.hidden = !visible;
        }
      };

      const showVideo = (): void => {
        setSettingsVisible(false);
        const main = root.querySelector("main") as HTMLElement | null;
        if (main) {
          main.hidden = false;
        }
        scrollContainer.scrollTop = 0;
      };

      const settingsApp = mountSettingsApp(
        mountNode,
        buildSettingsAdapter(root, { runtime, control, configureKey }, showVideo),
      );
      setSettingsVisible(false);

      const showSettings = (): void => {
        setSettingsVisible(true);
        const main = root.querySelector("main") as HTMLElement | null;
        if (main) {
          main.hidden = true;
        }
        scrollContainer.scrollTop = 0;
        if (!closed) {
          void settingsApp.reload();
        }
      };

      const mountPopup = globalThis.BiliSkipPopup;
      if (!mountPopup) {
        throw new Error("BiliSkipPopup is not loaded.");
      }
      const unmountPopup = mountPopup({
        root,
        background: (message) => runtime.handle(message),
        command(_tabId, data) {
          try {
            return { ok: true, data: control(data) };
          } catch (error) {
            const err = error as { code?: string; message?: string };
            return {
              ok: false,
              error: { code: err.code || "MESSAGE", message: err.message || String(error) },
            };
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
