import { useCallback, useState } from "preact/hooks";
import { BUILD_VERSION } from "../../../../extension/lib/constants.js";
import type { CacheDataState, CacheEventItem, SettingsModel, SettingsUiAdapter } from "../../types";

export const CACHE_PAGE_SIZES = [10, 20, 50] as const;

function triggerJsonDownload(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function sanitizeSettingsForDiagnostics(settings: SettingsModel): Record<string, unknown> {
  return {
    modelProvider: settings.modelProvider || "deepseek",
    hasKey: Boolean(settings.hasKey),
    hasGatewayKey: Boolean(settings.hasGatewayKey),
    gatewayNoKey: Boolean(settings.gatewayNoKey),
    gatewayProtocol: settings.gatewayProtocol || "openai",
    autoSkip: Boolean(settings.autoSkip),
    autoAnalyze: Boolean(settings.autoAnalyze),
    sharedRead: Boolean(settings.sharedRead),
    sharedUpload: Boolean(settings.sharedUpload),
    autoUpload: Boolean(settings.autoUpload),
    shortVideoExempt: Boolean(settings.shortVideoExempt),
    shortVideoMinutes: settings.shortVideoMinutes ?? 3,
    asrEnabled: Boolean(settings.asrEnabled),
    asrProvider: settings.asrProvider || "local",
    asrApiProtocol: settings.asrApiProtocol || "openai_audio",
    asrApiNoKey: Boolean(settings.asrApiNoKey),
    confidenceThreshold: settings.confidenceThreshold ?? 0.9,
    theme: settings.theme || "auto",
    localOnly: Boolean(settings.localOnly),
  };
}

function sanitizeEvents(events: CacheEventItem[]): Record<string, unknown>[] {
  return (events || []).slice(-200).map((row) => ({
    time: row?.time ?? null,
    type: String(row?.type || ""),
    route: String(row?.route || ""),
    ...(row?.code ? { code: String(row.code) } : {}),
    ...(row?.model ? { model: String(row.model) } : {}),
    ...(typeof row?.elapsedMs === "number" ? { elapsedMs: row.elapsedMs } : {}),
  }));
}

async function fetchControllerDiagnostics(adapter: SettingsUiAdapter): Promise<unknown[]> {
  if (!adapter.loadDiagnostics) {
    return [];
  }
  try {
    const extra = await adapter.loadDiagnostics();
    if (Array.isArray(extra)) {
      return extra;
    }
    if (extra && typeof extra === "object") {
      const list = (extra as { diagnostics?: unknown[] }).diagnostics;
      if (Array.isArray(list)) {
        return list;
      }
    }
  } catch {
    // Optional page diagnostics remain best-effort.
  }
  return [];
}

export function useCacheRecords(
  adapter: SettingsUiAdapter,
  settings: SettingsModel,
  setNoticeState: (next: { text: string; error: boolean }) => void,
) {
  const [cacheData, setCacheData] = useState<CacheDataState>({
    records: [],
    stats: {},
    events: [],
  });
  const [cachePage, setCachePage] = useState(1);
  const [cachePageSize, setCachePageSize] = useState(10);

  const refreshCache = useCallback(async () => {
    if (!adapter.loadCache) {
      return;
    }
    const data = await adapter.loadCache();
    setCacheData({
      records: Array.isArray(data?.records) ? data.records : [],
      stats: data?.stats || {},
      events: Array.isArray(data?.events) ? data.events : [],
    });
  }, [adapter]);

  const handleExportCache = useCallback(
    (event: Event) => {
      if (!event.isTrusted) {
        return;
      }
      triggerJsonDownload("biliskip-markers.json", {
        version: 1,
        exportedAt: new Date().toISOString(),
        records: cacheData.records,
      });
    },
    [cacheData.records],
  );

  const handleExportDiagnostics = useCallback(
    async (event: Event) => {
      if (!event.isTrusted) {
        return;
      }
      const controllerDiagnostics = await fetchControllerDiagnostics(adapter);
      triggerJsonDownload("biliskip-diagnostics.json", {
        version: adapter.version || BUILD_VERSION,
        mode: adapter.mode || "page",
        exportedAt: new Date().toISOString(),
        notice: "本诊断日志仅在本地导出，不含任何 API Key、自定义地址、Cookie 或隐私凭据。",
        settings: sanitizeSettingsForDiagnostics(settings),
        stats: cacheData.stats || {},
        events: sanitizeEvents(cacheData.events),
        controllerDiagnostics: controllerDiagnostics.slice(-100),
      });
      setNoticeState({ text: "已导出脱敏诊断日志（仅保存在本机）", error: false });
    },
    [adapter, cacheData.events, cacheData.stats, setNoticeState, settings],
  );

  const handleClearCache = useCallback(
    async (event: Event) => {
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
        const msg = error instanceof Error && error.message ? error.message : "清空缓存失败";
        setNoticeState({ text: msg, error: true });
      }
    },
    [adapter, refreshCache, setNoticeState],
  );

  const handleDeleteRecord = useCallback(
    async (key: string, event: Event) => {
      if (
        !event.isTrusted ||
        !adapter.deleteCacheRecord ||
        !globalThis.confirm("确认删除这条本地记录？")
      ) {
        return;
      }
      try {
        await adapter.deleteCacheRecord(key);
        await refreshCache();
        setNoticeState({ text: "本地记录已删除", error: false });
      } catch (error) {
        const msg = error instanceof Error && error.message ? error.message : "删除失败";
        setNoticeState({ text: msg, error: true });
      }
    },
    [adapter, refreshCache, setNoticeState],
  );

  const totalPages = Math.ceil(cacheData.records.length / cachePageSize);
  const clampedPage = Math.max(1, Math.min(cachePage, totalPages || 1));
  const visibleRecords = cacheData.records.slice(
    (clampedPage - 1) * cachePageSize,
    clampedPage * cachePageSize,
  );

  return {
    cacheData,
    cachePageSize,
    setCachePageSize,
    setCachePage,
    totalPages,
    clampedPage,
    visibleRecords,
    refreshCache,
    handleExportCache,
    handleExportDiagnostics,
    handleClearCache,
    handleDeleteRecord,
  };
}

export type CacheRecordsHook = ReturnType<typeof useCacheRecords>;
