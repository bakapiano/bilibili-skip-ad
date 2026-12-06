import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../../extension/lib/core.js";
import { INSTRUCTIONS, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { parseAdBlocksOutput } from "../../extension/lib/model-output.js";
import { NONE_BRAND_PROMPT } from "../variants/none-brand.js";
import { parseNoneBrandOutput, evaluateNoneBrand } from "../experiments/none-brand.js";

// Deliberately synthetic data: these tests verify only the user's deterministic none rule.
async function fixture() {
  return normalize(
    { bvid: "BV1xx411c7mD", cid: 81, page: 1, duration: 40, title: "测试字幕" },
    ["正文", "广告引入", "小冰席推广", "购买号召", "正文", "其他内容", "正文", "结束"].map(
      (content, index) => ({ from: index * 5, to: (index + 1) * 5, content }),
    ),
    "synthetic-none-brand-fixture",
  );
}
const block = (subject = "小冰席", overrides = {}) => ({
  start: 2,
  end: 4,
  type: "ad",
  subject,
  confidence: 0.95,
  reason: "推广及购买号召",
  ...overrides,
});
const output = (blocks) => JSON.stringify({ topic: "测试主题", blocks });

test("none experiment appends only the brand-or-none rule to the unchanged runtime prompt", () => {
  assert.equal(PROMPT_VERSION, "ad-cues-v6-json");
  assert.ok(NONE_BRAND_PROMPT.startsWith(`${INSTRUCTIONS}\n\n`));
  assert.ok(NONE_BRAND_PROMPT.includes('subject填写字符串"none"'));
  for (const extraField of ["brand_name", "brand_kind", "brand_cue_ids"]) {
    assert.equal(NONE_BRAND_PROMPT.includes(extraField), false);
  }
});

test("only the complete none marker is filtered, with case and surrounding whitespace normalization", async () => {
  const context = await fixture();
  for (const name of ["none", "NONE", " None "]) {
    const result = parseNoneBrandOutput(context, output([block(name)]));
    assert.equal(result.gateStatus, "all-filtered");
    assert.equal(result.segments.length, 0);
    assert.equal(result.rawSegments.length, 1);
    assert.equal(result.decisions[0].keep, false);
  }
});

test("all other names survive regardless of categories, semantic type or subtitle matching", async () => {
  const context = await fixture();
  for (const name of [
    "小冰席",
    "某品牌酒",
    "这款饮料",
    "五协滴滴打人",
    "字幕中没有的名称",
    "unknown",
    "null",
    "none品牌",
  ]) {
    const text = output([block(name)]);
    const result = parseNoneBrandOutput(context, text);
    assert.equal(result.gateStatus, "accepted");
    assert.deepEqual(result.segments, parseAdBlocksOutput(context, text).segments);
  }
});

test("filtering preserves each accepted boundary, score and local identity without mutating inputs", async () => {
  const context = await fixture();
  const before = structuredClone(context);
  const text = output([block("none", { start: 1, end: 1 }), block("小冰席", { confidence: 0.87 })]);
  const result = parseNoneBrandOutput(context, text);
  const raw = parseAdBlocksOutput(context, text);
  assert.deepEqual(result.segments, raw.segments.slice(1));
  assert.equal(result.gateStatus, "partially-filtered");
  assert.equal(result.labels.video_key, context.video_key);
  assert.equal(result.labels.transcript_sha256, context.transcript_sha256);
  assert.deepEqual(context, before);
});

test("missing, null and empty brands remain format errors distinct from none", async () => {
  const context = await fixture();
  const missing = block();
  delete missing.subject;
  for (const candidate of [missing, block(null), block(""), block(" "), block(12)]) {
    assert.throws(() => parseNoneBrandOutput(context, output([candidate])), { code: "OUTPUT" });
  }
});

test("raw bounds, order, time overlap and confidence are validated even for filtered none rows", async () => {
  const context = await fixture();
  for (const candidate of [
    block("none", { start: 0 }),
    block("none", { end: 99 }),
    block("none", { confidence: 2 }),
    block("none", { type: "body" }),
  ]) {
    assert.throws(() => parseNoneBrandOutput(context, output([candidate])), { code: "OUTPUT" });
  }
  assert.throws(() => parseNoneBrandOutput(context, output([block(), block("none")])), {
    code: "OUTPUT",
  });
  const overlapping = structuredClone(context);
  overlapping.cues[4].from = 19;
  assert.throws(
    () => parseNoneBrandOutput(overlapping, output([block(), block("none", { start: 5, end: 5 })])),
    { code: "OUTPUT" },
  );
});

test("model-empty stays distinct from all-filtered and positive ads keep normal scoring", async () => {
  const context = await fixture();
  assert.equal(parseNoneBrandOutput(context, output([])).gateStatus, "model-empty");
  const result = parseNoneBrandOutput(context, output([block()]));
  const evaluated = evaluateNoneBrand(context, result, {
    kind: "human",
    available: true,
    ranges: [{ start: 5, end: 20 }],
    preserve: [],
  });
  assert.equal(evaluated.protectedByCoverage, false);
  assert.equal(evaluated.iou, 1);
  assert.equal(evaluated.adMissSeconds, 0);
});

test("filtering none preserves existing 50 percent protection including low-score raw segments", async () => {
  const context = await fixture();
  const result = parseNoneBrandOutput(
    context,
    output([block(), block("none", { start: 5, end: 5, confidence: 0.1 })]),
  );
  assert.equal(result.coverageProtected, true);
  assert.equal(result.segments.length, 1);
  const evaluated = evaluateNoneBrand(context, result, {
    kind: "human",
    available: true,
    ranges: [{ start: 5, end: 20 }],
    preserve: [],
  });
  assert.equal(evaluated.protectedByCoverage, true);
  assert.deepEqual(evaluated.effective, []);
  assert.equal(evaluated.adMissSeconds, 15);
  assert.equal(evaluated.raw.firstSeconds, 15);
});
