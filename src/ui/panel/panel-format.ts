import type { PanelSnap, PlayerCoreApi, PlayerRecord, PlayerSegment } from "./panel-types";

export function hasSubsecond(value: unknown): boolean {
  const n = Number(value) || 0;
  return Math.abs(n - Math.round(n)) > 0.01;
}

export function formatRange(P: PlayerCoreApi, start: number, end: number, precise = false): string {
  const usePrecise = precise || hasSubsecond(start) || hasSubsecond(end);
  const fmt = (usePrecise ? P.formatClockPrecise : P.formatClock) || P.stamp;
  return `${fmt(start)}–${fmt(end)}`;
}

export function preciseClock(P: PlayerCoreApi): (seconds: number) => string {
  return P.formatClockPrecise || P.formatClock;
}

export function isManualSegment(
  record: PlayerRecord | null | undefined,
  segment: PlayerSegment | null | undefined,
): boolean {
  return Boolean(segment?.manual || segment?.decision === "manual" || record?.source === "manual");
}

export function displayBrand(segment: PlayerSegment | null | undefined): string {
  const raw = String(segment?.brand || "").trim();
  return raw && raw !== "手动标记" ? raw : "广告片段";
}

export function displayDecisionBadge(
  P: PlayerCoreApi,
  record: PlayerRecord,
  segment: PlayerSegment,
): string {
  if (segment.dismissed) {
    return "已取消";
  }
  if (record?.source === "manual" && isManualSegment(record, segment)) {
    return segment.edited ? "已微调" : "";
  }
  return P.decisionLabel(segment);
}

export function formatDurationCompact(seconds: unknown): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m > 0) {
    return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
  }
  return `${s}秒`;
}

export function defaultSummaryText(record: PlayerRecord | null | undefined): string {
  if (!record) {
    return "广告标记";
  }
  const activeCount = record.segments.filter((item) => !item.dismissed).length;
  const dismissedCount = record.segments.length - activeCount;
  if (dismissedCount > 0) {
    return `${activeCount} 段广告（已取消 ${dismissedCount}）`;
  }
  return `${record.segments.length} 段广告`;
}

/** Pending manual-mark start from the player snapshot, or `null` when not capturing. */
export function pendingMarkStart(snap: PanelSnap | null | undefined): number | null {
  const value = snap?.player?.pendingMarkStart ?? snap?.pendingMarkStart ?? null;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function recordSignature(snap: PanelSnap | null | undefined): string {
  const segments = snap?.record?.segments;
  const segSig = segments
    ? JSON.stringify(
        segments.map((s) => [
          s.start,
          s.end,
          s.brand || "",
          Boolean(s.dismissed),
          Boolean(s.edited),
        ]),
      )
    : "";
  if (snap?.recordToken) {
    return `${snap.recordToken}:${segSig}`;
  }
  return `none:${Boolean(snap?.video)}:${Boolean(snap?.busy)}:${snap?.stage || ""}`;
}

export function usageLine(record: PlayerRecord): string {
  const usage = record.usage as
    { provider?: unknown; credit?: unknown; costCny?: unknown } | null | undefined;
  if (!usage) {
    return "";
  }
  if (usage.provider === "compatible") {
    return typeof usage.credit === "number" && Number.isFinite(usage.credit)
      ? `接口消耗：${usage.credit} 积分`
      : "";
  }
  const cost = usage.costCny;
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
    return `参考费用：¥${cost.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return "";
}
