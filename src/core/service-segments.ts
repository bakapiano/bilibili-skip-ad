import { assert, identity, publicRecord } from "./core.js";
import { manualRecordKey } from "./service-cache.js";
import type { AnyRecord, SegmentItem, StoreAdapter } from "./types.js";

export interface SegmentUpdateContext {
  db: StoreAdapter;
  localOnly: boolean;
  promptVersion: string;
  settings: () => Promise<AnyRecord>;
  shared?: { feedback?: (skipSetId: number, settings: AnyRecord) => Promise<unknown> };
  route: (input: unknown) => string;
}

export interface SegmentUpdateInput {
  key?: string;
  action?: string;
  index?: number;
  start?: number;
  end?: number;
  brand?: string;
  duration?: number;
  title?: string;
}

function normalizeBrand(value: unknown): string {
  return String(value ?? "")
    .trim()
    .slice(0, 40);
}

async function resolveManualTarget(
  svc: SegmentUpdateContext,
  id: { bvid: string; page: number },
  existing: AnyRecord | null,
): Promise<AnyRecord | null> {
  if (existing) {
    return existing;
  }
  const existingManual = (await svc.db.get("records", manualRecordKey(svc.route.bind(svc), id))) as
    AnyRecord | null | undefined;
  const manualVideo = existingManual?.video as { bvid?: string; page?: number } | undefined;
  return existingManual &&
    existingManual.source === "manual" &&
    manualVideo?.bvid === id.bvid &&
    manualVideo?.page === id.page
    ? existingManual
    : null;
}

function validateBounds(start: unknown, end: unknown, videoDuration: number) {
  const nextStart = Math.round(Math.max(0, Number(start)) * 10) / 10;
  const nextEnd = Math.round(Math.min(videoDuration, Number(end)) * 10) / 10;
  assert(
    Number.isFinite(nextStart) &&
      Number.isFinite(nextEnd) &&
      nextStart >= 0 &&
      nextEnd - nextStart >= 1 &&
      nextEnd <= videoDuration,
    "SEGMENT",
    "广告区间长度至少为 1 秒且需在视频时长内。",
  );
  return { nextStart, nextEnd };
}

async function addSegment(
  svc: SegmentUpdateContext,
  id: { bvid: string; page: number },
  existing: AnyRecord | null,
  input: SegmentUpdateInput,
  now: number,
) {
  let record = await resolveManualTarget(svc, id, existing);
  const videoDuration = Number(
    (record?.video as { duration?: number } | undefined)?.duration || input.duration,
  );
  assert(Number.isFinite(videoDuration) && videoDuration > 1, "VIDEO", "视频时长未就绪。");
  const { nextStart, nextEnd } = validateBounds(input.start, input.end, videoDuration);
  const nextSegment: SegmentItem = {
    start: nextStart,
    end: nextEnd,
    brand: normalizeBrand(input.brand),
    reason: "用户手动标记",
    confidence: 1,
    decisionSource: "first-pass",
    manual: true,
    dismissed: false,
  };
  if (!record) {
    const route = svc.route(id);
    record = {
      key: manualRecordKey(svc.route.bind(svc), id),
      video_key: `${route}:manual`,
      transcript_sha256: "",
      video: {
        ...id,
        cid: 0,
        duration: videoDuration,
        title: String(input.title || "").slice(0, 500),
        part: "",
      },
      summary: "",
      source: "manual",
      model: "manual",
      promptVersion: svc.promptVersion,
      cueCount: 0,
      elapsedMs: 0,
      createdAt: now,
      segments: [],
    };
  }
  const segments = [...((record.segments as SegmentItem[]) || []), nextSegment].sort(
    (a, b) => a.start - b.start,
  );
  assert(segments.length <= 50, "SEGMENT", "单视频最多保存 50 段广告标记。");
  const updated: AnyRecord = {
    ...record,
    segments,
    localOnly: true,
    userModified: true,
    updatedAt: now,
  };
  await svc.db.put("records", updated);
  return { record: publicRecord(updated) };
}

async function reportBestEffortFeedback(svc: SegmentUpdateContext, updated: AnyRecord) {
  if (svc.localOnly || !svc.shared?.feedback) {
    return;
  }
  try {
    const settings = await svc.settings();
    if (settings.sharedRead) {
      const receipt = await svc.shared.feedback(updated.skipSetId as number, settings);
      if (receipt) {
        updated.feedbackSent = true;
        await svc.db.put("records", updated);
      }
    }
  } catch {
    // Best-effort downvote feedback must never fail the local dismiss action.
  }
}

function mutateSegment(
  target: SegmentItem,
  action: string,
  videoDuration: number,
  input: SegmentUpdateInput,
) {
  if (action === "dismiss") {
    target.dismissed = true;
  } else if (action === "restore") {
    target.dismissed = false;
  } else if (action === "edit") {
    const { nextStart, nextEnd } = validateBounds(
      input.start !== undefined ? input.start : target.start,
      input.end !== undefined ? input.end : target.end,
      videoDuration,
    );
    target.start = nextStart;
    target.end = nextEnd;
    if (typeof input.brand === "string") {
      target.brand = normalizeBrand(input.brand);
    }
    target.edited = true;
    target.dismissed = false;
  }
}

async function deleteSegment(
  svc: SegmentUpdateContext,
  record: AnyRecord,
  segments: SegmentItem[],
  index: number,
  now: number,
) {
  segments.splice(index, 1);
  if (record.source === "manual" && segments.length === 0) {
    await svc.db.remove("records", record.key as string);
    return { record: null };
  }
  const updated: AnyRecord = {
    ...record,
    segments,
    localOnly: true,
    userModified: true,
    updatedAt: now,
  };
  await svc.db.put("records", updated);
  return { record: publicRecord(updated) };
}

async function loadMatchingRecord(
  svc: SegmentUpdateContext,
  id: ReturnType<typeof identity>,
  key: string | undefined,
) {
  const record = key ? ((await svc.db.get("records", key)) as AnyRecord | null) : null;
  if (record) {
    const recVideo = record.video as { bvid?: string; page?: number } | undefined;
    assert(
      recVideo?.bvid === id.bvid && recVideo?.page === id.page,
      "CACHE",
      "广告记录与当前视频不匹配。",
    );
  }
  return record;
}

export async function updateRecordSegments(
  svc: SegmentUpdateContext,
  ref: unknown,
  input: SegmentUpdateInput = {},
) {
  const { key, action, index } = input;
  assert(
    ["dismiss", "restore", "edit", "add", "delete"].includes(action || ""),
    "MESSAGE",
    "广告区间更新类型异常。",
  );
  const id = identity(ref);
  const record = await loadMatchingRecord(svc, id, key);
  const now = Date.now();
  if (action === "add") {
    return addSegment(svc, id, record, input, now);
  }
  assert(record, "CACHE", "未找到当前视频的广告记录。");
  const existingSegments = (record.segments as SegmentItem[]) || [];
  assert(
    typeof index === "number" &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < existingSegments.length,
    "SEGMENT",
    "广告区间编号异常。",
  );
  const segments = existingSegments.map((item) => ({ ...item }));
  if (action === "delete") {
    return deleteSegment(svc, record, segments, index, now);
  }
  const target = segments[index];
  const shouldReportFeedback =
    action === "dismiss" && !target.dismissed && Boolean(record.skipSetId) && !record.feedbackSent;
  mutateSegment(target, action!, Number((record.video as { duration: number }).duration), input);
  const updated: AnyRecord = {
    ...record,
    segments,
    localOnly: true,
    userModified: true,
    updatedAt: now,
  };
  await svc.db.put("records", updated);
  if (shouldReportFeedback) {
    await reportBestEffortFeedback(svc, updated);
  }
  return { record: publicRecord(updated) };
}
