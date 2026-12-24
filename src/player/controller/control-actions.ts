import type { PlayerSegment } from "../types.js";
import type { ManualMarkController } from "./manual-mark.js";
import {
  activeVisibleSegment,
  buildSnapshot,
  currentSegment,
  fail,
  isPlaybackValid,
  type ControllerContext,
} from "./playback-state.js";
import { jumpSegment, seekTo, toggleAutoSkip, undoSkip } from "./skip-engine.js";
import type { SyncBridge } from "./sync-bridge.js";

const TOKEN_GUARDED_ACTIONS = new Set([
  "analyze",
  "skip",
  "undo",
  "preview",
  "previewSkip",
  "PREVIEW_SKIP",
  "inspectEdge",
  "INSPECT_EDGE",
  "captureEdge",
  "jump",
  "upload",
  "dismiss",
  "restore",
  "edit",
  "delete",
]);

const PLAYER_READY_ACTIONS = new Set([
  "skip",
  "undo",
  "preview",
  "previewSkip",
  "PREVIEW_SKIP",
  "inspectEdge",
  "INSPECT_EDGE",
  "jump",
]);

function requireSegment(
  ctx: ControllerContext,
  index: unknown,
): { index: number; seg: PlayerSegment } {
  if (
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 0 ||
    !ctx.state.record?.segments?.[index]
  ) {
    fail("MESSAGE", "广告区间编号异常。");
  }
  return { index, seg: ctx.state.record.segments[index] };
}

function requireReadyDuration(ctx: ControllerContext): number {
  if (!ctx.video || !Number.isFinite(ctx.video.duration) || ctx.video.duration <= 1) {
    fail("PLAYER", "请等待当前视频媒体就绪。");
  }
  return ctx.video.duration;
}

function livePlaybackTime(ctx: ControllerContext, duration: number): number {
  return Math.round(Math.max(0, Math.min(duration, ctx.video?.currentTime || 0)) * 10) / 10;
}

function handlePreviewOrJump(ctx: ControllerContext, data: Record<string, unknown>): void {
  const { index, seg } = requireSegment(ctx, data.index);
  if (data.action === "jump") {
    jumpSegment(ctx, seg);
    return;
  }
  ctx.previewSkipIndex = -1;
  ctx.editingActive = true;
  ctx.editingHeartbeatAt = Date.now();
  ctx.ignored.add(index);
  ctx.manualVisit.add(index);
  ctx.lastSkip = null;
  seekTo(ctx, Math.max(0, seg.start - 2), "preview");
  if (typeof ctx.video?.play === "function") {
    Promise.resolve(ctx.video.play()).catch(() => {});
  }
  ctx.host.dataset.lastAction = "preview";
  ctx.render();
}

function handlePreviewSkip(ctx: ControllerContext, data: Record<string, unknown>): void {
  const { index, seg } = requireSegment(ctx, data.index);
  ctx.ignored.delete(index);
  ctx.completed.delete(index);
  ctx.manualVisit.delete(index);
  ctx.previewSkipIndex = index;
  ctx.lastSkip = null;
  const preTarget = seg.start < 0.2 ? seg.start : Math.max(0, seg.start - 2);
  seekTo(ctx, preTarget, "previewSkip");
  if (typeof ctx.video?.play === "function") {
    Promise.resolve(ctx.video.play()).catch(() => {});
  }
  ctx.host.dataset.lastAction = "previewSkip";
  ctx.render();
}

function handleInspectEdge(ctx: ControllerContext, data: Record<string, unknown>): void {
  const { index, seg } = requireSegment(ctx, data.index);
  const edge = data.edge === "end" ? "end" : "start";
  if (typeof ctx.video?.pause === "function") {
    ctx.video.pause();
  }
  ctx.previewSkipIndex = -1;
  ctx.editingActive = true;
  ctx.editingHeartbeatAt = Date.now();
  ctx.ignored.add(index);
  ctx.manualVisit.add(index);
  ctx.lastSkip = null;
  const duration = ctx.video?.duration ?? seg.end;
  const target = edge === "end" ? Math.min(duration, Math.max(0, seg.end)) : Math.max(0, seg.start);
  seekTo(ctx, target, "inspect");
  ctx.host.dataset.lastAction = "inspect";
  ctx.render();
}

function handleCaptureEdge(
  ctx: ControllerContext,
  data: Record<string, unknown>,
  sync: SyncBridge,
): void {
  const { index, seg } = requireSegment(ctx, data.index);
  const duration = requireReadyDuration(ctx);
  const edge = data.edge === "end" ? "end" : "start";
  const liveNow = livePlaybackTime(ctx, duration);
  const nextStart = edge === "start" ? liveNow : seg.start;
  const nextEnd = edge === "end" ? liveNow : seg.end;
  if (nextEnd - nextStart < 1) {
    fail("SEGMENT", "区间长度至少需要 1 秒。");
  }
  sync.mutateSegment({
    action: "edit",
    index,
    start: nextStart,
    end: nextEnd,
    brand: typeof data.brand === "string" ? data.brand : undefined,
  });
}

function handlePlaybackControl(
  ctx: ControllerContext,
  data: Record<string, unknown>,
  sync: SyncBridge,
): boolean {
  const action = data.action as string;
  if (action === "skip") {
    const active = activeVisibleSegment(ctx);
    const segment =
      currentSegment(ctx) ||
      (active && ctx.state.record ? ctx.state.record.segments[active.index] : null);
    if (segment) {
      jumpSegment(ctx, segment);
    }
    return true;
  }
  if (action === "undo") {
    undoSkip(ctx);
    return true;
  }
  if (action === "preview" || action === "jump") {
    handlePreviewOrJump(ctx, data);
    return true;
  }
  if (action === "previewSkip" || action === "PREVIEW_SKIP") {
    handlePreviewSkip(ctx, data);
    return true;
  }
  if (action === "inspectEdge" || action === "INSPECT_EDGE") {
    handleInspectEdge(ctx, data);
    return true;
  }
  if (action === "captureEdge") {
    handleCaptureEdge(ctx, data, sync);
    return true;
  }
  return false;
}

function handleMarkControl(
  ctx: ControllerContext,
  data: Record<string, unknown>,
  mark: ManualMarkController,
  sync: SyncBridge,
): boolean {
  const action = data.action as string;
  if (action === "MARK_START" || action === "markStart") {
    const liveNow = livePlaybackTime(ctx, requireReadyDuration(ctx));
    mark.setPendingMark(liveNow);
    if (data.fromPlayer) {
      const fmt = ctx.P.formatClockPrecise || ctx.P.formatClock;
      mark.showMarkToast(`已标记起点 ${fmt(liveNow)}`);
    }
    ctx.render();
    return true;
  }
  if (action === "MARK_END" || action === "markEnd") {
    if (ctx.pendingMarkStart === null) {
      fail("SEGMENT", "请先标记广告起点。");
    }
    const liveNow = livePlaybackTime(ctx, requireReadyDuration(ctx));
    const start = Math.min(ctx.pendingMarkStart, liveNow);
    const end = Math.max(ctx.pendingMarkStart, liveNow);
    if (end - start < 1) {
      if (data.fromPlayer) {
        mark.showMarkToast("标记区间至少需要 1 秒", true);
      }
      fail("SEGMENT", "手动标记起点与终点间隔至少 1 秒。");
    }
    mark.setPendingMark(null);
    sync.mutateSegment({
      action: "add",
      start,
      end,
      brand: typeof data.brand === "string" ? data.brand : undefined,
      fromPlayer: Boolean(data.fromPlayer),
    });
    return true;
  }
  if (action === "MARK_CANCEL" || action === "markCancel") {
    mark.setPendingMark(null);
    if (data.fromPlayer) {
      mark.showMarkToast("已取消当前打点");
    }
    ctx.render();
    return true;
  }
  return false;
}

function isBusyAllowed(ctx: ControllerContext, action: string): boolean {
  if (["skip", "MARK_START", "markStart", "MARK_CANCEL", "markCancel"].includes(action)) {
    return true;
  }
  return ["MARK_TOGGLE", "markToggle"].includes(action) && ctx.pendingMarkStart === null;
}

function hasValidRecordToken(
  ctx: ControllerContext,
  action: string,
  recordToken: unknown,
): boolean {
  if (!TOKEN_GUARDED_ACTIONS.has(action)) {
    return true;
  }
  if (recordToken === buildSnapshot(ctx).recordToken) {
    return true;
  }
  return (
    ["edit", "captureEdge"].includes(action) &&
    Boolean(ctx.state.record?.key) &&
    typeof recordToken === "string" &&
    recordToken.startsWith(`${ctx.state.record?.key}:`)
  );
}

export function validateControlGuards(ctx: ControllerContext, data: Record<string, unknown>): void {
  const action = data.action as string;
  if ((ctx.loading || ctx.analyzing || ctx.uploading) && !isBusyAllowed(ctx, action)) {
    fail("BUSY", "当前任务正在进行，请稍后操作。");
  }
  if (ctx.state.exempt && ["analyze", "skip", "preview", "jump", "upload"].includes(action)) {
    fail("EXEMPT", "视频短于设定时长，已按设置跳过识别");
  }
  if (!hasValidRecordToken(ctx, action, data.recordToken)) {
    fail("CACHE", "广告标记已更新，请等待面板刷新后重试");
  }
  if (PLAYER_READY_ACTIONS.has(action) && (!isPlaybackValid(ctx) || ctx.video?.seeking)) {
    fail("PLAYER", "视频正在加载，请稍候…");
  }
}

function resolveDismissIndices(ctx: ControllerContext, data: Record<string, unknown>): number[] {
  const raw = Array.isArray(data.indices) ? data.indices : [data.index];
  const unique: number[] = [];
  for (const item of raw) {
    const { index } = requireSegment(ctx, item);
    if (!unique.includes(index)) {
      unique.push(index);
    }
  }
  return unique;
}

function handleRecordMutationControl(
  ctx: ControllerContext,
  data: Record<string, unknown>,
  sync: SyncBridge,
): boolean {
  const action = data.action as string;
  if (action === "dismiss") {
    const indices = resolveDismissIndices(ctx, data);
    const shouldSeekBack = data.seekBack === true;
    for (const [offset, index] of indices.entries()) {
      sync.mutateSegment({
        action: "dismiss",
        index,
        seekBack: shouldSeekBack && offset === 0,
      });
    }
    return true;
  }
  if (action === "restore" || action === "edit" || action === "delete") {
    const { index } = requireSegment(ctx, data.index);
    sync.mutateSegment({
      action,
      index,
      start: data.start as number | undefined,
      end: data.end as number | undefined,
      brand: typeof data.brand === "string" ? data.brand : undefined,
      seekBack: data.seekBack === true,
    });
    return true;
  }
  if (action === "add") {
    requireReadyDuration(ctx);
    sync.mutateSegment({
      action: "add",
      start: data.start as number | undefined,
      end: data.end as number | undefined,
      brand: data.brand as string | undefined,
    });
    return true;
  }
  return false;
}

export function dispatchControlAction(
  ctx: ControllerContext,
  data: Record<string, unknown>,
  sync: SyncBridge,
  mark: ManualMarkController,
): void {
  const action = data.action as string;
  if (
    handlePlaybackControl(ctx, data, sync) ||
    handleMarkControl(ctx, data, mark, sync) ||
    handleRecordMutationControl(ctx, data, sync)
  ) {
    return;
  }
  if (action === "analyze") {
    ctx.diag.clearRetryTimer();
    if (!ctx.settings.hasKey || !ctx.settings.consent) {
      void sync.refresh(
        Boolean(ctx.settings.sharedRead),
        Boolean(ctx.state.asrRequired && ctx.settings.sharedRead),
      );
    } else {
      void sync.analyze(Boolean(ctx.state.record), false);
    }
    return;
  }
  if (action === "refresh") {
    ctx.diag.clearRetryTimer();
    void sync.refresh();
    return;
  }
  if (action === "online") {
    ctx.diag.clearRetryTimer();
    if (!ctx.settings.sharedRead) {
      fail("SHARED_DISABLED", "请在设置中开启线上查询。");
    }
    void sync.refresh(true);
    return;
  }
  if (action === "toggle") {
    void toggleAutoSkip(ctx);
    return;
  }
  if (action === "upload") {
    if (!ctx.settings.sharedUpload || !ctx.state.record) {
      fail("SHARED_DISABLED", "请开启共享上传并准备当前视频标记。");
    }
    void sync.upload();
    return;
  }
  fail("MESSAGE", "播放器操作类型异常。");
}
