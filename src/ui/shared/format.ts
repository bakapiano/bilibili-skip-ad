export function formatTestElapsed(elapsedMs: unknown): string {
  const ms = Number(elapsedMs);
  if (!Number.isFinite(ms) || ms < 0) {
    return "";
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

export function formatGatewayTestSuccess(result?: { elapsedMs?: number; detail?: string }): string {
  const elapsed = formatTestElapsed(result?.elapsedMs);
  const detail = String(result?.detail || "").trim();
  if (detail) {
    return elapsed ? `测试通过，耗时 ${elapsed}，${detail}` : `测试通过，${detail}`;
  }
  return elapsed ? `连接成功，耗时 ${elapsed}` : "连接成功";
}

export function formatAsrTestSuccess(result?: {
  elapsedMs?: number;
  detail?: string;
  text?: string;
}): string {
  const elapsed = formatTestElapsed(result?.elapsedMs);
  const detail = String(result?.detail || "").trim();
  const text = String(result?.text || "").trim();
  const suffix = detail || (text ? `转写结果：${text}` : "");
  if (suffix) {
    return elapsed ? `测试通过，耗时 ${elapsed}，${suffix}` : `测试通过，${suffix}`;
  }
  return elapsed ? `连接成功，耗时 ${elapsed}` : "连接成功";
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatClockPrecise(seconds: number): string {
  const totalTenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
  const whole = Math.floor(totalTenths / 10);
  const tenths = totalTenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function formatRange(start: number, end: number, precise = false): string {
  const fmt = precise ? formatClockPrecise : formatClock;
  return `${fmt(start)}–${fmt(end)}`;
}

export function formatDurationCompact(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m > 0) {
    return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
  }
  return `${s}秒`;
}
