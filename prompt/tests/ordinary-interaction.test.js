import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { INSTRUCTIONS, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { normalize } from "../../extension/lib/core.js";
import { parseAdBlocksOutput } from "../../extension/lib/model-output.js";
import {
  ORDINARY_INTERACTION_PROMPT,
  ORDINARY_INTERACTION_RULES,
  ORDINARY_INTERACTION_VARIANT,
} from "../variants/ordinary-interaction.js";

test("ordinary interaction candidate changes only the explicit interaction rule", () => {
  assert.equal(ORDINARY_INTERACTION_VARIANT, "ordinary-interaction-v1");
  assert.equal(
    ORDINARY_INTERACTION_PROMPT.replace(`\n${ORDINARY_INTERACTION_RULES}`, ""),
    INSTRUCTIONS,
  );
  assert.equal(ORDINARY_INTERACTION_PROMPT.split(ORDINARY_INTERACTION_RULES).length, 2);
  assert.ok(
    ORDINARY_INTERACTION_PROMPT.indexOf(ORDINARY_INTERACTION_RULES) >
      ORDINARY_INTERACTION_PROMPT.indexOf("以下内容按其正文身份保留："),
  );
  assert.ok(
    ORDINARY_INTERACTION_PROMPT.indexOf(ORDINARY_INTERACTION_RULES) <
      ORDINARY_INTERACTION_PROMPT.indexOf("品牌、价格、链接等信息需要结合叙事目的判断。"),
  );
});

test("ordinary interaction candidate explicitly protects free interaction but not commerce", () => {
  for (const term of ["点赞", "投币", "关注作者账号", "订阅频道", "催更", "更新预告"]) {
    assert.ok(ORDINARY_INTERACTION_RULES.includes(term));
  }
  assert.ok(ORDINARY_INTERACTION_RULES.includes("不标记为广告"));
  assert.ok(ORDINARY_INTERACTION_RULES.includes("付费会员"));
  assert.ok(ORDINARY_INTERACTION_RULES.includes("不因同时出现点赞、关注等话术而豁免"));
});

test("local candidate preserves the production prompt snapshot and v6 cache identity", () => {
  assert.equal(PROMPT_VERSION, "ad-cues-v6-json");
  assert.equal(
    createHash("sha256").update(INSTRUCTIONS).digest("hex"),
    "14bc43424ab7c164d70a9cf88d1ff179fd53b96e3ad72369127cc34a5b9163d7",
  );
  assert.equal(INSTRUCTIONS.includes(ORDINARY_INTERACTION_RULES), false);
});

test("existing parser accepts separate commercial blocks around unmarked interaction", async () => {
  // Synthetic model response: checks protocol and timing only, not real model classification.
  const context = await normalize(
    { bvid: "BV1xx411c7mD", page: 1, cid: 82, duration: 40, title: "合成历史讲解" },
    ["历史正文", "请点赞投币关注", "星河相机优惠购买", "下期继续讲历史"].map((content, index) => ({
      from: index * 10,
      to: (index + 1) * 10,
      content,
    })),
    "synthetic-ordinary-interaction-fixture",
  );
  const result = parseAdBlocksOutput(
    context,
    JSON.stringify({
      topic: "历史讲解",
      blocks: [
        { start: 3, end: 3, type: "ad", subject: "星河相机", confidence: 0.95, reason: "优惠购买" },
      ],
    }),
  );
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].start, 20);
  assert.equal(result.segments[0].end, 30);
  assert.equal(result.labels.transcript_sha256, context.transcript_sha256);
  assert.equal(
    parseAdBlocksOutput(context, JSON.stringify({ topic: "历史讲解", blocks: [] })).segments.length,
    0,
  );
});
