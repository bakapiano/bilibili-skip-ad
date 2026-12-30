import { assert, publicRecord } from "./core.js";
import type { BsbSubmitSegmentInput, BsbSubmittedRecordMeta } from "./bsb.js";
import type { AnyRecord, BsbAdapter, StoreAdapter } from "./types.js";

export interface BsbSubmissionHost {
  db: StoreAdapter;
  bsb?: BsbAdapter;
  settings: () => Promise<AnyRecord>;
}

export async function submitRecordToBsb(
  svc: BsbSubmissionHost,
  ref: { bvid: string; page: number },
  input: { key?: unknown; segments?: unknown },
) {
  assert(svc.bsb?.submitSegments, "BSB_UNAVAILABLE", "当前环境暂不支持提交空降助手社区。");
  assert(typeof input.key === "string" && input.key.length > 0, "CACHE", "缺少要提交的广告记录。");
  const record = (await svc.db.get("records", input.key)) as AnyRecord | null | undefined;
  const video = record?.video as
    { bvid?: string; page?: number; cid?: number; duration?: number } | undefined;
  assert(
    record && video && video.bvid === ref.bvid && video.page === ref.page,
    "CACHE",
    "提交记录与当前视频不匹配。",
  );
  assert(
    record.source !== "bsb-live" && record.sharedSource !== "bsb-live",
    "BSB_DUPLICATE",
    "该记录已来自空降助手社区，无需重复提交。",
  );
  const rawSegments = Array.isArray(input.segments)
    ? (input.segments as BsbSubmitSegmentInput[])
    : [];
  const currentSettings = await svc.settings();
  const result = await svc.bsb.submitSegments(
    {
      bvid: ref.bvid,
      cid: Number(video.cid || 0),
      duration: Number(video.duration || 0),
      segments: rawSegments,
    },
    currentSettings,
  );
  const meta: BsbSubmittedRecordMeta = {
    fingerprint: result.fingerprint,
    serverUrl: result.serverUrl,
    submittedAt: Date.now(),
    count: result.count,
  };
  const updated = { ...record, bsbSubmitted: meta };
  await svc.db.put("records", updated);
  return {
    status: "submitted",
    ...result,
    record: publicRecord(updated),
  };
}
