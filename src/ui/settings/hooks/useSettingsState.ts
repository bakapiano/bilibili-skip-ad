import { useCallback, useRef, useState } from "preact/hooks";
import { createAutoSave } from "../../../../extension/lib/auto-save.js";
import type { SaveUiState, SettingsModel, SettingsUiAdapter, ThemePref } from "../../types";

export type SavePatchFn = (
  field: string,
  buildMessage: () => Promise<Record<string, unknown> | null>,
  onCommitted?: (res: SettingsModel) => void,
) => Promise<void>;

type AutoSaveRunner = (
  payload: Record<string, unknown>,
  onDone?: (res: SettingsModel) => void,
) => Promise<SettingsModel>;

function useSettingsSaveQueue(
  adapter: SettingsUiAdapter,
  currentRef: { current: SettingsModel },
  setSettings: (updater: (prev: SettingsModel) => SettingsModel) => void,
) {
  const revisionsRef = useRef(new Map<string, number>());
  const failedSavesRef = useRef(new Map<string, { message: string; retry: () => Promise<void> }>());
  const pendingSavesRef = useRef(0);
  const autoSaveRef = useRef<AutoSaveRunner | null>(null);
  if (!autoSaveRef.current) {
    autoSaveRef.current = createAutoSave({
      save: (payload) => adapter.saveSettings(payload),
    }) as AutoSaveRunner;
  }

  const [saveUi, setSaveUi] = useState<SaveUiState>({
    text: "修改后自动保存",
    state: "idle",
    error: false,
    hasFailed: false,
  });

  const syncSaveStatus = useCallback(() => {
    const firstError = failedSavesRef.current.values().next().value;
    const pending = pendingSavesRef.current;
    setSaveUi({
      text: firstError ? firstError.message : pending ? "正在保存…" : "已自动保存",
      state: firstError ? "error" : pending ? "saving" : "saved",
      error: Boolean(firstError),
      hasFailed: Boolean(firstError),
    });
  }, []);

  const queueFieldSave = useCallback(
    async (field: string, runner: () => Promise<SettingsModel | null>) => {
      const revision = (revisionsRef.current.get(field) || 0) + 1;
      revisionsRef.current.set(field, revision);
      pendingSavesRef.current += 1;
      failedSavesRef.current.delete(field);
      syncSaveStatus();
      try {
        const result = await runner();
        if (revisionsRef.current.get(field) === revision && result) {
          currentRef.current = result;
          setSettings((prev) => ({ ...prev, ...result }));
        }
      } catch (error) {
        if (revisionsRef.current.get(field) === revision) {
          const msg = error instanceof Error && error.message ? error.message : "保存失败，请重试";
          failedSavesRef.current.set(field, {
            message: msg,
            retry: () => queueFieldSave(field, runner),
          });
        }
      } finally {
        pendingSavesRef.current -= 1;
        syncSaveStatus();
      }
    },
    [currentRef, setSettings, syncSaveStatus],
  );

  const savePatch: SavePatchFn = useCallback(
    (field, buildMessage, onCommitted) =>
      queueFieldSave(field, async () => {
        const payload = await buildMessage();
        if (!payload || !autoSaveRef.current) {
          return null;
        }
        let committed: SettingsModel | null = null;
        await autoSaveRef.current(payload, (res) => {
          committed = res;
          onCommitted?.(res);
        });
        return committed;
      }),
    [queueFieldSave],
  );

  const handleRetrySave = useCallback((event: Event) => {
    if (!event.isTrusted) {
      return;
    }
    void Promise.all([...failedSavesRef.current.values()].map((item) => item.retry()));
  }, []);

  return { autoSaveRef, pendingSavesRef, failedSavesRef, saveUi, savePatch, handleRetrySave };
}

export function useSettingsState(
  adapter: SettingsUiAdapter,
  applyResolvedTheme: (pref: ThemePref) => void,
) {
  const currentRef = useRef<SettingsModel>({});
  const readyRef = useRef(false);

  const [settings, setSettings] = useState<SettingsModel>({});
  const [ready, setReady] = useState(false);
  const [shortMinutesInput, setShortMinutesInput] = useState("3");
  const [thresholdInput, setThresholdInput] = useState("0.9");
  const [sharedUrlInput, setSharedUrlInput] = useState("");
  const [sharedTokenInput, setSharedTokenInput] = useState("");

  const queue = useSettingsSaveQueue(adapter, currentRef, setSettings);

  const hydrateCoreSettings = useCallback((next: SettingsModel) => {
    currentRef.current = next;
    setSettings(next);
    setShortMinutesInput(String(next.shortVideoMinutes ?? 3));
    setThresholdInput(String(next.confidenceThreshold ?? 0.9));
    setSharedUrlInput(next.sharedBaseUrl || "");
    readyRef.current = true;
    setReady(true);
  }, []);

  const handleToggle = useCallback(
    (field: string) => (event: Event) => {
      if (!event.isTrusted || !readyRef.current) {
        return;
      }
      const checked = (event.currentTarget as HTMLInputElement).checked;
      setSettings((prev) => ({
        ...prev,
        [field]: checked,
        ...(field === "sharedUpload" && !checked ? { autoUpload: false } : {}),
      }));
      void queue.savePatch(field, async () => {
        if (["sharedRead", "sharedUpload", "asrUpload"].includes(field) && checked) {
          const origin = currentRef.current.sharedBaseUrl;
          if (!origin) {
            throw new Error("请填写共享服务域名");
          }
          if (adapter.authorizeShared && !(await adapter.authorizeShared(origin))) {
            throw new Error("共享域名授权尚未完成，请重试");
          }
        }
        return { settings: { [field]: checked } };
      });
    },
    [adapter, queue],
  );

  const handleThemeChange = useCallback(
    (nextTheme: ThemePref) => (event: Event) => {
      if (!event.isTrusted || !readyRef.current) {
        return;
      }
      setSettings((prev) => ({ ...prev, theme: nextTheme }));
      applyResolvedTheme(nextTheme);
      void queue.savePatch("theme", async () => ({ settings: { theme: nextTheme } }));
    },
    [applyResolvedTheme, queue],
  );

  const handleNumberBlurOrChange = useCallback(
    (
      field: "shortVideoMinutes" | "confidenceThreshold",
      inputRef: { current: HTMLInputElement | null },
      min: number,
      max: number,
    ) =>
      (event: Event) => {
        if (!event.isTrusted || !readyRef.current) {
          return;
        }
        const rawFromEvent = (event.currentTarget as HTMLInputElement | null)?.value;
        if (field === "shortVideoMinutes" && rawFromEvent !== undefined) {
          setShortMinutesInput(rawFromEvent);
        } else if (field === "confidenceThreshold" && rawFromEvent !== undefined) {
          setThresholdInput(rawFromEvent);
        }
        void queue.savePatch(field, async () => {
          const raw = String(inputRef.current?.value ?? rawFromEvent ?? "").trim();
          const num = Number(raw);
          if (!raw || !Number.isFinite(num) || num < min || num > max) {
            throw new Error("请填写有效范围内的数字");
          }
          return { settings: { [field]: num } };
        });
      },
    [queue],
  );

  return {
    settings,
    setSettings,
    ready,
    readyRef,
    currentRef,
    ...queue,
    hydrateCoreSettings,
    shortMinutesInput,
    setShortMinutesInput,
    thresholdInput,
    setThresholdInput,
    sharedUrlInput,
    setSharedUrlInput,
    sharedTokenInput,
    setSharedTokenInput,
    handleToggle,
    handleThemeChange,
    handleNumberBlurOrChange,
  };
}
