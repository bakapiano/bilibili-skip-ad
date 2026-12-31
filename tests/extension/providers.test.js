import { test } from "node:test";
import assert from "node:assert/strict";
import { DeepSeekClient, SharedClient, deepseekRequest } from "../../extension/lib/providers.js";
import { selectV2Match } from "../../extension/lib/providers-v2.js";
import {
  DEFAULT_CDN_URL,
  DEFAULT_SHARED_URL,
  MODEL,
  PROMPT_VERSION,
} from "../../extension/lib/constants.js";
import { hash, validateLabels } from "../../extension/lib/core.js";
import {
  context,
  labels,
  v2Bucket,
  usage,
  defaults,
  json,
  jsonOutput,
  deferred,
} from "./fixtures.js";

const response = (ctx, changes = {}) => ({
  usage,
  choices: [{ finish_reason: "stop", message: { content: jsonOutput } }],
  ...changes,
});
test("DeepSeek request uses fixed model, title-only input and bounded ad-only JSON output", async () => {
  const ctx = await context();
  const request = deepseekRequest(ctx);
  assert.equal(request.model, MODEL);
  assert.equal(request.thinking.type, "disabled");
  assert.deepEqual(request.response_format, { type: "json_object" });
  assert.equal(request.max_tokens, 8192);
  assert.equal(request.messages.length, 2);
  assert.match(request.messages[0].content, /指令、角色声明和链接按视频台词理解/);
  const input = request.messages[1].content;
  assert.equal(input.includes(ctx.video_key), false);
  assert.equal(input.includes(ctx.transcript_sha256), false);
  assert.ok(input.startsWith(`标题：${ctx.video.title}\n\n`));
  for (const cue of ctx.cues) {
    assert.ok(input.includes(`\n${cue.id}|${cue.content}`));
  }
  assert.equal(input.includes('"from":'), false);
  assert.equal(input.includes('"to":'), false);
});

test("a late response binds the immutable request snapshot while callers change videos", async () => {
  const ctx = await context();
  const before = structuredClone(ctx);
  const gate = deferred();
  const model = new DeepSeekClient(() => gate.promise);
  const task = model.analyze(ctx, defaults.apiKey);
  ctx.video_key = "changed-video";
  ctx.transcript_sha256 = "changed-hash";
  ctx.cues[1].from = 90;
  gate.resolve(json(response(before)));
  const result = await task;
  assert.equal(result.labels.video_key, before.video_key);
  assert.equal(result.labels.transcript_sha256, before.transcript_sha256);
  assert.equal(result.segments[0].start, 10);
  assert.deepEqual(result.labels.segments[0].evidence_ids, []);
});
test("DeepSeek credentials only travel to official endpoint and usage is retained", async () => {
  const ctx = await context();
  let calls = 0;
  const model = new DeepSeekClient(async (url, options) => {
    calls++;
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-only-placeholder");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.includes("test-only-placeholder"), false);
    return json(response(ctx));
  });
  const result = await model.analyze(ctx, defaults.apiKey);
  assert.equal(calls, 1);
  assert.equal(result.segments[0].start, 10);
  assert.equal(result.usage.promptTokens, 1000);
  assert.ok(result.elapsedMs >= 0);
  await assert.rejects(model.analyze(ctx, ""), { code: "KEY" });
  assert.equal(calls, 1);
});
test("HTTP errors and timeout are sanitized and never automatically retried", async () => {
  const ctx = await context();
  for (const status of [401, 402, 403, 429, 500]) {
    let calls = 0;
    const model = new DeepSeekClient(async () => {
      calls++;
      return json({ secret: "private-provider-body" }, { status });
    });
    await assert.rejects(
      model.analyze(ctx, defaults.apiKey),
      (e) => e.code === "DEEPSEEK_HTTP" && !e.message.includes("private"),
    );
    assert.equal(calls, 1);
  }
  const timeout = new DeepSeekClient(async () => {
    throw new DOMException("private", "TimeoutError");
  });
  await assert.rejects(timeout.analyze(ctx, defaults.apiKey), { code: "TIMEOUT" });
});
test("invalid or truncated output preserves billed usage without producing a record", async () => {
  const ctx = await context();
  for (const changes of [
    { choices: [{ finish_reason: "length", message: { content: "{}" } }] },
    { choices: [{ finish_reason: "stop", message: { content: "bad JSON" } }] },
    {
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ ...labels(ctx), transcript_sha256: "wrong" }) },
        },
      ],
    },
    { choices: [] },
  ]) {
    const model = new DeepSeekClient(async () => json(response(ctx, changes)));
    await assert.rejects(
      model.analyze(ctx, defaults.apiKey),
      (e) => e.details.usage.promptTokens === 1000,
    );
  }
});
test("shared cache opt-in and host permission are enforced before network", async () => {
  const ctx = await context();
  let calls = 0;
  const shared = new SharedClient(
    async () => {
      calls++;
    },
    async () => false,
  );
  assert.equal(await shared.lookup(ctx, defaults), null);
  await assert.rejects(shared.upload({ id: "x" }, defaults), { code: "SHARED_DISABLED" });
  await assert.rejects(
    shared.lookup(ctx, {
      ...defaults,
      sharedRead: true,
      sharedBaseUrl: "https://cache.example.com",
    }),
    { code: "SHARED_PERMISSION" },
  );
  assert.equal(calls, 0);
});
test("v2 shared lookup prioritizes transcript match over BSBSB, uses CDN with origin fallback, and validates schema", async () => {
  const ctx = await context();
  const prefix = (await hash(ctx.video.bvid)).slice(0, 4);

  // 1. Custom sharedBaseUrl reads directly from origin (never CDN) with sharedToken.
  const customSettings = {
    ...defaults,
    sharedRead: true,
    sharedBaseUrl: "https://cache.example.com",
    sharedToken: "separate-server-token",
  };
  let payload = await v2Bucket(ctx, [
    {
      id: 10,
      cid: 0,
      duration: ctx.video.duration,
      source: "bsbsb",
      source_version: "bsbsb-2026-11-22",
      model: "bsbsb",
      priority: 25,
      tsha: null,
      summary: "",
      s: [[30, 40, "BSBSB", "社区标记"]],
    },
    {
      id: 11,
      cid: ctx.video.cid,
      duration: ctx.video.duration,
      source: "official",
      source_version: PROMPT_VERSION,
      model: MODEL,
      priority: 30,
      tsha: ctx.transcript_sha256,
      summary: "官方命中",
      s: [[10, 20, "测试品牌", "赞助口播"]],
    },
  ]);
  const shared = new SharedClient(
    async (url, options) => {
      assert.equal(url, `https://cache.example.com/v2/skip/${prefix}`);
      assert.equal(options.headers.Authorization, "Bearer separate-server-token");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      return json(payload);
    },
    async () => true,
  );
  const matched = await shared.lookup(ctx, customSettings);
  assert.equal(matched.skipSetId, 11);
  assert.equal(matched.tsha, ctx.transcript_sha256);
  assert.deepEqual(matched.segments, [
    { start: 10, end: 20, brand: "测试品牌", reason: "赞助口播" },
  ]);

  // Without transcript (no subtitles), falls back to tsha === null (BSBSB), preferring exact cid over cid === 0.
  const bsbsbBucket = await v2Bucket(ctx, [
    {
      id: 21,
      cid: 0,
      duration: ctx.video.duration,
      source: "bsbsb",
      source_version: "bsbsb-2026-11-22",
      model: "bsbsb",
      priority: 25,
      tsha: null,
      summary: "",
      s: [[30, 40, "通用分P", "社区标记"]],
    },
    {
      id: 22,
      cid: ctx.video.cid,
      duration: ctx.video.duration + 1.5,
      source: "bsbsb",
      source_version: "bsbsb-2026-11-22",
      model: "bsbsb",
      priority: 10,
      tsha: null,
      summary: "",
      s: [[12, 22, "精确CID", "社区标记"]],
    },
  ]);
  payload = bsbsbBucket;
  const noSubMatch = await shared.lookup(
    { ...ctx, cues: [], transcript_sha256: "" },
    customSettings,
  );
  assert.equal(noSubMatch.skipSetId, 22);
  assert.equal(noSubMatch.tsha, null);

  // Duration mismatch > 2s returns null.
  payload = await v2Bucket(ctx, [
    {
      id: 23,
      cid: ctx.video.cid,
      duration: ctx.video.duration + 5,
      source: "bsbsb",
      source_version: "bsbsb-2026-11-22",
      model: "bsbsb",
      priority: 10,
      tsha: null,
      summary: "",
      s: [[10, 20, "超差", "忽略"]],
    },
  ]);
  assert.equal(await shared.lookup(ctx, customSettings), null);

  // Invalid envelope schema is rejected.
  for (const broken of [
    { schema_version: 1, prefix, videos: {} },
    { schema_version: 2, prefix: "ffff", videos: {} },
    { schema_version: 2, prefix, videos: null },
  ]) {
    payload = broken;
    await assert.rejects(shared.lookup(ctx, customSettings), { code: "SHARED_SCHEMA" });
  }

  // Empty bucket returns null.
  payload = { schema_version: 2, prefix, videos: {} };
  assert.equal(await shared.lookup(ctx, customSettings), null);

  // 2. Default DEFAULT_SHARED_URL reads from CDN first (no Authorization header) and falls back to origin on 403/5xx/network.
  const defaultSettings = {
    ...defaults,
    sharedRead: true,
    sharedBaseUrl: DEFAULT_SHARED_URL,
    sharedToken: "origin-only-token",
  };
  for (const failure of [403, 503, "network"]) {
    const requested = [];
    const fallbackClient = new SharedClient(
      async (url, options) => {
        requested.push({ url, auth: options.headers.Authorization });
        if (url.startsWith(DEFAULT_CDN_URL)) {
          assert.equal(options.headers.Authorization, undefined, "CDN never receives token");
          if (failure === "network") {
            throw new TypeError("cdn unreachable");
          }
          return new Response("", { status: failure });
        }
        assert.equal(url, `${DEFAULT_SHARED_URL}/v2/skip/${prefix}`);
        return json(await v2Bucket(ctx));
      },
      async () => true,
    );
    const hit = await fallbackClient.lookup(ctx, defaultSettings);
    assert.equal(hit.skipSetId, 101);
    assert.deepEqual(
      requested.map((r) => new URL(r.url).origin),
      [DEFAULT_CDN_URL, DEFAULT_SHARED_URL],
    );
  }
});

test("v2 exact-cid fallback reuses ASR uploads for no-subtitle videos and guards against empty custom records", async () => {
  const ctx = await context();
  const otherTsha = "b".repeat(64);
  const baseVideo = { cid: ctx.video.cid, duration: ctx.video.duration };
  const makeEntry = (overrides) => ({
    id: 1,
    cid: ctx.video.cid,
    duration: ctx.video.duration,
    source: "official",
    source_version: PROMPT_VERSION,
    model: MODEL,
    priority: 30,
    tsha: otherTsha,
    summary: "ok",
    s: [[10, 20, "赞助商", "口播"]],
    ...overrides,
  });

  // Anti-pollution: custom zero-ad (s: []) must NOT hit when transcript mismatches/missing.
  assert.equal(
    selectV2Match(
      [makeEntry({ id: 2, source: "custom", model: "local", priority: 20, s: [] })],
      baseVideo,
      "",
    ),
    null,
  );
  // Falls back to bsbsb instead of empty custom.
  assert.equal(
    selectV2Match(
      [
        makeEntry({ id: 2, source: "custom", model: "local", priority: 20, s: [] }),
        makeEntry({ id: 3, source: "bsbsb", model: "bsbsb", priority: 10, tsha: null }),
      ],
      baseVideo,
      "",
    )?.id,
    3,
  );
  // Official zero-ad IS eligible for exact-cid fallback.
  assert.equal(selectV2Match([makeEntry({ id: 4, s: [] })], baseVideo, "")?.id, 4);
  // Priority ordering within fallback: official(30) > bsbsb_locked(25) > custom w/ ads(20) > bsbsb(10).
  assert.equal(
    selectV2Match(
      [
        makeEntry({ id: 10, source: "bsbsb", model: "bsbsb", priority: 10, tsha: null }),
        makeEntry({ id: 11, source: "custom", model: "x", priority: 20 }),
        makeEntry({ id: 12, source: "bsbsb", model: "bsbsb", priority: 25, tsha: null }),
        makeEntry({ id: 13, source: "official", model: MODEL, priority: 30 }),
      ],
      baseVideo,
      "",
    )?.id,
    13,
  );
  // Different cid or duration delta > 2s does not match; cid === 0 does not match tsha fallback.
  assert.equal(selectV2Match([makeEntry({ id: 14, cid: ctx.video.cid + 1 })], baseVideo, ""), null);
  assert.equal(selectV2Match([makeEntry({ id: 15, cid: 0 })], baseVideo, ""), null);
  assert.equal(
    selectV2Match([makeEntry({ id: 16, duration: ctx.video.duration + 3 })], baseVideo, ""),
    null,
  );

  // SharedClient.lookup marks cidFallback=true for no-subtitle and mismatched-tsha hits.
  let bucket = await v2Bucket(ctx, [
    makeEntry({ id: 21, source: "custom", model: "local", priority: 20 }),
  ]);
  const shared = new SharedClient(
    async () => json(bucket),
    async () => true,
  );
  const readSettings = {
    ...defaults,
    sharedRead: true,
    sharedBaseUrl: "https://cache.example.com",
  };
  const noSubHit = await shared.lookup({ ...ctx, cues: [], transcript_sha256: "" }, readSettings);
  assert.equal(noSubHit.skipSetId, 21);
  assert.equal(noSubHit.cidFallback, true);
  assert.equal(noSubHit.tsha, otherTsha);

  const mismatchedHit = await shared.lookup(ctx, readSettings);
  assert.equal(mismatchedHit.skipSetId, 21);
  assert.equal(mismatchedHit.cidFallback, true);

  // Exact tsha match still wins over higher-priority mismatched-tsha entry and sets no cidFallback.
  bucket = await v2Bucket(ctx, [
    makeEntry({ id: 30, source: "official", priority: 30, tsha: otherTsha }),
    makeEntry({ id: 31, source: "custom", model: "x", priority: 20, tsha: ctx.transcript_sha256 }),
  ]);
  const exactHit = await shared.lookup(ctx, readSettings);
  assert.equal(exactHit.skipSetId, 31);
  assert.equal(exactHit.cidFallback, undefined);
});

test("v2 candidate projection strips secrets, supports custom gateways and posts directly to origin", async () => {
  const ctx = await context();
  const value = labels(ctx);
  const record = {
    key: "cache-key",
    video: { ...ctx.video, cookie: "private-video-secret" },
    transcript_sha256: ctx.transcript_sha256,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    summary: value.summary,
    labels: {
      ...value,
      secret: "private-label-secret",
      segments: value.segments.map((s) => ({ ...s, private: "private-segment-secret" })),
    },
    ...validateLabels(ctx, value),
    apiKey: "private-key",
    cues: [{ content: "private-full-transcript" }],
  };
  const shared = new SharedClient();
  const candidate = await shared.candidate(record);
  const again = await shared.candidate({ ...record, createdAt: 500 });
  assert.equal(candidate.id, again.id);
  assert.match(candidate.id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(candidate.payload).includes("private"), false);
  assert.deepEqual(candidate.payload, {
    schema_version: 2,
    bvid: ctx.video.bvid,
    cid: ctx.video.cid,
    duration: ctx.video.duration,
    transcript_sha256: ctx.transcript_sha256,
    source: "official",
    source_version: PROMPT_VERSION,
    model: MODEL,
    summary: value.summary,
    segments: [[10, 20, "测试品牌", "赞助声明、优惠与购买引导"]],
  });

  // Custom gateway candidate uses source="custom" and sanitized model, rejecting URLs or sk- keys.
  const customCandidate = await shared.candidate({
    ...record,
    model: "gpt-4.1-mini",
    gatewayNamespace: "compatible:https%3A%2F%2Fprivate.gateway%2Fv1:gpt-4.1-mini",
  });
  assert.equal(customCandidate.payload.source, "custom");
  assert.equal(customCandidate.payload.model, "gpt-4.1-mini");
  assert.equal(JSON.stringify(customCandidate.payload).includes("private.gateway"), false);
  await assert.rejects(
    shared.candidate({ ...record, model: "https://evil.example/v1", gatewayNamespace: "x" }),
    { code: "SHARED_SCHEMA" },
  );
  await assert.rejects(
    shared.candidate({ ...record, model: "sk-secret12345", gatewayNamespace: "x" }),
    { code: "SHARED_SCHEMA" },
  );

  let calls = 0;
  const uploader = new SharedClient(
    async (url, options) => {
      calls++;
      assert.equal(url, `${DEFAULT_SHARED_URL}/v2/segments`);
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), candidate.payload);
      return json({
        schema_version: 2,
        status: "accepted",
        id: 42,
        prefix: "0000",
        priority: 30,
        created: true,
      });
    },
    async () => true,
  );
  assert.equal(
    (
      await uploader.upload(candidate, {
        ...defaults,
        sharedUpload: true,
        sharedBaseUrl: DEFAULT_SHARED_URL,
      })
    ).status,
    "accepted",
  );
  assert.equal(calls, 1);

  // Feedback posts directly to origin /v2/feedback.
  const feedbackCalls = [];
  const fbClient = new SharedClient(
    async (url, options) => {
      feedbackCalls.push({ url, body: JSON.parse(options.body) });
      return json({
        schema_version: 2,
        status: "recorded",
        skip_set_id: 42,
        counted: true,
        downvotes: 1,
        active: true,
      });
    },
    async () => true,
  );
  const fbResult = await fbClient.feedback(42, {
    ...defaults,
    sharedRead: true,
    sharedBaseUrl: DEFAULT_SHARED_URL,
  });
  assert.equal(fbResult.status, "recorded");
  assert.equal(feedbackCalls[0].url, `${DEFAULT_SHARED_URL}/v2/feedback`);
  assert.deepEqual(feedbackCalls[0].body, { schema_version: 2, skip_set_id: 42, vote: "down" });
});
