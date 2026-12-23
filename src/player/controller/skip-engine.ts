import type { ControllerSettings, PlayerSegment } from "../types.js";
import {
  currentSegment,
  isEditingSuppressed,
  isPlaybackValid,
  sendRequest,
  showError,
  type ControllerContext,
} from "./playback-state.js";

export function seekTo(ctx: ControllerContext, target: number, kind: string): void {
  if (!ctx.video || !ctx.ref) {
    return;
  }
  ctx.seekIntent = { video: ctx.video, target, kind, route: ctx.ref.route };
  ctx.externalSeek = false;
  ctx.settingCurrentTime = true;
  try {
    ctx.video.currentTime = target;
  } finally {
    ctx.settingCurrentTime = false;
  }
}

export function isOwnSeek(ctx: ControllerContext): boolean {
  if (
    !ctx.seekIntent ||
    ctx.seekIntent.video !== ctx.video ||
    ctx.seekIntent.route !== ctx.ref?.route ||
    !ctx.video
  ) {
    return false;
  }
  if (ctx.settingCurrentTime) {
    return true;
  }
  const tolerance =
    ctx.seekIntent.kind === "preview" ||
    ctx.seekIntent.kind === "inspect" ||
    ctx.seekIntent.kind === "undo" ||
    ctx.seekIntent.kind === "dismiss" ||
    ctx.seekIntent.kind === "skip"
      ? 2.5
      : 0.35;
  return Math.abs(ctx.video.currentTime - ctx.seekIntent.target) <= tolerance;
}

export function handleSeeking(ctx: ControllerContext): void {
  if (!isOwnSeek(ctx)) {
    ctx.seekIntent = null;
    ctx.externalSeek = true;
    ctx.previewSkipIndex = -1;
    ctx.ignored.clear();
    ctx.completed.clear();
    ctx.manualVisit.clear();
    ctx.lastSkip = null;
  }
}

export function handleSeeked(ctx: ControllerContext): void {
  if (!ctx.video || ctx.video.seeking) {
    return;
  }
  const explicit = ctx.externalSeek || !isOwnSeek(ctx);
  ctx.seekIntent = null;
  ctx.externalSeek = false;
  if (explicit) {
    ctx.previewSkipIndex = -1;
    ctx.ignored.clear();
    ctx.completed.clear();
    ctx.manualVisit.clear();
    ctx.lastSkip = null;
    ctx.host.dataset.lastAction = "seek";
    // Match SponsorBlock default: manually seeking inside an ad enters manual-visit mode
    // instead of bouncing the user out, while showing the in-player skip/dismiss notice.
    const landed = currentSegment(ctx);
    if (landed && ctx.state.record) {
      ctx.manualVisit.add(ctx.state.record.segments.indexOf(landed));
    }
  }
  ctx.render();
}

function canChainAutoSkip(
  prev: ControllerContext["lastSkip"],
  route: string,
  index: number,
  from: number,
  now: number,
): prev is NonNullable<ControllerContext["lastSkip"]> {
  if (!prev || !prev.automatic || prev.route !== route) {
    return false;
  }
  const prevIndices = prev.indices?.length ? prev.indices : [prev.index];
  if (prevIndices.includes(index)) {
    return false;
  }
  return now - (prev.skippedAt || 0) <= 3000 || Math.abs(from - prev.to) <= 1.5;
}

function buildNextLastSkip(
  ctx: ControllerContext,
  segment: PlayerSegment,
  index: number,
  automatic: boolean,
): NonNullable<ControllerContext["lastSkip"]> {
  const video = ctx.video as HTMLVideoElement;
  const route = (ctx.ref as NonNullable<ControllerContext["ref"]>).route;
  const from = video.currentTime;
  const to = Math.min(video.duration, segment.end + 0.05);
  const addedSeconds = Math.max(0, Math.min(video.duration, segment.end) - from);
  const segBrand = segment.brand || "广告";
  const now = Date.now();
  const prev = ctx.lastSkip;
  if (automatic && canChainAutoSkip(prev, route, index, from, now)) {
    const prevIndices = prev.indices?.length ? prev.indices : [prev.index];
    const indices = [...prevIndices, index];
    const brand = prev.brand === segBrand ? segBrand : `${indices.length} 段广告`;
    return {
      id: ++ctx.skipSequence,
      automatic,
      index,
      indices,
      skippedAt: now,
      brand,
      start: Math.min(prev.start, segment.start),
      end: Math.max(prev.end, segment.end),
      from: prev.from,
      to,
      seconds: prev.seconds + addedSeconds,
      route,
    };
  }
  return {
    id: ++ctx.skipSequence,
    automatic,
    index,
    indices: [index],
    skippedAt: now,
    brand: segBrand,
    start: segment.start,
    end: segment.end,
    from,
    to,
    seconds: addedSeconds,
    route,
  };
}

export function jumpSegment(
  ctx: ControllerContext,
  segment: PlayerSegment,
  automatic = false,
): void {
  if (!isPlaybackValid(ctx) || !ctx.video || ctx.video.seeking || !ctx.state.record || !ctx.ref) {
    return;
  }
  const index = ctx.state.record.segments.indexOf(segment);
  ctx.lastSkip = buildNextLastSkip(ctx, segment, index, automatic);
  ctx.completed.add(index);
  seekTo(ctx, ctx.lastSkip.to, "skip");
  ctx.host.dataset.lastJump = `${ctx.lastSkip.from.toFixed(3)}:${ctx.lastSkip.to.toFixed(3)}`;
  ctx.host.dataset.lastAction = "skip";
  ctx.diag.record(automatic ? "auto-skip" : "manual-skip", ctx.ref.route, {
    index,
    from: Math.round(ctx.lastSkip.from * 10) / 10,
    to: Math.round(ctx.lastSkip.to * 10) / 10,
  });
  ctx.render();
}

export function undoSkip(ctx: ControllerContext): void {
  if (
    !isPlaybackValid(ctx) ||
    !ctx.lastSkip ||
    !ctx.ref ||
    ctx.lastSkip.route !== ctx.ref.route ||
    !ctx.video ||
    ctx.video.seeking
  ) {
    return;
  }
  const indices = ctx.lastSkip.indices?.length ? ctx.lastSkip.indices : [ctx.lastSkip.index];
  for (const idx of indices) {
    ctx.ignored.add(idx);
  }
  const target = ctx.lastSkip.from;
  ctx.lastSkip = null;
  seekTo(ctx, Math.max(0, target), "undo");
  ctx.host.dataset.lastAction = "undo";
  ctx.render();
}

export async function toggleAutoSkip(ctx: ControllerContext): Promise<void> {
  if (!ctx.ref) {
    return;
  }
  const value = !ctx.settings.autoSkip;
  const previous = ctx.settings.autoSkip;
  ctx.settings.autoSkip = value;
  if (value) {
    if (ctx.editingActive) {
      ctx.editingExitSeq++;
    }
    ctx.editingActive = false;
    ctx.editingHeartbeatAt = 0;
    ctx.ignored.clear();
    ctx.completed.clear();
    ctx.manualVisit.clear();
    ctx.lastSkip = null;
  }
  ctx.render();
  try {
    ctx.settings = await sendRequest<ControllerSettings>(ctx, {
      type: "SET_AUTO_SKIP",
      video: ctx.ref,
      enabled: value,
    });
    ctx.settingsReady = true;
  } catch (error) {
    ctx.settings.autoSkip = previous;
    showError(ctx, error);
  }
  ctx.render();
}

export function pruneManualVisits(ctx: ControllerContext): void {
  if (!isPlaybackValid(ctx) || !ctx.manualVisit.size || !ctx.state.record?.segments || !ctx.video) {
    return;
  }
  const time = ctx.video.currentTime;
  for (const index of [...ctx.manualVisit]) {
    const item = ctx.state.record.segments[index];
    if (!item || (time < item.start && !ctx.ignored.has(index)) || time >= item.end) {
      ctx.manualVisit.delete(index);
    }
  }
}

function canAutoSkipNow(ctx: ControllerContext, segmentIndex: number): boolean {
  if (!isPlaybackValid(ctx) || !ctx.video) {
    return false;
  }
  if (ctx.video.paused || ctx.video.seeking || ctx.externalSeek) {
    return false;
  }
  return !ctx.completed.has(segmentIndex) && !ctx.manualVisit.has(segmentIndex);
}

export function tryAutoSkip(ctx: ControllerContext, segment: PlayerSegment | null): boolean {
  if (!segment || !ctx.state.record) {
    return false;
  }
  const segmentIndex = ctx.state.record.segments.indexOf(segment);
  const forcePreviewSkip = ctx.previewSkipIndex >= 0 && ctx.previewSkipIndex === segmentIndex;
  const allowAuto = (ctx.settings.autoSkip && !isEditingSuppressed(ctx)) || forcePreviewSkip;
  if (
    !allowAuto ||
    !canAutoSkipNow(ctx, segmentIndex) ||
    !ctx.P.automatic(ctx.state.record, segment, ctx.settings.confidenceThreshold)
  ) {
    return false;
  }
  if (forcePreviewSkip) {
    ctx.previewSkipIndex = -1;
  }
  jumpSegment(ctx, segment, true);
  return true;
}
