import { useCallback, useMemo, useRef, useState } from "preact/hooks";
import { ASR_API_PRESETS } from "../../../../extension/lib/asr-api.js";
import type { AsrApiPresetDef } from "../../../../extension/lib/asr-api.js";
import { isHttpGateway, validGatewayModel } from "../../../../extension/lib/gateway.js";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import { buildAsrApiStatusText, resolveActiveAsrPresetId } from "./asr-helpers";
import { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE, tryNormalizeUrl } from "./gateway-helpers";
import { useAsrKeyHandlers } from "./useAsrKeys";
import { useAsrLocalModel } from "./useAsrLocalModel";
import { useAsrProbes } from "./useAsrProbes";
import type { SavePatchFn } from "./useSettingsState";

export interface UseAsrConfigDeps {
  adapter: SettingsUiAdapter;
  settings: SettingsModel;
  ready: boolean;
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

interface AsrDraftState {
  asrApiUrlRef: { current: HTMLInputElement | null };
  asrProviderDraft: "local" | "api";
  setAsrProviderDraft: (v: "local" | "api") => void;
  asrApiUrlInput: string;
  setAsrApiUrlInput: (v: string) => void;
  asrApiProtocolDraft: "openai_audio" | "chat_audio";
  setAsrApiProtocolDraft: (v: "openai_audio" | "chat_audio") => void;
  asrApiNoKeyDraft: boolean;
  setAsrApiNoKeyDraft: (v: boolean) => void;
  asrCustomActive: boolean;
  setAsrCustomActive: (v: boolean) => void;
  asrSelectedPresetId: string;
  setAsrSelectedPresetId: (v: string) => void;
  asrApiKeyInput: string;
  setAsrApiKeyInput: (v: string | ((p: string) => string)) => void;
  asrApiModels: string[];
  setAsrApiModels: (v: string[] | ((p: string[]) => string[])) => void;
  asrApiChoice: string;
  setAsrApiChoice: (v: string | ((p: string) => string)) => void;
  asrApiModelInput: string;
  setAsrApiModelInput: (v: string | ((p: string) => string)) => void;
}

function useAsrDraftState(): AsrDraftState {
  const asrApiUrlRef = useRef<HTMLInputElement | null>(null);
  const [asrProviderDraft, setAsrProviderDraft] = useState<"local" | "api">("local");
  const [asrApiUrlInput, setAsrApiUrlInput] = useState("");
  const [asrApiProtocolDraft, setAsrApiProtocolDraft] = useState<"openai_audio" | "chat_audio">(
    "openai_audio",
  );
  const [asrApiNoKeyDraft, setAsrApiNoKeyDraft] = useState(false);
  const [asrCustomActive, setAsrCustomActive] = useState(false);
  const [asrSelectedPresetId, setAsrSelectedPresetId] = useState("");
  const [asrApiKeyInput, setAsrApiKeyInput] = useState("");
  const [asrApiModels, setAsrApiModels] = useState<string[]>([]);
  const [asrApiChoice, setAsrApiChoice] = useState("");
  const [asrApiModelInput, setAsrApiModelInput] = useState("");
  return {
    asrApiUrlRef,
    asrProviderDraft,
    setAsrProviderDraft,
    asrApiUrlInput,
    setAsrApiUrlInput,
    asrApiProtocolDraft,
    setAsrApiProtocolDraft,
    asrApiNoKeyDraft,
    setAsrApiNoKeyDraft,
    asrCustomActive,
    setAsrCustomActive,
    asrSelectedPresetId,
    setAsrSelectedPresetId,
    asrApiKeyInput,
    setAsrApiKeyInput,
    asrApiModels,
    setAsrApiModels,
    asrApiChoice,
    setAsrApiChoice,
    asrApiModelInput,
    setAsrApiModelInput,
  };
}

function useAsrPresetActions(
  s: AsrDraftState,
  deps: UseAsrConfigDeps,
  resetTestResult: () => void,
) {
  const handleAsrProviderSelect = useCallback(
    (nextProvider: "local" | "api") => (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      s.setAsrProviderDraft(nextProvider);
      deps.setNoticeState({ text: "", error: false });
      void deps.savePatch("asrProvider", async () => ({ settings: { asrProvider: nextProvider } }));
    },
    [deps, s],
  );

  const handleAsrPresetSelect = useCallback(
    (preset: AsrApiPresetDef | null) => (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const rawUrl = String(s.asrApiUrlRef.current?.value ?? s.asrApiUrlInput).trim();
      const norm = tryNormalizeUrl(rawUrl) || rawUrl;
      if (!preset) {
        s.setAsrCustomActive(true);
        s.setAsrSelectedPresetId("");
        s.setAsrProviderDraft("api");
        deps.setNoticeState({ text: "", error: false });
        if (ASR_API_PRESETS.some((item) => item.url === norm)) {
          s.setAsrApiUrlInput("");
          s.setAsrApiModels([]);
          s.setAsrApiChoice("");
          s.setAsrApiModelInput("");
          void deps.savePatch("asrApi", async () => ({
            settings: { asrProvider: "api", asrApiUrl: "", asrApiModel: "" },
          }));
        }
        s.asrApiUrlRef.current?.focus();
        return;
      }
      const defaultModel = preset.defaultModel || "";
      const changed = norm !== preset.url;
      s.setAsrCustomActive(false);
      s.setAsrSelectedPresetId(preset.id);
      s.setAsrProviderDraft("api");
      s.setAsrApiUrlInput(preset.url);
      s.setAsrApiProtocolDraft(preset.protocol);
      s.setAsrApiNoKeyDraft(Boolean(preset.noKey));
      s.setAsrApiModelInput(defaultModel);
      s.setAsrApiModels((prev) =>
        !changed && defaultModel && prev.includes(defaultModel)
          ? prev
          : defaultModel
            ? [defaultModel]
            : [],
      );
      s.setAsrApiChoice(defaultModel);
      resetTestResult();
      deps.setNoticeState({ text: "", error: false });
      void deps.savePatch("asrApi", async () => ({
        settings: {
          asrProvider: "api",
          asrApiUrl: preset.url,
          asrApiProtocol: preset.protocol,
          asrApiModel: defaultModel,
          asrApiNoKey: Boolean(preset.noKey),
        },
      }));
    },
    [deps, resetTestResult, s],
  );

  return { handleAsrProviderSelect, handleAsrPresetSelect };
}

function useAsrFieldActions(s: AsrDraftState, deps: UseAsrConfigDeps) {
  const handleAsrProtocolSelect = useCallback(
    (nextProtocol: "openai_audio" | "chat_audio") => (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      s.setAsrApiProtocolDraft(nextProtocol);
      const base = tryNormalizeUrl(String(s.asrApiUrlRef.current?.value ?? s.asrApiUrlInput));
      void deps.savePatch("asrApi", async () => ({
        settings: {
          asrProvider: "api",
          asrApiProtocol: nextProtocol,
          ...(base ? { asrApiUrl: base } : {}),
        },
      }));
    },
    [deps, s],
  );

  const handleAsrApiNoKeyToggle = useCallback(
    (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const checked = (event.currentTarget as HTMLInputElement).checked;
      s.setAsrApiNoKeyDraft(checked);
      const base = tryNormalizeUrl(String(s.asrApiUrlRef.current?.value ?? s.asrApiUrlInput));
      const sel =
        s.asrApiChoice === MANUAL_MODEL_VALUE ? s.asrApiModelInput.trim() : s.asrApiChoice;
      const modelOk = Boolean(sel && validGatewayModel(sel));
      void deps.savePatch("asrApi", async () => ({
        settings: {
          asrProvider: "api",
          asrApiNoKey: checked,
          ...(base ? { asrApiUrl: base } : {}),
          ...(base && modelOk ? { asrApiModel: sel } : {}),
        },
      }));
    },
    [deps, s],
  );

  const handleAsrUrlChange = useCallback(
    (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const raw = (event.currentTarget as HTMLInputElement).value;
      s.setAsrApiUrlInput(raw);
      if (!raw.trim()) {
        s.setAsrCustomActive(true);
        s.setAsrSelectedPresetId("");
        s.setAsrApiModels([]);
        s.setAsrApiChoice("");
        s.setAsrApiModelInput("");
        deps.setNoticeState({ text: "", error: false });
        void deps.savePatch("asrApi", async () => ({
          settings: { asrProvider: "api", asrApiUrl: "", asrApiModel: "" },
        }));
        return;
      }
      const base = tryNormalizeUrl(raw);
      if (base) {
        deps.setNoticeState({ text: "", error: false });
        void deps.savePatch("asrApi", async () => ({
          settings: {
            asrProvider: "api",
            asrApiUrl: base,
            asrApiModel: s.asrApiModelInput.trim(),
            asrApiProtocol: s.asrApiProtocolDraft,
            asrApiNoKey: s.asrApiNoKeyDraft,
          },
        }));
      }
    },
    [deps, s],
  );

  return { handleAsrProtocolSelect, handleAsrApiNoKeyToggle, handleAsrUrlChange };
}

export function useAsrConfig(deps: UseAsrConfigDeps) {
  const s = useAsrDraftState();
  const localModel = useAsrLocalModel(deps.adapter, deps.settings);
  const probes = useAsrProbes({
    adapter: deps.adapter,
    savePatch: deps.savePatch,
    setNoticeState: deps.setNoticeState,
    ...s,
  });
  const keys = useAsrKeyHandlers(deps, {
    ...s,
    setAsrTestResult: probes.setAsrTestResult,
  });
  const presetActions = useAsrPresetActions(s, deps, () =>
    probes.setAsrTestResult(IDLE_TEST_RESULT),
  );
  const fieldActions = useAsrFieldActions(s, deps);

  const hydrateAsr = useCallback(
    (next: SettingsModel) => {
      s.setAsrProviderDraft(next.asrProvider === "api" ? "api" : "local");
      s.setAsrCustomActive(false);
      s.setAsrApiUrlInput(next.asrApiUrl || "");
      s.setAsrApiProtocolDraft(
        next.asrApiProtocol === "chat_audio" ? "chat_audio" : "openai_audio",
      );
      s.setAsrApiNoKeyDraft(Boolean(next.asrApiNoKey));
      const active = next.asrApiModel || "";
      s.setAsrApiModelInput(active);
      s.setAsrApiModels((prev) => {
        if (active && prev.includes(active)) {
          s.setAsrApiChoice(active);
          return prev;
        }
        if (active) {
          s.setAsrApiChoice(active);
          return [active];
        }
        s.setAsrApiChoice("");
        return prev;
      });
    },
    [s],
  );

  const activeAsrPresetId = useMemo(
    () =>
      resolveActiveAsrPresetId({
        customActive: s.asrCustomActive,
        urlInput: s.asrApiUrlInput,
        protocol: s.asrApiProtocolDraft,
        modelInput: s.asrApiModelInput,
        selectedPresetId: s.asrSelectedPresetId,
      }),
    [
      s.asrCustomActive,
      s.asrApiUrlInput,
      s.asrApiProtocolDraft,
      s.asrApiModelInput,
      s.asrSelectedPresetId,
    ],
  );
  const asrApiStatusText = useMemo(
    () =>
      buildAsrApiStatusText({
        ready: deps.ready,
        settings: deps.settings,
        urlInput: s.asrApiUrlInput,
        modelInput: s.asrApiModelInput,
        noKeyDraft: s.asrApiNoKeyDraft,
      }),
    [deps.ready, deps.settings, s.asrApiUrlInput, s.asrApiModelInput, s.asrApiNoKeyDraft],
  );
  const asrUrlMatchesSaved = useMemo(
    () =>
      Boolean(deps.settings.hasAsrApiKey && deps.settings.asrApiUrl) &&
      tryNormalizeUrl(s.asrApiUrlInput) === deps.settings.asrApiUrl,
    [deps.settings.hasAsrApiKey, deps.settings.asrApiUrl, s.asrApiUrlInput],
  );

  return {
    ...s,
    asrApiSelected: s.asrProviderDraft === "api",
    asrApiIsHttp: useMemo(() => isHttpGateway(s.asrApiUrlInput), [s.asrApiUrlInput]),
    asrUrlMatchesSaved,
    activeAsrPresetId,
    asrApiStatusText,
    hydrateAsr,
    ...presetActions,
    ...fieldActions,
    ...localModel,
    ...keys,
    ...probes,
    isBusy: () => keys.asrKeyBusy || probes.isProbing(),
  };
}

export type AsrConfigHook = ReturnType<typeof useAsrConfig>;
