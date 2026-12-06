import { test } from "node:test";
import assert from "node:assert/strict";
import { BilibiliClient } from "../../extension/lib/bilibili.js";
import { DeepSeekClient, SharedClient } from "../../extension/lib/providers.js";
import { context, sharedMatch, v2Bucket, usage, defaults, json, jsonOutput } from "./fixtures.js";

test("Bilibili native-like fetch retains the global receiver", async () => {
  const client = new BilibiliClient(function () {
    assert.equal(this, globalThis, "native fetch rejects a client instance as its receiver");
    return Promise.resolve(json({ ok: true }));
  });
  assert.deepEqual(await client.request("https://api.bilibili.com/x/web-interface/view"), {
    ok: true,
  });
});
test("DeepSeek native-like fetch retains the global receiver", async () => {
  const ctx = await context();
  const client = new DeepSeekClient(function () {
    assert.equal(this, globalThis);
    return Promise.resolve(
      json({
        usage,
        choices: [{ finish_reason: "stop", message: { content: jsonOutput } }],
      }),
    );
  });
  assert.equal((await client.analyze(ctx, defaults.apiKey)).segments.length, 1);
});
test("shared native-like fetch retains the global receiver", async () => {
  const ctx = await context();
  const bucket = await v2Bucket(ctx);
  const client = new SharedClient(
    function () {
      assert.equal(this, globalThis);
      return Promise.resolve(json(bucket));
    },
    async () => true,
  );
  assert.deepEqual(
    await client.lookup(ctx, {
      ...defaults,
      sharedRead: true,
      sharedBaseUrl: "https://cache.example.com",
    }),
    sharedMatch(ctx),
  );
});
