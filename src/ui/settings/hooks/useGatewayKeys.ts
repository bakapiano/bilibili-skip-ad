import { useCallback, useState } from "preact/hooks";
import { gatewayBase, validGatewayModel } from "../../../../extension/lib/gateway.js";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE, errorMessage } from "./gateway-helpers";
import type { SavePatchFn } from "./useSettingsState";

export interface GatewayKeysDeps {
  adapter: SettingsUiAdapter;
  readyRef: { current: boolean };
  currentRef: { current: SettingsModel };
  autoSaveRef: {
    current:
      | ((
          payload: Record<string, unknown>,
          onDone?: (res: SettingsModel) => void,
        ) => Promise<SettingsModel>)
      | null;
  };
  savePatch: SavePatchFn;
  hydrateSettings: (next: SettingsModel) => void;
  reloadAll: () => Promise<void>;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

export interface GatewayKeysState {
  apiKeyInput: string;
  setApiKeyInput: (v: string) => void;
  gatewayUrlRef: { current: HTMLInputElement | null };
  gatewayUrlInput: string;
  gatewayKeyInput: string;
  setGatewayKeyInput: (v: string) => void;
  gatewayChoice: string;
  gatewayModelInput: string;
  setDeepseekTestResult: (v: typeof IDLE_TEST_RESULT) => void;
  setGatewayTestResult: (v: typeof IDLE_TEST_RESULT) => void;
}

async function commitGatewayKeyDraft(
  deps: GatewayKeysDeps,
  state: GatewayKeysState,
  key: string,
): Promise<void> {
  const base = gatewayBase(state.gatewayUrlRef.current?.value ?? state.gatewayUrlInput);
  const sel =
    state.gatewayChoice === MANUAL_MODEL_VALUE
      ? state.gatewayModelInput.trim()
      : state.gatewayChoice;
  const modelOk = Boolean(sel && validGatewayModel(sel));
  await deps.savePatch(
    "gatewayKey",
    async () => ({
      settings: {
        modelProvider: "compatible",
        gatewayUrl: base,
        ...(modelOk ? { gatewayModel: sel, consent: true } : { gatewayModel: "" }),
      },
      gatewayKey: key,
      gatewayBase: base,
    }),
    () => {
      state.setGatewayKeyInput("");
      deps.setNoticeState({ text: "网关 Key 已保存", error: false });
    },
  );
}

export function useGatewayKeyHandlers(deps: GatewayKeysDeps, state: GatewayKeysState) {
  const [gatewayKeyBusy, setGatewayKeyBusy] = useState(false);

  const handleApiKeyChange = useCallback(
    (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const val = String(
        (event.currentTarget as HTMLInputElement | null)?.value ?? state.apiKeyInput,
      ).trim();
      if (!val) {
        return;
      }
      void deps.savePatch(
        "apiKey",
        async () => ({ settings: { modelProvider: "deepseek", consent: true }, apiKey: val }),
        () => {
          state.setApiKeyInput("");
          deps.setNoticeState({ text: "DeepSeek API Key 已保存", error: false });
        },
      );
    },
    [deps, state],
  );

  const handleClearDeepSeekKey = useCallback(
    async (event: Event) => {
      if (
        !event.isTrusted ||
        !globalThis.confirm("确认清除已保存的 DeepSeek Key？本地标记会保留。")
      ) {
        return;
      }
      try {
        if (deps.adapter.clearDeepSeekKey) {
          await deps.adapter.clearDeepSeekKey();
          await deps.reloadAll();
        } else if (deps.autoSaveRef.current) {
          const result = await deps.autoSaveRef.current({
            settings: { autoAnalyze: false },
            clearKey: true,
          });
          deps.hydrateSettings(result);
        }
        state.setApiKeyInput("");
        state.setDeepseekTestResult(IDLE_TEST_RESULT);
        deps.setNoticeState({ text: "DeepSeek Key 已清除，本地记录已保留", error: false });
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "清除失败"), error: true });
      }
    },
    [deps, state],
  );

  const handleConfigureKeyPrompt = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || !deps.adapter.configureDeepSeekKey) {
        return;
      }
      try {
        await deps.adapter.configureDeepSeekKey();
        await deps.reloadAll();
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "保存 Key 失败"), error: true });
      }
    },
    [deps],
  );

  const handleGatewayKeyCommit = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const key = String(
        (event.currentTarget as HTMLInputElement | null)?.value ?? state.gatewayKeyInput,
      ).trim();
      if (!key) {
        return;
      }
      setGatewayKeyBusy(true);
      try {
        await commitGatewayKeyDraft(deps, state, key);
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "网关地址格式无效"), error: true });
      } finally {
        setGatewayKeyBusy(false);
      }
    },
    [deps, state],
  );

  const handleClearGatewayKey = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || !deps.autoSaveRef.current) {
        return;
      }
      try {
        const base = gatewayBase(state.gatewayUrlInput || deps.currentRef.current.gatewayUrl || "");
        const res = await deps.autoSaveRef.current({
          settings: { autoAnalyze: false },
          clearGatewayKey: true,
          gatewayBase: base,
        });
        deps.hydrateSettings(res);
        state.setGatewayKeyInput("");
        state.setGatewayTestResult(IDLE_TEST_RESULT);
        deps.setNoticeState({ text: "已清除网关 Key", error: false });
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "清除网关 Key 失败"), error: true });
      }
    },
    [deps, state],
  );

  return {
    gatewayKeyBusy,
    handleApiKeyChange,
    handleClearDeepSeekKey,
    handleConfigureKeyPrompt,
    handleGatewayKeyCommit,
    handleClearGatewayKey,
  };
}
