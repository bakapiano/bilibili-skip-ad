import type { BiliSkipContentController, BiliSkipContentOptions } from "../../types/globals.js";
import {
  getPlayerCore,
  getTimelineConstructor,
  type ControllerSnapshot,
  type PlayerSegment,
} from "../types.js";
import { dispatchControlAction, validateControlGuards } from "./control-actions.js";
import { DiagnosticsTracker } from "./diagnostics.js";
import { createEditPill, type EditPillController } from "./edit-pill.js";
import { createManualMark, type ManualMarkController } from "./manual-mark.js";
import {
  activeVisibleSegment,
  buildSnapshot,
  currentSegment,
  fail,
  isPlaybackValid,
  type ControllerContext,
} from "./playback-state.js";
import { createRouteWatcher, type RouteWatcher } from "./route-watcher.js";
import { pruneManualVisits, seekTo, tryAutoSkip } from "./skip-engine.js";
import { createSyncBridge, type SyncBridge } from "./sync-bridge.js";

function computeDisplayedMessage(ctx: ControllerContext, segment: PlayerSegment | null): string {
  if (ctx.stage === "error" || ctx.loading || ctx.analyzing || ctx.uploading) {
    return ctx.message;
  }
  if (ctx.awaitMedia) {
    return "视频正在加载，请稍候…";
  }
  if (segment) {
    const brand = segment.brand || "广告";
    return `当前广告：${brand} ${ctx.P.formatClock(segment.start)}–${ctx.P.formatClock(segment.end)}`;
  }
  if (ctx.lastSkip) {
    const brand = ctx.state.record?.segments[ctx.lastSkip.index]?.brand || "广告";
    return `已跳过 ${brand}，可随时撤销`;
  }
  return ctx.message;
}

function createInitialContext(transport: BiliSkipContentOptions): ControllerContext {
  const P = getPlayerCore();
  const TimelineCtor = getTimelineConstructor();
  // Platforms provide transport and controls; playback stays in this shared controller.
  const host = document.createElement("div");
  host.id = transport.hostId;
  host.hidden = true;
  document.body.append(host);

  const ctx: ControllerContext = {
    P,
    timeline: new TimelineCtor(),
    abort: new AbortController(),
    observers: new Set(),
    host,
    request: transport.request,
    diag: new DiagnosticsTracker(),
    ref: null,
    generation: 0,
    activityId: 0,
    routeSince: 0,
    video: null,
    observedSource: "",
    observedDuration: NaN,
    lastObservedTime: NaN,
    mediaRoute: null,
    awaitMedia: false,
    routeHadReadyMedia: false,
    mediaSwitchedAt: 0,
    mediaSwitchedRoute: null,
    awaitMediaSnapshot: null,
    state: {},
    settings: {
      autoSkip: false,
      autoAnalyze: false,
      confidenceThreshold: 0.9,
      hasKey: false,
      consent: false,
    },
    settingsReady: false,
    loading: false,
    analyzing: false,
    uploading: false,
    stage: "loading",
    message: "正在准备…",
    displayedMessage: "",
    lastSkip: null,
    skipSequence: 0,
    ignored: new Set(),
    completed: new Set(),
    manualVisit: new Set(),
    autoAttempted: new Set(),
    seekIntent: null,
    settingCurrentTime: false,
    externalSeek: false,
    pendingMarkStart: null,
    previewSkipIndex: -1,
    editingActive: false,
    editingHeartbeatAt: 0,
    editingExitSeq: 0,
    mutationSeq: 0,
    mutationFlushing: false,
    mutationQueue: [],
    render: () => {},
    control: () => undefined,
    refresh: async () => {},
    maybeAuto: () => {},
    maybeRecoverAwaitMedia: () => false,
    seekTo: (target, kind) => seekTo(ctx, target, kind),
    showMarkToast: () => {},
    clearMarkToast: () => {},
    removeMarkButtons: () => {},
    clearEditPill: () => {},
  };
  return ctx;
}

class ContentController {
  private readonly ctx: ControllerContext;
  private readonly mark: ManualMarkController;
  private readonly editPill: EditPillController;
  private readonly sync: SyncBridge;
  private readonly watcher: RouteWatcher;
  private readonly unsubscribe: () => void;
  private readonly interval: ReturnType<typeof setInterval>;

  constructor(transport: BiliSkipContentOptions) {
    this.ctx = createInitialContext(transport);
    this.mark = createManualMark(this.ctx);
    this.editPill = createEditPill(this.ctx, this.mark.setPendingMark);
    this.sync = createSyncBridge(this.ctx);
    this.watcher = createRouteWatcher(this.ctx, {
      loadPendingMark: this.mark.loadPendingMark,
      clearPendingStorage: this.mark.clearPendingStorage,
    });

    this.ctx.render = this.render;
    this.ctx.control = this.control;
    this.ctx.refresh = this.sync.refresh;
    this.ctx.maybeAuto = this.sync.maybeAuto;
    this.ctx.maybeRecoverAwaitMedia = this.watcher.maybeRecoverAwaitMedia;
    this.ctx.showMarkToast = this.mark.showMarkToast;
    this.ctx.clearMarkToast = this.mark.clearMarkToast;
    this.ctx.removeMarkButtons = this.mark.removeMarkButtons;
    this.ctx.clearEditPill = this.editPill.clear;

    this.unsubscribe = transport.subscribe(this.sync.onMessage);
    document.addEventListener("keydown", this.mark.onKeyDown, { signal: this.ctx.abort.signal });
    document.addEventListener("visibilitychange", this.sync.maybeAuto, {
      signal: this.ctx.abort.signal,
    });
    if (typeof window?.addEventListener === "function") {
      window.addEventListener("popstate", this.onHistoryNav);
      window.addEventListener("hashchange", this.onHistoryNav);
    }
    this.interval = setInterval(this.watcher.tick, 400);
    this.watcher.tick();
  }

  private onHistoryNav = (): void => {
    this.watcher.tick();
  };

  private syncHostMetrics(): void {
    const { ctx } = this;
    if (ctx.state.metrics) {
      ctx.host.dataset.apiCalls = String(ctx.state.metrics.apiCalls);
      ctx.host.dataset.cacheHits = String(ctx.state.metrics.cacheHits);
    } else {
      delete ctx.host.dataset.apiCalls;
      delete ctx.host.dataset.cacheHits;
    }
  }

  private render = (): void => {
    const { ctx } = this;
    pruneManualVisits(ctx);
    const segment = currentSegment(ctx);
    if (tryAutoSkip(ctx, segment)) {
      return;
    }
    ctx.host.dataset.state = ctx.stage;
    ctx.host.dataset.cacheSource = ctx.state.record?.source || "";
    ctx.host.dataset.subtitleSource = ctx.state.subtitleSource || "";
    ctx.host.dataset.video = ctx.ref?.route || "";
    ctx.displayedMessage = computeDisplayedMessage(ctx, segment);

    const markerRecord = isPlaybackValid(ctx) ? ctx.state.record || null : null;
    const markerSegments = markerRecord
      ? markerRecord.segments.filter(
          (item, index) =>
            !item.dismissed &&
            !ctx.ignored.has(index) &&
            ctx.P.automatic(markerRecord, item, ctx.settings.confidenceThreshold),
        )
      : [];
    const netInfo = markerRecord
      ? ctx.P.netDuration?.(markerRecord, ctx.settings.confidenceThreshold) || null
      : null;
    ctx.timeline.sync(markerRecord, ctx.video, markerSegments, netInfo, ctx.pendingMarkStart);
    this.mark.syncMarkButtons();
    this.editPill.sync(activeVisibleSegment(ctx));
    this.syncHostMetrics();
    for (const listener of ctx.observers) {
      try {
        listener(buildSnapshot(ctx));
      } catch {
        // Optional decorations must remain isolated from video playback.
      }
    }
  };

  private handleStatePoll(data: Record<string, unknown>): ControllerSnapshot {
    const { ctx } = this;
    if (typeof data.editing === "boolean") {
      const staleExit =
        typeof data.editingExitSeq === "number" && data.editingExitSeq < ctx.editingExitSeq;
      if (data.editing && !staleExit) {
        ctx.editingActive = true;
        ctx.editingHeartbeatAt = Date.now();
      } else if (!data.editing && !staleExit) {
        const wasEditing = ctx.editingActive;
        ctx.editingActive = false;
        ctx.editingHeartbeatAt = 0;
        if (wasEditing) {
          this.render();
        }
      }
    }
    return buildSnapshot(ctx);
  }

  private handleEditingCommand(data: Record<string, unknown>): ControllerSnapshot {
    if (data.active) {
      this.ctx.editingActive = true;
      this.ctx.editingHeartbeatAt = Date.now();
      this.render();
    } else {
      this.editPill.exitEditMode({ cancelPending: Boolean(data.cancelPending) });
    }
    return buildSnapshot(this.ctx);
  }

  control = (data: Record<string, unknown>): unknown => {
    const { ctx } = this;
    // Polling reads existing page state; only explicit refresh reloads subtitles.
    this.watcher.tick();
    const action = data.action as string;
    if (action === "GET_DIAGNOSTICS") {
      return {
        route: ctx.ref?.route || "",
        stage: ctx.stage,
        awaitMedia: ctx.awaitMedia,
        ready: isPlaybackValid(ctx),
        diagnostics: ctx.diag.snapshot(),
      };
    }
    if (action === "state") {
      return this.handleStatePoll(data);
    }
    if (!ctx.ref || data.route !== ctx.ref.route) {
      fail("SENDER", "视频已切换，请等待弹窗更新后重试。");
    }
    if (action === "SET_EDITING_STATE" || action === "setEditingState") {
      return this.handleEditingCommand(data);
    }
    if (
      ctx.editingActive &&
      ["edit", "captureEdge", "inspectEdge", "INSPECT_EDGE"].includes(action)
    ) {
      ctx.editingHeartbeatAt = Date.now();
    }
    if (action === "cancel") {
      ctx.diag.clearRetryTimer();
      this.sync.cancelAnalysis();
      return buildSnapshot(ctx);
    }
    validateControlGuards(ctx, data);
    if (action === "MARK_TOGGLE" || action === "markToggle") {
      return this.control({
        ...data,
        action: ctx.pendingMarkStart === null ? "MARK_START" : "MARK_END",
      });
    }
    dispatchControlAction(ctx, data, this.sync, this.mark);
    return buildSnapshot(ctx);
  };

  observe = (listener: (snapshot: ControllerSnapshot) => void): (() => void) => {
    this.ctx.observers.add(listener);
    listener(buildSnapshot(this.ctx));
    return () => this.ctx.observers.delete(listener);
  };

  destroy = (): void => {
    const { ctx } = this;
    ctx.generation++;
    ctx.ref = null;
    ctx.pendingMarkStart = null;
    ctx.previewSkipIndex = -1;
    ctx.editingActive = false;
    ctx.editingHeartbeatAt = 0;
    ctx.mutationQueue = [];
    ctx.mutationSeq++;
    ctx.diag.clearRetryTimer();
    clearInterval(this.interval);
    if (typeof window?.removeEventListener === "function") {
      window.removeEventListener("popstate", this.onHistoryNav);
      window.removeEventListener("hashchange", this.onHistoryNav);
    }
    this.mark.clearMarkToast();
    this.editPill.clear();
    this.mark.removeMarkButtons();
    ctx.abort.abort();
    this.unsubscribe();
    ctx.observers.clear();
    this.watcher.detachMedia();
    ctx.timeline.clear();
    ctx.host.remove();
  };
}

globalThis.BiliSkipContent = ((transport: BiliSkipContentOptions): BiliSkipContentController => {
  const controller = new ContentController(transport);
  return {
    control: controller.control as BiliSkipContentController["control"],
    observe: controller.observe as unknown as BiliSkipContentController["observe"],
    destroy: controller.destroy,
  };
}) as typeof globalThis.BiliSkipContent;
