import { MODEL } from "./constants.js";
import { gatewayConfig, gatewayNamespace, type GatewayConfig } from "./gateway.js";
import {
  assert,
  cacheKey,
  canonical,
  identity,
  isNumber,
  publicRecord,
  safeError,
} from "./core.js";
import type { AnyRecord, LabelsPayload, SegmentItem, StoreAdapter, VideoContext } from "./types.js";

export interface CacheContext {
  db: StoreAdapter;
  shared?: { lookup?: (ctx: VideoContext, settings: AnyRecord) => Promise<unknown> };
  bsb?: { lookup?: (ctx: VideoContext, settings: AnyRecord) => Promise<unknown> };
  settings: () => Promise<AnyRecord>;
  twoTier: boolean;
  localOnly: boolean;
  promptVersion: string;
  validate: (
    ctx: VideoContext,
    labels: LabelsPayload,
  ) => { summary: string; segments: SegmentItem[] };
  route: (input: unknown) => string;
}

export function manualRecordKey(routeFn: (input: unknown) => string, input: unknown): string {
  return `manual:${routeFn(input)}`;
}

export function manualContext(
  routeFn: (input: unknown) => string,
  record: AnyRecord,
): VideoContext {
  return {
    version: 1,
    video: record.video as VideoContext["video"],
    cues: [],
    source: "",
    video_key: (record.video_key as string) || `${routeFn(record.video)}:manual`,
    transcript_sha256: "",
  };
}

export function recordTimestamp(record: AnyRecord | null | undefined): number {
  return Number(record?.updatedAt || record?.savedAt || record?.createdAt || 0);
}

export function sharedRecordKey(context: VideoContext, tsha: string | null = null): string {
  return `v2:shared:${context.video_key}:${tsha || "bsbsb"}`;
}

export function validateConfirmedSegments(
  video: { duration: number },
  segments: unknown,
): SegmentItem[] {
  assert(
    Array.isArray(segments) && segments.length <= 50,
    "CACHE",
    "本地共享标记格式异常，请重新获取。",
  );
  return (segments as SegmentItem[]).map((segment) => {
    assert(
      segment &&
        isNumber(segment.start) &&
        isNumber(segment.end) &&
        segment.start >= 0 &&
        segment.start < segment.end &&
        segment.end <= video.duration + 2,
      "CACHE",
      "本地共享标记时间越界，请重新获取。",
    );
    return {
      ...segment,
      end: Math.round(Math.min(segment.end, video.duration) * 1000) / 1000,
    };
  });
}

export function validateManualRecord(
  routeFn: (input: unknown) => string,
  ref: unknown,
  cached: AnyRecord,
  expectedDuration: number | null = null,
): AnyRecord {
  const id = identity(ref);
  const cachedVideo = cached?.video as
    { bvid?: string; page?: number; duration?: number } | undefined;
  assert(
    cached &&
      cached.source === "manual" &&
      cachedVideo?.bvid === id.bvid &&
      cachedVideo?.page === id.page &&
      isNumber(cachedVideo?.duration) &&
      cachedVideo.duration > 1 &&
      (expectedDuration === null || Math.abs(cachedVideo.duration - expectedDuration) <= 2),
    "CACHE",
    "本地手动标记与当前视频不匹配。",
  );
  const duration = expectedDuration ?? cachedVideo.duration;
  const video = { ...cachedVideo, ...id, duration };
  const segments = validateConfirmedSegments(video, cached.segments);
  return {
    ...cached,
    video,
    video_key: (cached.video_key as string) || `${routeFn(id)}:manual`,
    segments,
  };
}

export async function findManualRecord(svc: CacheContext, input: unknown) {
  const id = identity(input);
  const key = manualRecordKey(svc.route.bind(svc), id);
  const manual = (await svc.db.get("records", key)) as AnyRecord | null | undefined;
  if (!manual || manual.source !== "manual") {
    return { manual: null, isLatest: false };
  }
  const manualTs = recordTimestamp(manual);
  const rows = typeof svc.db.all === "function" ? await svc.db.all("records") : [];
  const hasNewer = rows.some(
    (row: AnyRecord) =>
      row &&
      row.key !== key &&
      (row.video as { bvid?: string; page?: number } | undefined)?.bvid === id.bvid &&
      (row.video as { bvid?: string; page?: number } | undefined)?.page === id.page &&
      recordTimestamp(row) > manualTs,
  );
  return { manual, isLatest: !hasNewer };
}

export async function manualResult(
  svc: CacheContext,
  ref: unknown,
  cached: AnyRecord,
  warning = "",
  expectedDuration: number | null = null,
) {
  const routeFn = svc.route.bind(svc);
  const validated = validateManualRecord(routeFn, ref, cached, expectedDuration);
  const context = manualContext(routeFn, validated);
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return { context, record: publicRecord(validated, "manual"), warning };
}

export function makeRecord(
  svc: CacheContext,
  context: VideoContext,
  labels: LabelsPayload,
  details: {
    gateway?: GatewayConfig | null;
    analysis?: unknown;
    source?: string;
    usage?: unknown;
    elapsedMs?: number;
  } = {},
) {
  const namespace = gatewayNamespace(details.gateway);
  const validated = svc.validate(context, labels);
  const now = Date.now();
  return {
    key: cacheKey(context, svc.promptVersion) + (namespace ? ":" + namespace : ""),
    version: 1,
    video: context.video,
    video_key: context.video_key,
    transcript_sha256: context.transcript_sha256,
    cueCount: context.cues.length,
    labels,
    ...validated,
    model: details.gateway?.model || MODEL,
    ...(namespace ? { gatewayNamespace: namespace } : {}),
    promptVersion: svc.promptVersion,
    ...(svc.twoTier ? { decisionMode: "two-tier", analysis: details.analysis || null } : {}),
    ...(svc.localOnly ? { localOnly: true } : {}),
    createdAt: now,
    savedAt: now,
    source: details.source || (namespace ? "compatible" : "deepseek"),
    usage: details.usage || null,
    elapsedMs: details.elapsedMs || 0,
  };
}

export function makeSharedRecord(
  context: VideoContext,
  matched: AnyRecord,
  existing: AnyRecord | null = null,
) {
  const rawSegments = (matched.segments || []) as SegmentItem[];
  const segments = rawSegments.map(({ start, end, brand, reason }) => ({
    start,
    end,
    brand,
    reason,
  }));
  const signature = (list: SegmentItem[] | undefined) =>
    canonical((list || []).map(({ start, end, brand, reason }) => [start, end, brand, reason]));
  const sameSegments =
    existing && signature(existing.segments as SegmentItem[] | undefined) === signature(segments);
  const isBsbLive = matched.sharedSource === "bsb-live";
  const isCidFallback = Boolean(matched.cidFallback);
  const keyScope = isBsbLive ? "bsb-live" : isCidFallback ? "cid" : (matched.tsha as string | null);
  const now = Date.now();
  return {
    key: sharedRecordKey(context, keyScope || null),
    version: 2,
    video: context.video,
    video_key: context.video_key,
    transcript_sha256: (matched.tsha as string) || "",
    ...(isCidFallback ? { cidFallback: true } : {}),
    cueCount: context.cues.length,
    summary: (matched.summary as string) || "",
    segments,
    model: matched.model,
    promptVersion: (matched.sourceVersion as string) || "v2",
    decisionMode: "confirmed",
    skipSetId: matched.skipSetId,
    sharedSource: matched.sharedSource,
    createdAt: sameSegments ? existing.createdAt : now,
    savedAt: now,
    source: isBsbLive ? "bsb-live" : "shared",
    usage: null,
    elapsedMs: 0,
  };
}

export async function findLocalRecord(
  svc: CacheContext,
  context: VideoContext,
  ns: string,
): Promise<AnyRecord | null> {
  const keys: string[] = [];
  if (context.transcript_sha256) {
    keys.push(cacheKey(context, svc.promptVersion) + (ns ? ":" + ns : ""));
    keys.push(sharedRecordKey(context, context.transcript_sha256));
  }
  keys.push(sharedRecordKey(context, "bsb-live"), sharedRecordKey(context, "cid"));
  keys.push(sharedRecordKey(context, null));
  keys.push(manualRecordKey(svc.route.bind(svc), context.video));
  const found: AnyRecord[] = [];
  for (const key of keys) {
    const row = (await svc.db.get("records", key)) as AnyRecord | null | undefined;
    if (row) {
      found.push(row);
    }
  }
  if (!found.length) {
    return null;
  }
  found.sort((a, b) => recordTimestamp(b) - recordTimestamp(a));
  return found[0];
}

interface LocalResolveInput {
  svc: CacheContext;
  context: VideoContext;
  cached: AnyRecord;
  gateway: GatewayConfig | null;
  ns: string;
  warning: string;
}

async function resolveConfirmedLocal(
  svc: CacheContext,
  context: VideoContext,
  cached: AnyRecord,
  warning: string,
) {
  const cachedVideo = cached.video as
    { bvid?: string; cid?: number; duration?: number } | undefined;
  const tshaMatch =
    !cached.transcript_sha256 ||
    cached.transcript_sha256 === context.transcript_sha256 ||
    (Boolean(cached.cidFallback) && cachedVideo?.cid === context.video.cid);
  assert(
    cachedVideo?.bvid === context.video.bvid &&
      Math.abs((cachedVideo?.duration || 0) - context.video.duration) <= 2 &&
      tshaMatch,
    "CACHE",
    "本地共享标记与当前视频不匹配，请重新获取。",
  );
  const segments = validateConfirmedSegments(context.video, cached.segments);
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return {
    record: publicRecord(
      {
        ...cached,
        segments,
        video: context.video,
        video_key: context.video_key,
        cueCount: context.cues.length,
      },
      "local-cache",
    ),
    warning,
  };
}

async function resolveLocalResult({
  svc,
  context,
  cached,
  gateway,
  ns,
  warning,
}: LocalResolveInput) {
  if (cached.source === "manual") {
    const validated = validateManualRecord(
      svc.route.bind(svc),
      context.video,
      cached,
      context.video.duration,
    );
    await svc.db.log({ type: "cache-hit", route: context.video_key });
    return {
      record: publicRecord(
        {
          ...validated,
          video: context.video,
          video_key: context.video_key,
          cueCount: context.cues.length,
        },
        "manual",
      ),
      warning,
    };
  }
  if (cached.decisionMode === "confirmed") {
    return resolveConfirmedLocal(svc, context, cached, warning);
  }
  const validated = svc.validate(context, cached.labels as LabelsPayload);
  const versionOk =
    cached.model === (gateway?.model || MODEL) &&
    ((cached.gatewayNamespace as string) || "") === ns &&
    cached.promptVersion === svc.promptVersion &&
    (!svc.twoTier || cached.decisionMode === "two-tier") &&
    (!svc.localOnly || cached.localOnly === true);
  assert(versionOk, "CACHE", "本地标记版本异常，请重新分析。");
  const segments = cached.userModified
    ? validateConfirmedSegments(context.video, cached.segments)
    : validated.segments;
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return {
    record: publicRecord(
      {
        ...cached,
        ...validated,
        segments,
        video: context.video,
        video_key: context.video_key,
        transcript_sha256: context.transcript_sha256,
        cueCount: context.cues.length,
      },
      "local-cache",
    ),
    warning,
  };
}

async function resolveRemoteMatch(
  svc: CacheContext,
  context: VideoContext,
  settings: AnyRecord,
): Promise<AnyRecord | null> {
  const bsbTask =
    settings.bsbRead && svc.bsb?.lookup ? svc.bsb.lookup(context, settings) : Promise.resolve(null);
  const sharedTask =
    settings.sharedRead && svc.shared?.lookup
      ? svc.shared.lookup(context, settings)
      : Promise.resolve(null);
  const [bsbSettled, sharedSettled] = await Promise.allSettled([bsbTask, sharedTask]);
  const bsbHit = bsbSettled.status === "fulfilled" ? (bsbSettled.value as AnyRecord | null) : null;
  if (bsbHit && Array.isArray(bsbHit.segments) && bsbHit.segments.length > 0) {
    return bsbHit;
  }
  if (sharedSettled.status === "fulfilled") {
    return (sharedSettled.value as AnyRecord | null) || null;
  }
  throw sharedSettled.reason;
}

async function lookupSharedRecord(
  svc: CacheContext,
  context: VideoContext,
  settings: AnyRecord,
  cached: AnyRecord | null,
  preferShared: boolean,
) {
  try {
    const matched = await resolveRemoteMatch(svc, context, settings);
    if (matched) {
      assert(
        matched.schemaVersion === 2 &&
          Array.isArray(matched.segments) &&
          (context.transcript_sha256 || matched.tsha === null || Boolean(matched.cidFallback)),
        "SHARED_SCHEMA",
        "共享数据版本与当前视频不匹配。",
      );
      const record = makeSharedRecord(context, matched, cached);
      if (cached?.source === "manual") {
        record.savedAt = Math.max(record.savedAt, recordTimestamp(cached) + 1);
      }
      await svc.db.put("records", record);
      await svc.db.log({ type: "shared-hit", route: context.video_key });
      return { hit: { record: publicRecord(record), warning: "" }, warning: "" };
    }
    const warning = preferShared
      ? cached
        ? "线上暂无该视频缓存，继续使用本地记录"
        : "线上暂无该视频缓存，配置 API Key 可直接识别"
      : "";
    return { hit: null, warning };
  } catch (error) {
    return { hit: null, warning: safeError(error).message };
  }
}

function canQueryRemote(svc: CacheContext, settings: AnyRecord): boolean {
  const canShared = Boolean(settings.sharedRead && svc.shared?.lookup);
  const canBsb = Boolean(settings.bsbRead && svc.bsb?.lookup);
  return canShared || canBsb;
}

export async function findRecord(
  svc: CacheContext,
  context: VideoContext,
  allowShared = true,
  preferShared = false,
) {
  const settings = await svc.settings();
  const gateway = gatewayConfig(settings);
  const ns = gatewayNamespace(gateway);
  const cached = await findLocalRecord(svc, context, ns);
  if (cached && !preferShared) {
    return resolveLocalResult({ svc, context, cached, gateway, ns, warning: "" });
  }
  let warning = "";
  if (!svc.localOnly && allowShared && canQueryRemote(svc, settings)) {
    const remote = await lookupSharedRecord(svc, context, settings, cached, preferShared);
    if (remote.hit) {
      return remote.hit;
    }
    warning = remote.warning;
  } else if (preferShared) {
    warning = svc.localOnly
      ? "当前模式的结果仅保存在本机，暂不读取线上缓存"
      : "线上缓存查询已关闭，可在设置中开启";
  }
  return cached
    ? resolveLocalResult({ svc, context, cached, gateway, ns, warning })
    : { record: null, warning };
}
