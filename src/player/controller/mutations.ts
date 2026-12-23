import type { RuntimeMessage } from "../../types/domain.js";
import type {
  ControllerSettings,
  MutationQueueItem,
  PlayerError,
  PlayerRecord,
  PlayerSegment,
} from "../types.js";
import { sendRequest, showError, type ControllerContext } from "./playback-state.js";

export interface MutateSegmentPayload {
  action: string;
  index?: number;
  start?: number;
  end?: number;
  brand?: string;
  seekBack?: boolean;
  fromPlayer?: boolean;
}

interface OptimisticOutcome {
  ok: boolean;
  start?: number;
  end?: number;
}

function matchesLastSkip(ctx: ControllerContext, index: number): boolean {
  if (!ctx.lastSkip || ctx.lastSkip.route !== ctx.ref?.route) {
    return false;
  }
  return ctx.lastSkip.index === index || Boolean(ctx.lastSkip.indices?.includes(index));
}

function applyDismiss(
  ctx: ControllerContext,
  target: PlayerSegment,
  index: number,
  seekBack: boolean,
): void {
  target.dismissed = true;
  ctx.ignored.add(index);
  if (seekBack && matchesLastSkip(ctx, index) && ctx.lastSkip) {
    const backTo = Math.max(0, ctx.lastSkip.from);
    ctx.lastSkip = null;
    if (ctx.video && !ctx.video.seeking) {
      ctx.seekTo(backTo, "dismiss");
    }
  } else if (matchesLastSkip(ctx, index)) {
    ctx.lastSkip = null;
  }
  ctx.host.dataset.lastAction = "dismiss";
}

function applyBoundaryEdit(
  ctx: ControllerContext,
  target: PlayerSegment,
  payload: MutateSegmentPayload,
): OptimisticOutcome {
  const index = payload.index as number;
  const duration = Number(ctx.state.record?.video?.duration || ctx.video?.duration || 0);
  const rawStart = payload.start !== undefined ? Number(payload.start) : target.start;
  const rawEnd = payload.end !== undefined ? Number(payload.end) : target.end;
  const nextStart = Math.round(Math.max(0, Math.min(duration - 1, rawStart)) * 10) / 10;
  const nextEnd = Math.round(Math.max(nextStart + 1, Math.min(duration, rawEnd)) * 10) / 10;
  if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd - nextStart < 1) {
    return { ok: false };
  }
  target.start = nextStart;
  target.end = nextEnd;
  if (typeof payload.brand === "string") {
    target.brand = payload.brand.trim().slice(0, 40);
  }
  target.edited = true;
  target.dismissed = false;
  ctx.ignored.delete(index);
  ctx.completed.delete(index);
  ctx.host.dataset.lastAction = "edit";
  return { ok: true, start: nextStart, end: nextEnd };
}

function applyOptimisticEdit(
  ctx: ControllerContext,
  segments: PlayerSegment[],
  payload: MutateSegmentPayload,
): OptimisticOutcome {
  const index = payload.index as number;
  const target = segments[index];
  if (!target) {
    return { ok: false };
  }
  if (payload.action === "dismiss") {
    applyDismiss(ctx, target, index, Boolean(payload.seekBack));
    return { ok: true, start: payload.start, end: payload.end };
  }
  if (payload.action === "restore") {
    target.dismissed = false;
    ctx.ignored.delete(index);
    ctx.completed.delete(index);
    ctx.host.dataset.lastAction = "restore";
    return { ok: true, start: payload.start, end: payload.end };
  }
  if (payload.action === "edit") {
    return applyBoundaryEdit(ctx, target, payload);
  }
  if (payload.action === "delete") {
    segments.splice(index, 1);
    ctx.ignored.clear();
    ctx.completed.clear();
    ctx.manualVisit.clear();
    ctx.previewSkipIndex = -1;
    ctx.lastSkip = null;
    ctx.host.dataset.lastAction = "delete";
    return { ok: true, start: payload.start, end: payload.end };
  }
  return { ok: false };
}

function formatMutationMessage(action: string, activeCount: number): string {
  if (action === "dismiss") {
    return "已取消该误标广告区间（本地已保存）。";
  }
  if (action === "restore") {
    return `已恢复该广告区间，共 ${activeCount} 段生效。`;
  }
  if (action === "delete") {
    return `已删除广告区间，剩余 ${activeCount} 段生效。`;
  }
  return "已微调广告区间边界（本地已保存）。";
}

function finalizeMutationPostState(
  ctx: ControllerContext,
  item: MutationQueueItem,
  mergedRecord: PlayerRecord | null,
): void {
  if (item.action === "add" && mergedRecord) {
    ctx.host.dataset.lastAction = "add";
    ctx.host.dataset.errorCode = "";
    ctx.stage = "ready";
    ctx.message = "已保存手动标记的广告区间。";
    if (item.fromPlayer && item.start !== undefined && item.end !== undefined) {
      const fmt = ctx.P.formatClockPrecise || ctx.P.formatClock;
      ctx.showMarkToast(`已保存广告 ${fmt(item.start)}–${fmt(item.end)}`);
    }
  } else if (item.action === "delete" && !mergedRecord) {
    ctx.host.dataset.lastAction = "delete";
    ctx.host.dataset.errorCode = "";
    ctx.stage = "idle";
    ctx.message = "已删除手动标记。";
    ctx.ignored.clear();
    ctx.completed.clear();
    ctx.manualVisit.clear();
    ctx.previewSkipIndex = -1;
    ctx.lastSkip = null;
  }
}

function applyMutationResponse(
  ctx: ControllerContext,
  item: MutationQueueItem,
  response: { record?: PlayerRecord | null; settings?: ControllerSettings },
  sentSeq: number,
): void {
  const nextRecord = response.record || null;
  // If newer optimistic edits arrived while this IPC was in flight, do not clobber them
  // with stale intermediate boundaries; wait for the final queued write to settle.
  if (ctx.mutationSeq !== sentSeq || ctx.mutationQueue.length > 0) {
    if (nextRecord && ctx.state.record && !ctx.state.record.key) {
      ctx.state = { ...ctx.state, record: { ...ctx.state.record, key: nextRecord.key } };
    }
    return;
  }
  const mergedRecord =
    nextRecord && ctx.state.record && nextRecord.key === ctx.state.record.key
      ? {
          ...nextRecord,
          updatedAt: Math.max(nextRecord.updatedAt || 0, ctx.state.record.updatedAt || 0),
        }
      : nextRecord;
  ctx.state = {
    ...ctx.state,
    record: mergedRecord,
    ...(item.action === "add" ? { error: null } : {}),
    ...(response.settings ? { settings: response.settings } : {}),
  };
  finalizeMutationPostState(ctx, item, mergedRecord);
  ctx.render();
}

function rollbackQueueItem(ctx: ControllerContext, item: MutationQueueItem, error: unknown): void {
  ctx.mutationQueue = [];
  ctx.state = { ...ctx.state, record: item.previousRecord, error: item.previousError };
  ctx.stage = item.previousStage;
  ctx.host.dataset.errorCode = item.previousErrorCode;
  showError(ctx, error);
  if (item.fromPlayer) {
    ctx.showMarkToast((error as PlayerError)?.message || "保存失败", true);
  }
}

function buildUpdateRequest(ctx: ControllerContext, item: MutationQueueItem): RuntimeMessage {
  return {
    type: "UPDATE_RECORD_SEGMENTS",
    video: ctx.ref,
    key: ctx.state.record?.key || item.fallbackKey || "",
    action: item.action,
    index: item.index,
    start: item.start,
    end: item.end,
    ...(typeof item.brand === "string" ? { brand: item.brand } : {}),
    duration: ctx.video?.duration || item.duration || 0,
    title: document.title || ctx.state.video?.title || "",
  };
}

async function processQueueItem(
  ctx: ControllerContext,
  item: MutationQueueItem,
  epoch: number,
): Promise<boolean> {
  const sentSeq = ctx.mutationSeq;
  try {
    const response = await sendRequest<{
      record?: PlayerRecord | null;
      settings?: ControllerSettings;
    }>(ctx, buildUpdateRequest(ctx, item));
    if (epoch !== ctx.generation) {
      return false;
    }
    if (response && Object.prototype.hasOwnProperty.call(response, "record")) {
      applyMutationResponse(ctx, item, response, sentSeq);
    }
    return true;
  } catch (error) {
    if (epoch === ctx.generation) {
      rollbackQueueItem(ctx, item, error);
    }
    return false;
  }
}

function flushMutationQueue(ctx: ControllerContext, epoch: number): void {
  if (ctx.mutationFlushing || epoch !== ctx.generation) {
    return;
  }
  ctx.mutationFlushing = true;
  void (async () => {
    try {
      while (ctx.mutationQueue.length && epoch === ctx.generation) {
        const item = ctx.mutationQueue.shift() as MutationQueueItem;
        if (!(await processQueueItem(ctx, item, epoch))) {
          return;
        }
      }
    } finally {
      ctx.mutationFlushing = false;
      if (ctx.mutationQueue.length && epoch === ctx.generation) {
        flushMutationQueue(ctx, epoch);
      }
    }
  })();
}

function enqueueMutationJob(ctx: ControllerContext, job: MutationQueueItem): void {
  // Coalesce back-to-back queued edits on the same segment index before sending IPC.
  const lastQueued = ctx.mutationQueue[ctx.mutationQueue.length - 1];
  if (
    job.action === "edit" &&
    lastQueued &&
    lastQueued.action === "edit" &&
    lastQueued.index === job.index
  ) {
    lastQueued.start = job.start;
    lastQueued.end = job.end;
    if (typeof job.brand === "string") {
      lastQueued.brand = job.brand;
    }
  } else {
    ctx.mutationQueue.push(job);
  }
}

function commitOptimisticLocalUpdate(
  ctx: ControllerContext,
  payload: MutateSegmentPayload,
  now: number,
): OptimisticOutcome {
  if (!ctx.state.record || !["dismiss", "restore", "edit", "delete"].includes(payload.action)) {
    ctx.mutationSeq++;
    return { ok: true, start: payload.start, end: payload.end };
  }
  const segments = ctx.state.record.segments.map((item) => ({ ...item }));
  const outcome = applyOptimisticEdit(ctx, segments, payload);
  if (!outcome.ok) {
    return { ok: false };
  }
  ctx.mutationSeq++;
  if (
    payload.action === "delete" &&
    ctx.state.record.source === "manual" &&
    segments.length === 0
  ) {
    ctx.state = { ...ctx.state, record: null };
    ctx.stage = "idle";
    ctx.message = "已删除手动标记。";
  } else {
    ctx.state = {
      ...ctx.state,
      record: { ...ctx.state.record, segments, localOnly: true, updatedAt: now },
    };
    const activeCount = segments.filter((item) => !item.dismissed).length;
    ctx.message = formatMutationMessage(payload.action, activeCount);
  }
  ctx.render();
  return outcome;
}

function createMutationJob(
  ctx: ControllerContext,
  payload: MutateSegmentPayload,
  outcome: OptimisticOutcome,
  previous: {
    record: PlayerRecord | null | undefined;
    stage: string;
    error: ControllerContext["state"]["error"];
    errorCode: string;
  },
): MutationQueueItem {
  return {
    action: payload.action,
    index: payload.index,
    start: outcome.start,
    end: outcome.end,
    ...(typeof payload.brand === "string" ? { brand: payload.brand } : {}),
    fromPlayer: Boolean(payload.fromPlayer),
    fallbackKey: previous.record?.key || "",
    duration: ctx.video?.duration || previous.record?.video?.duration || 0,
    previousRecord: previous.record,
    previousStage: previous.stage,
    previousError: previous.error,
    previousErrorCode: previous.errorCode,
  };
}

export function mutateSegment(ctx: ControllerContext, payload: MutateSegmentPayload): void {
  if (!ctx.ref) {
    return;
  }
  const epoch = ctx.generation;
  const previous = {
    record: ctx.state.record,
    stage: ctx.stage,
    error: ctx.state.error,
    errorCode: ctx.host.dataset.errorCode || "",
  };
  const prevStamp = previous.record?.updatedAt || previous.record?.createdAt || 0;
  const now = Math.max(Date.now(), prevStamp + 1);
  // Apply optimistic local update immediately so timeline and playback react without waiting on IPC.
  const outcome = commitOptimisticLocalUpdate(ctx, payload, now);
  if (!outcome.ok) {
    return;
  }
  enqueueMutationJob(ctx, createMutationJob(ctx, payload, outcome, previous));
  flushMutationQueue(ctx, epoch);
}
