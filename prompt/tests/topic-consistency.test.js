import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../../extension/lib/core.js";
import { analyzeTwoTier } from "../experiments/two-tier-review.js";
import { TWO_TIER_FIRST_PROMPT, TWO_TIER_SECOND_PROMPT } from "../variants/two-tier-review.js";
import {
  TOPIC_CONSISTENCY_RULES,
  QUOTED_PROMOTION_RULES,
  TOPIC_CONSISTENCY_PROMPT,
  TOPIC_AND_QUOTATION_PROMPT,
  TOPIC_TRIAL_VARIANTS,
} from "../variants/topic-consistency.js";

test("topic variants add only generic first-pass rules, preserving classification and exclusions", () => {
  assert.equal(
    TOPIC_CONSISTENCY_PROMPT.replace(`${TOPIC_CONSISTENCY_RULES}\n\n`, ""),
    TWO_TIER_FIRST_PROMPT,
  );
  assert.equal(
    TOPIC_AND_QUOTATION_PROMPT.replace(
      `${TOPIC_CONSISTENCY_RULES}\n\n${QUOTED_PROMOTION_RULES}\n\n`,
      "",
    ),
    TWO_TIER_FIRST_PROMPT,
  );
  assert.equal(TOPIC_TRIAL_VARIANTS.length, 3);
  for (const { prompt } of TOPIC_TRIAL_VARIANTS) {
    assert.ok(prompt.includes("吉祥话"));
    assert.ok(prompt.includes("不输出数字评分"));
    for (const exampleName of ["槟榔", "大果", "爱回收", "拼多多", "BV1"]) {
      assert.equal(prompt.includes(exampleName), false);
    }
  }
});

test("custom first-pass prompt leaves review unchanged and keeps a direct decision untouched", async () => {
  // Synthetic response fixture verifies request isolation, not real classification performance.
  const context = await normalize(
    { bvid: "BV1xx411c7mD", page: 1, cid: 84, duration: 30, title: "合成标题" },
    ["正文", "明确推广", "疑似推广"].map((content, i) => ({
      from: i * 10,
      to: (i + 1) * 10,
      content,
    })),
    "synthetic-topic-consistency-fixture",
  );
  for (const variant of TOPIC_TRIAL_VARIANTS) {
    let calls = 0;
    const result = await analyzeTwoTier(
      context,
      async (request, stage) => {
        calls++;
        if (stage === "first") {
          assert.equal(request.messages[0].content, variant.prompt);
          return JSON.stringify({
            topic: "合成主题",
            blocks: [
              { start: 2, end: 2, type: "ad", subject: "合成品牌", reason: "合成明确证据" },
              { start: 3, end: 3, type: "review", subject: "合成对象", reason: "合成疑点" },
            ],
          });
        }
        assert.equal(request.messages[0].content, TWO_TIER_SECOND_PROMPT);
        assert.equal(request.thinking.type, "enabled");
        assert.equal(request.messages[1].content.includes("合成明确证据"), false);
        assert.equal(request.messages[1].content.includes("合成疑点"), false);
        return JSON.stringify({ decisions: [{ candidate_id: 1, is_ad: false }] });
      },
      { firstPrompt: variant.prompt, version: variant.version },
    );
    assert.equal(calls, 2);
    assert.equal(result.version, variant.version);
    assert.deepEqual(
      result.segments.map((s) => [s.start, s.end, s.source]),
      [[10, 20, "first-pass"]],
    );
  }
});
