import { BUILD_VERSION } from "./constants.js";
import { AppError, assert, canonical, hash, isId, isNumber, sharedOrigin } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { lookupWithHedge } from "./bsb-lookup.js";
import type { AnyRecord, BsbAdapter, Fetcher, VideoContext } from "./types.js";

export const BSB_CATEGORIES = ["sponsor", "selfpromo"] as const;
export type BsbCategory = (typeof BSB_CATEGORIES)[number];

export interface BsbServerNode {
  url: string;
  role: "primary" | "mirror";
  region: string;
  mode: string;
  label: string;
}

export interface BsbServerDirectory {
  updatedAt?: string | null;
  source: "remote" | "fallback";
  servers: BsbServerNode[];
}

export interface BsbSubmitSegmentInput {
  start: number;
  end: number;
  category?: string;
}

export interface BsbSubmittedRecordMeta {
  fingerprint: string;
  serverUrl: string;
  submittedAt: number;
  count: number;
}

export const DEFAULT_BSB_SERVER = "https://bsb.prts.cc";

export const DEFAULT_BSB_SERVERS: readonly BsbServerNode[] = Object.freeze([
  Object.freeze({
    url: "https://bsb.prts.cc",
    role: "primary",
    region: "SG",
    mode: "read-write",
    label: "bsb.prts.cc (主节点 新加坡)",
  }),
  Object.freeze({
    url: "https://bsb.mugendaimewtype.com",
    role: "primary",
    region: "Global",
    mode: "read-write",
    label: "bsb.mugendaimewtype.com (主节点 全球 CDN)",
  }),
]);

const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const BSB_CATEGORY_SET = new Set<string>(BSB_CATEGORIES);

export function bsbOrigin(value: unknown): string {
  if (!value) {
    return "";
  }
  let url: URL;
  try {
    url = new URL(String(value).trim());
  } catch {
    throw new AppError("SETTINGS", "空降助手节点地址应为 HTTPS 公开域名。");
  }
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      ["", "/"].includes(url.pathname) &&
      !url.port &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) &&
      !/^(?:\d+\.)+\d+$/.test(url.hostname) &&
      !/\.(local|localhost|internal)$/i.test(url.hostname),
    "SETTINGS",
    "请填写空降助手 HTTPS 公开域名根地址，例如 https://bsb.prts.cc。",
  );
  return url.origin;
}

export function generateBsbUserId(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function validBsbUserId(value: unknown): boolean {
  return (
    typeof value === "string" && value.length >= 30 && value.length <= 128 && !/\s/.test(value)
  );
}

export async function bsbSubmissionFingerprint(
  bvid: string,
  cid: number,
  segments: Array<{ start: number; end: number; category?: string }>,
): Promise<string> {
  const normalized = segments
    .map((item) => [
      Math.round(item.start * 1000) / 1000,
      Math.round(item.end * 1000) / 1000,
      item.category || "sponsor",
    ])
    .sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1]));
  return hash(canonical({ bvid, cid, segments: normalized }));
}

function parseCidNumber(rawCid: unknown): number {
  if (typeof rawCid === "number" && Number.isSafeInteger(rawCid) && rawCid >= 0) {
    return rawCid;
  }
  if (typeof rawCid === "string" && /^\d+$/.test(rawCid)) {
    const parsed = Number(rawCid);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 0;
}

function mergeBsbIntervals(rawList: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...rawList].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function isEligibleBsbSegment(seg: AnyRecord | null | undefined): seg is AnyRecord {
  if (!seg || seg.category !== "sponsor" || seg.actionType !== "skip") {
    return false;
  }
  if (!Array.isArray(seg.segment) || seg.segment.length !== 2) {
    return false;
  }
  return !(typeof seg.votes === "number" && seg.votes < 0);
}

function parseBsbSegmentItem(raw: unknown, video: VideoContext["video"]): [number, number] | null {
  const seg = raw as AnyRecord;
  if (!isEligibleBsbSegment(seg)) {
    return null;
  }
  const segCid = parseCidNumber(seg.cid);
  if (segCid !== 0 && video.cid > 0 && segCid !== video.cid) {
    return null;
  }
  const [rawStartVal, rawEndVal] = seg.segment as [unknown, unknown];
  const rawEnd = Number(rawEndVal);
  const start = Math.round(Number(rawStartVal) * 1000) / 1000;
  const end = Math.round(Math.min(rawEnd, video.duration) * 1000) / 1000;
  const validRange = Number.isFinite(start) && Number.isFinite(end) && start >= 0;
  if (!validRange || end - start < 1 || rawEnd > video.duration + 2) {
    return null;
  }
  return [start, end];
}

function parseLookupSegments(rawBody: unknown, video: VideoContext["video"]) {
  if (!Array.isArray(rawBody)) {
    return [];
  }
  const match = rawBody.find(
    (item) => item && typeof item === "object" && (item as AnyRecord).videoID === video.bvid,
  ) as { segments?: unknown } | undefined;
  if (!match || !Array.isArray(match.segments)) {
    return [];
  }
  const intervals: Array<[number, number]> = [];
  for (const raw of match.segments) {
    const parsed = parseBsbSegmentItem(raw, video);
    if (parsed) {
      intervals.push(parsed);
    }
  }
  const merged = mergeBsbIntervals(intervals);
  const total = merged.reduce((sum, [s, e]) => sum + Math.max(0, e - s), 0);
  if (!merged.length || merged.length > 50 || total >= video.duration * 0.5) {
    return [];
  }
  return merged.map(([start, end]) => ({
    start,
    end,
    brand: "赞助广告",
    reason: "空降助手社区标记",
  }));
}

function normalizeServerNodes(raw: unknown): BsbServerNode[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const nodes: BsbServerNode[] = [];
  for (const item of raw) {
    const entry = item as AnyRecord;
    if (!entry || typeof entry !== "object") {
      continue;
    }
    try {
      const origin = bsbOrigin(entry.url);
      if (!origin || seen.has(origin)) {
        continue;
      }
      seen.add(origin);
      const role = entry.role === "primary" ? "primary" : "mirror";
      const region = typeof entry.region === "string" ? entry.region.trim() : "";
      const mode = typeof entry.mode === "string" ? entry.mode.trim() : "read-write";
      const label =
        typeof entry.label === "string" && entry.label.trim()
          ? entry.label.replaceAll("·", " ").trim()
          : `${new URL(origin).hostname} (${role === "primary" ? "主节点" : "镜像节点"})`;
      nodes.push({ url: origin, role, region, mode, label });
    } catch {
      continue;
    }
  }
  return nodes;
}

function normalizeSubmitSegments(rawSegments: BsbSubmitSegmentInput[], duration: number) {
  assert(
    Array.isArray(rawSegments) && rawSegments.length > 0 && rawSegments.length <= 50,
    "BSB_BAD_REQUEST",
    "请至少选择 1 段有效广告后再提交。",
  );
  let total = 0;
  const normalized = rawSegments.map((seg) => {
    const start = Math.round(Number(seg.start) * 1000) / 1000;
    const end = Math.round(Math.min(Number(seg.end), duration) * 1000) / 1000;
    const category = seg.category || "sponsor";
    assert(BSB_CATEGORY_SET.has(category), "BSB_BAD_REQUEST", "广告分类仅支持赞助广告或自我推广。");
    assert(
      isNumber(start) && isNumber(end) && start >= 0 && end - start >= 1 && end <= duration,
      "BSB_BAD_REQUEST",
      "提交时间段需在视频时长内且长度至少 1 秒。",
    );
    total += end - start;
    return { start, end, category: category as BsbCategory };
  });
  assert(total <= duration * 0.8, "BSB_BAD_REQUEST", "提交的广告总时长超过视频 80% 上限。");
  return normalized;
}

function mapSubmitHttpError(status: number): AppError {
  if (status === 409) {
    return new AppError("BSB_DUPLICATE", "空降助手社区已存在相同时间段标记，无需重复提交。");
  }
  if (status === 403) {
    return new AppError(
      "BSB_REJECTED",
      "提交被空降助手节点拒绝（可能该视频分类已锁定、广告占比超过上限或触发审核限制）。",
    );
  }
  if (status === 429) {
    return new AppError("BSB_RATE_LIMIT", "提交过于频繁，请稍后再试。");
  }
  if (status === 400) {
    return new AppError("BSB_BAD_REQUEST", "提交参数被节点拒绝，请检查广告时间段与视频时长。");
  }
  return new AppError("BSB_NETWORK", `空降助手节点返回 HTTP ${status}，可在设置中切换节点后重试。`);
}

function parseSubmittedUuids(rawBody: unknown): string[] {
  if (!Array.isArray(rawBody)) {
    return [];
  }
  return rawBody
    .map((item) => (item as { UUID?: unknown })?.UUID)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

export class BsbClient implements BsbAdapter {
  fetcher: Fetcher;
  hasPermission: (origin: string) => Promise<boolean>;

  constructor(
    fetcher: Fetcher = fetch,
    hasPermission: (origin: string) => Promise<boolean> = async () => false,
  ) {
    this.fetcher = fetcher.bind(globalThis);
    this.hasPermission = hasPermission;
  }

  async listServers(settings: AnyRecord): Promise<BsbServerDirectory> {
    try {
      const origin = sharedOrigin(settings.sharedBaseUrl);
      if (origin && (await this.hasPermission(`${origin}/*`))) {
        const response = await this.fetcher(`${origin}/v2/bsb/servers`, {
          headers: { Accept: "application/json" },
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        });
        if (response.ok) {
          const data = JSON.parse(
            new TextDecoder().decode(await boundedBody(response, 128 * 1024)),
          ) as { updatedAt?: string | null; source?: string; servers?: unknown };
          const nodes = normalizeServerNodes(data.servers);
          if (nodes.length) {
            return {
              updatedAt: data.updatedAt || null,
              source: data.source === "remote" ? "remote" : "fallback",
              servers: nodes,
            };
          }
        }
      }
    } catch {
      // Fallback to built-in primary nodes silently.
    }
    return { updatedAt: null, source: "fallback", servers: [...DEFAULT_BSB_SERVERS] };
  }

  async lookup(context: VideoContext, settings: AnyRecord): Promise<AnyRecord | null> {
    if (!settings.bsbRead) {
      return null;
    }
    let primaryOrigin = "";
    try {
      primaryOrigin = bsbOrigin(settings.bsbServerUrl || DEFAULT_BSB_SERVER);
    } catch {
      return null;
    }
    if (!primaryOrigin) {
      return null;
    }
    const candidates = [
      primaryOrigin,
      ...DEFAULT_BSB_SERVERS.map((item) => item.url).filter((url) => url !== primaryOrigin),
    ].slice(0, 2);
    const prefix4 = (await hash(context.video.bvid)).slice(0, 4);
    return lookupWithHedge(this.fetcher, candidates, prefix4, context.video, parseLookupSegments);
  }

  async submitSegments(
    input: {
      bvid: string;
      cid: number;
      duration: number;
      segments: BsbSubmitSegmentInput[];
    },
    settings: AnyRecord,
  ) {
    assert(BVID_RE.test(input.bvid), "BSB_BAD_REQUEST", "视频 BV 号异常。");
    assert(isId(input.cid), "BSB_BAD_REQUEST", "缺少有效的分 P cid，请刷新视频页后重试。");
    assert(
      isNumber(input.duration) && input.duration > 1 && input.duration <= 86400,
      "BSB_BAD_REQUEST",
      "视频时长异常，无法提交。",
    );
    const origin = bsbOrigin(settings.bsbServerUrl || DEFAULT_BSB_SERVER);
    assert(origin, "SETTINGS", "请先在设置页选择空降助手节点。");
    const userId = String(settings.bsbUserId || "");
    assert(validBsbUserId(userId), "SETTINGS", "空降助手用户 ID 长度需不少于 30 位且不含空格。");
    const segments = normalizeSubmitSegments(input.segments, input.duration);
    const fingerprint = await bsbSubmissionFingerprint(input.bvid, input.cid, segments);
    const payload = {
      videoID: input.bvid,
      cid: String(input.cid),
      userID: userId,
      videoDuration: Math.round(input.duration * 1000) / 1000,
      userAgent: `BiliSkip/${BUILD_VERSION}`,
      segments: segments.map((seg) => ({
        segment: [seg.start, seg.end],
        category: seg.category,
        actionType: "skip",
        description: "",
      })),
    };
    let response: Response;
    try {
      response = await this.fetcher(`${origin}/api/skipSegments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      const permitted = await this.hasPermission(`${origin}/*`);
      if (!permitted) {
        throw new AppError(
          "BSB_PERMISSION",
          "该节点未开启跨域访问，请先在设置页授权该节点域名后再提交。",
        );
      }
      throw new AppError("BSB_NETWORK", "空降助手节点暂时不可用，可在设置中切换节点后重试。");
    }
    if (!response.ok) {
      throw mapSubmitHttpError(response.status);
    }
    let uuids: string[] = [];
    try {
      const parsed = JSON.parse(new TextDecoder().decode(await boundedBody(response, 64 * 1024)));
      uuids = parseSubmittedUuids(parsed);
    } catch {
      uuids = [];
    }
    return { serverUrl: origin, count: segments.length, uuids, fingerprint };
  }
}
