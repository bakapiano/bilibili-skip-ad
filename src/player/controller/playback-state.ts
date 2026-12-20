import type { RuntimeMessage } from "../../types/domain.js";
import type {
  ActiveSegmentInfo,
  AwaitMediaSnapshot,
  ContentTransportRequest,
  ControllerPageState,
  ControllerPlayerState,
  ControllerSettings,
  ControllerSnapshot,
  LastSkipInfo,
  MutationQueueItem,
  PlayerCoreApi,
  PlayerError,
  PlayerSegment,
  PlayerVideoRef,
  SeekIntent,
  TimelineInstance,
} from "../types.js";
import type { DiagnosticsTracker } from "./diagnostics.js";

export const MEDIA_SWITCH_WINDOW_MS = 10000;
export const AWAIT_MEDIA_FALLBACK_MS = 2500;
export const EDITING_TTL_MS = 2500;

export interface ControllerContext {
  readonly P: PlayerCoreApi;
  readonly timeline: TimelineInstance;
  readonly abort: AbortController;
  readonly observers: Set<(snapshot: ControllerSnapshot) => void>;
  readonly host: HTMLDivElement;
  readonly request: ContentTransportRequest;
  readonly diag: DiagnosticsTracker;

  ref: PlayerVideoRef | null;
  generation: number;
  activityId: number;
  routeSince: number;
  video: HTMLVideoElement | null;
  observedSource: string;
  observedDuration: number;
  lastObservedTime: number;
  mediaRoute: string | null;
  awaitMedia: boolean;
  routeHadReadyMedia: boolean;
  mediaSwitchedAt: number;
  mediaSwitchedRoute: string | null;
  awaitMediaSnapshot: AwaitMediaSnapshot | null;

  state: ControllerPageState;
  settings: ControllerSettings;
  settingsReady: boolean;
  loading: boolean;
  analyzing: boolean;
  uploading: boolean;
  stage: string;
  message: string;
  displayedMessage: string;

  lastSkip: LastSkipInfo | null;
  skipSequence: number;
  readonly ignored: Set<number>;
  readonly completed: Set<number>;
  readonly manualVisit: Set<number>;
  readonly autoAttempted: Set<string>;
  seekIntent: SeekIntent | null;
  settingCurrentTime: boolean;
  externalSeek: boolean;

  pendingMarkStart: number | null;
  previewSkipIndex: number;
  editingActive: boolean;
  editingHeartbeatAt: number;
  editingExitSeq: number;

  mutationSeq: number;
  mutationFlushing: boolean;
  mutationQueue: MutationQueueItem[];

  // Cross-module callbacks wired in index.ts
  render: () => void;
  control: (data: Record<string, unknown>) => unknown;
  refresh: (preferShared?: boolean, transcribeForCache?: boolean) => Promise<void>;
  maybeAuto: () => void;
  maybeRecoverAwaitMedia: () => boolean;
  seekTo: (target: number, kind: string) => void;
  showMarkToast: (text: string, isError?: boolean) => void;
  clearMarkToast: () => void;
  removeMarkButtons: () => void;
  clearEditPill: () => void;
}

export function createError(code: string, text: string): PlayerError {
  return Object.assign(new Error(text), { code });
}

export function fail(code: string, text: string): never {
  throw createError(code, text);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || (target as Node).nodeType !== 1) {
    return false;
  }
  const el = target as HTMLElement;
  return Boolean(
    el.isContentEditable ||
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.closest?.("input, textarea, select") ||
    String(el.id || "")
      .toLowerCase()
      .includes("editable"),
  );
}

export function findPrimaryVideo(): HTMLVideoElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLVideoElement>("video"))
      .filter((element) => element.getBoundingClientRect().width > 100)
      .sort((a, b) => {
        const x = a.getBoundingClientRect();
        const y = b.getBoundingClientRect();
        return y.width * y.height - x.width * x.height;
      })[0] || null
  );
}

export async function sendRequest<T = Record<string, unknown>>(
  ctx: ControllerContext,
  payload: RuntimeMessage,
): Promise<T> {
  try {
    const response = await ctx.request(payload);
    if (!response?.ok) {
      throw createError(
        response?.error?.code || "MESSAGE",
        response?.error?.message || "扩展响应未完成，请刷新视频页。",
      );
    }
    return response.data as T;
  } catch (error) {
    const err = error as PlayerError;
    if (/context invalidated|Receiving end does not exist/i.test(err?.message || "")) {
      throw new Error("扩展已更新，请刷新视频页面。", { cause: error });
    }
    throw error;
  }
}

export function showError(ctx: ControllerContext, error: unknown): void {
  const err = error as PlayerError;
  ctx.stage = "error";
  ctx.host.dataset.errorCode = err?.code || "MESSAGE";
  ctx.message = err?.message || "操作未完成，请重试。";
  ctx.render();
}

function isShortExempt(ctx: ControllerContext): boolean {
  const { settings, state, video } = ctx;
  return Boolean(
    settings.shortVideoExempt &&
    state.record &&
    state.record.source !== "manual" &&
    (video?.duration ?? Infinity) < (settings.shortVideoMinutes ?? 0) * 60,
  );
}

export function isPlaybackValid(ctx: ControllerContext): boolean {
  const { ref, state, video, awaitMedia, routeSince, P } = ctx;
  if (!ref || !state.record || state.exempt || !video || awaitMedia) {
    return false;
  }
  if (P.parse(location.href)?.route !== ref.route || isShortExempt(ctx) || video.readyState < 1) {
    return false;
  }
  return Date.now() - routeSince > 600 && P.matches(state.record, ref, video.duration);
}

export function currentSegment(ctx: ControllerContext): PlayerSegment | null {
  if (!isPlaybackValid(ctx) || !ctx.state.record || !ctx.video) {
    return null;
  }
  return ctx.P.at(ctx.state.record.segments, ctx.video.currentTime, ctx.ignored) || null;
}

export function activeVisibleSegment(ctx: ControllerContext): ActiveSegmentInfo | null {
  if (!isPlaybackValid(ctx) || !ctx.state.record?.segments?.length || !ctx.video) {
    return null;
  }
  const time = ctx.video.currentTime;
  for (const [index, item] of ctx.state.record.segments.entries()) {
    if (!item.dismissed && time >= item.start && time < item.end) {
      return {
        index,
        start: item.start,
        end: item.end,
        brand: item.brand || "广告",
        automatic: ctx.P.automatic(ctx.state.record, item, ctx.settings.confidenceThreshold),
        ignored: ctx.ignored.has(index),
      };
    }
  }
  return null;
}

export function isEditingSuppressed(ctx: ControllerContext): boolean {
  if (
    ctx.editingActive &&
    ctx.editingHeartbeatAt > 0 &&
    Date.now() - ctx.editingHeartbeatAt > EDITING_TTL_MS
  ) {
    ctx.editingActive = false;
    ctx.editingHeartbeatAt = 0;
  }
  return ctx.editingActive || ctx.pendingMarkStart !== null;
}

function buildPlayerSnapshot(ctx: ControllerContext, editingMode: boolean): ControllerPlayerState {
  const valid = isPlaybackValid(ctx);
  const seeking = Boolean(ctx.video?.seeking);
  const duration = ctx.video && Number.isFinite(ctx.video.duration) ? ctx.video.duration : 0;
  return {
    ready: valid && !seeking,
    canSkip: Boolean(currentSegment(ctx) && !seeking),
    canUndo: Boolean(ctx.lastSkip && valid && !seeking),
    lastSkip: ctx.lastSkip && valid ? { ...ctx.lastSkip } : null,
    activeSegment: activeVisibleSegment(ctx),
    currentTime: ctx.video?.currentTime || 0,
    duration,
    paused: ctx.video?.paused ?? true,
    pendingMarkStart: ctx.pendingMarkStart,
    editingActive: ctx.editingActive,
    editingMode,
    editingExitSeq: ctx.editingExitSeq,
  };
}

export function buildSnapshot(ctx: ControllerContext): ControllerSnapshot {
  const editingMode = isEditingSuppressed(ctx);
  const record = ctx.state.record;
  return {
    ...ctx.state,
    activityId: ctx.activityId,
    video: ctx.ref,
    videoTitle: ctx.state.video?.title || "",
    settings: ctx.settings,
    settingsReady: ctx.settingsReady,
    stage: ctx.stage,
    errorCode: ctx.host.dataset.errorCode || "",
    message: ctx.displayedMessage,
    busy: ctx.loading || ctx.analyzing || ctx.uploading,
    analyzing: ctx.analyzing,
    uploading: ctx.uploading,
    awaitMedia: ctx.awaitMedia,
    recordToken: record ? `${record.key}:${record.updatedAt || record.createdAt}` : "",
    pendingMarkStart: ctx.pendingMarkStart,
    editingActive: ctx.editingActive,
    editingMode,
    editingExitSeq: ctx.editingExitSeq,
    diagnostics: ctx.diag.snapshot(),
    player: buildPlayerSnapshot(ctx, editingMode),
  };
}
