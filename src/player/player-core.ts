import type {
  NetDurationInfo,
  PlayerCoreApi,
  PlayerRecord,
  PlayerSegment,
  PlayerVideoRef,
} from "./types.js";

const BV_XOR_CODE = 23442827791579n;
const BV_MAX_AID = 1n << 51n;
const BV_BASE = 58n;
const BV_TABLE = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";
const BV_RE = /^BV[0-9A-Za-z]{10}$/;
const AV_RE = /^[aA][vV]([1-9][0-9]{0,15})$/;
const AID_RE = /^[1-9][0-9]{0,15}$/;
const PAGE_RE = /^[1-9][0-9]{0,3}$/;
const VIDEO_PATH_RE = /^\/(?:s\/)?video\/(BV[0-9A-Za-z]{10}|[aA][vV][1-9][0-9]{0,15})\/?$/;
const LIST_PATH_RE = /^\/(?:list|medialist\/play)\/[^/]+(?:\/([^/]+))?\/?$/;
const FESTIVAL_PATH_RE = /^\/festival\/[^/]+\/?$/;
const WATCHLATER_PATH_RE = /^\/watchlater\/?$/;
const WATCHLATER_HASH_RE = /^#\/(BV[0-9A-Za-z]{10}|[aA][vV][1-9][0-9]{0,15})(?:\/p([^/?#]+))?\/?$/;

function toAidBigInt(value: bigint | number | string): bigint | null {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) {
      return null;
    }
    return BigInt(value);
  }
  if (typeof value === "string") {
    if (!AID_RE.test(value)) {
      return null;
    }
    return BigInt(value);
  }
  return null;
}

function av2bv(value: bigint | number | string): string | null {
  const aid = toAidBigInt(value);
  if (aid === null || aid < 1n || aid >= BV_MAX_AID) {
    return null;
  }
  const chars = ["B", "V", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
  let tmp = (BV_MAX_AID | aid) ^ BV_XOR_CODE;
  for (let i = 11; i >= 3; i--) {
    chars[i] = BV_TABLE[Number(tmp % BV_BASE)];
    tmp /= BV_BASE;
  }
  [chars[3], chars[9]] = [chars[9], chars[3]];
  [chars[4], chars[7]] = [chars[7], chars[4]];
  const bvid = chars.join("");
  return BV_RE.test(bvid) ? bvid : null;
}

function parseVideoToken(token: string | null | undefined): string | null {
  if (typeof token !== "string") {
    return null;
  }
  if (BV_RE.test(token)) {
    return token;
  }
  const avMatch = token.match(AV_RE);
  return avMatch ? av2bv(avMatch[1]) : null;
}

function parsePageParam(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") {
    return 1;
  }
  if (typeof raw !== "string" || !PAGE_RE.test(raw)) {
    return null;
  }
  const page = Number(raw);
  return Number.isSafeInteger(page) && page >= 1 && page <= 1000 ? page : null;
}

function resolveQueryBvid(params: URLSearchParams): string | null {
  if (params.has("bvid")) {
    const rawBvid = params.get("bvid") || "";
    return BV_RE.test(rawBvid) ? rawBvid : null;
  }
  if (params.has("oid")) {
    const fromOid = av2bv(params.get("oid") || "");
    if (fromOid) {
      return fromOid;
    }
    if (!params.has("aid")) {
      return null;
    }
  }
  if (params.has("aid")) {
    return av2bv(params.get("aid") || "");
  }
  return null;
}

function parseWatchlater(
  rawHash: string,
  searchParams: URLSearchParams,
): { bvid: string | null; page: number | null } | null {
  const [hashPath, hashQuery = ""] = rawHash.split("?");
  if (hashPath && hashPath !== "#" && hashPath !== "#/") {
    const hashMatch = hashPath.match(WATCHLATER_HASH_RE);
    if (!hashMatch) {
      return null;
    }
    const hashParams = hashQuery
      ? new URL(`https://www.bilibili.com/?${hashQuery}`).searchParams
      : null;
    return {
      bvid: parseVideoToken(hashMatch[1]),
      page:
        hashMatch[2] !== undefined
          ? parsePageParam(hashMatch[2])
          : parsePageParam(hashParams?.get("p") ?? searchParams.get("p")),
    };
  }
  return {
    bvid: resolveQueryBvid(searchParams),
    page: parsePageParam(searchParams.get("p")),
  };
}

function resolveRouteParts(url: URL): { bvid: string | null; page: number | null } | null {
  const { pathname, searchParams, hash } = url;
  const videoMatch = pathname.match(VIDEO_PATH_RE);
  if (videoMatch) {
    return {
      bvid: parseVideoToken(videoMatch[1]),
      page: parsePageParam(searchParams.get("p")),
    };
  }
  const listMatch = pathname.match(LIST_PATH_RE);
  if (listMatch) {
    return {
      bvid:
        listMatch[1] !== undefined ? parseVideoToken(listMatch[1]) : resolveQueryBvid(searchParams),
      page: parsePageParam(searchParams.get("p")),
    };
  }
  if (FESTIVAL_PATH_RE.test(pathname)) {
    return {
      bvid: resolveQueryBvid(searchParams),
      page: parsePageParam(searchParams.get("p")),
    };
  }
  if (WATCHLATER_PATH_RE.test(pathname)) {
    return parseWatchlater(hash, searchParams);
  }
  return null;
}

function isPlaybackPage(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "www.bilibili.com") {
      return false;
    }
    const { pathname } = url;
    if (
      VIDEO_PATH_RE.test(pathname) ||
      FESTIVAL_PATH_RE.test(pathname) ||
      WATCHLATER_PATH_RE.test(pathname)
    ) {
      return true;
    }
    const listMatch = pathname.match(LIST_PATH_RE);
    if (listMatch) {
      return listMatch[1] === undefined || Boolean(parseVideoToken(listMatch[1]));
    }
    return false;
  } catch {
    return false;
  }
}

function parseClockParts(parts: string[]): number | null {
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+(?:\.\d+)?$/.test(parts[1])) {
      return null;
    }
    const minutes = Number(parts[0]);
    const seconds = Number(parts[1]);
    return seconds < 60 ? minutes * 60 + seconds : null;
  }
  if (parts.length === 3) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^\d+(?:\.\d+)?$/.test(parts[2])) {
      return null;
    }
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    const seconds = Number(parts[2]);
    return minutes < 60 && seconds < 60 ? hours * 3600 + minutes * 60 + seconds : null;
  }
  return null;
}

function parseClockInput(raw: string | number): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return null;
  }
  const cleaned = String(raw).trim().replaceAll("：", ":").replaceAll("。", ".");
  if (!cleaned) {
    return null;
  }
  let total: number | null;
  if (!cleaned.includes(":")) {
    total = /^\d+(?:\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
  } else {
    total = parseClockParts(cleaned.split(":"));
  }
  if (total === null || !Number.isFinite(total) || total < 0) {
    return null;
  }
  return Math.round(total * 10) / 10;
}

const SOURCE_LABELS: Record<string, string> = {
  "local-cache": "本地缓存",
  shared: "线上缓存",
  "bsb-live": "空降助手社区",
  deepseek: "DeepSeek",
  compatible: "自定义接口",
  manual: "手动标记",
};

const LANGUAGE_LABELS: Record<string, string> = {
  zh: "中文",
  en: "英文",
  ja: "日文",
  ko: "韩文",
};

const api: PlayerCoreApi = {
  av2bv,
  isPlaybackPage,
  parse(value: string): PlayerVideoRef | null {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "www.bilibili.com") {
        return null;
      }
      const parts = resolveRouteParts(url);
      if (!parts?.bvid || !parts.page) {
        return null;
      }
      return { bvid: parts.bvid, page: parts.page, route: `${parts.bvid}:p${parts.page}` };
    } catch {
      return null;
    }
  },
  stamp(value: number): string {
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${(value % 60).toFixed(1).padStart(4, "0")}`;
  },
  formatClock(seconds: number): string {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  },
  formatClockPrecise(seconds: number): string {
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
  },
  parseClockInput,
  matches(
    record: PlayerRecord | null | undefined,
    ref: PlayerVideoRef | null | undefined,
    duration: number,
  ): boolean {
    if (
      !record ||
      !ref ||
      record.video?.bvid !== ref.bvid ||
      record.video.page !== ref.page ||
      !Number.isFinite(duration) ||
      duration <= 0
    ) {
      return false;
    }
    const tolerance = Math.max(3, Math.min(10, Math.round(duration * 0.01)));
    return Math.abs(record.video.duration - duration) <= tolerance;
  },
  at(
    segments: PlayerSegment[],
    time: number,
    ignored: Set<number> = new Set(),
  ): PlayerSegment | undefined {
    return segments.find(
      (segment, index) =>
        !segment.dismissed && !ignored.has(index) && time >= segment.start && time < segment.end,
    );
  },
  automatic(
    record: PlayerRecord | null | undefined,
    segment: PlayerSegment | null | undefined,
    threshold: number,
  ): boolean {
    if (!record || !segment || segment.dismissed) {
      return false;
    }
    const activeTotal = record.segments
      .filter((item) => !item.dismissed)
      .reduce((sum, item) => sum + item.end - item.start, 0);
    const eligible =
      Boolean(segment.manual) ||
      (record.decisionMode === "confirmed"
        ? true
        : record.decisionMode === "two-tier"
          ? ["first-pass", "thinking-review"].includes(segment.decisionSource || "")
          : (segment.confidence ?? 0) >= threshold);
    return eligible && activeTotal < record.video.duration * 0.5;
  },
  netDuration(record: PlayerRecord | null | undefined, threshold: number): NetDurationInfo | null {
    if (!record?.video?.duration || !Array.isArray(record.segments)) {
      return null;
    }
    const active = record.segments.filter(
      (item) => !item.dismissed && api.automatic(record, item, threshold),
    );
    if (!active.length) {
      return null;
    }
    // Merge overlapping intervals before subtracting.
    const sorted: [number, number][] = active
      .map((item): [number, number] => [item.start, item.end])
      .sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [sorted[0]];
    for (const [start, end] of sorted.slice(1)) {
      const last = merged[merged.length - 1];
      if (start <= last[1]) {
        last[1] = Math.max(last[1], end);
      } else {
        merged.push([start, end]);
      }
    }
    const skipped = merged.reduce((sum, [start, end]) => sum + Math.max(0, end - start), 0);
    if (skipped < 1) {
      return null;
    }
    return {
      total: record.video.duration,
      skipped,
      net: Math.max(0, record.video.duration - skipped),
    };
  },
  decisionLabel(segment: PlayerSegment): string {
    if (segment.dismissed) {
      return "已取消";
    }
    const base = segment.manual
      ? "手动标记"
      : segment.decisionSource === "thinking-review"
        ? "已复核"
        : "";
    if (segment.edited) {
      return base ? `${base}（已微调）` : "已微调";
    }
    return base;
  },
  sourceLabel(source: string): string {
    return SOURCE_LABELS[source] || "本地标记";
  },
  subtitleLabel(source: unknown): string {
    if (typeof source === "string" && source.startsWith("local-asr:")) {
      return "字幕：本机语音转写";
    }
    if (typeof source !== "string" || !source.startsWith("bilibili:")) {
      return "";
    }
    const code = source.slice("bilibili:".length);
    const language = code.replace(/^ai-/, "").split("-")[0];
    const label = LANGUAGE_LABELS[language] || language;
    return `字幕：${label}${code.startsWith("ai-") ? "（AI）" : ""}`;
  },
};

globalThis.BiliSkipPlayer = api as unknown as Record<string, unknown>;
