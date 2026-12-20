import { useCallback, useMemo, useRef, useState } from "preact/hooks";
import {
  GATEWAY_PRESETS,
  isHttpGateway,
  validGatewayModel,
} from "../../../../extension/lib/gateway.js";
import type { GatewayPresetDef } from "../../../../extension/lib/gateway.js";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import {
  IDLE_TEST_RESULT,
  MANUAL_MODEL_VALUE,
  buildKeyStatusText,
  resolveActivePresetId,
  tryNormalizeUrl,
} from "./gateway-helpers";
import { useGatewayKeyHandlers } from "./useGatewayKeys";
import { useGatewayProbes } from "./useGatewayProbes";
import type { SavePatchFn } from "./useSettingsState";

export { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE };

export interface UseGatewayConfigDeps {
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
  reloadAll: () => Promise<void>;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

interface GatewayDraftState {
  gatewayUrlRef: { current: HTMLInputElement | null };
  apiKeyInput: string;
  setApiKeyInput: (v: string) => void;
  providerDraft: "deepseek" | "compatible";
  setProviderDraft: (v: "deepseek" | "compatible") => void;
  gatewayUrlInput: string;
  setGatewayUrlInput: (v: string) => void;
  gatewayProtocolDraft: "openai" | "anthropic";
  setGatewayProtocolDraft: (v: "openai" | "anthropic") => void;
  gatewayNoKeyDraft: boolean;
  setGatewayNoKeyDraft: (v: boolean) => void;
  gatewayCustomActive: boolean;
  setGatewayCustomActive: (v: boolean) => void;
  gatewayEndpointOpen: boolean;
  setGatewayEndpointOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  gatewayKeyInput: string;
  setGatewayKeyInput: (v: string | ((p: string) => string)) => void;
  gatewayModels: string[];
  setGatewayModels: (v: string[] | ((p: string[]) => string[])) => void;
  gatewayEndpoints: Record<string, string>;
  setGatewayEndpoints: (
    v: Record<string, string> | ((p: Record<string, string>) => Record<string, string>),
  ) => void;
  gatewayChoice: string;
  setGatewayChoice: (v: string | ((p: string) => string)) => void;
  gatewayModelInput: string;
  setGatewayModelInput: (v: string | ((p: string) => string)) => void;
}

function useGatewayDraftState(): GatewayDraftState {
  const gatewayUrlRef = useRef<HTMLInputElement | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [providerDraft, setProviderDraft] = useState<"deepseek" | "compatible">("deepseek");
  const [gatewayUrlInput, setGatewayUrlInput] = useState("");
  const [gatewayProtocolDraft, setGatewayProtocolDraft] = useState<"openai" | "anthropic">(
    "openai",
  );
  const [gatewayNoKeyDraft, setGatewayNoKeyDraft] = useState(false);
  const [gatewayCustomActive, setGatewayCustomActive] = useState(false);
  const [gatewayEndpointOpen, setGatewayEndpointOpen] = useState(false);
  const [gatewayKeyInput, setGatewayKeyInput] = useState("");
  const [gatewayModels, setGatewayModels] = useState<string[]>([]);
  const [gatewayEndpoints, setGatewayEndpoints] = useState<Record<string, string>>({});
  const [gatewayChoice, setGatewayChoice] = useState("");
  const [gatewayModelInput, setGatewayModelInput] = useState("");
  return {
    gatewayUrlRef,
    apiKeyInput,
    setApiKeyInput,
    providerDraft,
    setProviderDraft,
    gatewayUrlInput,
    setGatewayUrlInput,
    gatewayProtocolDraft,
    setGatewayProtocolDraft,
    gatewayNoKeyDraft,
    setGatewayNoKeyDraft,
    gatewayCustomActive,
    setGatewayCustomActive,
    gatewayEndpointOpen,
    setGatewayEndpointOpen,
    gatewayKeyInput,
    setGatewayKeyInput,
    gatewayModels,
    setGatewayModels,
    gatewayEndpoints,
    setGatewayEndpoints,
    gatewayChoice,
    setGatewayChoice,
    gatewayModelInput,
    setGatewayModelInput,
  };
}

function useGatewayPresetActions(
  s: GatewayDraftState,
  deps: UseGatewayConfigDeps,
  clearModelsDraft: () => void,
  resetTestResult: () => void,
) {
  const handleProviderSelect = useCallback(
    (nextProvider: "deepseek" | "compatible") => {
      if (!deps.readyRef.current) {
        return;
      }
      s.setProviderDraft(nextProvider);
      if (nextProvider === "deepseek") {
        void deps.savePatch("gateway", async () => ({ settings: { modelProvider: "deepseek" } }));
        return;
      }
      const base = tryNormalizeUrl(String(s.gatewayUrlRef.current?.value ?? s.gatewayUrlInput));
      if (base) {
        void deps.savePatch("gateway", async () => ({
          settings: {
            modelProvider: "compatible",
            gatewayUrl: base,
            gatewayModel: s.gatewayModelInput.trim(),
            gatewayProtocol: s.gatewayProtocolDraft,
            gatewayNoKey: s.gatewayNoKeyDraft,
          },
        }));
      }
    },
    [deps, s],
  );

  const handlePresetSelect = useCallback(
    (preset: GatewayPresetDef | null) => (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const rawUrl = String(s.gatewayUrlRef.current?.value ?? s.gatewayUrlInput).trim();
      const norm = tryNormalizeUrl(rawUrl) || rawUrl;
      if (!preset) {
        const wasDeepSeek = s.providerDraft !== "compatible";
        s.setGatewayCustomActive(true);
        s.setGatewayEndpointOpen(false);
        s.setProviderDraft("compatible");
        deps.setNoticeState({ text: "", error: false });
        if (GATEWAY_PRESETS.some((item) => item.url === norm)) {
          s.setGatewayUrlInput("");
          clearModelsDraft();
          void deps.savePatch("gateway", async () => ({
            settings: {
              modelProvider: "compatible",
              gatewayUrl: "",
              gatewayModel: "",
              gatewayEndpoint: "",
            },
          }));
        } else if (wasDeepSeek && tryNormalizeUrl(rawUrl)) {
          const base = tryNormalizeUrl(rawUrl);
          void deps.savePatch("gateway", async () => ({
            settings: {
              modelProvider: "compatible",
              gatewayUrl: base,
              gatewayModel: s.gatewayModelInput.trim(),
              gatewayProtocol: s.gatewayProtocolDraft,
              gatewayNoKey: s.gatewayNoKeyDraft,
            },
          }));
        }
        if (wasDeepSeek) {
          setTimeout(() => s.gatewayUrlRef.current?.focus?.(), 0);
        } else {
          s.gatewayUrlRef.current?.focus?.();
        }
        return;
      }
      const changed = norm !== preset.url || s.gatewayProtocolDraft !== preset.protocol;
      s.setGatewayCustomActive(false);
      s.setGatewayEndpointOpen(false);
      s.setProviderDraft("compatible");
      s.setGatewayUrlInput(preset.url);
      s.setGatewayProtocolDraft(preset.protocol);
      s.setGatewayNoKeyDraft(Boolean(preset.noKey));
      if (changed) {
        clearModelsDraft();
      }
      resetTestResult();
      deps.setNoticeState({ text: "", error: false });
      void deps.savePatch("gateway", async () => ({
        settings: {
          modelProvider: "compatible",
          gatewayUrl: preset.url,
          gatewayProtocol: preset.protocol,
          gatewayNoKey: Boolean(preset.noKey),
          gatewayEndpoint: "",
          ...(changed ? { gatewayModel: "" } : {}),
        },
      }));
    },
    [clearModelsDraft, deps, resetTestResult, s],
  );

  return { handleProviderSelect, handlePresetSelect };
}

function useGatewayFieldActions(
  s: GatewayDraftState,
  deps: UseGatewayConfigDeps,
  clearModelsDraft: () => void,
) {
  const handleProtocolSelect = useCallback(
    (nextProtocol: "openai" | "anthropic") => (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      s.setGatewayProtocolDraft(nextProtocol);
      s.setGatewayEndpoints({});
      const base = tryNormalizeUrl(String(s.gatewayUrlRef.current?.value ?? s.gatewayUrlInput));
      void deps.savePatch("gateway", async () => ({
        settings: {
          modelProvider: "compatible",
          gatewayProtocol: nextProtocol,
          gatewayEndpoint: "",
          ...(base ? { gatewayUrl: base } : {}),
        },
      }));
    },
    [deps, s],
  );

  const handleGatewayNoKeyToggle = useCallback(
    (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const checked = (event.currentTarget as HTMLInputElement).checked;
      s.setGatewayNoKeyDraft(checked);
      const base = tryNormalizeUrl(String(s.gatewayUrlRef.current?.value ?? s.gatewayUrlInput));
      const sel =
        s.gatewayChoice === MANUAL_MODEL_VALUE ? s.gatewayModelInput.trim() : s.gatewayChoice;
      const modelOk = Boolean(sel && validGatewayModel(sel));
      void deps.savePatch("gateway", async () => ({
        settings: {
          modelProvider: "compatible",
          gatewayNoKey: checked,
          ...(base ? { gatewayUrl: base } : {}),
          ...(base && modelOk ? { gatewayModel: sel, consent: true } : {}),
        },
      }));
    },
    [deps, s],
  );

  const handleGatewayUrlChange = useCallback(
    (event: Event) => {
      if (!event.isTrusted || !deps.readyRef.current) {
        return;
      }
      const raw = (event.currentTarget as HTMLInputElement).value;
      s.setGatewayUrlInput(raw);
      if (!raw.trim()) {
        s.setGatewayCustomActive(true);
        clearModelsDraft();
        deps.setNoticeState({ text: "", error: false });
        void deps.savePatch("gateway", async () => ({
          settings: {
            modelProvider: "compatible",
            gatewayUrl: "",
            gatewayModel: "",
            gatewayEndpoint: "",
          },
        }));
        return;
      }
      const base = tryNormalizeUrl(raw);
      if (base) {
        deps.setNoticeState({ text: "", error: false });
        void deps.savePatch("gateway", async () => ({
          settings: {
            modelProvider: "compatible",
            gatewayUrl: base,
            gatewayModel: s.gatewayModelInput.trim(),
            gatewayProtocol: s.gatewayProtocolDraft,
            gatewayNoKey: s.gatewayNoKeyDraft,
            gatewayEndpoint: "",
          },
        }));
      }
    },
    [clearModelsDraft, deps, s],
  );

  return { handleProtocolSelect, handleGatewayNoKeyToggle, handleGatewayUrlChange };
}

export function useGatewayConfig(deps: UseGatewayConfigDeps) {
  const s = useGatewayDraftState();
  const probes = useGatewayProbes({
    adapter: deps.adapter,
    savePatch: deps.savePatch,
    setNoticeState: deps.setNoticeState,
    ...s,
  });
  const keys = useGatewayKeyHandlers(deps, {
    ...s,
    setDeepseekTestResult: probes.setDeepseekTestResult,
    setGatewayTestResult: probes.setGatewayTestResult,
  });
  const clearModelsDraft = useCallback(() => {
    s.setGatewayModels([]);
    s.setGatewayEndpoints({});
    s.setGatewayChoice("");
    s.setGatewayModelInput("");
  }, [s]);
  const presetActions = useGatewayPresetActions(s, deps, clearModelsDraft, () =>
    probes.setGatewayTestResult(IDLE_TEST_RESULT),
  );
  const fieldActions = useGatewayFieldActions(s, deps, clearModelsDraft);

  const hydrateGateway = useCallback(
    (next: SettingsModel) => {
      s.setProviderDraft(next.modelProvider === "compatible" ? "compatible" : "deepseek");
      s.setGatewayCustomActive(false);
      s.setGatewayEndpointOpen(false);
      s.setGatewayUrlInput(next.gatewayUrl || "");
      s.setGatewayProtocolDraft(next.gatewayProtocol === "anthropic" ? "anthropic" : "openai");
      s.setGatewayNoKeyDraft(Boolean(next.gatewayNoKey));
      const activeModel = next.modelProvider === "compatible" ? next.gatewayModel || "" : "";
      s.setGatewayModelInput(activeModel);
      if (activeModel && next.gatewayEndpoint) {
        s.setGatewayEndpoints((prev) => ({ ...prev, [activeModel]: next.gatewayEndpoint || "" }));
      }
      s.setGatewayModels((prev) => {
        if (activeModel && prev.includes(activeModel)) {
          s.setGatewayChoice(activeModel);
          return prev;
        }
        if (activeModel) {
          s.setGatewayChoice(activeModel);
          return [activeModel];
        }
        s.setGatewayChoice("");
        return prev;
      });
    },
    [s],
  );

  const compatibleSelected = s.providerDraft === "compatible";
  const activePresetId = useMemo(
    () => resolveActivePresetId(s.gatewayCustomActive, s.gatewayUrlInput, s.gatewayProtocolDraft),
    [s.gatewayCustomActive, s.gatewayUrlInput, s.gatewayProtocolDraft],
  );
  const isCloudPreset =
    compatibleSelected && Boolean(activePresetId) && activePresetId !== "ollama";
  const endpointFieldsExpanded = !isCloudPreset || s.gatewayEndpointOpen;
  const gatewayUrlMatchesSaved = useMemo(
    () =>
      Boolean(deps.settings.hasGatewayKey && deps.settings.gatewayUrl) &&
      tryNormalizeUrl(s.gatewayUrlInput) === deps.settings.gatewayUrl,
    [deps.settings.hasGatewayKey, deps.settings.gatewayUrl, s.gatewayUrlInput],
  );
  const keyStatusText = useMemo(
    () =>
      buildKeyStatusText({
        ready: deps.ready,
        providerDraft: s.providerDraft,
        settings: deps.settings,
        compatibleSelected,
        gatewayNoKeyDraft: s.gatewayNoKeyDraft,
      }),
    [deps.ready, s.providerDraft, deps.settings, compatibleSelected, s.gatewayNoKeyDraft],
  );

  return {
    ...s,
    compatibleSelected,
    activePresetId,
    isCloudPreset,
    endpointFieldsExpanded,
    gatewayUrlMatchesSaved,
    gatewayIsHttp: useMemo(() => isHttpGateway(s.gatewayUrlInput), [s.gatewayUrlInput]),
    keyStatusText,
    hydrateGateway,
    ...presetActions,
    ...fieldActions,
    ...keys,
    ...probes,
    isBusy: () => keys.gatewayKeyBusy || probes.isProbing(),
  };
}

export type GatewayConfigHook = ReturnType<typeof useGatewayConfig>;
