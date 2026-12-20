import { MODEL, PROMPT_VERSION } from "./constants.js";
import type { LabelsPayload, RawCueItem, VideoContext } from "./types.js";

export {
  sharedOrigin,
  migrateSharedSettings,
  validateSettings,
  usageCost,
  publicRecord,
} from "./core-settings.js";

export class AppError extends Error {
  code: string;
  details: unknown;

  constructor(code: string, message: string, details: unknown = undefined) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }
}

export function assert(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) {
    throw new AppError(code, message);
  }
}

export const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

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

export function av2bv(value: unknown): string | null {
  let aid: bigint;
  if (typeof value === "bigint") {
    aid = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) {
      return null;
    }
    aid = BigInt(value);
  } else if (typeof value === "string") {
    if (!AID_RE.test(value)) {
      return null;
    }
    aid = BigInt(value);
  } else {
    return null;
  }
  if (aid < 1n || aid >= BV_MAX_AID) {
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

function parseVideoToken(token: unknown): string | null {
  if (typeof token !== "string") {
    return null;
  }
  if (BV_RE.test(token)) {
    return token;
  }
  const avMatch = token.match(AV_RE);
  return avMatch ? av2bv(avMatch[1]) : null;
}

function parsePageParam(raw: unknown): number | null {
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

export function isPlaybackPageUrl(value: string): boolean {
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

export function identity(input: unknown): { bvid: string; page: number } {
  const ref = input as { bvid?: string; page?: number } | null | undefined;
  assert(ref && typeof ref.bvid === "string" && BV_RE.test(ref.bvid), "VIDEO", "视频 BV 号异常。");
  const page = ref.page ?? 1;
  assert(isId(page) && page <= 1000, "VIDEO", "分 P 参数异常。");
  return { bvid: ref.bvid, page };
}

function parseWatchlater(
  rawHash: string,
  searchParams: URLSearchParams,
): { bvid: string | null; page: number | null } {
  const [hashPath, hashQuery = ""] = rawHash.split("?");
  if (hashPath && hashPath !== "#" && hashPath !== "#/") {
    const hashMatch = hashPath.match(WATCHLATER_HASH_RE);
    if (!hashMatch) {
      return { bvid: null, page: null };
    }
    const hashParams = new URLSearchParams(hashQuery);
    return {
      bvid: parseVideoToken(hashMatch[1]),
      page:
        hashMatch[2] !== undefined
          ? parsePageParam(hashMatch[2])
          : parsePageParam(hashParams.get("p") ?? searchParams.get("p")),
    };
  }
  return { bvid: resolveQueryBvid(searchParams), page: parsePageParam(searchParams.get("p")) };
}

export function fromUrl(value: string): { bvid: string; page: number } | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "www.bilibili.com") {
      return null;
    }
    const { pathname, searchParams, hash: rawHash } = url;
    let bvid: string | null = null;
    let page: number | null = null;

    const videoMatch = pathname.match(VIDEO_PATH_RE);
    if (videoMatch) {
      bvid = parseVideoToken(videoMatch[1]);
      page = parsePageParam(searchParams.get("p"));
    } else if (LIST_PATH_RE.test(pathname)) {
      const listMatch = pathname.match(LIST_PATH_RE)!;
      bvid =
        listMatch[1] !== undefined ? parseVideoToken(listMatch[1]) : resolveQueryBvid(searchParams);
      page = parsePageParam(searchParams.get("p"));
    } else if (FESTIVAL_PATH_RE.test(pathname)) {
      bvid = resolveQueryBvid(searchParams);
      page = parsePageParam(searchParams.get("p"));
    } else if (WATCHLATER_PATH_RE.test(pathname)) {
      ({ bvid, page } = parseWatchlater(rawHash, searchParams));
    }

    if (!bvid || !page) {
      return null;
    }
    return identity({ bvid, page });
  } catch {
    return null;
  }
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(typeof value === "string" ? value : canonical(value)),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function normalize(
  videoInput: {
    bvid?: string;
    page?: number;
    cid?: number;
    duration?: number;
    title?: string;
    part?: string;
  },
  body: RawCueItem[],
  source = "bilibili:ai-zh",
): Promise<VideoContext> {
  const id = identity(videoInput);
  assert(
    isId(videoInput.cid) && isNumber(videoInput.duration) && videoInput.duration > 0,
    "VIDEO",
    "视频身份或时长异常。",
  );
  const video = {
    ...id,
    cid: videoInput.cid,
    duration: videoInput.duration,
    title: String(videoInput.title || "").slice(0, 500),
    part: String(videoInput.part || "").slice(0, 500),
  };
  assert(
    Array.isArray(body) && body.length > 0 && body.length <= 10000,
    "SUBTITLE",
    "需要有效的带时间戳字幕。",
  );
  let previous = -1;
  const cues = body.map((cue, index) => {
    assert(cue && isNumber(cue.from) && isNumber(cue.to), "SUBTITLE", "字幕时间格式异常。");
    const start = Math.round(cue.from * 1000) / 1000;
    const end = Math.round(Math.min(cue.to, video.duration) * 1000) / 1000;
    assert(
      start >= 0 && start < end && start >= previous && cue.to <= video.duration + 1,
      "SUBTITLE",
      "字幕时间轴异常。",
    );
    assert(
      typeof cue.content === "string" && cue.content.trim() && cue.content.length <= 10000,
      "SUBTITLE",
      "字幕文本异常。",
    );
    previous = start;
    return { id: index + 1, from: start, to: end, content: cue.content.trim() };
  });
  assert(
    JSON.stringify(cues).length <= 120000,
    "TOO_LONG",
    "本版单次字幕上限为 12 万字符，请选择较短视频。",
  );
  return {
    version: 1,
    video,
    cues,
    source,
    video_key: `${video.bvid}:p${video.page}:${video.cid}`,
    transcript_sha256: await hash({ video, cues }),
  };
}

export function cacheKey(
  context: Pick<VideoContext, "video_key" | "transcript_sha256">,
  promptVersion = PROMPT_VERSION,
): string {
  return `${context.video_key}:${context.transcript_sha256}:${MODEL}:${promptVersion}`;
}

function exactKeys(value: unknown, expected: string[]): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>)
      .sort()
      .join("|") === [...expected].sort().join("|"),
  );
}

export function validateLabels(context: VideoContext, labels: LabelsPayload) {
  assert(
    exactKeys(labels, ["video_key", "transcript_sha256", "summary", "segments"]),
    "OUTPUT",
    "模型返回字段与约定不一致。",
  );
  assert(
    labels.video_key === context.video_key &&
      labels.transcript_sha256 === context.transcript_sha256,
    "BINDING",
    "标记与本次视频字幕不匹配。",
  );
  assert(
    typeof labels.summary === "string" &&
      labels.summary.length <= 4000 &&
      Array.isArray(labels.segments) &&
      labels.segments.length <= 50,
    "OUTPUT",
    "广告结果格式异常。",
  );
  let previous = 0;
  const segments = labels.segments.map((segment) => {
    assert(
      exactKeys(segment, ["start_id", "end_id", "brand", "confidence", "reason", "evidence_ids"]),
      "OUTPUT",
      "广告段字段异常。",
    );
    const { start_id: first, end_id: last, confidence, evidence_ids: evidence } = segment;
    assert(
      isId(first) && isId(last) && first <= last && last <= context.cues.length,
      "OUTPUT",
      "广告字幕编号越界。",
    );
    assert(isNumber(confidence) && confidence >= 0 && confidence <= 1, "OUTPUT", "广告评分异常。");
    assert(
      typeof segment.brand === "string" &&
        segment.brand.trim() &&
        segment.brand.length <= 200 &&
        typeof segment.reason === "string" &&
        segment.reason.trim() &&
        segment.reason.length <= 2000,
      "OUTPUT",
      "广告品牌或理由异常。",
    );
    assert(
      Array.isArray(evidence) &&
        evidence.length <= 50 &&
        evidence.every((i) => isId(i) && i >= first && i <= last),
      "OUTPUT",
      "广告证据须来自对应字幕区间。",
    );
    const start = context.cues[first - 1].from;
    const end = Math.max(...context.cues.slice(first - 1, last).map((cue) => cue.to));
    assert(
      start >= previous && start < end && end <= context.video.duration,
      "OUTPUT",
      "广告时间段发生重叠或越界。",
    );
    previous = end;
    return {
      ...segment,
      start,
      end,
      evidence_ids: [...new Set(evidence)],
      evidence: [...new Set(evidence)].slice(0, 10).map((i) => context.cues[i - 1]),
    };
  });
  return { summary: labels.summary, segments };
}

export function parseOutput(text: string): unknown {
  assert(typeof text === "string" && text.trim(), "OUTPUT", "模型返回了空结果，请手动重试。");
  try {
    return JSON.parse(text.trim());
  } catch {
    throw new AppError("OUTPUT", "模型返回的 JSON 格式异常，本次用量已记录。");
  }
}

export function safeError(error: unknown): { code: string; message: string } {
  return {
    code: error instanceof AppError ? error.code : "INTERNAL",
    message: error instanceof AppError ? error.message : "操作暂未完成，请重试或查看扩展错误日志。",
  };
}
