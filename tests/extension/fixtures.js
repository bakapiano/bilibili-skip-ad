import { hash, normalize } from "../../extension/lib/core.js";
import { DEFAULT_SETTINGS, MODEL, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { LocalDB } from "../../extension/lib/db.js";
import { IDBFactory } from "fake-indexeddb";

export const ref = { bvid: "BV1pFUDBKE8X", page: 1 };
export const defaults = {
  ...DEFAULT_SETTINGS,
  consent: true,
  sharedRead: false,
  sharedUpload: false,
  autoUpload: false,
  asrUpload: false,
  apiKey: "test-only-placeholder",
};
export const video = { ...ref, cid: 34253507696, duration: 100, title: "合成测试视频", part: "P1" };
export const body = [
  { from: 0, to: 10, content: "正文开头" },
  { from: 10, to: 15, content: "感谢测试品牌赞助，欢迎购买" },
  { from: 15, to: 20, content: "点击链接领取测试优惠" },
  { from: 20, to: 30, content: "说回正题" },
];
export const context = () => normalize(video, body);
export const labels = (ctx) => ({
  video_key: ctx.video_key,
  transcript_sha256: ctx.transcript_sha256,
  summary: "一段合成赞助口播",
  segments: [
    {
      start_id: 2,
      end_id: 3,
      brand: "测试品牌",
      confidence: 0.98,
      reason: "赞助声明、优惠与购买引导",
      evidence_ids: [2, 3],
    },
  ],
});
export const sharedMatch = (ctx, overrides = {}) => ({
  schemaVersion: 2,
  skipSetId: 101,
  sharedSource: "official",
  sourceVersion: PROMPT_VERSION,
  model: MODEL,
  priority: 30,
  tsha: ctx.transcript_sha256 || null,
  summary: "一段合成赞助口播",
  segments: [
    {
      start: 10,
      end: 20,
      brand: "测试品牌",
      reason: "赞助声明、优惠与购买引导",
    },
  ],
  ...overrides,
});
export async function v2Bucket(ctx, entries) {
  const prefix = (await hash(ctx.video.bvid)).slice(0, 4);
  const list = entries ?? [
    {
      id: 101,
      cid: ctx.video.cid,
      duration: ctx.video.duration,
      source: "official",
      source_version: PROMPT_VERSION,
      model: MODEL,
      priority: 30,
      tsha: ctx.transcript_sha256 || null,
      summary: "一段合成赞助口播",
      s: [[10, 20, "测试品牌", "赞助声明、优惠与购买引导"]],
    },
  ];
  return {
    schema_version: 2,
    prefix,
    videos: list.length ? { [ctx.video.bvid]: list } : {},
  };
}
// Synthetic model wire response; cache fixtures continue using the internal JSON labels above.
export const pipeOutput = "2|3|测试品牌|赞助声明、优惠与购买引导|0.98";
export const jsonOutput = JSON.stringify({
  topic: "合成测试视频",
  blocks: [
    {
      start: 2,
      end: 3,
      type: "ad",
      subject: "测试品牌",
      reason: "赞助声明、优惠与购买引导",
      confidence: 0.98,
    },
  ],
});
export const jsonZeroOutput = JSON.stringify({ topic: "合成正文", blocks: [] });
export const usage = {
  prompt_tokens: 1000,
  completion_tokens: 100,
  prompt_cache_hit_tokens: 100,
  prompt_cache_miss_tokens: 900,
};
export const database = () => new LocalDB(new IDBFactory(), `test-${crypto.randomUUID()}`);
export const json = (data, init) =>
  new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" }, ...init });
export const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
export const flush = () => new Promise((resolve) => setImmediate(resolve));
