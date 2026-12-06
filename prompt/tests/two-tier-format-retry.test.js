import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../../extension/lib/core.js";
import {
  analyzeTwoTierWithFormatRetry,
  formatIssues,
} from "../experiments/two-tier-format-retry.js";

async function fixture() {
  // Synthetic outputs exercise repair routing, not real model classification.
  return normalize(
    { bvid: "BV1xx411c7mD", page: 1, cid: 85, duration: 30, title: "合成标题" },
    ["正文", "广告", "疑点"].map((content, i) => ({ from: i * 10, to: (i + 1) * 10, content })),
  );
}
const block = (start, type = "ad") => ({
  start,
  end: start,
  type,
  subject: "合成对象",
  reason: "合成理由",
});
const output = (blocks) => JSON.stringify({ topic: "合成主题", blocks });

test("body output triggers one same-stage repair with full original input and concrete feedback", async () => {
  const context = await fixture();
  const calls = [];
  const result = await analyzeTwoTierWithFormatRetry(context, async (request, stage, attempt) => {
    calls.push({ request, stage, attempt });
    return attempt.repair ? output([block(2)]) : output([block(2), block(3, "body")]);
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.stage === "first"));
  assert.deepEqual(calls[1].request.messages.slice(0, 2), calls[0].request.messages);
  assert.match(calls[1].request.messages.at(-1).content, /输出了body/);
  assert.equal(result.segments.length, 1);
  assert.equal(result.formatRetries.length, 1);
});

test("review repair does not rerun first pass or change candidate boundaries", async () => {
  const context = await fixture();
  const stages = [];
  const result = await analyzeTwoTierWithFormatRetry(context, async (request, stage, attempt) => {
    stages.push(stage);
    if (stage === "first") {
      return output([block(2), block(3, "review")]);
    }
    assert.equal(request.thinking.type, "enabled");
    return JSON.stringify({ decisions: [{ candidate_id: attempt.repair ? 1 : 7, is_ad: true }] });
  });
  assert.deepEqual(stages, ["first", "review", "review"]);
  assert.deepEqual(
    result.segments.map((s) => [s.start, s.end]),
    [
      [10, 20],
      [20, 30],
    ],
  );
});

test("replaying a saved invalid first response does not bill another initial request", async () => {
  const context = await fixture();
  let calls = 0;
  const result = await analyzeTwoTierWithFormatRetry(
    context,
    async (_request, stage, attempt) => {
      calls++;
      assert.equal(stage, "first");
      assert.equal(attempt.repair, true);
      return output([block(2)]);
    },
    { initialFirstText: output([block(2), block(3, "body")]) },
  );
  assert.equal(calls, 1);
  assert.equal(result.formatRetries[0].reusedInvalidResponse, true);
});

test("a failed repair remains a failure and network errors do not become format retries", async () => {
  const context = await fixture();
  let calls = 0;
  await assert.rejects(
    analyzeTwoTierWithFormatRetry(context, async () => {
      calls++;
      return output([block(4)]);
    }),
  );
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(
    analyzeTwoTierWithFormatRetry(context, async () => {
      calls++;
      throw new Error("Synthetic network error");
    }),
  );
  assert.equal(calls, 1);
  assert.match(formatIssues(context, output([block(4)]), "first").join(""), /1至3/);
  assert.match(formatIssues(context, output([block(3), block(2)]), "first").join(""), /顺序倒置/);
});
