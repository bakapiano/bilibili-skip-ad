import { useCallback, useState } from "preact/hooks";
import { gatewayBase, validGatewayModel } from "../../../../extension/lib/gateway.js";
import type { SettingsModel } from "../../types";
import { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE, errorMessage } from "./gateway-helpers";
import type { SavePatchFn } from "./useSettingsState";

export interface AsrKeysDeps {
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
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

export interface AsrKeysState {
  asrApiUrlRef: { current: HTMLInputElement | null };
  asrApiUrlInput: string;
  asrApiProtocolDraft: "openai_audio" | "chat_audio";
  asrApiKeyInput: string;
  setAsrApiKeyInput: (v: string) => void;
  asrApiChoice: string;
  asrApiModelInput: string;
  setAsrTestResult: (v: typeof IDLE_TEST_RESULT) => void;
}

export function useAsrKeyHandlers(deps: AsrKeysDeps, state: AsrKeysState) {
  const [asrKeyBusy, setAsrKeyBusy] = useState(false);

  const handleAsrApiKeyCommit = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const key = String(
        (event.currentTarget as HTMLInputElement | null)?.value ?? state.asrApiKeyInput,
      ).trim();
      if (!key) {
        return;
      }
      setAsrKeyBusy(true);
      try {
        const base = gatewayBase(state.asrApiUrlRef.current?.value ?? state.asrApiUrlInput);
        const sel =
          state.asrApiChoice === MANUAL_MODEL_VALUE
            ? state.asrApiModelInput.trim()
            : state.asrApiChoice;
        const modelOk = Boolean(sel && validGatewayModel(sel));
        await deps.savePatch(
          "asrApiKey",
          async () => ({
            settings: {
              asrProvider: "api",
              asrApiUrl: base,
              asrApiProtocol: state.asrApiProtocolDraft,
              asrApiNoKey: false,
              ...(modelOk ? { asrApiModel: sel } : {}),
            },
            asrApiKey: key,
            asrApiBase: base,
          }),
          () => {
            state.setAsrApiKeyInput("");
            deps.setNoticeState({ text: "转写接口 Key 已保存", error: false });
          },
        );
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "转写接口地址格式无效"), error: true });
      } finally {
        setAsrKeyBusy(false);
      }
    },
    [deps, state],
  );

  const handleClearAsrApiKey = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || !deps.autoSaveRef.current) {
        return;
      }
      try {
        const base = gatewayBase(state.asrApiUrlInput || deps.currentRef.current.asrApiUrl || "");
        const res = await deps.autoSaveRef.current({
          settings: {},
          clearAsrApiKey: true,
          asrApiBase: base,
        });
        deps.hydrateSettings(res);
        state.setAsrApiKeyInput("");
        state.setAsrTestResult(IDLE_TEST_RESULT);
        deps.setNoticeState({ text: "已清除转写接口 Key", error: false });
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "清除转写接口 Key 失败"), error: true });
      }
    },
    [deps, state],
  );

  return { asrKeyBusy, handleAsrApiKeyCommit, handleClearAsrApiKey };
}
