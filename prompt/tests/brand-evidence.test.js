import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../../extension/lib/core.js";
import { INSTRUCTIONS, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { digest } from "../data.js";
import {
  BRAND_EVIDENCE_PROMPT,
  BRAND_EVIDENCE_REFINED_PROMPT,
} from "../variants/brand-evidence.js";
import {
  genericBrandName,
  parseBrandEvidenceOutput,
  evaluateBrandEvidence,
} from "../experiments/brand-evidence.js";

// Synthetic fixtures test the deterministic gate, independently of any live model.
async function fixture() {
  return normalize(
    { bvid: "BV1xx411c7mD", cid: 71, duration: 40, title: "测试片段", page: 1 },
    [
      "正文讲知识，提到远山相机。",
      "说到出门拍照，想要带得方便。",
      "本期合作品牌是青岚相机，正在促销。",
      "点击青岚相机的链接购买。",
      "回到正文。",
      "这里还有一个推广，品牌叫星河",
      "旅行箱，点链接即可购买。",
      "正文介绍PHP语言。",
      "这个耳机便宜好用。",
      "最后回到正文。",
    ].map((content, i) => ({ from: i * 4, to: (i + 1) * 4, content })),
    "synthetic-brand-gate-fixture",
  );
}

const block = (overrides = {}) => ({
  start: 2,
  end: 4,
  type: "ad",
  subject: "相机推广",
  confidence: 0.95,
  reason: "赞助及购买引导",
  brand_name: "青岚相机",
  brand_kind: "commercial",
  brand_cue_ids: [3],
  ...overrides,
});
const output = (blocks) => JSON.stringify({ topic: "测试主题", blocks });

test("brand evidence protocol stays experimental and preserves intro boundary rule", () => {
  assert.equal(PROMPT_VERSION, "ad-cues-v6-json");
  assert.equal(INSTRUCTIONS.includes("brand_cue_ids"), false);
  assert.ok(BRAND_EVIDENCE_PROMPT.includes('"brand_name":"具体品牌名"'));
  assert.ok(BRAND_EVIDENCE_PROMPT.includes("具有具体名字的虚构服务仍为fictional"));
  assert.ok(BRAND_EVIDENCE_PROMPT.includes("广告起点可以早于品牌首次出现"));
  assert.ok(BRAND_EVIDENCE_PROMPT.length < 30000);
  assert.ok(BRAND_EVIDENCE_REFINED_PROMPT.startsWith(BRAND_EVIDENCE_PROMPT));
  assert.ok(BRAND_EVIDENCE_REFINED_PROMPT.includes("名称跨相邻字幕时先合并核对"));
  assert.ok(BRAND_EVIDENCE_REFINED_PROMPT.includes("广告结束编号截止在口号本身"));
});

test("brand evidence prompts reproduce both paid experiment request snapshots", () => {
  assert.equal(
    digest(BRAND_EVIDENCE_PROMPT),
    "0c70cdcb64f31baa1fedb929ee98275421924d8c69244df1c2826567998c3ec6",
  );
  assert.equal(
    digest(BRAND_EVIDENCE_REFINED_PROMPT),
    "5d1eb0dc263ce8004761ee19abd6a59a93209369d96cbb01316157d8b822371b",
  );
});

test("grounded names retain the full intro and bind evidence to the original context", async () => {
  const context = await fixture();
  const before = structuredClone(context);
  const result = parseBrandEvidenceOutput(context, output([block()]));
  assert.equal(result.gateStatus, "accepted");
  assert.equal(result.segments[0].start_id, 2);
  assert.equal(result.segments[0].end_id, 4);
  assert.equal(result.segments[0].brand, "青岚相机");
  assert.deepEqual(result.segments[0].evidence_ids, [3]);
  assert.deepEqual(result.segments[0].evidence, [context.cues[2]]);
  assert.equal(result.labels.video_key, context.video_key);
  assert.equal(result.labels.transcript_sha256, context.transcript_sha256);
  assert.deepEqual(context, before);
});

test("missing names, generic placeholders and model-declared fictional brands are audited", async () => {
  const context = await fixture();
  for (const [overrides, reason] of [
    [{ brand_name: null, brand_cue_ids: [] }, "brand-missing"],
    [{ brand_name: "这款饮料" }, "brand-generic"],
    [{ brand_name: "某品牌酒" }, "brand-generic"],
    [{ brand_name: "凉席" }, "brand-generic"],
    [{ brand_name: "青岚相机", brand_kind: "fictional" }, "kind-fictional"],
    [{ brand_kind: "unknown" }, "kind-unknown"],
    [{ brand_kind: "generic" }, "kind-generic"],
    [{ brand_name: "青岚\u200b相机" }, "brand-invalid"],
  ]) {
    const result = parseBrandEvidenceOutput(context, output([block(overrides)]));
    assert.equal(result.gateStatus, "all-filtered");
    assert.equal(result.segments.length, 0);
    assert.equal(result.rawSegments.length, 1);
    assert.ok(result.decisions[0].reasons.includes(reason));
  }
});

test("missing evidence and names found only outside the selected block are filtered", async () => {
  const context = await fixture();
  for (const [overrides, reason] of [
    [{ brand_cue_ids: [] }, "evidence-missing"],
    [{ brand_name: "远山相机", brand_cue_ids: [1] }, "evidence-outside-block"],
    [{ brand_name: "远山相机", brand_cue_ids: [3] }, "name-not-in-evidence"],
    [{ brand_name: "捏造品牌", brand_cue_ids: [3] }, "name-not-in-evidence"],
    [{ brand_cue_ids: [999] }, "evidence-outside-block"],
  ]) {
    const result = parseBrandEvidenceOutput(context, output([block(overrides)]));
    assert.equal(result.segments.length, 0);
    assert.ok(result.decisions[0].reasons.includes(reason));
  }
});

test("a split name matches adjacent cited cues while nonadjacent fragments stay separate", async () => {
  const context = await fixture();
  const accepted = parseBrandEvidenceOutput(
    context,
    output([
      block({
        start: 6,
        end: 7,
        brand_name: "星河旅行箱",
        brand_cue_ids: [6, 7],
      }),
    ]),
  );
  assert.equal(accepted.segments.length, 1);
  const alternate = structuredClone(context);
  alternate.cues[5].content = "青";
  alternate.cues[7].content = "岚相机";
  const rejected = parseBrandEvidenceOutput(
    alternate,
    output([
      block({
        start: 6,
        end: 8,
        brand_name: "青岚相机",
        brand_cue_ids: [6, 8],
      }),
    ]),
  );
  assert.equal(rejected.segments.length, 0);
});

test("Latin matching uses token boundaries and permits explicit case/fullwidth variants", async () => {
  const context = await fixture();
  const rejected = parseBrandEvidenceOutput(
    context,
    output([
      block({
        start: 8,
        end: 8,
        brand_name: "HP",
        brand_cue_ids: [8],
      }),
    ]),
  );
  assert.equal(rejected.segments.length, 0);
  context.cues[7].content = "今天推广的是ＨＰ电脑";
  const accepted = parseBrandEvidenceOutput(
    context,
    output([
      block({
        start: 8,
        end: 8,
        brand_name: "hp",
        brand_cue_ids: [8],
      }),
    ]),
  );
  assert.equal(accepted.segments.length, 1);
});

test("new names remain eligible without a brand allowlist", () => {
  for (const name of ["青岚相机", "神奇小鹿", "一加", "小米", "HP"]) {
    assert.equal(genericBrandName(name), false);
  }
  for (const name of [" 这 款 饮料 ", "某品牌酒", "一种商品", "UNKNOWN"]) {
    assert.equal(genericBrandName(name), true);
  }
});

test("incomplete evidence schemas and invalid raw ranges remain output errors", async () => {
  const context = await fixture();
  const missing = block();
  delete missing.brand_name;
  for (const candidate of [
    missing,
    block({ brand_name: {} }),
    block({ brand_kind: "real" }),
    block({ brand_cue_ids: ["3"] }),
    block({ brand_cue_ids: [3, 3] }),
    block({ brand_cue_ids: [4, 3] }),
    block({ start: 0 }),
    block({ end: 99, brand_name: null }),
    block({ type: "body" }),
    block({ confidence: 2, brand_name: null }),
  ]) {
    assert.throws(() => parseBrandEvidenceOutput(context, output([candidate])), { code: "OUTPUT" });
  }
  assert.throws(() => parseBrandEvidenceOutput(context, output([block(), block()])), {
    code: "OUTPUT",
  });
});

test("filtering one invalid candidate preserves other valid candidates and distinguishes empty", async () => {
  const context = await fixture();
  const result = parseBrandEvidenceOutput(
    context,
    output([block(), block({ start: 9, end: 9, brand_name: "这个耳机", brand_cue_ids: [9] })]),
  );
  assert.equal(result.gateStatus, "partially-filtered");
  assert.equal(result.segments.length, 1);
  assert.equal(result.decisions.length, 2);
  assert.equal(parseBrandEvidenceOutput(context, output([])).gateStatus, "model-empty");
});

test("all-raw coverage protection survives filtering and counts low confidence candidates", async () => {
  const context = await fixture();
  const result = parseBrandEvidenceOutput(
    context,
    output([
      block(),
      block({ start: 8, end: 9, brand_name: "这个耳机", brand_cue_ids: [9], confidence: 0.1 }),
    ]),
  );
  assert.equal(result.coverageProtected, true);
  assert.equal(result.segments.length, 1);
  const evaluated = evaluateBrandEvidence(context, result, {
    available: true,
    kind: "human",
    ranges: [{ start: 4, end: 16 }],
    preserve: [],
  });
  assert.deepEqual(evaluated.effective, []);
  assert.equal(evaluated.protectedByCoverage, true);
  assert.equal(evaluated.adMissSeconds, 12);
  assert.equal(evaluated.raw.firstSeconds, 12);
});

test("code grounding alone cannot establish whether an in-text named service is fictional", async () => {
  const context = await fixture();
  context.cues[2].content = "星海雇佣所今天首单半价";
  const result = parseBrandEvidenceOutput(
    context,
    output([
      block({
        brand_name: "星海雇佣所",
        brand_kind: "commercial",
        brand_cue_ids: [3],
      }),
    ]),
  );
  // Explicitly document the boundary: kind is a model judgment, not independent verification.
  assert.equal(result.segments.length, 1);
});
