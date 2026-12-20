import { useCallback, useRef, useState } from "preact/hooks";
import type { SettingsUiAdapter, ToastItem } from "../../types";

const MAX_VISIBLE_TOASTS = 4;
const TOAST_INFO_MS = 3500;
const TOAST_ERROR_MS = 6000;

interface ToastTimerEntry {
  timerId: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
  paused: boolean;
}

export function useToastQueue(adapter: SettingsUiAdapter) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef(new Map<number, ToastTimerEntry>());

  const clearToastTimer = useCallback((id: number) => {
    const entry = toastTimersRef.current.get(id);
    if (entry?.timerId) {
      globalThis.clearTimeout(entry.timerId);
    }
    toastTimersRef.current.delete(id);
  }, []);

  const dismissToast = useCallback(
    (id: number) => {
      clearToastTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearToastTimer],
  );

  const scheduleToastDismiss = useCallback(
    (id: number, delayMs: number) => {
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

  const pauseToastTimer = useCallback((id: number) => {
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
    (id: number) => {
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
    (next: { text?: string; error?: boolean } | null | undefined) => {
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
        const duplicate = prev.find((item) => item.text === text && item.error === error);
        if (duplicate) {
          scheduleToastDismiss(duplicate.id, durationMs);
          return [...prev.filter((item) => item.id !== duplicate.id), duplicate];
        }
        const id = ++toastSeqRef.current;
        const nextList = [...prev, { id, text, error }];
        while (nextList.length > MAX_VISIBLE_TOASTS) {
          const evicted = nextList.shift();
          if (evicted) {
            clearToastTimer(evicted.id);
          }
        }
        scheduleToastDismiss(id, durationMs);
        return nextList;
      });
    },
    [adapter, clearAllToasts, clearToastTimer, scheduleToastDismiss],
  );

  return {
    toasts,
    setNoticeState,
    dismissToast,
    pauseToastTimer,
    resumeToastTimer,
    clearAllToasts,
  };
}
