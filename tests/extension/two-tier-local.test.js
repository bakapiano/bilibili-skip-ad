import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { TwoTierClient } from "../../extension/lib/two-tier-client.js";
import { parseCompletionStream } from "../../extension/lib/model-stream.js";
import { TWO_TIER_PROMPT_VERSION, validateConfirmedLabels } from "../../extension/lib/two-tier.js";
import {
  TOPIC_AND_QUOTATION_PROMPT,
  TWO_TIER_SECOND_PROMPT,
} from "../../extension/lib/two-tier-prompts.js";
import { AnalysisService } from "../../extension/lib/service.js";
import { SharedClient } from "../../extension/lib/providers.js";
import { cacheKey, publicRecord } from "../../extension/lib/core.js";
import { publicSettings } from "../../extension/lib/messaging.js";
import {
  context,
  defaults,
  usage,
  json,
  database,
  ref,
  labels,
  v2Bucket,
  deferred,
} from "./fixtures.js";
import "../../extension/player-core.js";

// All model and HTTP responses in this file are synthetic; no credentials or real requests.
const block = (start, type = "ad", end = start) => ({
  start,
  end,
  type,
  subject: "合成品牌",
  reason: "合成判断依据",
});
const first = (blocks) => JSON.stringify({ topic: "合成主题", blocks });
const review = (isAd = true) => JSON.stringify({ decisions: [{ candidate_id: 1, is_ad: isAd }] });
function reply(content, patch = {}) {
  return json({
    usage,
    choices: [{ finish_reason: "stop", message: { content, reasoning_content: "合成推理" } }],
    ...patch,
  });
}
function clientWith(outputs) {
  const calls = [];
  const model = new TwoTierClient(function (url, init) {
    assert.equal(this, globalThis, "native fetch receiver is preserved");
    calls.push({ url, ...init, request: JSON.parse(init.body) });
    const output = outputs[calls.length - 1];
    assert.ok(output, "unexpected extra model request");
    return typeof output === "function" ? output() : reply(output);
  });
  return { model, calls };
}

test("shipped prompts match the exact evaluated fingerprints", () => {
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  assert.equal(
    digest(TOPIC_AND_QUOTATION_PROMPT),
    "ac901c2fc02127a262060d8a08d5208b92f697e0e95b97b1fd9d41f29abef4bd",
  );
  assert.equal(
    digest(TWO_TIER_SECOND_PROMPT),
    "a511507316663435a5a3977661437214c8182cf685bc4f4ce359bc4fc4bed12f",
  );
});

test("two-tier transport repairs only failed stages, counts every call and preserves binary bounds", async () => {
  const ctx = await context();
  const { model, calls } = clientWith([
    first([block(1, "body")]),
    first([block(2), block(3, "review")]),
    review("yes"),
    review(true),
  ]);
  const requests = [];
  const result = await model.analyze(ctx, defaults.apiKey, {
    onRequest: async (stage) => requests.push(stage),
  });
  assert.deepEqual(
    requests.map((s) => [s.name, s.repair]),
    [
      ["first", false],
      ["first", true],
      ["review", false],
      ["review", true],
    ],
  );
  assert.equal(result.usage.apiCalls, 4);
  assert.equal(result.usage.promptTokens, 4000);
  assert.equal(result.usage.outputTokens, 400);
  assert.equal(result.usage.unknownUsageCalls, 0);
  assert.deepEqual(
    result.segments.map((s) => [s.start, s.end, s.decisionSource]),
    [
      [10, 15, "first-pass"],
      [15, 20, "thinking-review"],
    ],
  );
  assert.ok(result.segments.every((s) => !Object.hasOwn(s, "confidence")));
  assert.equal(result.analysis.formatRetries.length, 2);
  assert.equal(result.analysis.stages[0].rawOutput, first([block(1, "body")]));
  for (const [i, call] of calls.entries()) {
    assert.equal(call.url, "https://api.deepseek.com/chat/completions");
    assert.equal(call.headers.Authorization, `Bearer ${defaults.apiKey}`);
    assert.equal(call.credentials, "omit");
    assert.equal(call.redirect, "error");
    assert.equal(call.request.stream, true);
    assert.deepEqual(call.request.stream_options, { include_usage: true });
    assert.equal(call.request.max_tokens, 8192);
    assert.equal(call.request.thinking.type, i < 2 ? "disabled" : "enabled");
    assert.equal(call.request.temperature, i < 2 ? 0 : undefined);
    assert.match(call.request.messages[1].content, /合成测试视频/);
    assert.equal(call.body.includes(defaults.apiKey), false);
  }
  assert.equal(
    calls[2].body.includes("合成判断依据"),
    false,
    "review excludes first-stage reasons",
  );
  assert.deepEqual(
    JSON.parse(calls[2].request.messages[1].content.split("待复核区间：\n")[1]),
    [{ candidate_id: 1, start_id: 3, end_id: 3 }],
    "direct ad is never reviewed",
  );
});

test("clear and empty results stay one call, review rejection removes only uncertain segments", async () => {
  const ctx = await context();
  for (const blocks of [[], [block(2)]]) {
    const f = clientWith([first(blocks)]);
    assert.equal((await f.model.analyze(ctx, defaults.apiKey)).segments.length, blocks.length);
    assert.equal(f.calls.length, 1);
  }
  const f = clientWith([first([block(2), block(3, "review")]), review(false)]);
  const result = await f.model.analyze(ctx, defaults.apiKey);
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].decisionSource, "first-pass");
});

test("failed correction and truncated review retain measured usage without partial results", async () => {
  const ctx = await context();
  const invalid = clientWith([first([block(99)]), first([block(99)])]);
  await assert.rejects(invalid.model.analyze(ctx, defaults.apiKey), (error) => {
    assert.equal(error.code, "OUTPUT");
    assert.equal(error.details.stages.length, 2);
    assert.equal(error.details.usage.promptTokens, 2000);
    return true;
  });
  const truncated = clientWith([
    first([block(2), block(3, "review")]),
    () => reply("", { choices: [{ finish_reason: "length", message: {} }] }),
  ]);
  await assert.rejects(truncated.model.analyze(ctx, defaults.apiKey), (error) => {
    assert.equal(error.code, "DEEPSEEK_RESPONSE");
    assert.equal(error.details.usage.promptTokens, 2000);
    assert.equal(error.details.stages.length, 2);
    return true;
  });
});

test("HTTP and network failures do not retry or expose provider content", async () => {
  for (const status of [401, 402, 403, 429, 500]) {
    const f = clientWith([() => json({ secret: "private-provider-data" }, { status })]);
    await assert.rejects(
      f.model.analyze(await context(), defaults.apiKey),
      (error) => error.code === "DEEPSEEK_HTTP" && !error.message.includes("private"),
    );
    assert.equal(f.calls.length, 1);
  }
  const f = clientWith([
    () => {
      throw new DOMException("private-network-data", "TimeoutError");
    },
  ]);
  await assert.rejects(f.model.analyze(await context(), defaults.apiKey), { code: "TIMEOUT" });
  assert.equal(f.calls.length, 1);
});

test("late two-tier responses bind the immutable original video and reject forged labels", async () => {
  const ctx = await context();
  const saved = structuredClone(ctx);
  const gate = deferred();
  const model = new TwoTierClient(() => gate.promise);
  const pending = model.analyze(ctx, defaults.apiKey);
  ctx.video_key = "other";
  ctx.cues[1].from = 90;
  gate.resolve(reply(first([block(2)])));
  const result = await pending;
  assert.equal(result.labels.video_key, saved.video_key);
  assert.equal(result.segments[0].start, 10);
  assert.throws(
    () => validateConfirmedLabels(saved, { ...result.labels, transcript_sha256: "bad" }),
    { code: "BINDING" },
  );
  const scored = structuredClone(result.labels);
  scored.segments[0].confidence = 1;
  assert.throws(() => validateConfirmedLabels(saved, scored), { code: "OUTPUT" });
});

function streamText(content, { finish = "stop", done = true, reasoning = "" } = {}) {
  const frames = [
    {
      choices: [
        {
          index: 0,
          delta: { reasoning_content: reasoning, content: content.slice(0, 9) },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: { content: content.slice(9) }, finish_reason: finish }], usage },
  ];
  return (
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
    (done ? "data: [DONE]\n\n" : "")
  );
}
test("bounded streaming reconstructs JSON and reasoning, requires DONE and retains final usage", async () => {
  const output = first([block(2)]);
  const body = streamText(output);
  const model = new TwoTierClient(
    async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
  );
  assert.equal((await model.analyze(await context(), defaults.apiKey)).segments.length, 1);
  assert.equal(parseCompletionStream(body).usage.prompt_tokens, 1000);
  assert.equal(
    parseCompletionStream(streamText(review(), { reasoning: "合成思考" })).choices[0].message
      .reasoning_content,
    "合成思考",
  );
  const broken = new TwoTierClient(
    async () =>
      new Response(streamText(output, { done: false }), {
        headers: { "Content-Type": "text/event-stream" },
      }),
  );
  await assert.rejects(
    broken.analyze(await context(), defaults.apiKey),
    (error) => error.code === "DEEPSEEK_RESPONSE" && error.details.usage.promptTokens === 1000,
  );
  assert.throws(() => parseCompletionStream(body + "data: {}\n\n"), { code: "DEEPSEEK_RESPONSE" });
});

test("two-tier client isolates old v1 caches, counts stage calls and shares via v2 without faking confidence", async (t) => {
  const ctx = await context();
  const db = database();
  t.after(async () => (await db.open()).close());
  const f = clientWith([first([block(2), block(3, "review")]), review(true)]);
  const settings = {
    ...defaults,
    sharedRead: true,
    sharedUpload: true,
    autoUpload: true,
    asrUpload: true,
  };
  const sharedCalls = [];
  const shared = new SharedClient(
    async (url, init) => {
      sharedCalls.push({ url, init });
      const pathname = new URL(url).pathname;
      if (pathname.startsWith("/v2/skip/")) {
        return json(await v2Bucket(ctx, []));
      }
      assert.equal(pathname, "/v2/segments");
      const body = JSON.parse(init.body);
      assert.equal(body.schema_version, 2);
      assert.equal(body.source, "official");
      assert.equal(body.source_version, TWO_TIER_PROMPT_VERSION);
      assert.deepEqual(body.segments, [
        [10, 15, "合成品牌", "合成判断依据"],
        [15, 20, "合成品牌", "合成判断依据"],
      ]);
      assert.equal(init.body.includes("confidence"), false);
      return json({
        schema_version: 2,
        status: "accepted",
        id: 77,
        prefix: "0000",
        priority: 30,
        created: true,
      });
    },
    async () => true,
  );
  const service = new AnalysisService({
    db,
    bili: { load: async () => ctx },
    model: f.model,
    shared,
    settings: async () => settings,
  });
  const old = {
    key: cacheKey(ctx),
    model: "deepseek-flash",
    promptVersion: "ad-cues-v6-json",
    labels: labels(ctx),
  };
  await db.put("records", old);
  assert.equal((await service.prepare(ref)).record, null);
  const result = await service.analyze(ref);
  assert.equal(result.record.key, cacheKey(ctx, TWO_TIER_PROMPT_VERSION));
  assert.equal(result.record.decisionMode, "two-tier");
  assert.equal(result.record.localOnly, undefined);
  assert.equal(result.metrics.apiCalls, 2);
  assert.equal((await db.all("outbox")).length, 1);
  assert.equal((await db.all("outbox"))[0].status, "sent");
  assert.deepEqual(await db.get("records", old.key), old);
  assert.equal((await service.prepare(ref, { preferShared: true })).record.source, "local-cache");
  await service.analyze(ref);
  assert.equal(f.calls.length, 2);
  assert.equal(sharedCalls.filter((row) => new URL(row.url).pathname === "/v2/segments").length, 1);
  const saved = await db.get("records", result.record.key);
  assert.equal(saved.analysis.stages.length, 2);
  assert.equal(publicRecord(saved).localOnly, undefined);
  const exposed = publicSettings({ ...settings, localOnly: true });
  for (const flag of ["sharedRead", "sharedUpload", "autoUpload", "asrUpload"]) {
    assert.equal(settings[flag], true, "stored preferences survive explicit localOnly");
    assert.equal(exposed[flag], false);
  }
  f.model.fetcher = async () => reply(first([block(99)]));
  await assert.rejects(service.analyze(ref, { force: true }), { code: "OUTPUT" });
  assert.deepEqual(
    await db.get("records", saved.key),
    saved,
    "failed rerun does not replace good local data",
  );
  assert.equal((await db.get("jobs", service.route(ref))).analysisStages.length, 2);
});

test("confirmed playback ignores legacy thresholds but retains the 50 percent guard", () => {
  const P = globalThis.BiliSkipPlayer;
  const segment = { start: 10, end: 20, decisionSource: "thinking-review" };
  const record = { decisionMode: "two-tier", video: { duration: 100 }, segments: [segment] };
  assert.equal(P.automatic(record, segment, 1), true);
  assert.equal(P.decisionLabel(segment), "已复核");
  assert.equal(P.decisionLabel({ decisionSource: "first-pass" }), "");
  assert.equal(P.automatic({ ...record, video: { duration: 20 } }, segment, 1), false);
  assert.equal(P.automatic({ ...record, decisionMode: undefined }, segment, 0.9), false);
  assert.equal(P.automatic(record, { ...segment, decisionSource: "review" }, 0.9), false);
  const confirmedSeg = { start: 10, end: 20, brand: "测试品牌", reason: "BSBSB" };
  const confirmedRec = {
    decisionMode: "confirmed",
    video: { duration: 100 },
    segments: [confirmedSeg],
  };
  assert.equal(P.automatic(confirmedRec, confirmedSeg, 1), true);
  assert.equal(P.automatic({ ...confirmedRec, video: { duration: 20 } }, confirmedSeg, 1), false);
  assert.equal(P.automatic(confirmedRec, { ...confirmedSeg, dismissed: true }, 1), false);
});

test("worker heartbeat exists only during a bounded foreground request and always clears", async (t) => {
  let pulse;
  let clears = 0;
  let reads = 0;
  t.mock.method(globalThis, "setInterval", (callback, delay) => {
    assert.equal(delay, 20000);
    pulse = callback;
    return 17;
  });
  t.mock.method(globalThis, "clearInterval", (id) => {
    assert.equal(id, 17);
    clears++;
  });
  for (const fail of [false, true]) {
    const model = new TwoTierClient(
      async () => {
        pulse();
        await Promise.resolve();
        if (fail) {
          throw new DOMException("synthetic abort", "AbortError");
        }
        return reply(first([]));
      },
      {
        keepAlive: async () => {
          reads++;
        },
      },
    );
    if (fail) {
      await assert.rejects(model.analyze(await context(), defaults.apiKey), { code: "TIMEOUT" });
    } else {
      await model.analyze(await context(), defaults.apiKey);
    }
  }
  assert.equal(reads, 2);
  assert.equal(clears, 2);
});

test("revoking consent between stages prevents another request and preserves first-call usage", async (t) => {
  const ctx = await context();
  const db = database();
  t.after(async () => (await db.open()).close());
  const settings = { ...defaults };
  let calls = 0;
  const model = new TwoTierClient(async () => {
    calls++;
    settings.consent = false;
    return reply(first([block(2, "review")]));
  });
  const service = new AnalysisService({
    db,
    bili: { load: async () => ctx },
    model,
    shared: {},
    settings: async () => settings,
  });
  await assert.rejects(service.analyze(ref), (error) => {
    assert.equal(error.code, "CONSENT");
    assert.equal(error.details.usage.apiCalls, 1);
    assert.equal(error.details.usage.promptTokens, 1000);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal((await db.all("events")).filter((event) => event.type === "api-call").length, 1);
  assert.equal((await db.all("records")).length, 0);
});
