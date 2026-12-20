import { test } from "node:test";
import assert from "node:assert/strict";
import { SharedClient } from "../../extension/lib/providers.js";
import { validateV2Segments } from "../../server/validation.js";
import { context } from "./fixtures.js";

function payload(overrides = {}) {
  return {
    schema_version: 2,
    bvid: "BV1xx411c7mD",
    cid: 987654321,
    duration: 300,
    transcript_sha256: "a".repeat(64),
    source: "official",
    source_version: "ad-cues-v6-json",
    model: "deepseek-flash",
    summary: "全片没有广告内容",
    segments: [],
    ...overrides,
  };
}

test("shared cache accepts zero-ad entries only with a transcript fingerprint", () => {
  const accepted = validateV2Segments(payload());
  assert.equal(accepted.transcript_sha256, "a".repeat(64));
  assert.deepEqual(accepted.segments, []);

  for (const rejected of [
    payload({ transcript_sha256: null }),
    payload({ transcript_sha256: undefined }),
    payload({ transcript_sha256: "a".repeat(63) }),
  ]) {
    assert.throws(() => validateV2Segments(rejected), { code: "INVALID_INPUT" });
  }
});

test("client upload keeps the transcript fingerprint for zero-ad records", async () => {
  const ctx = await context();
  const shared = new SharedClient(
    async () => assert.fail("candidate never performs network calls"),
    async () => true,
  );
  const zeroAds = await shared.candidate({
    key: "v2:shared:test",
    video: ctx.video,
    video_key: ctx.video_key,
    transcript_sha256: ctx.transcript_sha256,
    cueCount: 3,
    model: "deepseek-flash",
    promptVersion: "ad-cues-v6-json",
    summary: "全片没有广告内容",
    segments: [],
  });
  assert.equal(zeroAds.payload.transcript_sha256, ctx.transcript_sha256);
  assert.deepEqual(zeroAds.payload.segments, []);

  await assert.rejects(
    shared.candidate({
      key: "v2:shared:test",
      video: ctx.video,
      video_key: ctx.video_key,
      transcript_sha256: "",
      cueCount: 0,
      model: "deepseek-flash",
      promptVersion: "ad-cues-v6-json",
      summary: "全片没有广告内容",
      segments: [],
    }),
    { code: "SHARED_SCHEMA" },
  );
});
