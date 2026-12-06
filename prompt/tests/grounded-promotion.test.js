import assert from "node:assert/strict";
import { test } from "node:test";
import { INSTRUCTIONS, PROMPT_VERSION } from "../../extension/lib/constants.js";
import { digest } from "../data.js";
import {
  GROUNDED_PROMOTION_PROMPT,
  GROUNDED_PROMOTION_V1_PROMPT,
  GROUNDED_PROMOTION_RULES,
  GROUNDED_PROMOTION_OUTPUT_GATE,
} from "../variants/grounded-promotion.js";

test("grounded promotion trial preserves the runtime prompt and cache identity", () => {
  assert.equal(PROMPT_VERSION, "ad-cues-v6-json");
  assert.equal(
    digest(INSTRUCTIONS),
    "14bc43424ab7c164d70a9cf88d1ff179fd53b96e3ad72369127cc34a5b9163d7",
  );
  assert.notEqual(GROUNDED_PROMOTION_PROMPT, INSTRUCTIONS);
  assert.equal(INSTRUCTIONS.includes(GROUNDED_PROMOTION_RULES), false);
});

test("both trial prompts reproduce their measured request snapshots", () => {
  assert.equal(
    digest(GROUNDED_PROMOTION_V1_PROMPT),
    "62c652f406dc5b333d7f1d43a6ffb2dfbfed6672350565c8995fc88efd4f5a0d",
  );
  assert.equal(
    digest(GROUNDED_PROMOTION_PROMPT),
    "8abf81cfc8ba8ed3ef1cbc2b453eb6932a65930cd86d53271fe2ab029ba27930",
  );
});

test("trial requires a grounded commercial name and viewer-directed promotion", () => {
  assert.ok(
    GROUNDED_PROMOTION_PROMPT.includes(
      "2. 字幕明确给出具体品牌、产品、平台或商家名称，叙事目的明显转为推广这个商业主体。",
    ),
  );
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("3. 包含面向视频观众的清晰商业推广证据"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes(GROUNDED_PROMOTION_RULES));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("subject填写该段字幕中实际出现的品牌"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("按商业主体证据不足处理"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("归入剧情正文"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("实际面向视频观众介绍真实赞助商"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.includes("虚构服务具有名字和优惠话术时"));
  assert.ok(GROUNDED_PROMOTION_PROMPT.endsWith(GROUNDED_PROMOTION_OUTPUT_GATE));
});

test("trial keeps topic protection, JSON schema and block boundaries byte-identical", () => {
  const definition = "第二步：寻找明显的商业插播";
  const examples = "\n例如：\n";
  assert.equal(GROUNDED_PROMOTION_PROMPT.split(definition)[0], INSTRUCTIONS.split(definition)[0]);
  const originalWithRules = GROUNDED_PROMOTION_PROMPT.replace(
    `\n\n${GROUNDED_PROMOTION_OUTPUT_GATE}`,
    "",
  );
  assert.equal(originalWithRules.split(examples)[1], INSTRUCTIONS.split(examples)[1]);
  assert.ok(GROUNDED_PROMOTION_PROMPT.length < 30000);
});
