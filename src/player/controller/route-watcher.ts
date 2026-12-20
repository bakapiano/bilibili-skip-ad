import type { PlayerVideoRef } from "../types.js";
import {
  AWAIT_MEDIA_FALLBACK_MS,
  findPrimaryVideo,
  MEDIA_SWITCH_WINDOW_MS,
  sendRequest,
  type ControllerContext,
} from "./playback-state.js";
import { handleSeeked, handleSeeking } from "./skip-engine.js";

export interface RouteWatcher {
  maybeRecoverAwaitMedia: () => boolean;
  detachMedia: () => void;
  tick: () => void;
}

export interface RouteWatcherDeps {
  loadPendingMark: (route: string) => number | null;
  clearPendingStorage: (route: string) => void;
}

function validDuration(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : NaN;
}

function hasDurationChanged(current: number, baseline: number): boolean {
  return Number.isFinite(current) && Number.isFinite(baseline) && Math.abs(current - baseline) > 2;
}

function isRewoundToStart(ctx: ControllerContext): boolean {
  const { video, awaitMediaSnapshot: snap } = ctx;
  return Boolean(
    video &&
    video.readyState >= 2 &&
    snap &&
    Number.isFinite(snap.currentTime) &&
    snap.currentTime > 3 &&
    Number.isFinite(video.currentTime) &&
    video.currentTime < 2,
  );
}

function hasProgressedSinceSwitch(ctx: ControllerContext): boolean {
  const { video, awaitMediaSnapshot: snap } = ctx;
  return Boolean(
    snap?.progressed ||
    (video &&
      snap &&
      Number.isFinite(snap.routeTimeAtSwitch) &&
      Number.isFinite(video.currentTime) &&
      video.currentTime - snap.routeTimeAtSwitch > 0.3),
  );
}

function isRecordMatchedReady(ctx: ControllerContext, currentDuration: number): boolean {
  const { state, video, ref, P } = ctx;
  return Boolean(
    state.record &&
    video &&
    ref &&
    video.readyState >= 2 &&
    P.matches(state.record, ref, currentDuration),
  );
}

function resolveAwaitRecoveryReason(ctx: ControllerContext, currentDuration: number): string {
  const { video, ref, state, awaitMediaSnapshot: snap, routeSince, P } = ctx;
  if (!video || !ref) {
    return "";
  }
  if (snap?.emptied && video.readyState >= 1) {
    return "emptied";
  }
  const matchesIfRecord = !state.record || P.matches(state.record, ref, currentDuration);
  if (snap && hasDurationChanged(currentDuration, snap.duration) && matchesIfRecord) {
    return "duration";
  }
  if (isRewoundToStart(ctx) && matchesIfRecord) {
    return "rewind";
  }
  if (isRecordMatchedReady(ctx, currentDuration)) {
    if (hasProgressedSinceSwitch(ctx)) {
      return "progress";
    }
    if (Date.now() - routeSince > AWAIT_MEDIA_FALLBACK_MS) {
      return "timeout";
    }
  }
  return "";
}

function resetRouteTransientState(ctx: ControllerContext): void {
  ctx.state = {};
  ctx.lastSkip = null;
  ctx.seekIntent = null;
  ctx.externalSeek = false;
  ctx.timeline.clear();
  if (!ctx.ref) {
    ctx.removeMarkButtons();
  }
  delete ctx.host.dataset.lastJump;
  delete ctx.host.dataset.lastAction;
  ctx.loading = false;
  ctx.analyzing = false;
  ctx.uploading = false;
  ctx.ignored.clear();
  ctx.completed.clear();
  ctx.manualVisit.clear();
  ctx.stage = "loading";
  ctx.message = "正在准备当前视频…";
}

function buildAwaitSnapshot(ctx: ControllerContext, currentDuration: number): void {
  const videoTime = Number.isFinite(ctx.video?.currentTime)
    ? (ctx.video as HTMLVideoElement).currentTime
    : NaN;
  ctx.awaitMediaSnapshot = {
    duration: Number.isFinite(ctx.observedDuration) ? ctx.observedDuration : currentDuration,
    currentTime: Number.isFinite(ctx.lastObservedTime) ? ctx.lastObservedTime : videoTime,
    routeTimeAtSwitch: videoTime,
    emptied: false,
    progressed: false,
  };
}

function isRecentMediaSwitch(ctx: ControllerContext): boolean {
  return Boolean(
    ctx.ref &&
    ctx.mediaSwitchedRoute === ctx.ref.route &&
    Date.now() - ctx.mediaSwitchedAt <= MEDIA_SWITCH_WINDOW_MS,
  );
}

function isSameSrcOldMedia(
  ctx: ControllerContext,
  next: PlayerVideoRef | null,
  candidate: HTMLVideoElement | null,
): boolean {
  return Boolean(
    candidate &&
    candidate === ctx.video &&
    candidate.currentSrc === ctx.observedSource &&
    ctx.mediaRoute !== next?.route,
  );
}

function configureAwaitMediaOnSwitch(
  ctx: ControllerContext,
  next: PlayerVideoRef | null,
  candidate: HTMLVideoElement | null,
  currentDuration: number,
): { durationSwitched: boolean; mediaJustChanged: boolean } {
  const sameVideo = Boolean(candidate && candidate === ctx.video);
  const durationSwitched = sameVideo && hasDurationChanged(currentDuration, ctx.observedDuration);
  const mediaJustChanged = durationSwitched || isRecentMediaSwitch(ctx);
  ctx.awaitMedia = Boolean(ctx.ref && isSameSrcOldMedia(ctx, next, candidate) && !mediaJustChanged);
  if (ctx.awaitMedia) {
    buildAwaitSnapshot(ctx, currentDuration);
  } else {
    ctx.awaitMediaSnapshot = null;
    if (next?.route && sameVideo && (mediaJustChanged || (candidate?.readyState ?? 0) >= 1)) {
      ctx.mediaRoute = next.route;
    }
  }
  return { durationSwitched, mediaJustChanged };
}

class RouteWatcherImpl implements RouteWatcher {
  private readonly ctx: ControllerContext;
  private readonly deps: RouteWatcherDeps;

  constructor(ctx: ControllerContext, deps: RouteWatcherDeps) {
    this.ctx = ctx;
    this.deps = deps;
  }

  private clearAwaitMedia(route: string | null = this.ctx.ref?.route || null): void {
    this.ctx.awaitMedia = false;
    this.ctx.awaitMediaSnapshot = null;
    if (route) {
      this.ctx.mediaRoute = route;
    }
  }

  private noteMediaSwitch(markEmptied = false): void {
    this.ctx.mediaSwitchedAt = Date.now();
    this.ctx.mediaSwitchedRoute = this.ctx.ref?.route || null;
    if (this.ctx.awaitMedia && this.ctx.awaitMediaSnapshot && markEmptied) {
      this.ctx.awaitMediaSnapshot.emptied = true;
    }
  }

  maybeRecoverAwaitMedia = (): boolean => {
    const { ctx } = this;
    if (!ctx.awaitMedia || !ctx.video || !ctx.ref) {
      return false;
    }
    const currentDuration = validDuration(ctx.video.duration);
    const reason = resolveAwaitRecoveryReason(ctx, currentDuration);
    if (!reason) {
      return false;
    }
    ctx.observedSource = ctx.video.currentSrc || "";
    ctx.observedDuration = currentDuration;
    ctx.lastObservedTime = Number.isFinite(ctx.video.currentTime) ? ctx.video.currentTime : NaN;
    ctx.routeHadReadyMedia = ctx.video.readyState >= 1;
    this.clearAwaitMedia(ctx.ref.route);
    ctx.diag.record("await-media-recovered", ctx.ref.route, { reason, duration: currentDuration });
    return true;
  };

  private onSeeking = (): void => handleSeeking(this.ctx);
  private onSeeked = (): void => handleSeeked(this.ctx);

  private onTimeUpdate = (): void => {
    const { ctx } = this;
    if (ctx.video && Number.isFinite(ctx.video.currentTime)) {
      if (ctx.awaitMedia) {
        if (
          ctx.awaitMediaSnapshot &&
          Number.isFinite(ctx.awaitMediaSnapshot.routeTimeAtSwitch) &&
          ctx.video.currentTime - ctx.awaitMediaSnapshot.routeTimeAtSwitch > 0.3
        ) {
          ctx.awaitMediaSnapshot.progressed = true;
        }
        this.maybeRecoverAwaitMedia();
      } else {
        ctx.lastObservedTime = ctx.video.currentTime;
      }
    }
    ctx.render();
  };

  private mediaReadySignal = (): void => {
    this.maybeRecoverAwaitMedia();
    this.ctx.render();
    this.ctx.maybeAuto();
  };

  private mediaEmptied = (): void => {
    if (this.ctx.routeHadReadyMedia || this.ctx.awaitMedia) {
      this.noteMediaSwitch(true);
    }
  };

  private mediaLoadStart = (): void => {
    if (this.ctx.routeHadReadyMedia || this.ctx.awaitMedia) {
      this.noteMediaSwitch(true);
    }
  };

  private mediaDurationChange = (): void => {
    const { ctx } = this;
    const nextDuration = validDuration(ctx.video?.duration);
    if (hasDurationChanged(nextDuration, ctx.observedDuration)) {
      this.noteMediaSwitch(false);
    }
    if (Number.isFinite(nextDuration)) {
      ctx.observedDuration = nextDuration;
    }
    if ((ctx.video?.readyState ?? 0) >= 1) {
      ctx.routeHadReadyMedia = true;
    }
    if (this.maybeRecoverAwaitMedia()) {
      ctx.render();
    }
  };

  private mediaLoaded = (): void => {
    const { ctx } = this;
    const parsedRoute = ctx.P.parse(location.href)?.route || null;
    const nextSrc = ctx.video?.currentSrc || "";
    const nextDuration = validDuration(ctx.video?.duration);
    const srcOrDurChanged =
      nextSrc !== ctx.observedSource || hasDurationChanged(nextDuration, ctx.observedDuration);
    const switched =
      ctx.routeHadReadyMedia &&
      (srcOrDurChanged || Boolean(ctx.ref && ctx.mediaSwitchedRoute === ctx.ref.route));
    if (switched) {
      this.noteMediaSwitch(false);
    }
    ctx.mediaRoute = parsedRoute;
    ctx.awaitMedia = Boolean(ctx.ref && ctx.mediaRoute !== ctx.ref.route);
    if (!ctx.awaitMedia) {
      ctx.awaitMediaSnapshot = null;
    }
    ctx.observedSource = nextSrc;
    if (Number.isFinite(nextDuration)) {
      ctx.observedDuration = nextDuration;
    }
    ctx.routeHadReadyMedia = true;
    ctx.seekIntent = null;
    ctx.externalSeek = false;
    ctx.render();
  };

  detachMedia = (): void => {
    const { video } = this.ctx;
    if (!video) {
      return;
    }
    video.removeEventListener("timeupdate", this.onTimeUpdate);
    video.removeEventListener("playing", this.mediaReadySignal);
    video.removeEventListener("canplay", this.mediaReadySignal);
    video.removeEventListener("loadedmetadata", this.mediaLoaded);
    video.removeEventListener("durationchange", this.mediaDurationChange);
    video.removeEventListener("emptied", this.mediaEmptied);
    video.removeEventListener("loadstart", this.mediaLoadStart);
    video.removeEventListener("seeking", this.onSeeking);
    video.removeEventListener("seeked", this.onSeeked);
  };

  private attachMedia(video: HTMLVideoElement): void {
    video.addEventListener("timeupdate", this.onTimeUpdate);
    video.addEventListener("playing", this.mediaReadySignal);
    video.addEventListener("canplay", this.mediaReadySignal);
    video.addEventListener("loadedmetadata", this.mediaLoaded);
    video.addEventListener("durationchange", this.mediaDurationChange);
    video.addEventListener("emptied", this.mediaEmptied);
    video.addEventListener("loadstart", this.mediaLoadStart);
    video.addEventListener("seeking", this.onSeeking);
    video.addEventListener("seeked", this.onSeeked);
  }

  private cleanupPreviousRoute(next: PlayerVideoRef | null): void {
    const { ctx } = this;
    ctx.diag.resetRetries();
    if (ctx.ref?.route && !ctx.state.record) {
      ctx.autoAttempted.delete(ctx.ref.route);
    }
    if (ctx.analyzing && ctx.ref) {
      sendRequest(ctx, { type: "ABORT_ANALYZE", video: ctx.ref }).catch(() => {});
    }
    if (ctx.ref?.route) {
      this.deps.clearPendingStorage(ctx.ref.route);
      ctx.pendingMarkStart = null;
    } else {
      ctx.pendingMarkStart = next?.route ? this.deps.loadPendingMark(next.route) : null;
    }
    ctx.previewSkipIndex = -1;
    ctx.editingActive = false;
    ctx.editingHeartbeatAt = 0;
    ctx.mutationQueue = [];
    ctx.mutationSeq++;
    ctx.clearMarkToast();
    ctx.clearEditPill();
  }

  private finalizeRouteSwitch(
    next: PlayerVideoRef | null,
    candidate: HTMLVideoElement | null,
    currentDuration: number,
  ): void {
    const { ctx } = this;
    ctx.ref = next;
    ctx.generation++;
    ctx.routeSince = Date.now();
    const videoTime =
      ctx.video && Number.isFinite(ctx.video.currentTime) ? ctx.video.currentTime : NaN;
    ctx.lastObservedTime = ctx.awaitMedia ? NaN : videoTime;
    ctx.routeHadReadyMedia = Boolean(
      !ctx.awaitMedia && candidate && candidate === ctx.video && candidate.readyState >= 1,
    );
    if (!ctx.awaitMedia && Number.isFinite(currentDuration)) {
      ctx.observedDuration = currentDuration;
    }
  }

  private handleRouteChange(next: PlayerVideoRef | null, candidate: HTMLVideoElement | null): void {
    const { ctx } = this;
    const previousRoute = ctx.ref?.route || "";
    this.cleanupPreviousRoute(next);
    const currentDuration = validDuration(ctx.video?.duration);
    const { durationSwitched, mediaJustChanged } = configureAwaitMediaOnSwitch(
      ctx,
      next,
      candidate,
      currentDuration,
    );
    this.finalizeRouteSwitch(next, candidate, currentDuration);
    ctx.diag.record("route-change", next?.route || "", {
      from: previousRoute,
      to: next?.route || "",
      awaitMedia: ctx.awaitMedia,
      durationSwitched,
      mediaJustChanged,
    });
    resetRouteTransientState(ctx);
    if (ctx.ref) {
      void ctx.refresh();
    } else {
      ctx.render();
    }
  }

  private replaceVideoElement(candidate: HTMLVideoElement | null): void {
    const { ctx } = this;
    const hadVideo = Boolean(ctx.video);
    this.detachMedia();
    ctx.video = candidate;
    ctx.observedSource = candidate?.currentSrc || "";
    ctx.observedDuration = validDuration(candidate?.duration);
    ctx.routeHadReadyMedia = Boolean(candidate && candidate.readyState >= 1);
    if (hadVideo && candidate && ctx.ref) {
      this.noteMediaSwitch(false);
    }
    this.clearAwaitMedia((candidate?.readyState ?? 0) >= 1 ? ctx.ref?.route || null : null);
    ctx.seekIntent = null;
    ctx.externalSeek = false;
    if (candidate) {
      this.attachMedia(candidate);
    }
  }

  private syncVideoElement(candidate: HTMLVideoElement | null): void {
    const { ctx } = this;
    if (candidate !== ctx.video) {
      this.replaceVideoElement(candidate);
      return;
    }
    if (!ctx.video) {
      return;
    }
    const nextDuration = validDuration(ctx.video.duration);
    if (ctx.video.currentSrc !== ctx.observedSource) {
      ctx.observedSource = ctx.video.currentSrc;
      if (Number.isFinite(nextDuration)) {
        ctx.observedDuration = nextDuration;
      }
      if (ctx.ref) {
        this.noteMediaSwitch(false);
      }
      this.clearAwaitMedia(ctx.ref?.route || null);
      return;
    }
    if (ctx.awaitMedia) {
      this.maybeRecoverAwaitMedia();
      return;
    }
    if (hasDurationChanged(nextDuration, ctx.observedDuration) && ctx.ref) {
      this.noteMediaSwitch(false);
    }
    if (Number.isFinite(nextDuration)) {
      ctx.observedDuration = nextDuration;
    }
    if (ctx.video.readyState >= 1) {
      ctx.routeHadReadyMedia = true;
    }
    if (Number.isFinite(ctx.video.currentTime)) {
      ctx.lastObservedTime = ctx.video.currentTime;
    }
  }

  tick = (): void => {
    const next = this.ctx.P.parse(location.href);
    const candidate = findPrimaryVideo();
    if (next?.route !== this.ctx.ref?.route) {
      this.handleRouteChange(next, candidate);
    }
    this.syncVideoElement(candidate);
    if (this.ctx.ref) {
      this.ctx.render();
      this.ctx.maybeAuto();
    }
  };
}

export function createRouteWatcher(ctx: ControllerContext, deps: RouteWatcherDeps): RouteWatcher {
  return new RouteWatcherImpl(ctx, deps);
}
