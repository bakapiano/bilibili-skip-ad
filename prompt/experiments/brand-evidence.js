import { assert, validateLabels } from "../../extension/lib/core.js";
import { parseAdBlocksOutput } from "../../extension/lib/model-output.js";
import { intervalDiff } from "../data.js";
import { evaluate } from "../metrics.js";

export const BRAND_GATE_VERSION = "brand-evidence-v1";
const KINDS = new Set(["commercial", "fictional", "generic", "unknown"]);
// A bounded heuristic for obvious categories/placeholders, not a registry of real brands.
const GENERIC_NAMES = new Set([
  "品牌",
  "商家",
  "店铺",
  "平台",
  "产品",
  "商品",
  "服务",
  "酒",
  "白酒",
  "红酒",
  "啤酒",
  "饮料",
  "茶",
  "茶叶",
  "药",
  "药品",
  "保健品",
  "食品",
  "零食",
  "手机",
  "耳机",
  "电脑",
  "软件",
  "游戏",
  "代币",
  "礼包",
  "凉席",
  "冰席",
  "小冰席",
  "旅行箱",
  "相机",
  "unknown",
  "none",
  "null",
  "n/a",
  "brand",
  "product",
  "service",
  "platform",
]);
const normalizeName = (text) => text.normalize("NFKC").toLowerCase().replace(/\s/gu, "");

export function genericBrandName(name) {
  const value = normalizeName(name);
  return (
    GENERIC_NAMES.has(value) ||
    /^(?:某(?:个|款|种|家|一)?|[这那](?:个|款|种|家)|该(?:品牌|商家|产品|商品|平台)|一(?:个|款|种|家)|未知|不明|未提及|未提供|品牌不详)/u.test(
      value,
    )
  );
}

function containsName(text, name) {
  const source = normalizeName(text);
  const target = normalizeName(name);
  let offset = source.indexOf(target);
  while (offset !== -1) {
    // Latin brand names match complete tokens: "HP" does not match "PHP".
    const before = source[offset - 1] || "";
    const after = source[offset + target.length] || "";
    if (
      !(/^[a-z0-9]/u.test(target) && /[a-z0-9]/u.test(before)) &&
      !(/[a-z0-9]$/u.test(target) && /[a-z0-9]/u.test(after))
    ) {
      return true;
    }
    offset = source.indexOf(target, offset + 1);
  }
  return false;
}

function matchesEvidence(context, ids, name) {
  let previous = 0;
  let text = "";
  for (const id of ids) {
    if (id !== previous + 1) {
      text = "";
    }
    text += context.cues[id - 1].content;
    if (containsName(text, name)) {
      return true;
    }
    previous = id;
  }
  return false;
}

export function parseBrandEvidenceOutput(context, text) {
  // Validate every raw block first, including blocks that the evidence gate later rejects.
  const raw = parseAdBlocksOutput(context, text);
  const accepted = [];
  const decisions = [];
  for (const [index, block] of raw.explanation.blocks.entries()) {
    const { brand_name: name, brand_kind: kind, brand_cue_ids: ids } = block;
    assert(
      (name === null || (typeof name === "string" && name.length <= 80)) &&
        KINDS.has(kind) &&
        Array.isArray(ids) &&
        ids.length <= 8 &&
        ids.every((id, i) => Number.isSafeInteger(id) && id > 0 && (!i || id > ids[i - 1])),
      "OUTPUT",
      "品牌证据字段须完整，名称类型、主体类型与字幕编号须符合实验协议。",
    );
    const reasons = [];
    const hasName = typeof name === "string" && Boolean(name.trim());
    const validName = hasName && !/[\p{Cc}\p{Cf}]/u.test(name) && /[\p{L}\p{N}]/u.test(name);
    if (!hasName) {
      reasons.push("brand-missing");
    } else if (!validName) {
      reasons.push("brand-invalid");
    } else if (genericBrandName(name)) {
      reasons.push("brand-generic");
    }
    if (kind !== "commercial") {
      reasons.push(`kind-${kind}`);
    }
    const bounded = ids.every((id) => id >= block.start && id <= block.end);
    if (!ids.length) {
      reasons.push("evidence-missing");
    } else if (!bounded) {
      reasons.push("evidence-outside-block");
    } else if (validName && !matchesEvidence(context, ids, name)) {
      reasons.push("name-not-in-evidence");
    }
    const keep = reasons.length === 0;
    decisions.push({
      index,
      start_id: block.start,
      end_id: block.end,
      subject: block.subject,
      brandName: name,
      brandKind: kind,
      evidenceIds: [...ids],
      keep,
      reasons,
    });
    if (keep) {
      accepted.push({ ...raw.labels.segments[index], brand: name.trim(), evidence_ids: [...ids] });
    }
  }
  const labels = {
    ...raw.labels,
    summary: `品牌证据校验保留 ${accepted.length} / ${decisions.length} 段候选（程序汇总）。`,
    segments: accepted,
  };
  const coverageProtected =
    raw.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0) >=
    context.video.duration * 0.5;
  return {
    gateVersion: BRAND_GATE_VERSION,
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
    coverageProtected,
  };
}

export function evaluateBrandEvidence(context, result, reference) {
  // Filtering must preserve a protection decision made from all raw intervals, including low scores.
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
