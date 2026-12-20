import { assert, isId, isNumber } from "./core.js";
const V2_SOURCES = /* @__PURE__ */ new Set(["official", "custom", "bsbsb"]);
const V2_MODEL_PATTERN = /^[A-Za-z0-9._:/@+-]{1,120}$/;
const HEX64_PATTERN = /^[a-f0-9]{64}$/;
function parseV2Segments(rawSegments, videoDuration, entryDuration) {
  assert(
    Array.isArray(rawSegments) && rawSegments.length <= 50,
    "SHARED_SCHEMA",
    "共享广告区间格式异常。"
  );
  let previousEnd = 0;
  let totalAd = 0;
  const segments = rawSegments.map((tuple) => {
    assert(
      Array.isArray(tuple) && tuple.length === 4,
      "SHARED_SCHEMA",
      "共享广告区间条目格式异常。"
    );
    const [rawStart, rawEnd, rawBrand, rawReason] = tuple;
    assert(isNumber(rawStart) && isNumber(rawEnd), "SHARED_SCHEMA", "共享广告区间时间异常。");
    const start = Math.round(rawStart * 1e3) / 1e3;
    const end = Math.round(Math.min(rawEnd, videoDuration) * 1e3) / 1e3;
    assert(
      start >= 0 && start >= previousEnd && start < end && rawEnd <= Math.max(videoDuration, entryDuration) + 2,
      "SHARED_SCHEMA",
      "共享广告区间时间越界或重叠。"
    );
    assert(
      typeof rawBrand === "string" && rawBrand.length <= 200 && typeof rawReason === "string" && rawReason.length <= 2e3,
      "SHARED_SCHEMA",
      "共享广告品牌或理由异常。"
    );
    previousEnd = end;
    totalAd += end - start;
    return {
      start,
      end,
      brand: rawBrand.trim() || "赞助广告",
      reason: rawReason.trim() || "社区共享标记"
    };
  });
  assert(
    segments.length === 0 || totalAd < videoDuration * 0.5,
    "SHARED_SCHEMA",
    "共享广告总时长超过安全上限。"
  );
  return segments;
}
function hasValidV2Meta(e) {
  const validCid = typeof e.cid === "number" && Number.isSafeInteger(e.cid) && e.cid >= 0;
  const validDuration = isNumber(e.duration) && e.duration > 0 && e.duration <= 86400;
  const validTsha = e.tsha === null || typeof e.tsha === "string" && HEX64_PATTERN.test(e.tsha);
  return isId(e.id) && validCid && validDuration && validTsha;
}
function hasValidV2Strings(e) {
  return V2_SOURCES.has(e.source) && typeof e.source_version === "string" && e.source_version.length <= 80 && typeof e.model === "string" && e.model.length <= 120 && isNumber(e.priority) && typeof e.summary === "string" && e.summary.length <= 2e3 && Array.isArray(e.s);
}
function validateV2Entry(entry) {
  const e = entry;
  assert(
    e && typeof e === "object" && !Array.isArray(e) && hasValidV2Meta(e) && hasValidV2Strings(e),
    "SHARED_SCHEMA",
    "共享缓存条目格式异常。"
  );
  return e;
}
function selectV2Match(entries, video, rawTsha) {
  const eligible = entries.map(validateV2Entry).filter(
    (entry) => (entry.cid === video.cid || entry.cid === 0) && Math.abs(entry.duration - video.duration) <= 2
  );
  if (!eligible.length) {
    return null;
  }
  const pickBest = (list) => list.find((entry) => entry.cid === video.cid) || list.find((entry) => entry.cid === 0) || null;
  const tsha = typeof rawTsha === "string" && HEX64_PATTERN.test(rawTsha) ? rawTsha : "";
  return (tsha ? pickBest(eligible.filter((entry) => entry.tsha === tsha)) : null) || pickBest(eligible.filter((entry) => entry.tsha === null));
}
function buildCandidateSegments(rawSegments, duration) {
  const activeSegments = rawSegments.filter((item) => !item.dismissed);
  assert(activeSegments.length <= 50, "SHARED_SCHEMA", "广告区间数量超出共享上限。");
  let previousEnd = 0;
  let totalAd = 0;
  const segments = activeSegments.map((segment) => {
    const start = Math.round(segment.start * 1e3) / 1e3;
    const end = Math.round(segment.end * 1e3) / 1e3;
    const brand = String(segment.brand || "").trim();
    const reason = String(segment.reason || "").trim();
    const validBounds = isNumber(start) && isNumber(end) && start >= 0 && start >= previousEnd && start < end && end <= duration;
    const validText = brand.length > 0 && brand.length <= 200 && reason.length > 0 && reason.length <= 2e3;
    assert(validBounds && validText, "SHARED_SCHEMA", "广告区间字段不符合共享规范。");
    previousEnd = end;
    totalAd += end - start;
    return [start, end, brand, reason];
  });
  assert(
    segments.length === 0 || totalAd < duration * 0.5,
    "SHARED_SCHEMA",
    "广告总时长超出共享安全上限。"
  );
  return segments;
}
export {
  HEX64_PATTERN,
  V2_MODEL_PATTERN,
  buildCandidateSegments,
  parseV2Segments,
  selectV2Match,
  validateV2Entry
};
