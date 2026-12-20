import {
  getPlayerCore,
  type NetDurationInfo,
  type PlayerRecord,
  type PlayerSegment,
  type TimelineInstance,
} from "./types.js";

interface LayerEntry {
  layer: HTMLDivElement;
  previousPosition: string;
  positionChanged: boolean;
  token: string;
}

interface RenderLayerPayload {
  record: PlayerRecord | null;
  segments: PlayerSegment[];
  duration: number;
  pendingStart: number | null;
  hasPending: boolean;
}

const TOOLTIP_STYLE =
  "position:absolute;bottom:calc(100% + 10px);left:0;transform:translateX(-50%);display:none;pointer-events:none;z-index:60;white-space:nowrap;padding:3px 8px;border-radius:6px;background:rgba(24,25,28,0.92);border:1px solid rgba(255,181,71,0.55);color:#fff;font:600 11px/1.4 system-ui,'Microsoft YaHei',sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.3)";

const NET_DURATION_STYLE =
  "margin-left:4px;color:#ffb547;font-size:11px;font-variant-numeric:tabular-nums;opacity:0.92";

const LAYER_STYLE =
  "position:absolute;inset:0;display:block;pointer-events:none;z-index:2;overflow:hidden;border-radius:inherit";

const MARKER_STYLE =
  "position:absolute;top:0;height:100%;display:block;pointer-events:none;background:#ffb547;box-shadow:inset 0 0 0 1px #8b580044";

const PENDING_PIN_STYLE =
  "position:absolute;top:0;height:100%;width:4px;min-width:4px;transform:translateX(-50%);display:block;pointer-events:none;background:#ffd166;box-shadow:0 0 0 1px rgba(24,25,28,0.85),0 0 6px rgba(255,181,71,0.95);z-index:3";

function isValidPending(pendingStart: number | null, duration: number): boolean {
  return (
    pendingStart !== null &&
    Number.isFinite(pendingStart) &&
    pendingStart >= 0 &&
    Number.isFinite(duration) &&
    duration > 0
  );
}

function queryScheduleTargets(player: Element | null, active: boolean): HTMLElement[] {
  if (!active || !player) {
    return [];
  }
  return Array.from(
    player.querySelectorAll<HTMLElement>(
      ".bpx-player-progress-schedule-wrap,.bpx-player-shadow-progress-schedule-wrap",
    ),
  );
}

class Timeline implements TimelineInstance {
  private readonly document: Document;
  private readonly layers = new Map<HTMLElement, LayerEntry>();
  private tooltip: HTMLDivElement | null = null;
  private tooltipTarget: HTMLElement | null = null;
  private tooltipCleanup: (() => void) | null = null;
  private activeRecord: PlayerRecord | null = null;
  private activeSegments: PlayerSegment[] = [];
  private netEl: HTMLSpanElement | null = null;

  constructor(doc: Document = document) {
    this.document = doc;
  }

  private remove(wrap: HTMLElement, entry: LayerEntry): void {
    entry.layer.remove();
    if (entry.positionChanged && wrap.style.position === "relative") {
      wrap.style.position = entry.previousPosition;
    }
    this.layers.delete(wrap);
  }

  private clearTooltip(): void {
    this.tooltipCleanup?.();
    this.tooltipCleanup = null;
    this.tooltip?.remove();
    this.tooltip = null;
    this.tooltipTarget = null;
  }

  private clearNetDuration(): void {
    this.netEl?.remove();
    this.netEl = null;
  }

  clear(): void {
    for (const [wrap, entry] of this.layers) {
      this.remove(wrap, entry);
    }
    this.activeRecord = null;
    this.activeSegments = [];
    this.clearTooltip();
    this.clearNetDuration();
  }

  private handleTooltipMove(event: MouseEvent, seekBar: HTMLElement, tip: HTMLDivElement): void {
    const record = this.activeRecord;
    const segments = this.activeSegments;
    if (!record?.video?.duration || !segments.length) {
      tip.style.display = "none";
      return;
    }
    const rect = seekBar.getBoundingClientRect();
    if (rect.width <= 0) {
      tip.style.display = "none";
      return;
    }
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const time = ratio * record.video.duration;
    const hit = segments.find((item) => time >= item.start && time <= item.end);
    if (!hit) {
      tip.style.display = "none";
      return;
    }
    const P = getPlayerCore();
    const range = P ? `${P.stamp(hit.start)}–${P.stamp(hit.end)}` : "";
    const label = hit.brand && hit.brand !== "手动标记" ? hit.brand : "广告";
    tip.textContent = `恰饭 ${label} ${range}`.trim();
    const clampedX = Math.max(56, Math.min(rect.width - 56, event.clientX - rect.left));
    tip.style.left = `${clampedX}px`;
    tip.style.display = "block";
  }

  private syncTooltip(player: Element | null | undefined): void {
    const seekBar = (player?.querySelector?.(".bpx-player-progress-wrap") ||
      player?.querySelector?.(".bpx-player-progress-schedule-wrap") ||
      null) as HTMLElement | null;
    if (!seekBar || !this.activeRecord || !this.activeSegments.length) {
      this.clearTooltip();
      return;
    }
    if (this.tooltipTarget === seekBar && this.tooltip?.isConnected) {
      return;
    }
    this.clearTooltip();
    const tip = this.document.createElement("div");
    tip.className = "biliskip-timeline-tooltip";
    tip.setAttribute("aria-hidden", "true");
    tip.style.cssText = TOOLTIP_STYLE;
    if (globalThis.getComputedStyle(seekBar).position === "static") {
      seekBar.style.position = "relative";
    }
    seekBar.append(tip);
    const onMove = (event: MouseEvent): void => {
      this.handleTooltipMove(event, seekBar, tip);
    };
    const onLeave = (): void => {
      tip.style.display = "none";
    };
    seekBar.addEventListener("mousemove", onMove);
    seekBar.addEventListener("mouseleave", onLeave);
    this.tooltip = tip;
    this.tooltipTarget = seekBar;
    this.tooltipCleanup = () => {
      seekBar.removeEventListener("mousemove", onMove);
      seekBar.removeEventListener("mouseleave", onLeave);
    };
  }

  private syncNetDuration(
    player: Element | null | undefined,
    netInfo: NetDurationInfo | null,
  ): void {
    const durationEl = player?.querySelector?.(".bpx-player-ctrl-time-duration") || null;
    const P = getPlayerCore();
    if (!durationEl || !netInfo || !P?.formatClock) {
      this.clearNetDuration();
      return;
    }
    if (!this.netEl || this.netEl.parentElement !== durationEl.parentElement) {
      this.clearNetDuration();
      const span = this.document.createElement("span");
      span.className = "biliskip-net-duration";
      span.style.cssText = NET_DURATION_STYLE;
      durationEl.after(span);
      this.netEl = span;
    }
    const nextText = `(${P.formatClock(netInfo.net)})`;
    if (this.netEl.textContent !== nextText) {
      this.netEl.textContent = nextText;
      this.netEl.title = `跳过 ${Math.round(netInfo.skipped)} 秒恰饭后的净时长`;
    }
  }

  private ensureLayer(wrap: HTMLElement): LayerEntry {
    const existing = this.layers.get(wrap);
    if (existing) {
      return existing;
    }
    const previousPosition = wrap.style.position;
    const positionChanged = globalThis.getComputedStyle(wrap).position === "static";
    if (positionChanged) {
      wrap.style.position = "relative";
    }
    const layer = this.document.createElement("div");
    layer.className = "biliskip-native-markers";
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = LAYER_STYLE;
    wrap.append(layer);
    const entry: LayerEntry = { layer, previousPosition, positionChanged, token: "" };
    this.layers.set(wrap, entry);
    return entry;
  }

  private renderLayer(entry: LayerEntry, payload: RenderLayerPayload): void {
    const { record, segments, duration, pendingStart, hasPending } = payload;
    entry.layer.replaceChildren();
    if (record && segments.length) {
      for (const segment of segments) {
        const marker = this.document.createElement("span");
        marker.className = "biliskip-native-marker";
        marker.dataset.start = String(segment.start);
        marker.dataset.end = String(segment.end);
        marker.dataset.brand = segment.brand || "";
        marker.style.cssText = MARKER_STYLE;
        marker.style.left = `${(segment.start / record.video.duration) * 100}%`;
        marker.style.width = `${((segment.end - segment.start) / record.video.duration) * 100}%`;
        entry.layer.append(marker);
      }
    }
    if (hasPending && pendingStart !== null) {
      const pin = this.document.createElement("span");
      pin.className = "biliskip-pending-marker";
      pin.dataset.start = String(pendingStart);
      const pct = Math.max(0, Math.min(100, (pendingStart / duration) * 100));
      pin.style.cssText = PENDING_PIN_STYLE;
      pin.style.left = `${pct}%`;
      entry.layer.append(pin);
    }
  }

  private pruneStaleLayers(targets: HTMLElement[]): void {
    const active = new Set(targets);
    for (const [wrap, entry] of this.layers) {
      if (!active.has(wrap) || !entry.layer.isConnected) {
        this.remove(wrap, entry);
      }
    }
  }

  private buildToken(payload: RenderLayerPayload): string {
    const { record, segments, duration, pendingStart, hasPending } = payload;
    const hasSegments = Boolean(record && segments.length);
    return JSON.stringify([
      record?.key || "",
      record?.updatedAt || record?.createdAt || 0,
      hasSegments ? segments : [],
      hasPending ? [pendingStart, duration] : null,
    ]);
  }

  private syncTargetLayers(targets: HTMLElement[], payload: RenderLayerPayload): void {
    // A settings/preview/pending-mark change can alter the visible subset of the same record.
    const token = this.buildToken(payload);
    for (const wrap of targets) {
      const entry = this.ensureLayer(wrap);
      if (entry.token === token) {
        continue;
      }
      entry.token = token;
      this.renderLayer(entry, payload);
    }
  }

  private resolveSyncPayload(
    record: PlayerRecord | null,
    video: HTMLVideoElement | null,
    segments: PlayerSegment[] | undefined,
    pendingStart: number | null,
  ): RenderLayerPayload & { hasSegments: boolean } {
    const resolvedSegments = segments ?? record?.segments ?? [];
    const duration = Number(record?.video?.duration || video?.duration || 0);
    const hasPending = isValidPending(pendingStart, duration);
    const hasSegments = Boolean(record && resolvedSegments.length);
    return {
      record,
      segments: resolvedSegments,
      duration,
      pendingStart,
      hasPending,
      hasSegments,
    };
  }

  sync(
    record: PlayerRecord | null,
    video: HTMLVideoElement | null,
    segments?: PlayerSegment[],
    netInfo: NetDurationInfo | null = null,
    pendingStart: number | null = null,
  ): void {
    const player = video?.closest(".bpx-player-container") || null;
    const payload = this.resolveSyncPayload(record, video, segments, pendingStart);
    this.activeRecord = payload.hasSegments ? record : null;
    this.activeSegments = payload.hasSegments ? payload.segments : [];
    const targets = queryScheduleTargets(player, payload.hasSegments || payload.hasPending);
    this.pruneStaleLayers(targets);
    this.syncTargetLayers(targets, payload);
    this.syncTooltip(player);
    this.syncNetDuration(player, netInfo);
  }
}

globalThis.BiliSkipTimeline = Timeline as unknown as (options: Record<string, unknown>) => unknown;
