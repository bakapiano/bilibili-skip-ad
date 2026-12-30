import type { JSX } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import { bindPetSettings } from "../../../extension/lib/pet-settings-view.js";
import type { PetSettingsBinding } from "../../../extension/lib/pet-settings-view.js";
import { NAV_ITEMS } from "../shared/icons";
import { applyThemeAttr, resolveTheme, watchSystemTheme } from "../shared/theme";
import { ToastStack } from "../shared/ToastStack";
import type {
  NavSectionId,
  SaveUiState,
  SettingsModel,
  SettingsUiAdapter,
  ThemePref,
} from "../types";
import { DrawerFooter, DrawerHeader } from "./components/DrawerHeader";
import { Sidebar } from "./components/Sidebar";
import { useAsrConfig } from "./hooks/useAsrConfig";
import { useCacheRecords } from "./hooks/useCacheRecords";
import { useGatewayConfig } from "./hooks/useGatewayConfig";
import { useSettingsState } from "./hooks/useSettingsState";
import { useToastQueue } from "./hooks/useToastQueue";
import { AsrSection } from "./sections/AsrSection";
import { CacheSection } from "./sections/CacheSection";
import { GeneralSection } from "./sections/GeneralSection";
import { ModelSection } from "./sections/ModelSection";
import { PetSection } from "./sections/PetSection";
import { SharedSection } from "./sections/SharedSection";

export interface SettingsControllerHandle {
  reload: () => Promise<void>;
  resetTab: () => void;
}

export interface SettingsAppProps {
  adapter: SettingsUiAdapter;
  rootEl?: HTMLElement | null;
  controllerRef?: { current: SettingsControllerHandle | null };
}

function getPetAssets(): {
  enabled: boolean;
  image: string;
  audio: string;
  pressAudio: string;
} {
  const globalAssets = (
    globalThis as unknown as {
      BiliSkipPetAssets?: { enabled: boolean; image: string; audio: string; pressAudio: string };
    }
  ).BiliSkipPetAssets;
  return globalAssets || { enabled: false, image: "", audio: "", pressAudio: "" };
}

function SettingsPaneHeader({
  label,
  sub,
  saveUi,
  onRetrySave,
}: {
  label: string;
  sub: string;
  saveUi: SaveUiState;
  onRetrySave: (event: Event) => void;
}): JSX.Element {
  return (
    <header class="bs-pane-head">
      <div>
        <h1 class="bs-pane-title">{label}</h1>
        <p class="bs-pane-sub">{sub}</p>
      </div>
      <div class="bs-save-state">
        <span
          id="save-status"
          role="status"
          aria-live="polite"
          class={`bs-save-pill${saveUi.error ? " error" : ""}`}
          data-state={saveUi.state}
          hidden={!saveUi.text}
        >
          {saveUi.text}
        </span>
        <button
          id="retry-save"
          type="button"
          class="bs-btn bs-btn-sm"
          hidden={!saveUi.hasFailed}
          onClick={onRetrySave}
        >
          重试保存
        </button>
      </div>
    </header>
  );
}

function useSettingsEffects(params: {
  adapter: SettingsUiAdapter;
  rootEl?: HTMLElement | null;
  themePrefRef: { current: ThemePref };
  applyResolvedTheme: (pref: ThemePref) => void;
  setAsrAvailState: (next: { status: string; message: string }) => void;
  downloadAbortRef: { current: AbortController | null };
  reloadAll: () => Promise<void>;
  setNoticeState: (next: { text: string; error: boolean }) => void;
  clearAllToasts: () => void;
  petHostRef: { current: HTMLDivElement | null };
  petBindingRef: { current: PetSettingsBinding | null };
  readyRef: { current: boolean };
  currentRef: { current: SettingsModel };
  autoSaveRef: { current: ((payload: Record<string, unknown>) => Promise<SettingsModel>) | null };
}): void {
  useLayoutEffect(() => {
    params.applyResolvedTheme(params.themePrefRef.current);
    const stopTheme = watchSystemTheme(() => {
      if (params.themePrefRef.current === "auto") {
        params.applyResolvedTheme("auto");
      }
    });
    const unsubscribeAsr = params.adapter.asrAvailability?.subscribe?.(() => {
      if (params.adapter.asrAvailability?.state) {
        params.setAsrAvailState({ ...params.adapter.asrAvailability.state });
      }
    });
    const onHide = (): void => {
      params.downloadAbortRef.current?.abort();
    };
    const win = params.rootEl?.ownerDocument?.defaultView || globalThis;
    win?.addEventListener?.("pagehide", onHide);
    void params.reloadAll().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "加载设置失败";
      params.setNoticeState({ text: msg, error: true });
    });
    return () => {
      params.downloadAbortRef.current?.abort();
      stopTheme();
      unsubscribeAsr?.();
      params.clearAllToasts();
      win?.removeEventListener?.("pagehide", onHide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!params.petHostRef.current) {
      return;
    }
    params.petBindingRef.current = bindPetSettings(params.petHostRef.current, {
      save: (patch) => params.autoSaveRef.current?.({ settings: patch }),
      assets: getPetAssets(),
    });
    if (params.readyRef.current) {
      params.petBindingRef.current.load(params.currentRef.current as Record<string, unknown>);
    }
    return () => {
      params.petBindingRef.current?.destroy();
      params.petBindingRef.current = null;
    };
  }, []);
}

function SettingsSectionsForm(props: {
  activeTab: NavSectionId;
  isDrawer: boolean;
  adapter: SettingsUiAdapter;
  state: ReturnType<typeof useSettingsState>;
  gw: ReturnType<typeof useGatewayConfig>;
  asr: ReturnType<typeof useAsrConfig>;
  cache: ReturnType<typeof useCacheRecords>;
  setNoticeState: (next: { text: string; error: boolean }) => void;
  shortMinutesRef: { current: HTMLInputElement | null };
  thresholdRef: { current: HTMLInputElement | null };
  petHostRef: { current: HTMLDivElement | null };
}): JSX.Element {
  const { activeTab, isDrawer, adapter, state, gw, asr, cache, setNoticeState } = props;
  return (
    <form
      id="settings-form"
      class="bs-pane-body"
      onSubmit={(e) => {
        e.preventDefault();
        if (e.isTrusted) {
          const active = e.currentTarget.ownerDocument?.activeElement as HTMLElement | null;
          active?.blur?.();
        }
      }}
    >
      <GeneralSection
        hidden={activeTab !== "general"}
        isDrawer={isDrawer}
        settings={state.settings}
        setSettings={state.setSettings}
        readyRef={state.readyRef}
        compatibleSelected={gw.compatibleSelected}
        shortMinutesRef={props.shortMinutesRef}
        shortMinutesInput={state.shortMinutesInput}
        onShortMinutesInput={state.setShortMinutesInput}
        onToggle={state.handleToggle}
        savePatch={state.savePatch}
        setNoticeState={setNoticeState}
        onThemeChange={state.handleThemeChange}
        onNumberChange={state.handleNumberBlurOrChange}
      />
      <ModelSection
        hidden={activeTab !== "model"}
        gw={gw}
        settings={state.settings}
        isDrawer={isDrawer}
        setNoticeState={setNoticeState}
      />
      <SharedSection
        hidden={activeTab !== "shared"}
        isDrawer={isDrawer}
        adapter={adapter}
        settings={state.settings}
        readyRef={state.readyRef}
        onToggle={state.handleToggle}
        savePatch={state.savePatch}
        sharedUrlInput={state.sharedUrlInput}
        setSharedUrlInput={state.setSharedUrlInput}
        sharedTokenInput={state.sharedTokenInput}
        setSharedTokenInput={state.setSharedTokenInput}
        thresholdRef={props.thresholdRef}
        thresholdInput={state.thresholdInput}
        setThresholdInput={state.setThresholdInput}
        onNumberChange={state.handleNumberBlurOrChange}
        setNoticeState={setNoticeState}
      />
      <AsrSection
        hidden={activeTab !== "asr"}
        isDrawer={isDrawer}
        adapter={adapter}
        settings={state.settings}
        setSettings={state.setSettings}
        readyRef={state.readyRef}
        asr={asr}
        onToggle={state.handleToggle}
        savePatch={state.savePatch}
        onCheckAsrResources={() =>
          void adapter.asrAvailability?.load?.({ retry: true })?.catch(() => {})
        }
        setNoticeState={setNoticeState}
      />
      <CacheSection
        hidden={activeTab !== "cache"}
        isDrawer={isDrawer}
        cache={cache}
        setNoticeState={setNoticeState}
      />
      <PetSection hidden={activeTab !== "pet"} hostRef={props.petHostRef} />
    </form>
  );
}

function bindControllerHandle(
  controllerRef: { current: SettingsControllerHandle | null } | undefined,
  isBusy: () => boolean,
  reload: () => Promise<void>,
  resetTab: () => void,
): void {
  if (!controllerRef) {
    return;
  }
  controllerRef.current = {
    reload: () => (isBusy() ? Promise.resolve() : reload()),
    resetTab,
  };
}

export function SettingsApp({ adapter, rootEl, controllerRef }: SettingsAppProps): JSX.Element {
  const isDrawer = adapter.mode === "drawer";
  const [activeTab, setActiveTab] = useState<NavSectionId>("general");

  const shellRef = useRef<HTMLDivElement>(null);
  const shortMinutesRef = useRef<HTMLInputElement>(null);
  const thresholdRef = useRef<HTMLInputElement>(null);
  const petHostRef = useRef<HTMLDivElement>(null);
  const petBindingRef = useRef<PetSettingsBinding | null>(null);
  const themePrefRef = useRef<ThemePref>("auto");

  const applyResolvedTheme = useCallback(
    (pref: ThemePref) => {
      themePrefRef.current = pref || "auto";
      const resolved = resolveTheme(themePrefRef.current);
      if (rootEl) {
        applyThemeAttr(rootEl, resolved);
      }
      if (shellRef.current) {
        applyThemeAttr(shellRef.current, resolved);
      }
      adapter.onThemeResolved?.(resolved, themePrefRef.current);
    },
    [adapter, rootEl],
  );

  const toast = useToastQueue(adapter);
  const state = useSettingsState(adapter, applyResolvedTheme);
  const cache = useCacheRecords(adapter, state.settings, toast.setNoticeState);
  const hydrateRef = useRef<(next: SettingsModel) => void>(() => {});
  const reloadRef = useRef<() => Promise<void>>(async () => {});

  const sharedDeps = {
    adapter,
    settings: state.settings,
    ready: state.ready,
    readyRef: state.readyRef,
    currentRef: state.currentRef,
    autoSaveRef: state.autoSaveRef,
    savePatch: state.savePatch,
    hydrateSettings: (next: SettingsModel) => hydrateRef.current(next),
    reloadAll: () => reloadRef.current(),
    setNoticeState: toast.setNoticeState,
  };
  const gw = useGatewayConfig(sharedDeps);
  const asr = useAsrConfig(sharedDeps);

  const hydrateSettings = useCallback(
    (next: SettingsModel) => {
      state.hydrateCoreSettings(next);
      gw.hydrateGateway(next);
      asr.hydrateAsr(next);
      petBindingRef.current?.load(next as Record<string, unknown>);
      applyResolvedTheme((next.theme as ThemePref) || "auto");
    },
    [applyResolvedTheme, asr, gw, state],
  );
  hydrateRef.current = hydrateSettings;

  const reloadAll = useCallback(async () => {
    const next = await adapter.loadSettings();
    hydrateSettings(next);
    await Promise.all([cache.refreshCache(), asr.checkModelCache()]);
  }, [adapter, asr, cache, hydrateSettings]);
  reloadRef.current = reloadAll;

  bindControllerHandle(
    controllerRef,
    () =>
      state.pendingSavesRef.current > 0 ||
      state.failedSavesRef.current.size > 0 ||
      gw.isBusy() ||
      asr.isBusy(),
    () => reloadRef.current(),
    () => setActiveTab("general"),
  );

  useSettingsEffects({
    adapter,
    rootEl,
    themePrefRef,
    applyResolvedTheme,
    setAsrAvailState: asr.setAsrAvailState,
    downloadAbortRef: asr.downloadAbortRef,
    reloadAll,
    setNoticeState: toast.setNoticeState,
    clearAllToasts: toast.clearAllToasts,
    petHostRef,
    petBindingRef,
    readyRef: state.readyRef,
    currentRef: state.currentRef,
    autoSaveRef: state.autoSaveRef,
  });

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];

  return (
    <div
      id="settings-panel"
      ref={shellRef}
      class={`bs-settings-root ${isDrawer ? "is-drawer" : "is-page"}`}
    >
      <div class="bs-settings-shell">
        {isDrawer ? (
          <DrawerHeader
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            onBack={adapter.onBack}
            saveUi={state.saveUi}
            onRetrySave={state.handleRetrySave}
          />
        ) : (
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            brandIconSrc={adapter.brandIconSrc}
            brandIconHtml={adapter.brandIconHtml}
            version={adapter.version}
          />
        )}

        <div class="bs-main">
          {!isDrawer ? (
            <SettingsPaneHeader
              label={currentNav.label}
              sub={currentNav.sub}
              saveUi={state.saveUi}
              onRetrySave={state.handleRetrySave}
            />
          ) : null}

          <p id="trial-status" class="bs-banner" hidden={!state.settings.localOnly}>
            当前版本的识别结果仅保存在本机，不会上传到共享缓存；新识别需要配置模型 Key。
          </p>

          <SettingsSectionsForm
            activeTab={activeTab}
            isDrawer={isDrawer}
            adapter={adapter}
            state={state}
            gw={gw}
            asr={asr}
            cache={cache}
            setNoticeState={toast.setNoticeState}
            shortMinutesRef={shortMinutesRef}
            thresholdRef={thresholdRef}
            petHostRef={petHostRef}
          />

          <ToastStack
            toasts={toast.toasts}
            onDismiss={toast.dismissToast}
            onPause={toast.pauseToastTimer}
            onResume={toast.resumeToastTimer}
          />
        </div>

        {isDrawer ? <DrawerFooter adapter={adapter} /> : null}
      </div>
    </div>
  );
}
