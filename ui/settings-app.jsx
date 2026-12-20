import { render } from "preact";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { BUILD_VERSION } from "../extension/lib/constants.js";
import { sharedOrigin } from "../extension/lib/core.js";
import {
  GATEWAY_PRESETS,
  gatewayBase,
  gatewayConfig,
  isHttpGateway,
  validGatewayModel,
} from "../extension/lib/gateway.js";
import { ASR_API_PRESETS, asrApiConfig } from "../extension/lib/asr-api.js";
import { createAutoSave } from "../extension/lib/auto-save.js";
import { bindPetSettings } from "../extension/lib/pet-settings-view.js";
import { ProviderIcon } from "./provider-icons.jsx";
import { applyThemeAttr, watchSystemTheme } from "./theme.js";

const CACHE_PAGE_SIZES = [10, 20, 50];
const MANUAL_MODEL_VALUE = "__manual__";
const IDLE_TEST_RESULT = Object.freeze({ status: "idle", text: "" });
const MAX_VISIBLE_TOASTS = 4;
const TOAST_INFO_MS = 3500;
const TOAST_ERROR_MS = 6000;

function formatTestElapsed(elapsedMs) {
  const ms = Number(elapsedMs);
  if (!Number.isFinite(ms) || ms < 0) {
    return "";
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function formatGatewayTestSuccess(result) {
  const elapsed = formatTestElapsed(result?.elapsedMs);
  const detail = String(result?.detail || "").trim();
  if (detail) {
    return elapsed ? `测试通过，耗时 ${elapsed}，${detail}` : `测试通过，${detail}`;
  }
  return elapsed ? `连接成功，耗时 ${elapsed}` : "连接成功";
}

function formatAsrTestSuccess(result) {
  const elapsed = formatTestElapsed(result?.elapsedMs);
  const detail = String(result?.detail || "").trim();
  const text = String(result?.text || "").trim();
  const suffix = detail || (text ? `转写结果：${text}` : "");
  if (suffix) {
    return elapsed ? `测试通过，耗时 ${elapsed}，${suffix}` : `测试通过，${suffix}`;
  }
  return elapsed ? `连接成功，耗时 ${elapsed}` : "连接成功";
}

const NAV_ITEMS = [
  {
    id: "general",
    label: "常规与跳过",
    sub: "最常用的识别、跳过与外观设置",
    icon: "M3 4.5l5 3.5-5 3.5v-7zm6 0l5 3.5-5 3.5v-7z",
  },
  {
    id: "model",
    label: "AI 模型",
    sub: "配置用于识别字幕广告的模型接口",
    icon: "M8 1.5l1.8 4.2 4.7.4-3.6 3.1 1.1 4.6L8 11.4l-4 2.4 1.1-4.6L1.5 6.1l4.7-.4L8 1.5z",
  },
  {
    id: "assist",
    label: "共享与转写",
    sub: "复用社区缓存或处理无字幕视频",
    icon: "M4.5 12.5h7.2a2.8 2.8 0 0 0 .3-5.6A4 4 0 0 0 4.3 5.7 3.2 3.2 0 0 0 4.5 12.5z",
  },
  {
    id: "pet",
    label: "桌宠挂件",
    sub: "播放器角落的可选陪伴提示",
    icon: "M5 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm-5.5 5c.7.9 1.6 1.3 2.5 1.3s1.8-.4 2.5-1.3",
  },
  {
    id: "cache",
    label: "本地记录",
    sub: "查看和管理已缓存的视频广告标记",
    icon: "M3 4.2C3 3 5.2 2 8 2s5 1 5 2.2v7.6C13 13 10.8 14 8 14s-5-1-5-2.2V4.2z",
  },
];

// Source: extension/icons/link-github.svg (Primer Octicons MIT, Copyright (c) 2026 GitHub Inc.)
const ICON_GITHUB =
  "M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656";

// Source: extension/icons/link-home.svg (24x24 outline stroke)
const ICON_HOME = "m3 10 9-7 9 7M5 9v11h5v-6h4v6h5V9";

function Icon({ path, cls = "bs-icon" }) {
  return (
    <svg class={cls} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

function BrandLogo({ adapter, cls, size }) {
  if (adapter.brandIconHtml) {
    return (
      <span
        class={cls}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: adapter.brandIconHtml }}
      />
    );
  }
  return (
    <img
      class={cls}
      src={adapter.brandIconSrc || "icons/icon.svg"}
      width={String(size)}
      height={String(size)}
      alt=""
    />
  );
}

function ToastStatusIcon({ error }) {
  return (
    <svg
      class="bs-toast-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6.2" />
      {error ? <path d="M8 4.8v3.7M8 11.1h.01" /> : <path d="M5.4 8.2 7.2 10l3.5-3.8" />}
    </svg>
  );
}

function ProjectLinks({ cls }) {
  return (
    <nav class={cls} aria-label="项目链接">
      <a
        class="bs-project-link"
        href="https://biliskipad.bakapiano.com/"
        target="_blank"
        rel="noopener noreferrer"
      >
        <svg
          class="bs-icon bs-icon-stroke"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path d={ICON_HOME} />
        </svg>
        <span>项目主页</span>
      </a>
      <a
        class="bs-project-link"
        href="https://github.com/bakapiano/bilibili-skip-ad"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="GitHub 仓库"
        title="GitHub 仓库"
      >
        <Icon path={ICON_GITHUB} cls="bs-icon" />
        <span>GitHub</span>
      </a>
    </nav>
  );
}

export function SettingsApp({ adapter, controllerRef }) {
  const isDrawer = adapter.mode === "drawer";
  const rootRef = useRef(null);
  const petContainerRef = useRef(null);
  const petBindingRef = useRef(null);
  const shortMinutesRef = useRef(null);
  const thresholdRef = useRef(null);
  const prefetchLimitRef = useRef(null);
  const modelSourceRef = useRef(null);
  const gatewayUrlRef = useRef(null);
  const asrApiUrlRef = useRef(null);
  const downloadAbortRef = useRef(null);
  const revisionsRef = useRef(new Map());
  const failedSavesRef = useRef(new Map());
  const pendingSavesRef = useRef(0);
  const currentRef = useRef({});
  const readyRef = useRef(false);
  const autoSaveRef = useRef(null);

  if (!autoSaveRef.current) {
    autoSaveRef.current = createAutoSave({
      save: (payload) => adapter.saveSettings(payload),
    });
  }

  const [activeTab, setActiveTab] = useState("general");
  const [settings, setSettings] = useState({});
  const [ready, setReady] = useState(false);
  const [toasts, setToasts] = useState([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef(new Map());
  const [saveUi, setSaveUi] = useState({
    text: "修改后自动保存",
    state: "idle",
    error: false,
    hasFailed: false,
  });

  const clearToastTimer = useCallback((id) => {
    const entry = toastTimersRef.current.get(id);
    if (entry?.timerId) {
      globalThis.clearTimeout(entry.timerId);
    }
    toastTimersRef.current.delete(id);
  }, []);

  const dismissToast = useCallback(
    (id) => {
      clearToastTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearToastTimer],
  );

  const scheduleToastDismiss = useCallback(
    (id, delayMs) => {
      clearToastTimer(id);
      const safeDelay = Math.max(0, Number(delayMs) || 0);
      const timerId = globalThis.setTimeout(() => {
        dismissToast(id);
      }, safeDelay);
      toastTimersRef.current.set(id, {
        timerId,
        remainingMs: safeDelay,
        startedAt: Date.now(),
        paused: false,
      });
    },
    [clearToastTimer, dismissToast],
  );

  const pauseToastTimer = useCallback((id) => {
    const entry = toastTimersRef.current.get(id);
    if (!entry || entry.paused) {
      return;
    }
    if (entry.timerId) {
      globalThis.clearTimeout(entry.timerId);
    }
    const elapsed = Math.max(0, Date.now() - entry.startedAt);
    toastTimersRef.current.set(id, {
      timerId: null,
      remainingMs: Math.max(400, entry.remainingMs - elapsed),
      startedAt: Date.now(),
      paused: true,
    });
  }, []);

  const resumeToastTimer = useCallback(
    (id) => {
      const entry = toastTimersRef.current.get(id);
      if (!entry || !entry.paused) {
        return;
      }
      scheduleToastDismiss(id, entry.remainingMs);
    },
    [scheduleToastDismiss],
  );

  const clearAllToasts = useCallback(() => {
    for (const entry of toastTimersRef.current.values()) {
      if (entry?.timerId) {
        globalThis.clearTimeout(entry.timerId);
      }
    }
    toastTimersRef.current.clear();
    setToasts([]);
  }, []);

  const setNoticeState = useCallback(
    (next) => {
      const text = String(next?.text || "").trim();
      const error = Boolean(next?.error);
      if (!text) {
        clearAllToasts();
        return;
      }
      const durationMs = error
        ? (adapter.toastDurations?.error ?? TOAST_ERROR_MS)
        : (adapter.toastDurations?.info ?? TOAST_INFO_MS);
      setToasts((prev) => {
        const existing = prev.find((item) => item.text === text && item.error === error);
        if (existing) {
          scheduleToastDismiss(existing.id, durationMs);
          return [...prev.filter((item) => item.id !== existing.id), existing];
        }
        const id = ++toastSeqRef.current;
        let updated = [...prev, { id, text, error }];
        while (updated.length > MAX_VISIBLE_TOASTS) {
          const [oldest, ...rest] = updated;
          clearToastTimer(oldest.id);
          updated = rest;
        }
        scheduleToastDismiss(id, durationMs);
        return updated;
      });
    },
    [adapter, clearAllToasts, clearToastTimer, scheduleToastDismiss],
  );

  // Model & Gateway draft states
  const [providerDraft, setProviderDraft] = useState("deepseek");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [gatewayUrlInput, setGatewayUrlInput] = useState("");
  const [gatewayProtocolDraft, setGatewayProtocolDraft] = useState("openai");
  const [gatewayNoKeyDraft, setGatewayNoKeyDraft] = useState(false);
  const [gatewayCustomActive, setGatewayCustomActive] = useState(false);
  const [gatewayKeyInput, setGatewayKeyInput] = useState("");
  const [gatewayModels, setGatewayModels] = useState([]);
  const [gatewayEndpoints, setGatewayEndpoints] = useState({});
  const [gatewayChoice, setGatewayChoice] = useState("");
  const [gatewayModelInput, setGatewayModelInput] = useState("");
  const [gatewayListing, setGatewayListing] = useState(false);
  const [gatewayKeyBusy, setGatewayKeyBusy] = useState(false);

  // Assist / Advanced / ASR states
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [sharedUrlInput, setSharedUrlInput] = useState("");
  const [sharedTokenInput, setSharedTokenInput] = useState("");
  const [shortMinutesInput, setShortMinutesInput] = useState("3");
  const [thresholdInput, setThresholdInput] = useState("0.9");
  const [whitelistInput, setWhitelistInput] = useState("");
  const [modelStatus, setModelStatus] = useState("正在检查模型缓存…");
  const [modelCached, setModelCached] = useState(false);
  const [modelDownloading, setModelDownloading] = useState(false);
  const [modelProgress, setModelProgress] = useState(0);
  const [asrProviderDraft, setAsrProviderDraft] = useState("local");
  const [asrApiUrlInput, setAsrApiUrlInput] = useState("");
  const [asrApiProtocolDraft, setAsrApiProtocolDraft] = useState("openai_audio");
  const [asrApiNoKeyDraft, setAsrApiNoKeyDraft] = useState(false);
  const [asrCustomActive, setAsrCustomActive] = useState(false);
  const [asrSelectedPresetId, setAsrSelectedPresetId] = useState("");
  const [asrApiKeyInput, setAsrApiKeyInput] = useState("");
  const [asrApiModels, setAsrApiModels] = useState([]);
  const [asrApiChoice, setAsrApiChoice] = useState("");
  const [asrApiModelInput, setAsrApiModelInput] = useState("");
  const [asrListing, setAsrListing] = useState(false);
  const [asrKeyBusy, setAsrKeyBusy] = useState(false);
  const [deepseekTesting, setDeepseekTesting] = useState(false);
  const [deepseekTestResult, setDeepseekTestResult] = useState(IDLE_TEST_RESULT);
  const [gatewayTesting, setGatewayTesting] = useState(false);
  const [gatewayTestResult, setGatewayTestResult] = useState(IDLE_TEST_RESULT);
  const [gatewayEndpointOpen, setGatewayEndpointOpen] = useState(false);
  const [asrTesting, setAsrTesting] = useState(false);
  const [asrTestResult, setAsrTestResult] = useState(IDLE_TEST_RESULT);
  const gatewayListingRef = useRef(false);
  const asrListingRef = useRef(false);
  const deepseekTestingRef = useRef(false);
  const gatewayTestingRef = useRef(false);
  const asrTestingRef = useRef(false);
  const [asrAvailState, setAsrAvailState] = useState(() =>
    adapter.asrAvailability?.state
      ? { ...adapter.asrAvailability.state }
      : { status: "idle", message: "" },
  );

  // Cache states
  const [cacheData, setCacheData] = useState({ records: [], stats: {} });
  const [cachePage, setCachePage] = useState(1);
  const [cachePageSize, setCachePageSize] = useState(10);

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

  const applyResolvedTheme = useCallback(
    (pref) => {
      const target = rootRef.current;
      const win = target?.ownerDocument?.defaultView || globalThis;
      const resolved = applyThemeAttr(target, pref, win);
      if (!isDrawer && target?.ownerDocument?.documentElement) {
        target.ownerDocument.documentElement.dataset.theme = resolved;
      }
      adapter.onThemeResolved?.(resolved, pref);
    },
    [adapter, isDrawer],
  );

  useLayoutEffect(() => {
    const pref = settings.theme || "auto";
    applyResolvedTheme(pref);
    if (pref !== "auto") {
      return undefined;
    }
    const win = rootRef.current?.ownerDocument?.defaultView || globalThis;
    return watchSystemTheme(() => applyResolvedTheme("auto"), win);
  }, [settings.theme, applyResolvedTheme]);

  const hydrateSettings = useCallback((next) => {
    currentRef.current = next;
    setSettings(next);
    setProviderDraft(next.modelProvider || "deepseek");
    setGatewayCustomActive(false);
    setGatewayEndpointOpen(false);
    setGatewayUrlInput(next.gatewayUrl || "");
    setGatewayProtocolDraft(next.gatewayProtocol === "anthropic" ? "anthropic" : "openai");
    setGatewayNoKeyDraft(Boolean(next.gatewayNoKey));
    const activeModel = next.modelProvider === "compatible" ? next.gatewayModel || "" : "";
    setGatewayModelInput(activeModel);
    if (activeModel && next.gatewayEndpoint) {
      setGatewayEndpoints((prev) => ({ ...prev, [activeModel]: next.gatewayEndpoint }));
    }
    setGatewayModels((prev) => {
      if (activeModel && prev.includes(activeModel)) {
        setGatewayChoice(activeModel);
        return prev;
      }
      if (activeModel) {
        setGatewayChoice(activeModel);
        return [activeModel];
      }
      setGatewayChoice("");
      return prev;
    });
    setShortMinutesInput(String(next.shortVideoMinutes ?? 3));
    setThresholdInput(String(next.confidenceThreshold ?? 0.9));
    setWhitelistInput(next.whitelist || "");
    setSharedUrlInput(next.sharedBaseUrl || "");
    setAsrProviderDraft(next.asrProvider === "api" ? "api" : "local");
    setAsrCustomActive(false);
    setAsrApiUrlInput(next.asrApiUrl || "");
    setAsrApiProtocolDraft(next.asrApiProtocol === "chat_audio" ? "chat_audio" : "openai_audio");
    setAsrApiNoKeyDraft(Boolean(next.asrApiNoKey));
    const activeAsrModel = next.asrApiModel || "";
    setAsrApiModelInput(activeAsrModel);
    setAsrApiModels((prev) => {
      if (activeAsrModel && prev.includes(activeAsrModel)) {
        setAsrApiChoice(activeAsrModel);
        return prev;
      }
      if (activeAsrModel) {
        setAsrApiChoice(activeAsrModel);
        return [activeAsrModel];
      }
      setAsrApiChoice("");
      return prev;
    });
    petBindingRef.current?.load(next);
    readyRef.current = true;
    setReady(true);
  }, []);

  const refreshCache = useCallback(async () => {
    if (!adapter.loadCache) {
      return;
    }
    const data = await adapter.loadCache();
    setCacheData({
      records: Array.isArray(data?.records) ? data.records : [],
      stats: data?.stats || {},
    });
  }, [adapter]);

  const checkModelCache = useCallback(async () => {
    if (!adapter.modelCache) {
      return;
    }
    try {
      const state = await adapter.modelCache.status();
      setModelCached(Boolean(state?.cached));
      setModelStatus(
        state?.cached ? "模型已缓存（约 239 MB），使用时自动校验" : "尚未下载本地转写模型",
      );
    } catch (error) {
      setModelStatus(error?.message || "模型缓存检查失败");
    }
  }, [adapter]);

  const syncAsrAvailability = useCallback(() => {
    if (!adapter.asrAvailability) {
      return;
    }
    setAsrAvailState({ ...adapter.asrAvailability.state });
  }, [adapter]);

  const checkAsrResources = useCallback(() => {
    if (!adapter.asrAvailability) {
      return;
    }
    adapter.asrAvailability.load({ retry: true }).catch(() => {});
  }, [adapter]);

  const reloadAll = useCallback(async () => {
    try {
      const loaded = await adapter.loadSettings();
      hydrateSettings(loaded);
      syncAsrAvailability();
      await Promise.all([refreshCache(), checkModelCache()]);
    } catch (error) {
      setNoticeState({ text: error?.message || "读取设置失败", error: true });
    }
  }, [
    adapter,
    hydrateSettings,
    syncAsrAvailability,
    refreshCache,
    checkModelCache,
    setNoticeState,
  ]);

  // Mount pet settings synchronously into persistent container
  useLayoutEffect(() => {
    if (!petContainerRef.current) {
      return undefined;
    }
    const binding = bindPetSettings(petContainerRef.current, {
      save: (patch) => autoSaveRef.current({ settings: patch }),
      assets: globalThis.BiliSkipPetAssets || {
        enabled: false,
        image: "",
        audio: "",
        pressAudio: "",
      },
    });
    petBindingRef.current = binding;
    if (readyRef.current) {
      binding.load(currentRef.current);
    }
    return () => {
      binding.destroy();
      petBindingRef.current = null;
    };
  }, []);

  // Subscribe to userscript ASR availability gate synchronously
  useLayoutEffect(() => {
    const gate = adapter.asrAvailability;
    if (!gate?.subscribe) {
      return undefined;
    }
    const update = () => setAsrAvailState({ ...gate.state });
    const unsub = gate.subscribe(update);
    update();
    return unsub;
  }, [adapter]);

  // Initial load + cleanup any in-flight model download on unmount/pagehide
  useLayoutEffect(() => {
    void reloadAll();
    const onHide = () => {
      downloadAbortRef.current?.abort();
    };
    const win = rootRef.current?.ownerDocument?.defaultView || globalThis;
    win?.addEventListener?.("pagehide", onHide);
    return () => {
      downloadAbortRef.current?.abort();
      for (const entry of toastTimersRef.current.values()) {
        if (entry?.timerId) {
          globalThis.clearTimeout(entry.timerId);
        }
      }
      toastTimersRef.current.clear();
      win?.removeEventListener?.("pagehide", onHide);
    };
  }, [reloadAll]);

  // Expose imperative handle synchronously so callers can invoke reload() immediately after mount
  if (controllerRef) {
    controllerRef.current = {
      reload: () => {
        if (
          !pendingSavesRef.current &&
          !failedSavesRef.current.size &&
          !gatewayKeyBusy &&
          !asrKeyBusy &&
          !gatewayListingRef.current &&
          !asrListingRef.current &&
          !deepseekTestingRef.current &&
          !gatewayTestingRef.current &&
          !asrTestingRef.current
        ) {
          return reloadAll();
        }
        return Promise.resolve();
      },
      resetTab: () => setActiveTab("general"),
    };
  }

  const queueFieldSave = useCallback(
    async (field, runner) => {
      const revision = (revisionsRef.current.get(field) || 0) + 1;
      revisionsRef.current.set(field, revision);
      pendingSavesRef.current += 1;
      failedSavesRef.current.delete(field);
      syncSaveStatus();
      try {
        const result = await runner();
        if (revisionsRef.current.get(field) === revision && result) {
          currentRef.current = result;
          setSettings(result);
          if (typeof result.autoAnalyze === "boolean") {
            setSettings((prev) => ({ ...prev, ...result }));
          }
        }
      } catch (error) {
        if (revisionsRef.current.get(field) === revision) {
          failedSavesRef.current.set(field, {
            message: error?.message || "保存失败，请重试",
            retry: () => queueFieldSave(field, runner),
          });
        }
      } finally {
        pendingSavesRef.current -= 1;
        syncSaveStatus();
      }
    },
    [syncSaveStatus],
  );

  const savePatch = useCallback(
    (field, buildMessage, onCommitted) =>
      queueFieldSave(field, async () => {
        const payload = await buildMessage();
        if (!payload) {
          return null;
        }
        let committed = null;
        await autoSaveRef.current(payload, (res) => {
          committed = res;
          onCommitted?.(res);
        });
        return committed;
      }),
    [queueFieldSave],
  );

  const handleToggle = (field) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const checked = event.currentTarget.checked;
    setSettings((prev) => ({
      ...prev,
      [field]: checked,
      ...(field === "sharedUpload" && !checked ? { autoUpload: false } : {}),
    }));
    void savePatch(field, async () => {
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
  };

  const handleThemeChange = (nextTheme) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setSettings((prev) => ({ ...prev, theme: nextTheme }));
    applyResolvedTheme(nextTheme);
    void savePatch("theme", async () => ({ settings: { theme: nextTheme } }));
  };

  const handleNumberBlurOrChange = (field, inputRef, min, max) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const rawFromEvent = event.currentTarget?.value;
    if (field === "shortVideoMinutes" && rawFromEvent !== undefined) {
      setShortMinutesInput(rawFromEvent);
    } else if (field === "confidenceThreshold" && rawFromEvent !== undefined) {
      setThresholdInput(rawFromEvent);
    }
    void savePatch(field, async () => {
      const raw = String(inputRef.current?.value ?? rawFromEvent ?? "").trim();
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < min || num > max) {
        throw new Error("请填写有效范围内的数字");
      }
      return { settings: { [field]: num } };
    });
  };

  const handleWhitelistBlur = (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const value = String(event.currentTarget?.value ?? whitelistInput).trim();
    if (value === String(currentRef.current.whitelist || "").trim()) {
      return;
    }
    setWhitelistInput(value);
    void savePatch("whitelist", async () => ({ settings: { whitelist: value } }));
  };

  const handleApiKeyChange = (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const value = String(event.currentTarget?.value ?? apiKeyInput).trim();
    if (!value) {
      return;
    }
    void savePatch(
      "apiKey",
      async () => ({
        settings: { modelProvider: "deepseek", consent: true },
        apiKey: value,
      }),
      () => {
        setApiKeyInput("");
        setNoticeState({ text: "DeepSeek API Key 已保存", error: false });
      },
    );
  };

  const handleClearDeepSeekKey = async (event) => {
    if (!event.isTrusted) {
      return;
    }
    if (!globalThis.confirm("确认清除已保存的 DeepSeek Key？本地标记会保留。")) {
      return;
    }
    try {
      if (adapter.clearDeepSeekKey) {
        await adapter.clearDeepSeekKey();
        await reloadAll();
      } else {
        const result = await autoSaveRef.current({
          settings: { autoAnalyze: false },
          clearKey: true,
        });
        hydrateSettings(result);
      }
      setApiKeyInput("");
      setDeepseekTestResult(IDLE_TEST_RESULT);
      setNoticeState({ text: "DeepSeek Key 已清除，本地记录已保留", error: false });
    } catch (error) {
      setNoticeState({ text: error?.message || "清除失败", error: true });
    }
  };

  const handleConfigureKeyPrompt = async (event) => {
    if (!event.isTrusted || !adapter.configureDeepSeekKey) {
      return;
    }
    try {
      await adapter.configureDeepSeekKey();
      await reloadAll();
    } catch (error) {
      setNoticeState({ text: error?.message || "保存 Key 失败", error: true });
    }
  };

  const handleProviderSelect = useCallback(
    (nextProvider) => {
      if (!readyRef.current) {
        return;
      }
      setProviderDraft(nextProvider);
      if (nextProvider === "deepseek") {
        void savePatch("gateway", async () => ({
          settings: { modelProvider: "deepseek" },
        }));
        return;
      }
      const rawUrl = String(gatewayUrlRef.current?.value ?? gatewayUrlInput).trim();
      if (rawUrl) {
        try {
          const base = gatewayBase(rawUrl);
          const model = gatewayModelInput.trim();
          void savePatch("gateway", async () => ({
            settings: {
              modelProvider: "compatible",
              gatewayUrl: base,
              gatewayModel: model,
              gatewayProtocol: gatewayProtocolDraft,
              gatewayNoKey: gatewayNoKeyDraft,
            },
          }));
        } catch {
          // Incomplete gateway URL stays draft until user finishes entering it.
        }
      }
    },
    [gatewayUrlInput, gatewayModelInput, gatewayProtocolDraft, gatewayNoKeyDraft, savePatch],
  );

  const normalizeGatewayDraft = () => {
    const base = gatewayBase(gatewayUrlRef.current?.value ?? gatewayUrlInput);
    return {
      base,
      key: gatewayNoKeyDraft ? "" : gatewayKeyInput.trim(),
      protocol: gatewayProtocolDraft,
      noKey: gatewayNoKeyDraft,
    };
  };

  const handlePresetSelect = (preset) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const rawUrl = String(gatewayUrlRef.current?.value ?? gatewayUrlInput).trim();
    let normalizedCurrent = rawUrl;
    if (rawUrl) {
      try {
        normalizedCurrent = gatewayBase(rawUrl);
      } catch {
        normalizedCurrent = rawUrl;
      }
    }
    if (!preset) {
      const wasDeepSeek = providerDraft !== "compatible";
      const currentMatchesPreset = GATEWAY_PRESETS.some((item) => item.url === normalizedCurrent);
      setGatewayCustomActive(true);
      setGatewayEndpointOpen(false);
      setProviderDraft("compatible");
      setNoticeState({ text: "", error: false });
      if (currentMatchesPreset) {
        setGatewayUrlInput("");
        setGatewayModels([]);
        setGatewayEndpoints({});
        setGatewayChoice("");
        setGatewayModelInput("");
        void savePatch("gateway", async () => ({
          settings: {
            modelProvider: "compatible",
            gatewayUrl: "",
            gatewayModel: "",
            gatewayEndpoint: "",
          },
        }));
      } else if (wasDeepSeek && rawUrl) {
        try {
          const base = gatewayBase(rawUrl);
          const model = gatewayModelInput.trim();
          void savePatch("gateway", async () => ({
            settings: {
              modelProvider: "compatible",
              gatewayUrl: base,
              gatewayModel: model,
              gatewayProtocol: gatewayProtocolDraft,
              gatewayNoKey: gatewayNoKeyDraft,
            },
          }));
        } catch {
          // Incomplete gateway URL stays draft until user finishes entering it.
        }
      }
      if (wasDeepSeek) {
        setTimeout(() => gatewayUrlRef.current?.focus?.(), 0);
      } else {
        gatewayUrlRef.current?.focus?.();
      }
      return;
    }
    const urlChanged = normalizedCurrent !== preset.url || gatewayProtocolDraft !== preset.protocol;
    setGatewayCustomActive(false);
    setGatewayEndpointOpen(false);
    setProviderDraft("compatible");
    setGatewayUrlInput(preset.url);
    setGatewayProtocolDraft(preset.protocol);
    setGatewayNoKeyDraft(preset.noKey);
    if (urlChanged) {
      setGatewayModels([]);
      setGatewayEndpoints({});
      setGatewayChoice("");
      setGatewayModelInput("");
    }
    setGatewayTestResult(IDLE_TEST_RESULT);
    setNoticeState({ text: "", error: false });
    void savePatch("gateway", async () => ({
      settings: {
        modelProvider: "compatible",
        gatewayUrl: preset.url,
        gatewayProtocol: preset.protocol,
        gatewayNoKey: preset.noKey,
        gatewayEndpoint: "",
        ...(urlChanged ? { gatewayModel: "" } : {}),
      },
    }));
  };

  const handleProtocolSelect = (nextProtocol) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setGatewayProtocolDraft(nextProtocol);
    setGatewayEndpoints({});
    const rawUrl = String(gatewayUrlRef.current?.value ?? gatewayUrlInput).trim();
    let base = "";
    if (rawUrl) {
      try {
        base = gatewayBase(rawUrl);
      } catch {
        base = "";
      }
    }
    void savePatch("gateway", async () => ({
      settings: {
        modelProvider: "compatible",
        gatewayProtocol: nextProtocol,
        gatewayEndpoint: "",
        ...(base ? { gatewayUrl: base } : {}),
      },
    }));
  };

  const handleGatewayNoKeyToggle = (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const checked = event.currentTarget.checked;
    setGatewayNoKeyDraft(checked);
    const rawUrl = String(gatewayUrlRef.current?.value ?? gatewayUrlInput).trim();
    let base = "";
    if (rawUrl) {
      try {
        base = gatewayBase(rawUrl);
      } catch {
        base = "";
      }
    }
    const selectedModel =
      gatewayChoice === MANUAL_MODEL_VALUE ? gatewayModelInput.trim() : gatewayChoice;
    const modelOk = selectedModel && validGatewayModel(selectedModel);
    void savePatch("gateway", async () => ({
      settings: {
        modelProvider: "compatible",
        gatewayNoKey: checked,
        ...(base ? { gatewayUrl: base } : {}),
        ...(base && modelOk ? { gatewayModel: selectedModel, consent: true } : {}),
      },
    }));
  };

  const handleGatewayKeyCommit = async (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const key = String(event.currentTarget?.value ?? gatewayKeyInput).trim();
    if (!key) {
      return;
    }
    setGatewayKeyBusy(true);
    try {
      const base = gatewayBase(gatewayUrlRef.current?.value ?? gatewayUrlInput);
      const selectedModel =
        gatewayChoice === MANUAL_MODEL_VALUE ? gatewayModelInput.trim() : gatewayChoice;
      const modelOk = selectedModel && validGatewayModel(selectedModel);
      const patch = {
        modelProvider: "compatible",
        gatewayUrl: base,
        ...(modelOk ? { gatewayModel: selectedModel, consent: true } : { gatewayModel: "" }),
      };
      await savePatch(
        "gatewayKey",
        async () => ({
          settings: patch,
          gatewayKey: key,
          gatewayBase: base,
        }),
        () => {
          setGatewayKeyInput("");
          setNoticeState({ text: "网关 Key 已保存", error: false });
        },
      );
    } catch (error) {
      setNoticeState({ text: error?.message || "网关地址格式无效", error: true });
    } finally {
      setGatewayKeyBusy(false);
    }
  };

  const handleClearGatewayKey = async (event) => {
    if (!event.isTrusted) {
      return;
    }
    try {
      const base = gatewayBase(gatewayUrlInput || currentRef.current.gatewayUrl);
      const res = await autoSaveRef.current({
        settings: { autoAnalyze: false },
        clearGatewayKey: true,
        gatewayBase: base,
      });
      hydrateSettings(res);
      setGatewayKeyInput("");
      setGatewayTestResult(IDLE_TEST_RESULT);
      setNoticeState({ text: "已清除网关 Key", error: false });
    } catch (error) {
      setNoticeState({ text: error?.message || "清除网关 Key 失败", error: true });
    }
  };

  const handleListGatewayModels = async (event) => {
    if (!event.isTrusted || gatewayListing) {
      return;
    }
    gatewayListingRef.current = true;
    setGatewayListing(true);
    setNoticeState({ text: "", error: false });
    try {
      const draft = normalizeGatewayDraft();
      if (adapter.authorizeGateway && !(await adapter.authorizeGateway(draft.base))) {
        throw new Error("未获得该接口地址的访问权限");
      }
      const data = await adapter.listGatewayModels(draft);
      const models = Array.isArray(data?.models) ? data.models : [];
      const endpoints = data?.endpoints && typeof data.endpoints === "object" ? data.endpoints : {};
      setGatewayModels(models);
      setGatewayEndpoints(endpoints);
      if (models.includes(gatewayModelInput)) {
        setGatewayChoice(gatewayModelInput);
      } else {
        setGatewayChoice("");
        setGatewayModelInput("");
      }
      setNoticeState({
        text: models.length
          ? `已获取 ${models.length} 个可用模型`
          : "接口未返回模型列表，可手动填写",
        error: false,
      });
    } catch (error) {
      setNoticeState({ text: error?.message || "获取模型列表失败", error: true });
    } finally {
      gatewayListingRef.current = false;
      setGatewayListing(false);
    }
  };

  const handleTestDeepSeek = async (event) => {
    if (!event.isTrusted || deepseekTestingRef.current) {
      return;
    }
    deepseekTestingRef.current = true;
    setDeepseekTesting(true);
    setDeepseekTestResult({ status: "testing", text: "正在用示例广告测试识别…" });
    try {
      if (!adapter.testGateway) {
        throw new Error("当前环境暂不支持连接测试");
      }
      const draftKey = apiKeyInput.trim();
      const data = await adapter.testGateway({
        provider: "deepseek",
        ...(draftKey ? { key: draftKey } : {}),
      });
      setDeepseekTestResult({
        status: "ok",
        text: formatGatewayTestSuccess(data),
      });
    } catch (error) {
      setDeepseekTestResult({
        status: "error",
        text: error?.message || "DeepSeek 识别测试失败",
      });
    } finally {
      deepseekTestingRef.current = false;
      setDeepseekTesting(false);
    }
  };

  const handleTestGateway = async (event) => {
    if (!event.isTrusted || gatewayTestingRef.current) {
      return;
    }
    gatewayTestingRef.current = true;
    setGatewayTesting(true);
    setGatewayTestResult({ status: "testing", text: "正在用示例广告测试识别…" });
    try {
      const base = gatewayBase(gatewayUrlRef.current?.value ?? gatewayUrlInput);
      const selectedModel = (
        gatewayChoice === MANUAL_MODEL_VALUE
          ? gatewayModelInput
          : gatewayChoice || gatewayModelInput
      ).trim();
      if (!validGatewayModel(selectedModel)) {
        throw new Error("请先选择或填写有效的模型 ID");
      }
      if (adapter.authorizeGateway && !(await adapter.authorizeGateway(base))) {
        throw new Error("未获得该接口地址的访问权限");
      }
      if (!adapter.testGateway) {
        throw new Error("当前环境暂不支持连接测试");
      }
      const detectedEndpoint =
        gatewayProtocolDraft === "openai" &&
        ["chat", "responses"].includes(gatewayEndpoints[selectedModel])
          ? gatewayEndpoints[selectedModel]
          : "";
      const draftKey = gatewayNoKeyDraft ? "" : gatewayKeyInput.trim();
      const data = await adapter.testGateway({
        provider: "compatible",
        base,
        protocol: gatewayProtocolDraft,
        model: selectedModel,
        noKey: gatewayNoKeyDraft,
        endpoint: detectedEndpoint,
        ...(draftKey ? { key: draftKey } : {}),
      });
      if (gatewayProtocolDraft === "openai" && ["chat", "responses"].includes(data?.endpoint)) {
        setGatewayEndpoints((prev) => ({ ...prev, [selectedModel]: data.endpoint }));
      }
      setGatewayTestResult({
        status: "ok",
        text: formatGatewayTestSuccess(data),
      });
    } catch (error) {
      setGatewayTestResult({
        status: "error",
        text: error?.message || "接口识别测试失败",
      });
    } finally {
      gatewayTestingRef.current = false;
      setGatewayTesting(false);
    }
  };

  const commitGatewayModel = useCallback(
    async (modelId) => {
      const cleanModel = String(modelId || "").trim();
      if (!validGatewayModel(cleanModel)) {
        throw new Error("请填写有效的模型 ID");
      }
      const base = gatewayBase(gatewayUrlRef.current?.value ?? gatewayUrlInput);
      if (adapter.authorizeGateway && !(await adapter.authorizeGateway(base))) {
        throw new Error("未获得该接口地址的访问权限");
      }
      const draftKey = gatewayNoKeyDraft ? "" : gatewayKeyInput.trim();
      const detectedEndpoint =
        gatewayProtocolDraft === "openai" &&
        ["chat", "responses"].includes(gatewayEndpoints[cleanModel])
          ? gatewayEndpoints[cleanModel]
          : "";
      await savePatch(
        "gatewayModel",
        async () => {
          gatewayConfig({
            modelProvider: "compatible",
            gatewayUrl: base,
            gatewayModel: cleanModel,
            gatewayProtocol: gatewayProtocolDraft,
            gatewayNoKey: gatewayNoKeyDraft,
            gatewayEndpoint: detectedEndpoint,
          });
          return {
            settings: {
              modelProvider: "compatible",
              gatewayUrl: base,
              gatewayModel: cleanModel,
              gatewayProtocol: gatewayProtocolDraft,
              gatewayNoKey: gatewayNoKeyDraft,
              gatewayEndpoint: detectedEndpoint,
              consent: true,
            },
            ...(draftKey ? { gatewayKey: draftKey, gatewayBase: base } : {}),
          };
        },
        () => {
          if (draftKey) {
            setGatewayKeyInput("");
          }
          setNoticeState({ text: "", error: false });
        },
      );
    },
    [
      adapter,
      gatewayUrlInput,
      gatewayKeyInput,
      gatewayProtocolDraft,
      gatewayNoKeyDraft,
      gatewayEndpoints,
      savePatch,
    ],
  );

  const normalizeAsrApiDraft = () => {
    const base = gatewayBase(asrApiUrlRef.current?.value ?? asrApiUrlInput);
    return {
      base,
      key: asrApiNoKeyDraft ? "" : asrApiKeyInput.trim(),
      noKey: asrApiNoKeyDraft,
    };
  };

  const handleAsrProviderSelect = (nextProvider) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setAsrProviderDraft(nextProvider);
    setNoticeState({ text: "", error: false });
    void savePatch("asrProvider", async () => ({
      settings: { asrProvider: nextProvider },
    }));
  };

  const handleAsrPresetSelect = (preset) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const rawUrl = String(asrApiUrlRef.current?.value ?? asrApiUrlInput).trim();
    let normalizedCurrent = rawUrl;
    if (rawUrl) {
      try {
        normalizedCurrent = gatewayBase(rawUrl);
      } catch {
        normalizedCurrent = rawUrl;
      }
    }
    if (!preset) {
      const currentMatchesPreset = ASR_API_PRESETS.some((item) => item.url === normalizedCurrent);
      setAsrCustomActive(true);
      setAsrSelectedPresetId("");
      setAsrProviderDraft("api");
      setNoticeState({ text: "", error: false });
      if (currentMatchesPreset) {
        setAsrApiUrlInput("");
        setAsrApiModels([]);
        setAsrApiChoice("");
        setAsrApiModelInput("");
        void savePatch("asrApi", async () => ({
          settings: {
            asrProvider: "api",
            asrApiUrl: "",
            asrApiModel: "",
          },
        }));
      }
      asrApiUrlRef.current?.focus();
      return;
    }
    const urlChanged = normalizedCurrent !== preset.url;
    setAsrCustomActive(false);
    setAsrSelectedPresetId(preset.id);
    setAsrProviderDraft("api");
    setAsrApiUrlInput(preset.url);
    setAsrApiProtocolDraft(preset.protocol);
    setAsrApiNoKeyDraft(preset.noKey);
    setAsrApiModelInput(preset.defaultModel);
    setAsrApiModels((prev) =>
      !urlChanged && prev.includes(preset.defaultModel) ? prev : [preset.defaultModel],
    );
    setAsrApiChoice(preset.defaultModel);
    setAsrTestResult(IDLE_TEST_RESULT);
    setNoticeState({ text: "", error: false });
    void savePatch("asrApi", async () => ({
      settings: {
        asrProvider: "api",
        asrApiUrl: preset.url,
        asrApiProtocol: preset.protocol,
        asrApiModel: preset.defaultModel,
        asrApiNoKey: preset.noKey,
      },
    }));
  };

  const handleAsrProtocolSelect = (nextProtocol) => (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setAsrApiProtocolDraft(nextProtocol);
    const rawUrl = String(asrApiUrlRef.current?.value ?? asrApiUrlInput).trim();
    let base = "";
    if (rawUrl) {
      try {
        base = gatewayBase(rawUrl);
      } catch {
        base = "";
      }
    }
    void savePatch("asrApi", async () => ({
      settings: {
        asrProvider: "api",
        asrApiProtocol: nextProtocol,
        ...(base ? { asrApiUrl: base } : {}),
      },
    }));
  };

  const handleAsrApiNoKeyToggle = (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const checked = event.currentTarget.checked;
    setAsrApiNoKeyDraft(checked);
    const rawUrl = String(asrApiUrlRef.current?.value ?? asrApiUrlInput).trim();
    let base = "";
    if (rawUrl) {
      try {
        base = gatewayBase(rawUrl);
      } catch {
        base = "";
      }
    }
    const selectedModel =
      asrApiChoice === MANUAL_MODEL_VALUE ? asrApiModelInput.trim() : asrApiChoice;
    const modelOk = selectedModel && validGatewayModel(selectedModel);
    void savePatch("asrApi", async () => ({
      settings: {
        asrProvider: "api",
        asrApiNoKey: checked,
        ...(base ? { asrApiUrl: base } : {}),
        ...(base && modelOk ? { asrApiModel: selectedModel } : {}),
      },
    }));
  };

  const handleAsrApiKeyCommit = async (event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    const key = String(event.currentTarget?.value ?? asrApiKeyInput).trim();
    if (!key) {
      return;
    }
    setAsrKeyBusy(true);
    try {
      const base = gatewayBase(asrApiUrlRef.current?.value ?? asrApiUrlInput);
      const selectedModel =
        asrApiChoice === MANUAL_MODEL_VALUE ? asrApiModelInput.trim() : asrApiChoice;
      const modelOk = selectedModel && validGatewayModel(selectedModel);
      const patch = {
        asrProvider: "api",
        asrApiUrl: base,
        asrApiProtocol: asrApiProtocolDraft,
        asrApiNoKey: false,
        ...(modelOk ? { asrApiModel: selectedModel } : {}),
      };
      await savePatch(
        "asrApiKey",
        async () => ({
          settings: patch,
          asrApiKey: key,
          asrApiBase: base,
        }),
        () => {
          setAsrApiKeyInput("");
          setNoticeState({ text: "转写接口 Key 已保存", error: false });
        },
      );
    } catch (error) {
      setNoticeState({ text: error?.message || "转写接口地址格式无效", error: true });
    } finally {
      setAsrKeyBusy(false);
    }
  };

  const handleClearAsrApiKey = async (event) => {
    if (!event.isTrusted) {
      return;
    }
    try {
      const base = gatewayBase(asrApiUrlInput || currentRef.current.asrApiUrl);
      const res = await autoSaveRef.current({
        settings: {},
        clearAsrApiKey: true,
        asrApiBase: base,
      });
      hydrateSettings(res);
      setAsrApiKeyInput("");
      setAsrTestResult(IDLE_TEST_RESULT);
      setNoticeState({ text: "已清除转写接口 Key", error: false });
    } catch (error) {
      setNoticeState({ text: error?.message || "清除转写接口 Key 失败", error: true });
    }
  };

  const handleListAsrModels = async (event) => {
    if (!event.isTrusted || asrListing) {
      return;
    }
    asrListingRef.current = true;
    setAsrListing(true);
    setNoticeState({ text: "", error: false });
    try {
      const draft = normalizeAsrApiDraft();
      const authorize = adapter.authorizeAsrGateway || adapter.authorizeGateway;
      if (authorize && !(await authorize(draft.base))) {
        throw new Error("未获得该转写接口地址的访问权限");
      }
      if (!adapter.listAsrModels) {
        throw new Error("当前环境暂不支持拉取转写模型列表");
      }
      const data = await adapter.listAsrModels(draft);
      const models = Array.isArray(data?.models) ? data.models : [];
      setAsrApiModels(models);
      if (models.includes(asrApiModelInput)) {
        setAsrApiChoice(asrApiModelInput);
      } else if (models.length === 0) {
        setAsrApiChoice(MANUAL_MODEL_VALUE);
      } else {
        setAsrApiChoice("");
        setAsrApiModelInput("");
      }
      setNoticeState({
        text: models.length
          ? `已获取 ${models.length} 个可用模型（转写模型已置顶）`
          : "接口未返回模型列表，可手动填写模型名",
        error: false,
      });
    } catch (error) {
      setNoticeState({ text: error?.message || "获取转写模型列表失败", error: true });
    } finally {
      asrListingRef.current = false;
      setAsrListing(false);
    }
  };

  const handleTestAsrApi = async (event) => {
    if (!event.isTrusted || asrTestingRef.current) {
      return;
    }
    asrTestingRef.current = true;
    setAsrTesting(true);
    setAsrTestResult({ status: "testing", text: "正在发送示例语音测试转写…" });
    try {
      const base = gatewayBase(asrApiUrlRef.current?.value ?? asrApiUrlInput);
      const selectedModel = (
        asrApiChoice === MANUAL_MODEL_VALUE ? asrApiModelInput : asrApiChoice || asrApiModelInput
      ).trim();
      if (!validGatewayModel(selectedModel)) {
        throw new Error("请先选择或填写有效的转写模型名");
      }
      const authorize = adapter.authorizeAsrGateway || adapter.authorizeGateway;
      if (authorize && !(await authorize(base))) {
        throw new Error("未获得该转写接口地址的访问权限");
      }
      if (!adapter.testAsrApi) {
        throw new Error("当前环境暂不支持转写测试");
      }
      const draftKey = asrApiNoKeyDraft ? "" : asrApiKeyInput.trim();
      const data = await adapter.testAsrApi({
        base,
        protocol: asrApiProtocolDraft,
        model: selectedModel,
        noKey: asrApiNoKeyDraft,
        ...(draftKey ? { key: draftKey } : {}),
      });
      setAsrTestResult({
        status: "ok",
        text: formatAsrTestSuccess(data),
      });
    } catch (error) {
      setAsrTestResult({
        status: "error",
        text: error?.message || "转写接口测试失败",
      });
    } finally {
      asrTestingRef.current = false;
      setAsrTesting(false);
    }
  };

  const commitAsrModel = useCallback(
    async (modelId) => {
      const cleanModel = String(modelId || "").trim();
      if (!validGatewayModel(cleanModel)) {
        throw new Error("请填写有效的转写模型名");
      }
      const base = gatewayBase(asrApiUrlRef.current?.value ?? asrApiUrlInput);
      const authorize = adapter.authorizeAsrGateway || adapter.authorizeGateway;
      if (authorize && !(await authorize(base))) {
        throw new Error("未获得该转写接口地址的访问权限");
      }
      const draftKey = asrApiNoKeyDraft ? "" : asrApiKeyInput.trim();
      await savePatch(
        "asrApiModel",
        async () => {
          asrApiConfig({
            asrProvider: "api",
            asrApiUrl: base,
            asrApiProtocol: asrApiProtocolDraft,
            asrApiModel: cleanModel,
            asrApiNoKey: asrApiNoKeyDraft,
          });
          return {
            settings: {
              asrProvider: "api",
              asrApiUrl: base,
              asrApiProtocol: asrApiProtocolDraft,
              asrApiModel: cleanModel,
              asrApiNoKey: asrApiNoKeyDraft,
            },
            ...(draftKey ? { asrApiKey: draftKey, asrApiBase: base } : {}),
          };
        },
        () => {
          if (draftKey) {
            setAsrApiKeyInput("");
          }
          setNoticeState({ text: "", error: false });
        },
      );
    },
    [adapter, asrApiUrlInput, asrApiKeyInput, asrApiProtocolDraft, asrApiNoKeyDraft, savePatch],
  );

  const handleDownloadModel = async (event) => {
    if (!event.isTrusted || modelDownloading || !adapter.modelCache) {
      return;
    }
    const sourceId = modelSourceRef.current?.value || settings.asrModelSource || "biliskip";
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setModelDownloading(true);
    setModelProgress(0);
    let lastMessage = "";
    try {
      if (adapter.beforeModelDownload) {
        await adapter.beforeModelDownload(sourceId);
      }
      await adapter.modelCache.download(
        ({ loaded, total, message }) => {
          if (total > 0) {
            setModelProgress(Math.min(100, Math.round((loaded / total) * 100)));
          }
          if (message) {
            lastMessage = message;
            setModelStatus(message);
          }
        },
        controller.signal,
        sourceId,
      );
      setModelCached(true);
      if (!lastMessage) {
        setModelStatus("模型已缓存并通过校验");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setModelStatus(error?.message || "模型下载未完成");
      } else {
        setModelStatus("已取消模型下载");
      }
    } finally {
      downloadAbortRef.current = null;
      setModelDownloading(false);
    }
  };

  const handleExportCache = (event) => {
    if (!event.isTrusted) {
      return;
    }
    const blob = new Blob(
      [
        JSON.stringify(
          { version: 1, exportedAt: new Date().toISOString(), records: cacheData.records },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "biliskip-markers.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const handleClearCache = async (event) => {
    if (!event.isTrusted || !adapter.clearCache) {
      return;
    }
    if (!globalThis.confirm("确认清空本地缓存的广告标记与字幕？API Key 和设置会保留。")) {
      return;
    }
    try {
      await adapter.clearCache();
      await refreshCache();
      setNoticeState({ text: "本地缓存已清空", error: false });
    } catch (error) {
      setNoticeState({ text: error?.message || "清空缓存失败", error: true });
    }
  };

  const handleRetrySave = (event) => {
    if (!event.isTrusted) {
      return;
    }
    void Promise.all([...failedSavesRef.current.values()].map((item) => item.retry()));
  };

  const compatibleSelected = providerDraft === "compatible";
  const localOnly = Boolean(settings.localOnly);
  const keyStatusText = useMemo(() => {
    if (!ready) {
      return "";
    }
    const activeProvider = settings.modelProvider || "deepseek";
    if (providerDraft !== activeProvider) {
      return compatibleSelected
        ? gatewayNoKeyDraft
          ? "填写接口地址并选择模型即可使用"
          : "填写接口地址和 Key，再选择模型"
        : "DeepSeek Key 保存在本机专属存储";
    }
    if (settings.hasKey) {
      return compatibleSelected
        ? settings.gatewayNoKey
          ? "免 Key 自定义接口与模型已就绪"
          : "自定义接口 Key 与模型已就绪"
        : "DeepSeek Key 已配置";
    }
    if (compatibleSelected && gatewayNoKeyDraft) {
      return "免 Key 模式，请选择模型";
    }
    if (compatibleSelected && settings.hasGatewayKey) {
      return "接口 Key 已保存，请选择模型";
    }
    return localOnly
      ? "未配置模型 Key，当前仅读取本地记录"
      : "免 Key 模式，配置模型 Key 后可自行识别";
  }, [ready, providerDraft, settings, compatibleSelected, gatewayNoKeyDraft, localOnly]);

  const activePresetId = useMemo(() => {
    if (gatewayCustomActive) {
      return "";
    }
    let normalized = "";
    try {
      normalized = gatewayBase(gatewayUrlInput);
    } catch {
      return "";
    }
    const matched = GATEWAY_PRESETS.find(
      (preset) => preset.url === normalized && preset.protocol === gatewayProtocolDraft,
    );
    return matched ? matched.id : "";
  }, [gatewayCustomActive, gatewayUrlInput, gatewayProtocolDraft]);
  const isCloudPreset =
    compatibleSelected && Boolean(activePresetId) && activePresetId !== "ollama";
  const endpointFieldsExpanded = !isCloudPreset || gatewayEndpointOpen;

  const totalPages = Math.ceil(cacheData.records.length / cachePageSize);
  const clampedPage = Math.max(1, Math.min(cachePage, totalPages || 1));
  const visibleRecords = cacheData.records.slice(
    (clampedPage - 1) * cachePageSize,
    clampedPage * cachePageSize,
  );
  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];
  const asrPaused = asrAvailState.status === "checking" || asrAvailState.status === "unavailable";
  const gatewayUrlMatchesSaved = useMemo(() => {
    if (!settings.hasGatewayKey || !settings.gatewayUrl) {
      return false;
    }
    try {
      return gatewayBase(gatewayUrlInput) === settings.gatewayUrl;
    } catch {
      return false;
    }
  }, [settings.hasGatewayKey, settings.gatewayUrl, gatewayUrlInput]);
  const gatewayIsHttp = useMemo(() => isHttpGateway(gatewayUrlInput), [gatewayUrlInput]);
  const asrApiSelected = asrProviderDraft === "api";
  const asrApiIsHttp = useMemo(() => isHttpGateway(asrApiUrlInput), [asrApiUrlInput]);
  const asrUrlMatchesSaved = useMemo(() => {
    if (!settings.hasAsrApiKey || !settings.asrApiUrl) {
      return false;
    }
    try {
      return gatewayBase(asrApiUrlInput) === settings.asrApiUrl;
    } catch {
      return false;
    }
  }, [settings.hasAsrApiKey, settings.asrApiUrl, asrApiUrlInput]);
  const activeAsrPresetId = useMemo(() => {
    if (asrCustomActive) {
      return "";
    }
    let normalized = "";
    try {
      normalized = gatewayBase(asrApiUrlInput);
    } catch {
      return "";
    }
    const matches = ASR_API_PRESETS.filter(
      (preset) => preset.url === normalized && preset.protocol === asrApiProtocolDraft,
    );
    if (matches.length === 0) {
      return "";
    }
    if (matches.length === 1) {
      return matches[0].id;
    }
    const cleanModel = asrApiModelInput.trim();
    const byModel = matches.find((preset) => preset.defaultModel === cleanModel);
    if (byModel) {
      return byModel.id;
    }
    const bySelected = matches.find((preset) => preset.id === asrSelectedPresetId);
    return bySelected ? bySelected.id : matches[0].id;
  }, [asrCustomActive, asrApiUrlInput, asrApiProtocolDraft, asrApiModelInput, asrSelectedPresetId]);
  const asrApiStatusText = useMemo(() => {
    if (!ready) {
      return "";
    }
    const hasModel = Boolean(asrApiModelInput.trim());
    const hasUrl = Boolean(asrApiUrlInput.trim());
    if (settings.asrProvider === "api" && settings.asrReady) {
      return settings.asrApiNoKey ? "免 Key 转写接口与模型已就绪" : "转写接口 Key 与模型已就绪";
    }
    if (hasUrl && asrApiNoKeyDraft && !hasModel) {
      return "免 Key 模式，请选择或填写转写模型";
    }
    if (hasUrl && settings.hasAsrApiKey && !hasModel) {
      return "转写接口 Key 已保存，请选择或填写转写模型";
    }
    if (hasUrl && !asrApiNoKeyDraft && !settings.hasAsrApiKey) {
      return "请填写转写接口 Key 或开启无需 API Key";
    }
    return "选择快捷预设或填写转写接口地址与模型名";
  }, [ready, settings, asrApiUrlInput, asrApiModelInput, asrApiNoKeyDraft]);

  return (
    <div
      id="settings-panel"
      ref={rootRef}
      class={`bs-settings-root ${isDrawer ? "is-drawer" : "is-page"}`}
    >
      <div class="bs-settings-shell">
        {isDrawer ? (
          <>
            <header class="bs-drawer-top">
              <button
                id="back-to-video"
                type="button"
                class="bs-back-btn"
                onClick={(e) => {
                  if (e.isTrusted) {
                    adapter.onBack?.();
                  }
                }}
              >
                ← 当前视频
              </button>
              <span style={{ fontWeight: 600, fontSize: "12.5px" }}>设置</span>
              <div class="bs-save-state" style={{ marginLeft: "auto" }}>
                <span
                  id="settings-status"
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
                  onClick={handleRetrySave}
                >
                  重试
                </button>
              </div>
            </header>
            <nav class="bs-drawer-tabs" aria-label="设置分区">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  id={`jump-${item.id}`}
                  type="button"
                  class="bs-drawer-tab"
                  aria-current={activeTab === item.id ? "page" : undefined}
                  onClick={(e) => {
                    if (e.isTrusted) {
                      setActiveTab(item.id);
                    }
                  }}
                >
                  <Icon path={item.icon} />
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </>
        ) : (
          <aside class="bs-sidebar">
            <div class="bs-brand">
              <BrandLogo adapter={adapter} cls="bs-brand-logo" size={24} />
              <div>
                <div class="bs-brand-name">BiliSkip</div>
                <div class="bs-brand-ver">v{adapter.version || BUILD_VERSION}</div>
              </div>
            </div>
            <nav id="settings-nav" class="bs-nav" aria-label="设置分区">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  id={`nav-${item.id}`}
                  type="button"
                  class="bs-nav-item"
                  aria-current={activeTab === item.id ? "page" : undefined}
                  onClick={(e) => {
                    if (e.isTrusted) {
                      setActiveTab(item.id);
                    }
                  }}
                >
                  <Icon path={item.icon} />
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <ProjectLinks cls="bs-sidebar-links" />
          </aside>
        )}

        <div class="bs-main">
          {!isDrawer && (
            <header class="bs-pane-head">
              <div>
                <h1 class="bs-pane-title">{currentNav.label}</h1>
                <p class="bs-pane-sub">{currentNav.sub}</p>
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
                  onClick={handleRetrySave}
                >
                  重试保存
                </button>
              </div>
            </header>
          )}

          <p id="trial-status" class="bs-banner" hidden={!localOnly}>
            当前版本的识别结果仅保存在本机，不会上传到共享缓存；新识别需要配置模型 Key。
          </p>

          <form
            id="settings-form"
            class="bs-pane-body"
            onSubmit={(e) => {
              e.preventDefault();
              if (e.isTrusted) {
                e.currentTarget.ownerDocument?.activeElement?.blur?.();
              }
            }}
          >
            {/* 1. 常规与跳过 */}
            <section id="general-section" hidden={activeTab !== "general"}>
              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">自动跳过广告</div>
                  <div class="bs-row-desc">
                    自然播入广告时自动跳过；手动拖进广告默认停留并弹出提示条
                  </div>
                </div>
                <input
                  id={isDrawer ? "setting-autoSkip" : "auto-skip"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  checked={Boolean(settings.autoSkip)}
                  onChange={handleToggle("autoSkip")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">打开视频自动识别</div>
                  <div id="auto-analyze-hint" class="bs-row-desc">
                    {settings.hasKey
                      ? "仅处理当前观看的视频，命中缓存时不重复调用模型"
                      : compatibleSelected
                        ? "保存接口 Key 并选择模型后可开启自动识别"
                        : "配置 DeepSeek Key 后可开启自动识别"}
                  </div>
                </div>
                <input
                  id={isDrawer ? "setting-autoAnalyze" : "auto-analyze"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  disabled={!settings.hasKey}
                  checked={Boolean(settings.hasKey && settings.autoAnalyze)}
                  onChange={handleToggle("autoAnalyze")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">跳过短视频识别</div>
                  <div class="bs-row-desc">短于设定时长的视频直接跳过识别，节省接口额度</div>
                </div>
                <div class="bs-row-actions">
                  <div
                    id="short-minutes-row"
                    class="bs-muted"
                    data-muted={String(!settings.shortVideoExempt)}
                    style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                  >
                    <span style={{ fontSize: "12px", color: "var(--s-sub)" }}>少于</span>
                    <input
                      id="short-minutes"
                      ref={shortMinutesRef}
                      type="number"
                      class="bs-num"
                      min="0"
                      max="180"
                      step="0.1"
                      required
                      aria-label="跳过短视频时长（分钟）"
                      value={shortMinutesInput}
                      onInput={(e) => setShortMinutesInput(e.currentTarget.value)}
                      onChange={handleNumberBlurOrChange(
                        "shortVideoMinutes",
                        shortMinutesRef,
                        0,
                        180,
                      )}
                    />
                    <span style={{ fontSize: "12px", color: "var(--s-sub)" }}>分钟</span>
                  </div>
                  <input
                    id={isDrawer ? "setting-shortVideoExempt" : "short-exempt"}
                    type="checkbox"
                    role="switch"
                    class="bs-switch"
                    checked={Boolean(settings.shortVideoExempt)}
                    onChange={handleToggle("shortVideoExempt")}
                  />
                </div>
              </div>

              <div class="bs-field-stack">
                <div class="bs-row-text">
                  <div class="bs-row-title">识别白名单</div>
                  <div class="bs-row-desc">
                    每行一个 UP 主或合集的数字 ID /
                    链接；命中后跳过转写与模型识别，有官方字幕时仍比对公共结果
                  </div>
                </div>
                <textarea
                  id={isDrawer ? "setting-whitelist" : "whitelist"}
                  class="bs-textarea"
                  rows="4"
                  spellcheck="false"
                  placeholder={
                    "UP 主：12345678\n合集：https://www.bilibili.com/video/BV1xx411c7mD?sid=1234"
                  }
                  value={whitelistInput}
                  onInput={(e) => setWhitelistInput(e.currentTarget.value)}
                  onBlur={handleWhitelistBlur}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">界面外观</div>
                  <div class="bs-row-desc">同时应用于设置页与视频面板</div>
                </div>
                <div class="bs-seg" role="group" aria-label="界面外观">
                  {[
                    ["auto", "跟随系统"],
                    ["light", "浅色"],
                    ["dark", "深色"],
                  ].map(([val, label]) => (
                    <button
                      key={val}
                      id={`theme-${val}`}
                      type="button"
                      class="bs-seg-btn"
                      aria-pressed={(settings.theme || "auto") === val ? "true" : "false"}
                      onClick={handleThemeChange(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* 2. AI 模型 */}
            <section id="model-section" hidden={activeTab !== "model"}>
              <div class="bs-field-stack">
                <div class="bs-row-text">
                  <div class="bs-row-title">AI 服务商</div>
                  <div class="bs-row-desc">识别时发送视频标题与字幕，Key 仅保存在本机</div>
                </div>
                <div class="bs-preset-grid" role="group" aria-label="AI 服务商">
                  <button
                    id="preset-deepseek"
                    type="button"
                    class="bs-preset-chip"
                    aria-pressed={!compatibleSelected ? "true" : "false"}
                    onClick={(e) => {
                      if (e.isTrusted) {
                        handleProviderSelect("deepseek");
                      }
                    }}
                  >
                    <ProviderIcon id="deepseek" />
                    <span>DeepSeek</span>
                  </button>
                  {GATEWAY_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      id={`preset-${preset.id}`}
                      type="button"
                      class="bs-preset-chip"
                      aria-pressed={
                        compatibleSelected && activePresetId === preset.id ? "true" : "false"
                      }
                      onClick={handlePresetSelect(preset)}
                    >
                      <ProviderIcon id={preset.id} />
                      <span>{preset.label}</span>
                    </button>
                  ))}
                  <button
                    id="preset-custom"
                    type="button"
                    class="bs-preset-chip"
                    aria-pressed={compatibleSelected && activePresetId === "" ? "true" : "false"}
                    onClick={handlePresetSelect(null)}
                  >
                    <ProviderIcon id="custom" />
                    <span>自定义</span>
                  </button>
                </div>
                <select
                  id="provider"
                  aria-label="AI 服务商"
                  hidden
                  value={providerDraft}
                  onChange={(e) => {
                    if (e.isTrusted) {
                      handleProviderSelect(e.currentTarget.value);
                    }
                  }}
                >
                  <option value="deepseek">DeepSeek</option>
                  <option value="compatible">兼容接口</option>
                </select>
              </div>

              <div id="deepseek-fields" class="bs-field-stack" hidden={compatibleSelected}>
                {isDrawer ? (
                  <div class="bs-field">
                    <div class="bs-input-row bs-input-row-wrap">
                      <button
                        id="configure-key"
                        type="button"
                        class="bs-btn"
                        onClick={handleConfigureKeyPrompt}
                      >
                        配置 / 更换 Key
                      </button>
                      <button
                        id="test-deepseek"
                        type="button"
                        class="bs-btn"
                        disabled={deepseekTesting}
                        onClick={handleTestDeepSeek}
                      >
                        {deepseekTesting ? "测试中…" : "测试识别"}
                      </button>
                      <button
                        id="clear-key"
                        type="button"
                        class="bs-btn"
                        onClick={handleClearDeepSeekKey}
                      >
                        清除 Key
                      </button>
                    </div>
                    <div
                      id="deepseek-test-result"
                      role="status"
                      aria-live="polite"
                      class="bs-test-result"
                      data-state={deepseekTestResult.status}
                      hidden={!deepseekTestResult.text}
                    >
                      {deepseekTestResult.text}
                    </div>
                    <div class="bs-row-desc" style={{ marginTop: "6px" }}>
                      Key 保存在油猴专属存储，按 DeepSeek 官网用量计费
                    </div>
                  </div>
                ) : (
                  <div class="bs-field">
                    <label for="api-key">DeepSeek API Key</label>
                    <div class="bs-input-row bs-input-row-wrap">
                      <input
                        id="api-key"
                        type="password"
                        class="bs-input"
                        autocomplete="off"
                        spellcheck={false}
                        placeholder="留空保留已保存的 Key"
                        value={apiKeyInput}
                        onInput={(e) => {
                          setApiKeyInput(e.currentTarget.value);
                          setDeepseekTestResult(IDLE_TEST_RESULT);
                        }}
                        onChange={handleApiKeyChange}
                      />
                      <button
                        id="test-deepseek"
                        type="button"
                        class="bs-btn"
                        disabled={deepseekTesting}
                        onClick={handleTestDeepSeek}
                      >
                        {deepseekTesting ? "测试中…" : "测试识别"}
                      </button>
                      <button
                        id="clear-key"
                        type="button"
                        class="bs-btn"
                        onClick={handleClearDeepSeekKey}
                      >
                        清除 Key
                      </button>
                    </div>
                    <div
                      id="deepseek-test-result"
                      role="status"
                      aria-live="polite"
                      class="bs-test-result"
                      data-state={deepseekTestResult.status}
                      hidden={!deepseekTestResult.text}
                    >
                      {deepseekTestResult.text}
                    </div>
                    <div class="bs-row-desc" style={{ marginTop: "6px" }}>
                      按 DeepSeek 官网实际用量计费，建议创建专用限额 Key
                    </div>
                  </div>
                )}
              </div>

              <div id="gateway-fields" class="bs-field-stack" hidden={!compatibleSelected}>
                <div
                  class={
                    isCloudPreset ? "bs-endpoint-group is-collapsed-tail" : "bs-endpoint-group"
                  }
                >
                  <button
                    id="gateway-endpoint-toggle"
                    type="button"
                    class="bs-disclosure-toggle"
                    hidden={!isCloudPreset}
                    aria-expanded={endpointFieldsExpanded ? "true" : "false"}
                    aria-controls="gateway-endpoint-fields"
                    onClick={(e) => {
                      if (e.isTrusted) {
                        setGatewayEndpointOpen((prev) => !prev);
                      }
                    }}
                  >
                    <span class="bs-disclosure-left">
                      <svg
                        class="bs-disclosure-chevron"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path d="M6 3.5 10.5 8 6 12.5" />
                      </svg>
                      <span>自定义接口地址与协议</span>
                    </span>
                    <span class="bs-disclosure-meta">
                      {gatewayProtocolDraft === "anthropic" ? "Anthropic" : "OpenAI 兼容"}
                    </span>
                  </button>
                  <div
                    id="gateway-endpoint-fields"
                    class={isCloudPreset ? "bs-disclosure-body" : "bs-endpoint-direct"}
                    hidden={!endpointFieldsExpanded}
                  >
                    <div class="bs-field">
                      <label>接口协议</label>
                      <div class="bs-protocol-group" role="group" aria-label="接口协议">
                        <button
                          id="gateway-protocol-openai"
                          type="button"
                          class="bs-protocol-btn"
                          aria-pressed={gatewayProtocolDraft === "openai" ? "true" : "false"}
                          onClick={handleProtocolSelect("openai")}
                        >
                          OpenAI 兼容
                        </button>
                        <button
                          id="gateway-protocol-anthropic"
                          type="button"
                          class="bs-protocol-btn"
                          aria-pressed={gatewayProtocolDraft === "anthropic" ? "true" : "false"}
                          onClick={handleProtocolSelect("anthropic")}
                        >
                          Anthropic
                        </button>
                      </div>
                      <div class="bs-row-desc" style={{ marginTop: "5px" }}>
                        OpenAI 协议支持 Chat 与 Responses 自动适配，Anthropic 使用 Messages 接口
                      </div>
                    </div>
                    <div class="bs-field">
                      <label for="gateway-url">接口地址（Base URL，以 /v1 结尾）</label>
                      <input
                        id="gateway-url"
                        ref={gatewayUrlRef}
                        type="text"
                        class="bs-input"
                        placeholder="https://api.openai.com/v1 或 http://192.168.1.10:3000/v1"
                        value={gatewayUrlInput}
                        onInput={(e) => {
                          setGatewayCustomActive(false);
                          setGatewayUrlInput(e.currentTarget.value);
                        }}
                        onChange={(e) => {
                          if (!e.isTrusted || !readyRef.current) {
                            return;
                          }
                          const raw = e.currentTarget.value;
                          setGatewayUrlInput(raw);
                          if (!raw.trim()) {
                            setGatewayCustomActive(true);
                            setGatewayModels([]);
                            setGatewayEndpoints({});
                            setGatewayChoice("");
                            setGatewayModelInput("");
                            setNoticeState({ text: "", error: false });
                            void savePatch("gateway", async () => ({
                              settings: {
                                modelProvider: "compatible",
                                gatewayUrl: "",
                                gatewayModel: "",
                                gatewayEndpoint: "",
                              },
                            }));
                            return;
                          }
                          try {
                            const base = gatewayBase(raw);
                            setNoticeState({ text: "", error: false });
                            void savePatch("gateway", async () => ({
                              settings: {
                                modelProvider: "compatible",
                                gatewayUrl: base,
                                gatewayModel: gatewayModelInput.trim(),
                                gatewayProtocol: gatewayProtocolDraft,
                                gatewayNoKey: gatewayNoKeyDraft,
                                gatewayEndpoint: "",
                              },
                            }));
                          } catch {
                            // Incomplete URL; keep draft until valid.
                          }
                        }}
                      />
                      <div
                        id="gateway-http-hint"
                        class="bs-row-desc"
                        style={{ marginTop: "6px" }}
                        hidden={!gatewayIsHttp}
                      >
                        {gatewayNoKeyDraft
                          ? "当前为 HTTP 明文连接，建议仅用于本机或内网自部署服务"
                          : "当前为 HTTP 明文连接，API Key 会明文传输，建议仅用于本机或内网自部署服务"}
                      </div>
                    </div>
                  </div>
                </div>
                <div class="bs-field" style={{ order: 1 }}>
                  <div class="bs-field-head">
                    <label for="gateway-key" style={{ marginBottom: 0 }}>
                      API Key
                    </label>
                    <label class="bs-inline-switch" for="gateway-no-key">
                      <span>无需 API Key</span>
                      <input
                        id="gateway-no-key"
                        type="checkbox"
                        role="switch"
                        class="bs-switch"
                        checked={gatewayNoKeyDraft}
                        onChange={handleGatewayNoKeyToggle}
                      />
                    </label>
                  </div>
                  <div class="bs-input-row" hidden={gatewayNoKeyDraft}>
                    <input
                      id="gateway-key"
                      type="password"
                      class="bs-input"
                      autocomplete="off"
                      placeholder={
                        settings.hasGatewayKey ? "已保存，留空保留" : "填完后移开焦点自动保存"
                      }
                      value={gatewayKeyInput}
                      onInput={(e) => setGatewayKeyInput(e.currentTarget.value)}
                      onChange={handleGatewayKeyCommit}
                    />
                    <button
                      id="clear-gateway-key"
                      type="button"
                      class="bs-btn"
                      disabled={!gatewayUrlMatchesSaved || gatewayKeyBusy}
                      onClick={handleClearGatewayKey}
                    >
                      清除 Key
                    </button>
                  </div>
                  <div id="gateway-no-key-hint" class="bs-row-desc" hidden={!gatewayNoKeyDraft}>
                    当前接口免 Key 调用（适用于 Ollama 等本地服务），请求不附带认证头
                  </div>
                </div>
                <div class="bs-field" style={{ order: 2 }}>
                  <label for="gateway-choices">选择模型</label>
                  <div class="bs-input-row bs-model-row">
                    <select
                      id="gateway-choices"
                      class="bs-input"
                      value={gatewayChoice}
                      onChange={(e) => {
                        if (!e.isTrusted) {
                          return;
                        }
                        const val = e.currentTarget.value;
                        setGatewayChoice(val);
                        setGatewayTestResult(IDLE_TEST_RESULT);
                        if (val === MANUAL_MODEL_VALUE) {
                          setGatewayModelInput("");
                        } else if (val) {
                          setGatewayModelInput(val);
                          void commitGatewayModel(val).catch((err) =>
                            setNoticeState({ text: err.message, error: true }),
                          );
                        }
                      }}
                    >
                      <option value="">请选择模型</option>
                      {gatewayModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      <option value={MANUAL_MODEL_VALUE}>手动填写模型 ID</option>
                    </select>
                    <div class="bs-model-actions">
                      <button
                        id="list-gateway"
                        type="button"
                        class="bs-btn"
                        disabled={gatewayListing}
                        onClick={handleListGatewayModels}
                      >
                        {gatewayListing ? "获取中…" : "获取模型列表"}
                      </button>
                      <button
                        id="test-gateway"
                        type="button"
                        class="bs-btn"
                        disabled={gatewayTesting}
                        onClick={handleTestGateway}
                      >
                        {gatewayTesting ? "测试中…" : "测试识别"}
                      </button>
                    </div>
                  </div>
                  <input
                    id="gateway-model"
                    type="text"
                    class="bs-input"
                    style={{ marginTop: "6px" }}
                    aria-label="手动填写模型 ID"
                    placeholder="例如 gpt-4.1-mini 或 deepseek-chat"
                    hidden={gatewayChoice !== MANUAL_MODEL_VALUE}
                    value={gatewayModelInput}
                    onInput={(e) => {
                      setGatewayModelInput(e.currentTarget.value);
                      setGatewayTestResult(IDLE_TEST_RESULT);
                    }}
                    onChange={(e) => {
                      if (!e.isTrusted) {
                        return;
                      }
                      void commitGatewayModel(e.currentTarget.value).catch((err) =>
                        setNoticeState({ text: err.message, error: true }),
                      );
                    }}
                  />
                  <div
                    id="gateway-test-result"
                    role="status"
                    aria-live="polite"
                    class="bs-test-result"
                    data-state={gatewayTestResult.status}
                    hidden={!gatewayTestResult.text}
                  >
                    {gatewayTestResult.text}
                  </div>
                </div>
                <div class="bs-row-desc" style={{ order: 4 }}>
                  开启共享后可复用线上缓存，并可上传脱敏广告区间（不上传接口地址与 Key）
                </div>
              </div>

              <div
                id={isDrawer ? "key-state" : "key-status"}
                class="bs-row-desc"
                style={{ padding: "8px 0 2px" }}
              >
                {keyStatusText}
              </div>
            </section>

            {/* 3. 共享与转写 */}
            <section id="assist-section" hidden={activeTab !== "assist"}>
              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">查询线上共享缓存</div>
                  <div class="bs-row-desc">优先复用社区已有标记，命中时无需调用 AI 模型</div>
                </div>
                <input
                  id={isDrawer ? "setting-sharedRead" : "shared-read"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  disabled={localOnly}
                  checked={Boolean(settings.sharedRead)}
                  onChange={handleToggle("sharedRead")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">允许上传广告标记</div>
                  <div class="bs-row-desc">
                    将通过校验的广告区间分享给其他用户（仅上传时间段与模型名）
                  </div>
                </div>
                <input
                  id={isDrawer ? "setting-sharedUpload" : "shared-upload"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  disabled={localOnly}
                  checked={Boolean(settings.sharedUpload)}
                  onChange={handleToggle("sharedUpload")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">识别完成后自动上传</div>
                  <div id="auto-upload-hint" class="bs-row-desc">
                    {localOnly
                      ? "当前结果仅保存在本机"
                      : settings.sharedUpload
                        ? "先保存在本机，再自动提交到共享缓存"
                        : "需先开启「允许上传广告标记」"}
                  </div>
                </div>
                <input
                  id={isDrawer ? "setting-autoUpload" : "auto-upload"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  disabled={!settings.sharedUpload || localOnly}
                  checked={Boolean(settings.autoUpload)}
                  onChange={handleToggle("autoUpload")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">无字幕时语音转写</div>
                  <div class="bs-row-desc">
                    {asrApiSelected
                      ? "视频没有自带字幕时调用转写 API 生成字幕，无需下载本地模型"
                      : "视频没有自带字幕时在本机转写音频，首次需下载约 239 MB 模型"}
                  </div>
                </div>
                <input
                  id={isDrawer ? "setting-asrEnabled" : "asr-enabled"}
                  type="checkbox"
                  role="switch"
                  class="bs-switch"
                  disabled={!asrApiSelected && asrPaused}
                  checked={Boolean(settings.asrEnabled)}
                  onChange={handleToggle("asrEnabled")}
                />
              </div>

              <div class="bs-row">
                <div class="bs-row-text">
                  <div class="bs-row-title">转写方式</div>
                  <div class="bs-row-desc">本地离线使用 CPU 运行，API 接口可连接云端或本地服务</div>
                </div>
                <div class="bs-seg" role="group" aria-label="转写方式">
                  <button
                    id="asr-provider-local"
                    type="button"
                    class="bs-seg-btn"
                    aria-pressed={!asrApiSelected ? "true" : "false"}
                    onClick={handleAsrProviderSelect("local")}
                  >
                    本地离线（CPU）
                  </button>
                  <button
                    id="asr-provider-api"
                    type="button"
                    class="bs-seg-btn"
                    aria-pressed={asrApiSelected ? "true" : "false"}
                    onClick={handleAsrProviderSelect("api")}
                  >
                    API 接口
                  </button>
                </div>
              </div>

              <div id="asr-local-fields" class="bs-field-stack" hidden={asrApiSelected}>
                <div id="model-status" role="status" class="bs-row-desc">
                  {modelStatus}
                </div>
                {isDrawer && (
                  <div
                    id="asr-resource-status"
                    role="status"
                    data-state={asrAvailState.status}
                    class="bs-row-desc"
                  >
                    {asrAvailState.message}
                  </div>
                )}
                <progress
                  id="model-download-progress"
                  class="bs-progress"
                  max="100"
                  value={modelProgress}
                  hidden={!modelDownloading && modelProgress === 0}
                  aria-label="模型下载进度"
                />
                <div class="bs-input-row" style={{ flexWrap: "wrap" }}>
                  <fieldset
                    id="asr-resource-controls"
                    disabled={asrPaused}
                    style={{
                      border: 0,
                      padding: 0,
                      margin: 0,
                      display: "inline-flex",
                      gap: "6px",
                    }}
                  >
                    <button
                      id="download-model"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      disabled={modelDownloading || asrPaused}
                      onClick={handleDownloadModel}
                    >
                      {modelDownloading ? "下载中…" : modelCached ? "校验已缓存模型" : "下载模型"}
                    </button>
                    <button
                      id="cancel-model-download"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      hidden={!modelDownloading}
                      onClick={(e) => {
                        if (e.isTrusted) {
                          downloadAbortRef.current?.abort();
                        }
                      }}
                    >
                      取消下载
                    </button>
                  </fieldset>
                  <button
                    id="check-model-cache"
                    type="button"
                    class="bs-btn bs-btn-sm"
                    onClick={(e) => {
                      if (e.isTrusted) {
                        void checkModelCache();
                      }
                    }}
                  >
                    检查缓存
                  </button>
                  {isDrawer && (
                    <button
                      id="check-asr-resources"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      disabled={asrAvailState.status === "checking"}
                      onClick={(e) => {
                        if (e.isTrusted) {
                          checkAsrResources();
                        }
                      }}
                    >
                      {asrAvailState.status === "unavailable" ? "重新检查资源" : "检查转写资源"}
                    </button>
                  )}
                </div>
              </div>

              <div id="asr-api-fields" class="bs-field-stack" hidden={!asrApiSelected}>
                <div class="bs-field">
                  <label>常用转写服务商快捷预设</label>
                  <div class="bs-preset-grid" role="group" aria-label="常用转写服务商预设">
                    {ASR_API_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        id={`asr-preset-${preset.id}`}
                        type="button"
                        class="bs-preset-chip"
                        aria-pressed={activeAsrPresetId === preset.id ? "true" : "false"}
                        onClick={handleAsrPresetSelect(preset)}
                      >
                        <ProviderIcon id={preset.id} />
                        <span>{preset.label}</span>
                      </button>
                    ))}
                    <button
                      id="asr-preset-custom"
                      type="button"
                      class="bs-preset-chip"
                      aria-pressed={activeAsrPresetId === "" ? "true" : "false"}
                      onClick={handleAsrPresetSelect(null)}
                    >
                      <ProviderIcon id="custom" />
                      <span>自定义</span>
                    </button>
                  </div>
                </div>
                <div class="bs-field">
                  <label>接口协议</label>
                  <div class="bs-protocol-group" role="group" aria-label="转写接口协议">
                    <button
                      id="asr-protocol-openai-audio"
                      type="button"
                      class="bs-protocol-btn"
                      aria-pressed={asrApiProtocolDraft === "openai_audio" ? "true" : "false"}
                      onClick={handleAsrProtocolSelect("openai_audio")}
                    >
                      OpenAI Audio
                    </button>
                    <button
                      id="asr-protocol-chat-audio"
                      type="button"
                      class="bs-protocol-btn"
                      aria-pressed={asrApiProtocolDraft === "chat_audio" ? "true" : "false"}
                      onClick={handleAsrProtocolSelect("chat_audio")}
                    >
                      Chat Audio
                    </button>
                  </div>
                  <div class="bs-row-desc" style={{ marginTop: "5px" }}>
                    OpenAI Audio 使用 /audio/transcriptions，Chat Audio 使用 /chat/completions
                  </div>
                </div>
                <div class="bs-field">
                  <label for="asr-api-url">接口地址（Base URL，以 /v1 结尾）</label>
                  <input
                    id="asr-api-url"
                    ref={asrApiUrlRef}
                    type="text"
                    class="bs-input"
                    placeholder="http://127.0.0.1:8000/v1 或 https://api.openai.com/v1"
                    value={asrApiUrlInput}
                    onInput={(e) => {
                      setAsrCustomActive(false);
                      setAsrApiUrlInput(e.currentTarget.value);
                    }}
                    onChange={(e) => {
                      if (!e.isTrusted || !readyRef.current) {
                        return;
                      }
                      const raw = e.currentTarget.value;
                      setAsrApiUrlInput(raw);
                      if (!raw.trim()) {
                        setAsrCustomActive(true);
                        setAsrSelectedPresetId("");
                        setAsrApiModels([]);
                        setAsrApiChoice("");
                        setAsrApiModelInput("");
                        setNoticeState({ text: "", error: false });
                        void savePatch("asrApi", async () => ({
                          settings: {
                            asrProvider: "api",
                            asrApiUrl: "",
                            asrApiModel: "",
                          },
                        }));
                        return;
                      }
                      try {
                        const base = gatewayBase(raw);
                        setNoticeState({ text: "", error: false });
                        void savePatch("asrApi", async () => ({
                          settings: {
                            asrProvider: "api",
                            asrApiUrl: base,
                            asrApiModel: asrApiModelInput.trim(),
                            asrApiProtocol: asrApiProtocolDraft,
                            asrApiNoKey: asrApiNoKeyDraft,
                          },
                        }));
                      } catch {
                        // Incomplete URL; keep draft until valid.
                      }
                    }}
                  />
                  <div
                    id="asr-http-hint"
                    class="bs-row-desc"
                    style={{ marginTop: "6px" }}
                    hidden={!asrApiIsHttp}
                  >
                    {asrApiNoKeyDraft
                      ? "当前为 HTTP 明文连接，建议仅用于本机或内网自部署服务"
                      : "当前为 HTTP 明文连接，API Key 会明文传输，建议仅用于本机或内网自部署服务"}
                  </div>
                </div>
                <div class="bs-field">
                  <div class="bs-field-head">
                    <label for="asr-api-key" style={{ marginBottom: 0 }}>
                      API Key
                    </label>
                    <label class="bs-inline-switch" for="asr-api-no-key">
                      <span>无需 API Key</span>
                      <input
                        id="asr-api-no-key"
                        type="checkbox"
                        role="switch"
                        class="bs-switch"
                        checked={asrApiNoKeyDraft}
                        onChange={handleAsrApiNoKeyToggle}
                      />
                    </label>
                  </div>
                  <div class="bs-input-row" hidden={asrApiNoKeyDraft}>
                    <input
                      id="asr-api-key"
                      type="password"
                      class="bs-input"
                      autocomplete="off"
                      placeholder={
                        settings.hasAsrApiKey ? "已保存，留空保留" : "填完后移开焦点自动保存"
                      }
                      value={asrApiKeyInput}
                      onInput={(e) => setAsrApiKeyInput(e.currentTarget.value)}
                      onChange={handleAsrApiKeyCommit}
                    />
                    <button
                      id="clear-asr-api-key"
                      type="button"
                      class="bs-btn"
                      disabled={!asrUrlMatchesSaved || asrKeyBusy}
                      onClick={handleClearAsrApiKey}
                    >
                      清除 Key
                    </button>
                  </div>
                  <div id="asr-api-no-key-hint" class="bs-row-desc" hidden={!asrApiNoKeyDraft}>
                    当前接口免 Key 调用（适用于本地 vLLM 等服务），请求不附带认证头
                  </div>
                </div>
                <div class="bs-field">
                  <label for="asr-api-choices">选择模型</label>
                  <div class="bs-input-row bs-model-row">
                    <select
                      id="asr-api-choices"
                      class="bs-input"
                      value={asrApiChoice}
                      onChange={(e) => {
                        if (!e.isTrusted) {
                          return;
                        }
                        const val = e.currentTarget.value;
                        setAsrApiChoice(val);
                        setAsrTestResult(IDLE_TEST_RESULT);
                        if (val === MANUAL_MODEL_VALUE) {
                          setAsrApiModelInput("");
                        } else if (val) {
                          setAsrApiModelInput(val);
                          void commitAsrModel(val).catch((err) =>
                            setNoticeState({ text: err.message, error: true }),
                          );
                        }
                      }}
                    >
                      <option value="">请选择模型</option>
                      {asrApiModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      <option value={MANUAL_MODEL_VALUE}>手动填写模型名</option>
                    </select>
                    <div class="bs-model-actions">
                      <button
                        id="list-asr-models"
                        type="button"
                        class="bs-btn"
                        disabled={asrListing}
                        onClick={handleListAsrModels}
                      >
                        {asrListing ? "获取中…" : "获取模型列表"}
                      </button>
                      <button
                        id="test-asr-api"
                        type="button"
                        class="bs-btn"
                        disabled={asrTesting}
                        onClick={handleTestAsrApi}
                      >
                        {asrTesting ? "测试中…" : "测试转写"}
                      </button>
                    </div>
                  </div>
                  <input
                    id="asr-api-model"
                    type="text"
                    class="bs-input"
                    style={{ marginTop: "6px" }}
                    aria-label="手动填写转写模型名"
                    placeholder="例如 Qwen/Qwen3-ASR-0.6B 或 whisper-large-v3-turbo"
                    hidden={asrApiChoice !== MANUAL_MODEL_VALUE}
                    value={asrApiModelInput}
                    onInput={(e) => {
                      setAsrApiModelInput(e.currentTarget.value);
                      setAsrTestResult(IDLE_TEST_RESULT);
                    }}
                    onChange={(e) => {
                      if (!e.isTrusted) {
                        return;
                      }
                      void commitAsrModel(e.currentTarget.value).catch((err) =>
                        setNoticeState({ text: err.message, error: true }),
                      );
                    }}
                  />
                  <div
                    id="asr-test-result"
                    role="status"
                    aria-live="polite"
                    class="bs-test-result"
                    data-state={asrTestResult.status}
                    hidden={!asrTestResult.text}
                  >
                    {asrTestResult.text}
                  </div>
                </div>
                <div id="asr-api-status" class="bs-row-desc">
                  {asrApiStatusText}
                </div>
              </div>

              <div style={{ paddingTop: "10px" }}>
                <button
                  type="button"
                  class="bs-btn bs-btn-sm bs-btn-ghost"
                  aria-expanded={String(showAdvanced)}
                  onClick={(e) => {
                    if (e.isTrusted) {
                      setShowAdvanced((prev) => !prev);
                    }
                  }}
                >
                  {showAdvanced
                    ? "收起高级选项"
                    : "展开高级选项（共享域名、转写并发、下载源、旧版阈值、预读与白名单）"}
                </button>

                <div class="bs-adv-box" hidden={!showAdvanced}>
                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">上传转写字幕用于准确度评估</div>
                      <div class="bs-row-desc">独立于广告标记上传</div>
                    </div>
                    <input
                      id={isDrawer ? "setting-asrUpload" : "asr-upload"}
                      type="checkbox"
                      role="switch"
                      class="bs-switch"
                      disabled={localOnly}
                      checked={Boolean(settings.asrUpload)}
                      onChange={handleToggle("asrUpload")}
                    />
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">转写 CPU 并发数</div>
                      <div class="bs-row-desc">每路约占 512 MB 内存</div>
                    </div>
                    <select
                      id="asr-concurrency"
                      class="bs-input"
                      style={{ width: "84px" }}
                      disabled={asrPaused}
                      value={String(settings.asrConcurrency ?? 2)}
                      onChange={(e) => {
                        if (!e.isTrusted || !readyRef.current) {
                          return;
                        }
                        const num = Number(e.currentTarget.value);
                        setSettings((prev) => ({ ...prev, asrConcurrency: num }));
                        void savePatch("asrConcurrency", async () => ({
                          settings: { asrConcurrency: num },
                        }));
                      }}
                    >
                      {[1, 2, 4, 6, 8].map((n) => (
                        <option key={n} value={String(n)}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">模型下载源</div>
                      <div class="bs-row-desc">校验 SHA-256 后跨源复用</div>
                    </div>
                    <select
                      id="model-source"
                      ref={modelSourceRef}
                      class="bs-input"
                      style={{ width: "148px" }}
                      disabled={asrPaused}
                      value={settings.asrModelSource || "biliskip"}
                      onChange={(e) => {
                        if (!e.isTrusted || !readyRef.current) {
                          return;
                        }
                        const val = e.currentTarget.value;
                        setSettings((prev) => ({ ...prev, asrModelSource: val }));
                        void savePatch("asrModelSource", async () => {
                          if (adapter.beforeModelDownload) {
                            await adapter.beforeModelDownload(val);
                          }
                          return { settings: { asrModelSource: val } };
                        });
                      }}
                    >
                      <option value="biliskip">BiliSkip 本站</option>
                      <option value="hf-mirror">HF-Mirror 镜像</option>
                      <option value="huggingface">Hugging Face 原站</option>
                    </select>
                  </div>

                  {!isDrawer && (
                    <>
                      <div class="bs-field" style={{ paddingTop: "10px" }}>
                        <label for="shared-url">自定义共享服务地址</label>
                        <input
                          id="shared-url"
                          type="url"
                          class="bs-input"
                          disabled={localOnly}
                          placeholder="https://biliskipad.bakapiano.com"
                          value={sharedUrlInput}
                          onInput={(e) => setSharedUrlInput(e.currentTarget.value)}
                          onChange={(e) => {
                            if (!e.isTrusted || !readyRef.current) {
                              return;
                            }
                            const raw = e.currentTarget.value.trim();
                            void savePatch("sharedBaseUrl", async () => {
                              const origin = sharedOrigin(raw);
                              if (
                                adapter.authorizeShared &&
                                !(await adapter.authorizeShared(origin))
                              ) {
                                throw new Error("共享域名授权尚未完成，请重试");
                              }
                              return { settings: { sharedBaseUrl: origin } };
                            });
                          }}
                        />
                      </div>

                      <div class="bs-field" style={{ paddingTop: "10px" }}>
                        <label for="shared-token">共享服务访问令牌（可选）</label>
                        <input
                          id="shared-token"
                          type="password"
                          class="bs-input"
                          disabled={localOnly}
                          autocomplete="off"
                          placeholder={
                            settings.hasSharedToken
                              ? "共享令牌已配置，留空保留"
                              : "可选，与 DeepSeek Key 独立"
                          }
                          value={sharedTokenInput}
                          onInput={(e) => setSharedTokenInput(e.currentTarget.value)}
                          onChange={(e) => {
                            if (!e.isTrusted || !readyRef.current) {
                              return;
                            }
                            const val = e.currentTarget.value.trim();
                            if (!val) {
                              return;
                            }
                            void savePatch(
                              "sharedToken",
                              async () => ({ settings: {}, sharedToken: val }),
                              () => setSharedTokenInput(""),
                            );
                          }}
                        />
                      </div>
                    </>
                  )}

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">旧版缓存自评分阈值</div>
                      <div class="bs-row-desc">仅用于兼容旧版共享缓存（0.75 至 1.00）</div>
                    </div>
                    <input
                      id={isDrawer ? "confidence" : "threshold"}
                      ref={thresholdRef}
                      type="number"
                      class="bs-num"
                      min="0.75"
                      max="1"
                      step="0.01"
                      required
                      disabled={localOnly}
                      value={thresholdInput}
                      onInput={(e) => setThresholdInput(e.currentTarget.value)}
                      onChange={handleNumberBlurOrChange(
                        "confidenceThreshold",
                        thresholdRef,
                        0.75,
                        1,
                      )}
                    />
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">预读播放列表</div>
                      <div class="bs-row-desc">
                        进入视频后提前准备列表里的后续视频，跳过时不用等待
                      </div>
                    </div>
                    <input
                      id={isDrawer ? "setting-prefetchEnabled" : "prefetch-enabled"}
                      type="checkbox"
                      role="switch"
                      class="bs-switch"
                      checked={Boolean(settings.prefetchEnabled)}
                      onChange={handleToggle("prefetchEnabled")}
                    />
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">预读时转写无字幕视频</div>
                      <div class="bs-row-desc">
                        {settings.asrEnabled
                          ? "只转写视频开头一小段并写入共享缓存"
                          : "需要先在“共享与转写”中开启语音转写"}
                      </div>
                    </div>
                    <input
                      id={isDrawer ? "setting-prefetchTranscribe" : "prefetch-transcribe"}
                      type="checkbox"
                      role="switch"
                      class="bs-switch"
                      disabled={!settings.asrEnabled || !settings.prefetchEnabled}
                      checked={Boolean(settings.asrEnabled && settings.prefetchTranscribe)}
                      onChange={handleToggle("prefetchTranscribe")}
                    />
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">预读时识别广告</div>
                      <div class="bs-row-desc">
                        {settings.autoAnalyze
                          ? "提前调用模型识别后续视频，消耗模型额度"
                          : "需要先开启自动识别"}
                      </div>
                    </div>
                    <input
                      id={isDrawer ? "setting-prefetchAnalyze" : "prefetch-analyze"}
                      type="checkbox"
                      role="switch"
                      class="bs-switch"
                      disabled={!settings.autoAnalyze || !settings.prefetchEnabled}
                      checked={Boolean(settings.autoAnalyze && settings.prefetchAnalyze)}
                      onChange={handleToggle("prefetchAnalyze")}
                    />
                  </div>

                  <div class={settings.prefetchUnlimited ? "bs-row is-muted" : "bs-row"}>
                    <div class="bs-row-text">
                      <div class="bs-row-title">预读数量</div>
                      <div class="bs-row-desc">
                        每次进入视频时准备后续多少个条目，数量越大占用越多
                      </div>
                    </div>
                    <div class="bs-row-actions">
                      <input
                        id={isDrawer ? "setting-prefetchLimit" : "prefetch-limit"}
                        ref={prefetchLimitRef}
                        type="number"
                        class="bs-num"
                        min="1"
                        max="50"
                        step="1"
                        required
                        disabled={Boolean(settings.prefetchUnlimited)}
                        aria-label="预读数量"
                        defaultValue={String(settings.prefetchLimit || 4)}
                        onChange={handleNumberBlurOrChange(
                          "prefetchLimit",
                          prefetchLimitRef,
                          1,
                          50,
                        )}
                      />
                      <span style={{ fontSize: "12px", color: "var(--s-sub)" }}>个</span>
                    </div>
                  </div>

                  <div class="bs-row">
                    <div class="bs-row-text">
                      <div class="bs-row-title">预读整个列表</div>
                      <div class="bs-row-desc">忽略数量限制，准备列表里所有未处理的后续条目</div>
                    </div>
                    <input
                      id={isDrawer ? "setting-prefetchUnlimited" : "prefetch-unlimited"}
                      type="checkbox"
                      role="switch"
                      class="bs-switch"
                      disabled={!settings.prefetchEnabled}
                      checked={Boolean(settings.prefetchUnlimited)}
                      onChange={handleToggle("prefetchUnlimited")}
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* 4. 桌宠挂件 */}
            <section id="pet-section" hidden={activeTab !== "pet"}>
              <div id="pet-settings" ref={petContainerRef} />
            </section>

            {/* 5. 本地记录 */}
            <section id="cache-section" hidden={activeTab !== "cache"}>
              <div id="stats" class="bs-stats-grid">
                <div class="bs-stat">
                  <strong>{cacheData.stats.records ?? 0}</strong>
                  <span>本地标记</span>
                </div>
                <div class="bs-stat">
                  <strong>{cacheData.stats.cacheHits ?? 0}</strong>
                  <span>缓存命中</span>
                </div>
                <div class="bs-stat">
                  <strong>{cacheData.stats.apiCalls ?? 0}</strong>
                  <span>模型请求</span>
                </div>
                <div class="bs-stat">
                  <strong>{cacheData.stats.pendingUploads ?? 0}</strong>
                  <span>待上传</span>
                </div>
              </div>

              {isDrawer ? (
                <p id="cache-stats" class="bs-row-desc" style={{ padding: "8px 0" }}>
                  本地已存 {cacheData.stats.records ?? 0} 条标记，待提交{" "}
                  {cacheData.stats.pendingUploads ?? 0} 条
                </p>
              ) : (
                <>
                  <div
                    class="bs-input-row"
                    style={{ justifyContent: "space-between", padding: "10px 0 4px" }}
                  >
                    <span class="bs-row-desc">按视频、分 P 与字幕自动核对并复用</span>
                    <button
                      id="refresh-cache"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      onClick={(e) => {
                        if (e.isTrusted) {
                          void refreshCache().catch((err) =>
                            setNoticeState({ text: err.message, error: true }),
                          );
                        }
                      }}
                    >
                      刷新列表
                    </button>
                  </div>
                  <div id="cache-list">
                    {!visibleRecords.length && (
                      <p class="bs-row-desc" style={{ padding: "14px 0", textAlign: "center" }}>
                        暂无本地缓存记录
                      </p>
                    )}
                    {visibleRecords.map((record) => (
                      <article key={record.key} class="bs-cache-row">
                        <div class="bs-cache-info">
                          <a
                            href={`https://www.bilibili.com/video/${record.video.bvid}/?p=${record.video.page}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {record.video.title}
                          </a>
                          <div class="bs-cache-meta">
                            {record.video.bvid} P{record.video.page} {record.segments.length} 段广告{" "}
                            {record.model}
                          </div>
                        </div>
                        <button
                          type="button"
                          class="bs-btn bs-btn-sm"
                          onClick={async (e) => {
                            if (
                              !e.isTrusted ||
                              !adapter.deleteCacheRecord ||
                              !globalThis.confirm("确认删除这条本地记录？")
                            ) {
                              return;
                            }
                            try {
                              await adapter.deleteCacheRecord(record.key);
                              await refreshCache();
                              setNoticeState({ text: "本地记录已删除", error: false });
                            } catch (err) {
                              setNoticeState({ text: err.message, error: true });
                            }
                          }}
                        >
                          删除
                        </button>
                      </article>
                    ))}
                  </div>
                  <div class="bs-pagination" aria-label="缓存列表分页">
                    <label for="cache-page-size">每页</label>
                    <select
                      id="cache-page-size"
                      class="bs-input"
                      value={String(cachePageSize)}
                      onChange={(e) => {
                        const size = Number(e.currentTarget.value);
                        setCachePageSize(CACHE_PAGE_SIZES.includes(size) ? size : 10);
                        setCachePage(1);
                      }}
                    >
                      {CACHE_PAGE_SIZES.map((size) => (
                        <option key={size} value={String(size)}>
                          {size} 条
                        </option>
                      ))}
                    </select>
                    <button
                      id="cache-page-prev"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      disabled={clampedPage <= 1}
                      onClick={(e) => {
                        if (e.isTrusted) {
                          setCachePage((p) => Math.max(1, p - 1));
                        }
                      }}
                    >
                      上一页
                    </button>
                    <span id="cache-page-status" role="status">
                      第 {totalPages ? clampedPage : 0} / {totalPages} 页 共{" "}
                      {cacheData.records.length} 条
                    </span>
                    <button
                      id="cache-page-next"
                      type="button"
                      class="bs-btn bs-btn-sm"
                      disabled={clampedPage >= totalPages}
                      onClick={(e) => {
                        if (e.isTrusted) {
                          setCachePage((p) => Math.min(totalPages || 1, p + 1));
                        }
                      }}
                    >
                      下一页
                    </button>
                  </div>
                </>
              )}

              <div class="bs-input-row" style={{ paddingTop: "10px", gap: "8px" }}>
                {!isDrawer && (
                  <button
                    id="export-cache"
                    type="button"
                    class="bs-btn"
                    onClick={handleExportCache}
                  >
                    导出记录 JSON
                  </button>
                )}
                <button
                  id="clear-cache"
                  type="button"
                  class="bs-btn bs-btn-danger"
                  onClick={handleClearCache}
                >
                  清空本地缓存
                </button>
              </div>
            </section>
          </form>

          <div
            id="notice"
            role="status"
            aria-live="polite"
            class={`bs-toast-stack bs-notice${toasts.some((item) => item.error) ? " error" : ""}`}
            hidden={!toasts.length}
          >
            {toasts.map((toast) => (
              <div
                key={toast.id}
                class={`bs-toast${toast.error ? " error" : ""}`}
                data-toast-state={toast.error ? "error" : "info"}
                onMouseEnter={() => pauseToastTimer(toast.id)}
                onMouseLeave={() => resumeToastTimer(toast.id)}
                onFocusIn={() => pauseToastTimer(toast.id)}
                onFocusOut={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) {
                    resumeToastTimer(toast.id);
                  }
                }}
              >
                <ToastStatusIcon error={toast.error} />
                <span class="bs-toast-text">{toast.text}</span>
                <button
                  type="button"
                  class="bs-toast-close"
                  aria-label="关闭提示"
                  onClick={() => dismissToast(toast.id)}
                >
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        </div>

        {isDrawer && (
          <footer class="bs-drawer-footer">
            <div class="bs-drawer-brand">
              <BrandLogo adapter={adapter} cls="bs-drawer-logo" size={18} />
              <span class="bs-drawer-ver">v{adapter.version || BUILD_VERSION}</span>
            </div>
            <ProjectLinks cls="bs-drawer-links" />
          </footer>
        )}
      </div>
    </div>
  );
}

export function mountSettingsApp(container, adapter) {
  const controllerRef = { current: null };
  render(<SettingsApp adapter={adapter} controllerRef={controllerRef} />, container);
  return {
    reload: () => controllerRef.current?.reload?.(),
    resetTab: () => controllerRef.current?.resetTab?.(),
    destroy() {
      render(null, container);
    },
  };
}
