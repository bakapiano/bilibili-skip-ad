import assert from "node:assert/strict";
import { test } from "node:test";
import { INSTRUCTIONS, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { normalize } from "../../extension/lib/core.js";
import { compactPromptData } from "../../extension/lib/prompt.js";
import { analyzeTwoTier, parseFirstPass, parseReview } from "../experiments/two-tier-review.js";
import { TWO_TIER_FIRST_PROMPT, TWO_TIER_SECOND_PROMPT } from "../variants/two-tier-review.js";

async function fixture() {
  // Synthetic subtitles and outputs check routing/validation, not model accuracy.
  return normalize(
    { bvid: "BV1xx411c7mD", page: 1, cid: 83, duration: 60, title: "合成讲解" },
    ["正文", "独立推广", "正文", "疑似推广", "正文", "祝福和三连"].map((content, index) => ({
      from: index * 10,
      to: (index + 1) * 10,
      content,
    })),
    "synthetic-two-tier-fixture",
  );
}
const block = (start, type) => ({
  start,
  end: start,
  type,
  subject: "合成对象",
  reason: "合成依据",
});
const firstOutput = (blocks) => JSON.stringify({ topic: "合成主题", blocks });

test("only uncertain candidates receive thinking review and binary answers cannot alter bounds", async () => {
  const context = await fixture();
  const calls = [];
  const result = await analyzeTwoTier(context, async (request, stage) => {
    calls.push(request);
    if (stage === "first") {
      assert.equal(request.thinking.type, "disabled");
      assert.equal(request.temperature, 0);
      return firstOutput([block(2, "ad"), block(4, "review")]);
    }
    assert.equal(request.thinking.type, "enabled");
    assert.equal(request.reasoning_effort, "high");
    assert.equal(Object.hasOwn(request, "temperature"), false);
    assert.ok(request.messages[1].content.startsWith(compactPromptData(context)));
    const candidates = JSON.parse(request.messages[1].content.split("待复核区间：\n")[1]);
    assert.deepEqual(candidates, [{ candidate_id: 1, start_id: 4, end_id: 4 }]);
    assert.equal(request.messages[1].content.includes("合成依据"), false);
    return JSON.stringify({ decisions: [{ candidate_id: 1, is_ad: true }] });
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    result.segments.map((s) => [s.start, s.end, s.source]),
    [
      [10, 20, "first-pass"],
      [30, 40, "thinking-review"],
    ],
  );
  assert.equal(result.transcript_sha256, context.transcript_sha256);
  assert.ok(result.segments.every((s) => !Object.hasOwn(s, "confidence")));
});

test("clear ads and all-body outputs do not trigger a fallback review", async () => {
  const context = await fixture();
  for (const blocks of [[], [block(2, "ad")]]) {
    let calls = 0;
    const result = await analyzeTwoTier(context, async () => {
      calls++;
      return firstOutput(blocks);
    });
    assert.equal(calls, 1);
    assert.equal(result.segments.length, blocks.length);
  }
});

test("a no verdict removes only its pending candidate, preserving direct decisions", async () => {
  const context = await fixture();
  const result = await analyzeTwoTier(context, async (_request, stage) =>
    stage === "first"
      ? firstOutput([block(2, "ad"), block(4, "review")])
      : JSON.stringify({ decisions: [{ candidate_id: 1, is_ad: false }] }),
  );
  assert.deepEqual(
    result.segments.map((s) => s.start_id),
    [2],
  );
});

test("unknown, duplicate, missing, nonbinary and boundary-changing review responses fail", async () => {
  const context = await fixture();
  const pending = parseFirstPass(context, firstOutput([block(4, "review")])).pending;
  for (const decisions of [
    [],
    [{ candidate_id: 2, is_ad: true }],
    [{ candidate_id: 1, is_ad: "uncertain" }],
    [{ candidate_id: 1, is_ad: true, start: 5 }],
    [
      { candidate_id: 1, is_ad: true },
      { candidate_id: 1, is_ad: false },
    ],
  ]) {
    assert.throws(() => parseReview(JSON.stringify({ decisions }), pending));
  }
  await assert.rejects(
    analyzeTwoTier(context, async (_request, stage) => {
      if (stage === "review") {
        throw new Error("Synthetic review timeout");
      }
      return firstOutput([block(4, "review")]);
    }),
    /Synthetic review timeout/,
  );
});

test("first-pass output rejects scores, body blocks, overlaps and foreign subtitle IDs", async () => {
  const context = await fixture();
  for (const blocks of [
    [{ ...block(2, "ad"), confidence: 0.95 }],
    [block(2, "body")],
    [block(2, "ad"), block(2, "review")],
    [block(7, "ad")],
    [block(0, "review")],
  ]) {
    assert.throws(() => parseFirstPass(context, firstOutput(blocks)));
  }
  let called = false;
  await assert.rejects(
    analyzeTwoTier({ ...context, transcript_sha256: "wrong" }, async () => {
      called = true;
      return firstOutput([]);
    }),
  );
  assert.equal(called, false);
});

test("trial prompts explicitly exclude greetings and ordinary interaction without changing production", () => {
  for (const prompt of [TWO_TIER_FIRST_PROMPT, TWO_TIER_SECOND_PROMPT]) {
    assert.ok(prompt.includes("吉祥话"));
    assert.ok(prompt.includes("公众号"));
    assert.ok(prompt.includes("三连"));
  }
  assert.ok(TWO_TIER_FIRST_PROMPT.includes("不输出数字评分"));
  assert.ok(TWO_TIER_SECOND_PROMPT.includes("不要调整、拆分、合并或新增区间"));
  assert.equal(PROMPT_VERSION, "ad-cues-v6-json");
  assert.notEqual(INSTRUCTIONS, TWO_TIER_FIRST_PROMPT);
});
