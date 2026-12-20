import { useCallback, useRef, useState } from "preact/hooks";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import { errorMessage } from "./gateway-helpers";

export function useAsrLocalModel(adapter: SettingsUiAdapter, settings: SettingsModel) {
  const modelSourceRef = useRef<HTMLSelectElement | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  const [modelStatus, setModelStatus] = useState("正在检查模型缓存…");
  const [modelCached, setModelCached] = useState(false);
  const [modelDownloading, setModelDownloading] = useState(false);
  const [modelProgress, setModelProgress] = useState(0);
  const [asrAvailState, setAsrAvailState] = useState(() =>
    adapter.asrAvailability?.state
      ? { ...adapter.asrAvailability.state }
      : { status: "idle", message: "" },
  );

  const checkModelCache = useCallback(async () => {
    if (!adapter.modelCache) {
      return;
    }
    try {
      const state = await adapter.modelCache.status();
      setModelCached(Boolean(state.cached));
      setModelStatus(
        state.cached ? "模型已缓存并就绪（约 239MB）" : "未下载（首次使用约需 239MB）",
      );
    } catch {
      setModelStatus("无法检查模型缓存状态");
    }
  }, [adapter]);

  const handleDownloadModel = useCallback(
    async (event: Event) => {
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
        setModelStatus(
          controller.signal.aborted ? "已取消模型下载" : errorMessage(error, "模型下载未完成"),
        );
      } finally {
        downloadAbortRef.current = null;
        setModelDownloading(false);
      }
    },
    [adapter, modelDownloading, settings.asrModelSource],
  );

  return {
    modelSourceRef,
    downloadAbortRef,
    modelStatus,
    modelCached,
    modelDownloading,
    modelProgress,
    asrAvailState,
    setAsrAvailState,
    asrPaused: asrAvailState.status === "checking" || asrAvailState.status === "unavailable",
    checkModelCache,
    handleDownloadModel,
  };
}
