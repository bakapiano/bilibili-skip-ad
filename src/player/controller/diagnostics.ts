import type { ControllerDiagnostic } from "../types.js";

export const MAX_DIAGNOSTICS = 100;
export const RETRY_DELAYS_MS = [1200, 3000] as const;

export const RETRYABLE_ERRORS = new Set([
  "BUSY",
  "CANCELLED",
  "SENDER",
  "BILI_TIMEOUT",
  "BILI_NETWORK",
  "DEEPSEEK_NETWORK",
  "SUBTITLE",
]);

export interface RetrySchedulerCallbacks {
  getGeneration: () => number;
  isAborted: () => boolean;
  getRoute: () => string;
  onRefresh: () => void;
  onAutoAnalyze: () => void;
}

export class DiagnosticsTracker {
  private readonly entries: ControllerDiagnostic[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  refreshRetryCount = 0;
  analyzeRetryCount = 0;

  record(type: string, route: string, detail: Record<string, unknown> = {}): void {
    this.entries.push({
      time: Date.now(),
      type,
      route,
      detail,
    });
    if (this.entries.length > MAX_DIAGNOSTICS) {
      this.entries.shift();
    }
  }

  snapshot(): ControllerDiagnostic[] {
    return this.entries.slice();
  }

  clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      if (typeof clearTimeout === "function") {
        clearTimeout(this.retryTimer);
      }
      this.retryTimer = null;
    }
  }

  resetRetries(): void {
    this.clearRetryTimer();
    this.refreshRetryCount = 0;
    this.analyzeRetryCount = 0;
  }

  scheduleRetry(
    kind: "refresh" | "analyze",
    code: string,
    epoch: number,
    callbacks: RetrySchedulerCallbacks,
  ): boolean {
    const route = callbacks.getRoute();
    if (
      !RETRYABLE_ERRORS.has(code) ||
      epoch !== callbacks.getGeneration() ||
      callbacks.isAborted() ||
      !route
    ) {
      return false;
    }
    const count = kind === "refresh" ? this.refreshRetryCount : this.analyzeRetryCount;
    if (count >= RETRY_DELAYS_MS.length) {
      return false;
    }
    const delayMs = RETRY_DELAYS_MS[count];
    if (kind === "refresh") {
      this.refreshRetryCount++;
    } else {
      this.analyzeRetryCount++;
    }
    this.clearRetryTimer();
    this.record("auto-retry", route, { kind, attempt: count + 1, code, delayMs });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (epoch !== callbacks.getGeneration() || callbacks.isAborted() || !callbacks.getRoute()) {
        return;
      }
      if (kind === "refresh") {
        callbacks.onRefresh();
      } else {
        callbacks.onAutoAnalyze();
      }
    }, delayMs);
    return true;
  }
}
