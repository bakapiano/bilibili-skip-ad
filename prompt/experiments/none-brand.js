import { validateLabels } from "../../extension/lib/core.js";
import { parseAdBlocksOutput } from "../../extension/lib/model-output.js";
import { intervalDiff } from "../data.js";
import { evaluate } from "../metrics.js";

export const NONE_BRAND_GATE_VERSION = "none-brand-v1";

export function parseNoneBrandOutput(context, text) {
  // Keep the existing schema, identity, range and score checks before filtering.
  const raw = parseAdBlocksOutput(context, text);
  const decisions = raw.labels.segments.map((segment, index) => ({
    index,
    start_id: segment.start_id,
    end_id: segment.end_id,
    brand: segment.brand,
    keep: segment.brand.trim().toLowerCase() !== "none",
  }));
  const accepted = raw.labels.segments.filter((_segment, index) => decisions[index].keep);
  const labels = {
    ...raw.labels,
    summary: `none过滤保留 ${accepted.length} / ${decisions.length} 段候选（程序汇总）。`,
    segments: accepted,
  };
  return {
    gateVersion: NONE_BRAND_GATE_VERSION,
    gateStatus: !decisions.length
      ? "model-empty"
      : !accepted.length
        ? "all-filtered"
        : accepted.length < decisions.length
          ? "partially-filtered"
          : "accepted",
    labels,
    ...validateLabels(context, labels),
    rawSegments: raw.segments,
    decisions,
    coverageProtected:
      raw.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0) >=
      context.video.duration * 0.5,
  };
}

export function evaluateNoneBrand(context, result, reference) {
  // Preserve the existing player's 50% protection, calculated from all raw candidates.
  const evaluation = evaluate(
    context.video,
    result.coverageProtected ? [] : result.segments,
    reference,
  );
  return {
    ...evaluation,
    protectedByCoverage: result.coverageProtected,
    rawBodyPreserveOverlap: intervalDiff(result.segments, reference.preserve || []).overlapSeconds,
    ...(reference.available ? { raw: intervalDiff(result.segments, reference.ranges) } : {}),
  };
}
