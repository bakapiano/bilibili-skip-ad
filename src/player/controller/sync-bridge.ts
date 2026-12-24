import type { RuntimeMessage } from "../../types/domain.js";
import type {
  ControllerJob,
  ControllerPageState,
  ControllerSettings,
  PlayerError,
} from "../types.js";
import { RETRYABLE_ERRORS } from "./diagnostics.js";
import { mutateSegment, type MutateSegmentPayload } from "./mutations.js";
import { sendRequest, showError, type ControllerContext } from "./playback-state.js";

export interface SyncBridge {
  apply: (result: ControllerPageState, epoch: number) => void;
  refresh: (preferShared?: boolean, transcribeForCache?: boolean) => Promise<void>;
  cancelAnalysis: () => void;
  analyze: (force: boolean, automatic: boolean) => Promise<void>;
  maybeAuto: () => void;
  upload: () => Promise<void>;
  mutateSegment: (payload: MutateSegmentPayload) => void;
  onMessage: (data: RuntimeMessage) => void;
}

function resolveAppliedMessage(result: ControllerPageState): string {
  if (result.error?.message) {
    return result.error.message;
  }
  if (result.warning) {
    return result.warning;
  }
  if (result.notice) {
    return result.notice;
  }
  if (result.record) {
    const activeCount = result.record.segments.filter((item) => !item.dismissed).length;
    return `${activeCount} 个广告区间已就绪。`;
  }
  return `已读取 ${result.cueCount} 条字幕，等待分析。`;
}

function hasRecordChanged(ctx: ControllerContext, result: ControllerPageState): boolean {
  const prev = ctx.state.record;
  const next = result.record;
  return (
    prev?.key !== next?.key ||
    prev?.createdAt !== next?.createdAt ||
    prev?.updatedAt !== next?.updatedAt
  );
}

function shouldResetRefreshRetry(result: ControllerPageState): boolean {
  return Boolean(
    !result.error &&
    (result.record || (result.cueCount ?? 0) > 0 || result.exempt || result.asrRequired),
  );
}

function refreshLoadingMessage(preferShared: boolean, transcribeForCache: boolean): string {
  if (transcribeForCache) {
    return "正在准备本地转写并查询共享缓存…";
  }
  return preferShared ? "正在读取字幕并查询线上缓存…" : "正在读取字幕并查询缓存…";
}

function isAutoAnalyzeEligible(ctx: ControllerContext): boolean {
  const foregroundOrPlaying =
    document.visibilityState === "visible" ||
    Boolean(ctx.video && !ctx.video.paused && ctx.video.readyState >= 2);
  if (!ctx.ref || ctx.state.record || ctx.state.exempt || ctx.loading || ctx.analyzing) {
    return false;
  }
  if (!foregroundOrPlaying || (!ctx.state.cueCount && !ctx.state.asrRequired)) {
    return false;
  }
  return Boolean(
    ctx.settings.autoAnalyze &&
    ctx.settings.consent &&
    ctx.settings.hasKey &&
    !ctx.autoAttempted.has(ctx.ref.route),
  );
}

class SyncBridgeImpl implements SyncBridge {
  private readonly ctx: ControllerContext;

  constructor(ctx: ControllerContext) {
    this.ctx = ctx;
  }

  private scheduleRetry(kind: "refresh" | "analyze", code: string, epoch: number): boolean {
    return this.ctx.diag.scheduleRetry(kind, code, epoch, {
      getGeneration: () => this.ctx.generation,
      isAborted: () => this.ctx.abort.signal.aborted,
      getRoute: () => this.ctx.ref?.route || "",
      onRefresh: () => {
        void this.refresh();
      },
      onAutoAnalyze: () => {
        this.maybeAuto();
      },
    });
  }

  apply = (result: ControllerPageState, epoch: number): void => {
    const { ctx } = this;
    if (epoch !== ctx.generation) {
      return;
    }
    const changed = hasRecordChanged(ctx, result);
    ctx.state = result;
    if (result.settings) {
      ctx.settings = result.settings;
      ctx.settingsReady = true;
    }
    ctx.host.dataset.build = ctx.settings.buildVersion || "";
    ctx.host.dataset.errorCode = result.error?.code || "";
    ctx.stage = result.error ? "error" : result.record ? "ready" : "idle";
    ctx.message = resolveAppliedMessage(result);
    if (changed) {
      ctx.ignored.clear();
      ctx.completed.clear();
      ctx.manualVisit.clear();
      ctx.lastSkip = null;
      if (ctx.editingActive) {
        ctx.editingActive = false;
        ctx.editingHeartbeatAt = 0;
        ctx.editingExitSeq++;
      }
    }
    if (shouldResetRefreshRetry(result)) {
      ctx.diag.refreshRetryCount = 0;
    }
    if (ctx.awaitMedia) {
      ctx.maybeRecoverAwaitMedia();
    }
    ctx.render();
    this.maybeAuto();
  };

  private async fetchPageStateWithSenderRetry(
    preferShared: boolean,
    transcribeForCache: boolean,
    epoch: number,
  ): Promise<ControllerPageState | null> {
    const { ctx } = this;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await sendRequest<ControllerPageState>(ctx, {
          type: "GET_PAGE_STATE",
          video: ctx.ref,
          preferShared,
          ...(transcribeForCache ? { transcribeForCache: true } : {}),
        });
      } catch (error) {
        const err = error as PlayerError;
        if (err.code !== "SENDER" || attempt === 2) {
          throw error;
        }
        ctx.message = "正在跟随视频页面切换…";
        ctx.render();
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (epoch !== ctx.generation || ctx.abort.signal.aborted) {
          return null;
        }
      }
    }
    return null;
  }

  private handleRefreshFailure(error: unknown, epoch: number, autoRetryAllowed: boolean): string {
    const { ctx } = this;
    const err = error as PlayerError;
    if (epoch !== ctx.generation) {
      return "";
    }
    ctx.diag.record("error", ctx.ref?.route || "", {
      kind: "refresh",
      code: err?.code || "MESSAGE",
    });
    showError(ctx, error);
    return autoRetryAllowed && err?.code && RETRYABLE_ERRORS.has(err.code) ? err.code : "";
  }

  private resolveRefreshRetryCode(
    response: ControllerPageState,
    epoch: number,
    autoRetryAllowed: boolean,
  ): string {
    const errCode = response.error?.code;
    if (
      epoch === this.ctx.generation &&
      autoRetryAllowed &&
      errCode &&
      RETRYABLE_ERRORS.has(errCode)
    ) {
      return errCode;
    }
    return "";
  }

  refresh = async (preferShared = false, transcribeForCache = false): Promise<void> => {
    const { ctx } = this;
    if (!ctx.ref || ctx.loading || ctx.analyzing) {
      return;
    }
    const epoch = ctx.generation;
    ctx.activityId++;
    ctx.loading = true;
    ctx.stage = "loading";
    ctx.message = refreshLoadingMessage(preferShared, transcribeForCache);
    ctx.render();
    let retryCode = "";
    const autoRetryAllowed = !preferShared && !transcribeForCache;
    try {
      const response = await this.fetchPageStateWithSenderRetry(
        preferShared,
        transcribeForCache,
        epoch,
      );
      if (response) {
        this.apply(response, epoch);
        retryCode = this.resolveRefreshRetryCode(response, epoch, autoRetryAllowed);
      }
    } catch (error) {
      retryCode = this.handleRefreshFailure(error, epoch, autoRetryAllowed);
    } finally {
      if (epoch === ctx.generation) {
        ctx.loading = false;
        ctx.render();
        if (retryCode) {
          this.scheduleRetry("refresh", retryCode, epoch);
        } else {
          this.maybeAuto();
        }
      }
    }
  };

  cancelAnalysis = (): void => {
    const { ctx } = this;
    if (!ctx.ref || !ctx.analyzing) {
      return;
    }
    const target = ctx.ref;
    ctx.analyzing = false;
    ctx.stage = ctx.state.record ? "ready" : "idle";
    ctx.host.dataset.errorCode = "";
    ctx.message = "已停止广告识别，可随时重新开始。";
    ctx.render();
    sendRequest(ctx, { type: "ABORT_ANALYZE", video: target }).catch(() => {});
  };

  private handleAnalyzeError(
    error: unknown,
    epoch: number,
    targetRoute: string,
    shouldRetry: boolean,
  ): string {
    const { ctx } = this;
    const err = error as PlayerError;
    const code = err?.code || "MESSAGE";
    if (RETRYABLE_ERRORS.has(code)) {
      ctx.autoAttempted.delete(targetRoute);
    }
    if (epoch !== ctx.generation) {
      return "";
    }
    ctx.diag.record("error", ctx.ref?.route || "", {
      kind: "analyze",
      code,
      automatic: shouldRetry,
    });
    if (code === "CANCELLED") {
      ctx.stage = ctx.state.record ? "ready" : "idle";
      ctx.host.dataset.errorCode = "";
      ctx.message = err.message;
      ctx.render();
      return "";
    }
    showError(ctx, error);
    return shouldRetry && RETRYABLE_ERRORS.has(code) ? code : "";
  }

  analyze = async (force: boolean, automatic: boolean): Promise<void> => {
    const { ctx } = this;
    if (!ctx.ref || ctx.analyzing || ctx.loading) {
      return;
    }
    const epoch = ctx.generation;
    const targetRoute = ctx.ref.route;
    ctx.activityId++;
    ctx.analyzing = true;
    ctx.stage = "model";
    ctx.message = "正在准备广告识别…";
    ctx.render();
    let retryCode = "";
    try {
      const response = await sendRequest<ControllerPageState>(ctx, {
        type: "ANALYZE",
        video: ctx.ref,
        force,
        automatic,
      });
      this.apply(response, epoch);
      if (epoch === ctx.generation) {
        ctx.diag.analyzeRetryCount = 0;
      }
    } catch (error) {
      retryCode = this.handleAnalyzeError(error, epoch, targetRoute, automatic && !force);
    } finally {
      if (epoch === ctx.generation) {
        ctx.analyzing = false;
        ctx.render();
        if (retryCode) {
          this.scheduleRetry("analyze", retryCode, epoch);
        }
      }
    }
  };

  maybeAuto = (): void => {
    const { ctx } = this;
    if (!isAutoAnalyzeEligible(ctx) || !ctx.ref) {
      return;
    }
    ctx.autoAttempted.add(ctx.ref.route);
    ctx.diag.record("auto-analyze", ctx.ref.route, {
      visibility: document.visibilityState || "",
      paused: Boolean(ctx.video?.paused),
      readyState: Number(ctx.video?.readyState || 0),
    });
    void this.analyze(false, true);
  };

  upload = async (): Promise<void> => {
    const { ctx } = this;
    if (!ctx.state.record || !ctx.ref || ctx.uploading) {
      return;
    }
    const epoch = ctx.generation;
    ctx.uploading = true;
    ctx.state.warning = "";
    ctx.message = "正在上传线上缓存…";
    ctx.render();
    try {
      const receipt = await sendRequest<{ status: string }>(ctx, {
        type: "UPLOAD",
        video: ctx.ref,
        key: ctx.state.record.key,
      });
      if (epoch !== ctx.generation) {
        return;
      }
      ctx.message =
        receipt.status === "accepted"
          ? "已提交线上缓存，可点击「读取线上缓存」验证。"
          : `候选已提交，状态：${receipt.status}`;
      ctx.host.dataset.errorCode = "";
      ctx.stage = "ready";
    } catch (error) {
      if (epoch === ctx.generation) {
        showError(ctx, error);
      }
    } finally {
      if (epoch === ctx.generation) {
        ctx.uploading = false;
        ctx.render();
      }
    }
  };

  mutateSegment = (payload: MutateSegmentPayload): void => {
    mutateSegment(this.ctx, payload);
  };

  private handleSettingsMessage(nextSettings: ControllerSettings): void {
    const { ctx } = this;
    const policyChanged = (["shortVideoExempt", "shortVideoMinutes", "asrEnabled"] as const).some(
      (key) => ctx.settings[key] !== nextSettings[key],
    );
    const wasAutomatic = ctx.settings.autoAnalyze;
    const wasSkip = ctx.settings.autoSkip;
    ctx.settings = nextSettings;
    ctx.settingsReady = true;
    if (policyChanged && ctx.ref) {
      ctx.state = { ...ctx.state, record: null };
      ctx.autoAttempted.delete(ctx.ref.route);
      void this.refresh();
    }
    if (!wasSkip && ctx.settings.autoSkip) {
      ctx.ignored.clear();
      ctx.completed.clear();
      ctx.lastSkip = null;
    }
    if (!wasAutomatic && ctx.settings.autoAnalyze && ctx.ref) {
      ctx.autoAttempted.delete(ctx.ref.route);
    }
    ctx.render();
    this.maybeAuto();
  }

  onMessage = (data: RuntimeMessage): void => {
    const { ctx } = this;
    if (data.type === "BILISKIP_PROGRESS" && data.route === ctx.ref?.route) {
      const job = data.job as ControllerJob | undefined;
      if (job) {
        ctx.state = { ...ctx.state, job };
      }
      if (job?.status === "error") {
        ctx.stage = "error";
        ctx.message = job.message || ctx.message;
      } else if (ctx.loading || ctx.analyzing) {
        ctx.message = job?.message || (data.message as string) || ctx.message;
      }
      ctx.render();
    } else if (data.type === "BILISKIP_SETTINGS") {
      this.handleSettingsMessage(data.settings as ControllerSettings);
    }
  };
}

export function createSyncBridge(ctx: ControllerContext): SyncBridge {
  return new SyncBridgeImpl(ctx);
}
