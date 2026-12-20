import assert from "node:assert/strict";
import { test } from "node:test";
import { UserscriptRuntime, SETTINGS_KEY } from "./src-modules.js";
import { GMStore } from "./src-modules.js";
import { normalize, hash } from "../../extension/lib/core.js";
import { AsrResourceGate, loadAsrResources } from "./src-modules.js";
import { ASR_VERSION } from "../../extension/lib/asr-config.js";
import {
  DEFAULT_CDN_URL,
  DEFAULT_SHARED_URL,
  MODEL,
  PROMPT_VERSION,
} from "../../extension/lib/constants.js";
import { TWO_TIER_PROMPT_VERSION } from "../../extension/lib/two-tier.js";
import { gmFixture, lockFixture, twoTierOutput } from "./fixtures.js";
import { ref, body, video, deferred, flush, usage } from "../extension/fixtures.js";

function setup(options = {}) {
  const f = gmFixture(options);
  const locks = options.locks || lockFixture();
  const runtime = new UserscriptRuntime({
    gm: f.gm,
    locks,
    location: { href: `https://www.bilibili.com/video/${(options.ref || ref).bvid}/` },
    openOptions() {},
    asr: options.asr,
  });
  runtime.service.bili.pause = async () => {};
  return { ...f, runtime, locks };
}
const calls = (f, path) =>
  f.requests.filter(({ details }) => new URL(details.url).pathname === path);
const analyze = (runtime, force = false) =>
  runtime.handle({ type: "ANALYZE", video: ref, force, automatic: false });
async function authorize(f) {
  await f.runtime.saveKey("test-only-placeholder");
  await f.runtime.saveSettings({ consent: true });
}

test("real clients through GM: English subtitles -> model -> local cache -> automatic shared upload", async () => {
  const f = setup({ language: "en" });
  await authorize(f);
  const result = await analyze(f.runtime);
  assert.equal(result.subtitleSource, "bilibili:en");
  assert.equal(result.record.segments[0].start, 10);
  assert.equal(result.record.segments[0].end, 20);
  assert.equal(result.settings.hasKey, true);
  assert.equal(result.settings.apiKey, undefined);
  assert.equal(result.job.status, "done");
  assert.equal(calls(f, "/chat/completions").length, 1);
  const request = calls(f, "/chat/completions")[0].details;
  assert.equal(request.anonymous, true);
  assert.equal(request.headers.authorization, "Bearer test-only-placeholder");
  assert.equal(JSON.parse(request.data).model, "deepseek-flash");
  const upload = calls(f, "/v2/segments")[0].details;
  assert.equal(new URL(upload.url).origin, DEFAULT_SHARED_URL);
  assert.equal(upload.anonymous, true);
  assert.equal(upload.headers.authorization, undefined);
  assert.doesNotMatch(upload.data, /test-only-placeholder/);
  assert.equal(JSON.parse(upload.data).source, "official");
  assert.equal((await f.runtime.db.all("outbox"))[0].status, "sent");
  assert.equal(
    [...f.values.keys()].some((key) => key.includes(":contexts:")),
    false,
  );
  const second = setup({ values: f.values });
  const cached = await analyze(second.runtime);
  assert.equal(cached.record.source, "local-cache");
  assert.equal(calls(second, "/chat/completions").length, 0);
  assert.equal(calls(second, "/v2/segments").length, 0);
  await second.runtime.handle({ type: "UPLOAD", video: ref, key: result.record.key });
  assert.equal(calls(second, "/v2/segments").length, 0);
});

test("zero-ad results are uploaded and both upload switches are honored", async () => {
  const f = setup({ zeroAds: true });
  await authorize(f);
  const result = await analyze(f.runtime);
  assert.deepEqual(result.record.segments, []);
  assert.deepEqual(JSON.parse(calls(f, "/v2/segments")[0].details.data).segments, []);
  const off = setup();
  await authorize(off);
  await off.runtime.saveSettings({ autoUpload: false });
  const local = await analyze(off.runtime);
  assert.equal(calls(off, "/v2/segments").length, 0);
  await off.runtime.handle({ type: "UPLOAD", video: ref, key: local.record.key });
  assert.equal(calls(off, "/v2/segments").length, 1);
  await off.runtime.saveSettings({ sharedUpload: false });
  await assert.rejects(off.runtime.handle({ type: "UPLOAD", video: ref, key: local.record.key }), {
    code: "SHARED_DISABLED",
  });
});

test("shared cache works with a fresh GM store, CDN fallback and no configured key", async () => {
  const first = setup();
  await authorize(first);
  const resultKey = (await analyze(first.runtime)).record.key;
  const record = await first.runtime.db.get("records", resultKey);
  const prefix = (await hash(ref.bvid)).slice(0, 4);
  const origins = [];
  const f = setup({
    handler: async (details) => {
      const url = new URL(details.url);
      if (url.pathname === `/v2/skip/${prefix}`) {
        origins.push(url.origin);
        if (url.origin === DEFAULT_CDN_URL) {
          return { status: 403, response: new ArrayBuffer(0) };
        }
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              schema_version: 2,
              prefix,
              videos: {
                [ref.bvid]: [
                  {
                    id: 333,
                    cid: record.video.cid,
                    duration: record.video.duration,
                    source: "official",
                    source_version: record.promptVersion,
                    model: record.model,
                    priority: 30,
                    tsha: record.transcript_sha256,
                    summary: record.summary,
                    s: record.segments.map((s) => [s.start, s.end, s.brand, s.reason]),
                  },
                ],
              },
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const result = await f.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(result.record.source, "shared");
  assert.equal(result.record.decisionMode, "confirmed");
  assert.equal(result.record.skipSetId, 333);
  assert.equal(result.settings.hasKey, false);
  assert.deepEqual(origins, [DEFAULT_CDN_URL, DEFAULT_SHARED_URL]);
  assert.equal(calls(f, "/chat/completions").length, 0);
});

test("BSBSB historical record hits in userscript with no subtitles and no API key", async () => {
  const prefix = (await hash(ref.bvid)).slice(0, 4);
  const f = setup({
    handler: (details) => {
      const url = new URL(details.url);
      if (url.pathname === "/x/player/wbi/v2") {
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }),
          ).buffer,
        };
      }
      if (url.pathname === `/v2/skip/${prefix}`) {
        assert.equal(url.origin, DEFAULT_CDN_URL);
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              schema_version: 2,
              prefix,
              videos: {
                [ref.bvid]: [
                  {
                    id: 444,
                    cid: video.cid,
                    duration: video.duration,
                    source: "bsbsb",
                    source_version: "bsbsb-2026-11-22",
                    model: "bsbsb",
                    priority: 25,
                    tsha: null,
                    summary: "",
                    s: [[10, 20, "赞助广告", "BSBSB 历史标记"]],
                  },
                ],
              },
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const result = await f.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(result.record.source, "shared");
  assert.equal(result.record.decisionMode, "confirmed");
  assert.equal(result.record.sharedSource, "bsbsb");
  assert.equal(result.record.segments.length, 1);
  assert.equal(calls(f, "/chat/completions").length, 0);
});

test("keyless userscript explicitly transcribes for shared cache with DeepSeek consent disabled", async () => {
  const ctx = await normalize(video, body, `local-asr:${ASR_VERSION}`);
  const prefix = (await hash(ref.bvid)).slice(0, 4);
  let asrCalls = 0;
  const f = setup({
    asr: {
      transcribe: async () => {
        asrCalls++;
        return { cues: body };
      },
    },
    handler: (details) => {
      const url = new URL(details.url);
      let payload;
      if (url.pathname === "/x/player/wbi/v2") {
        payload = { code: 0, data: { subtitle: { subtitles: [] } } };
      } else if (url.pathname === "/x/player/playurl") {
        payload = {
          code: 0,
          data: {
            dash: {
              audio: [
                {
                  codecs: "mp4a.40.2",
                  bandwidth: 64000,
                  baseUrl: "https://cn-test.bilivideo.com/audio.m4a",
                },
              ],
            },
          },
        };
      } else if (url.pathname === `/v2/skip/${prefix}`) {
        assert.equal(details.headers.authorization, undefined);
        payload = {
          schema_version: 2,
          prefix,
          videos: {
            [ref.bvid]: [
              {
                id: 505,
                cid: ctx.video.cid,
                duration: ctx.video.duration,
                source: "official",
                source_version: PROMPT_VERSION,
                model: MODEL,
                priority: 30,
                tsha: ctx.transcript_sha256,
                summary: "ASR共享命中",
                s: [[10, 20, "测试品牌", "赞助口播"]],
              },
            ],
          },
        };
      }
      return payload
        ? { status: 200, response: new TextEncoder().encode(JSON.stringify(payload)).buffer }
        : undefined;
    },
  });
  await f.runtime.saveSettings({ asrEnabled: true, asrUpload: false });
  const before = await f.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(before.asrRequired, true);
  assert.equal(asrCalls, 0);
  const result = await f.runtime.handle({
    type: "GET_PAGE_STATE",
    video: ref,
    transcribeForCache: true,
    preferShared: true,
  });
  assert.equal(result.settings.hasKey, false);
  assert.equal(result.settings.consent, false);
  assert.equal(result.record.source, "shared");
  assert.equal(asrCalls, 1);
  assert.equal(calls(f, "/chat/completions").length, 0);
  assert.equal(calls(f, "/v2/segments").length, 0);
  assert.equal(f.locks.held.size, 0);
  await assert.rejects(
    f.runtime.handle({ type: "GET_PAGE_STATE", video: ref, transcribeForCache: "true" }),
    { code: "MESSAGE" },
  );
});

test("failed auto upload preserves validated records and an explicit retry sends once", async () => {
  let rejectUpload = true;
  const f = setup({
    handler: async (details) => {
      if (new URL(details.url).pathname === "/v2/segments" && rejectUpload) {
        return { status: 429, response: new ArrayBuffer(0) };
      }
    },
  });
  await authorize(f);
  const result = await analyze(f.runtime);
  assert.match(result.warning, /429/);
  assert.ok(await f.runtime.db.get("records", result.record.key));
  assert.equal((await f.runtime.db.all("outbox"))[0].status, "error");
  rejectUpload = false;
  await f.runtime.handle({ type: "UPLOAD", video: ref, key: result.record.key });
  assert.equal((await f.runtime.db.all("outbox"))[0].status, "sent");
  assert.equal(calls(f, "/chat/completions").length, 1);
});

test("cross-tab lock queues same-video tabs in FIFO order and second tab reuses saved results", async () => {
  const gate = deferred();
  const f = setup({
    handler: (details) =>
      new URL(details.url).pathname === "/chat/completions" ? gate.promise : undefined,
  });
  await authorize(f);
  const second = setup({ values: f.values, locks: f.locks });
  const pending = analyze(f.runtime);
  for (let attempt = 0; attempt < 50 && calls(f, "/chat/completions").length === 0; attempt++) {
    await flush();
  }
  assert.equal(calls(f, "/chat/completions").length, 1);
  const queued = analyze(second.runtime);
  await flush();
  assert.equal(calls(second, "/chat/completions").length, 0);
  gate.resolve({
    status: 200,
    response: new TextEncoder().encode(
      JSON.stringify({
        usage,
        choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
      }),
    ).buffer,
  });
  await pending;
  const secondResult = await queued;
  assert.equal(secondResult.record.source, "local-cache");
  assert.equal(calls(second, "/chat/completions").length, 0);
});

test("cross-tab ASR ownership permits English subtitles and queues other ASR tasks in FIFO order", async () => {
  const started = deferred();
  const gate = deferred();
  let transcribing = false;
  const missingSubtitles = (details) => {
    const pathname = new URL(details.url).pathname;
    const payload =
      pathname === "/x/player/wbi/v2"
        ? { code: 0, data: { subtitle: { subtitles: [] } } }
        : pathname === "/x/player/playurl"
          ? {
              code: 0,
              data: {
                dash: {
                  audio: [
                    {
                      codecs: "mp4a.40.2",
                      bandwidth: 64000,
                      baseUrl: "https://cn-test.bilivideo.com/audio.m4a",
                    },
                  ],
                },
              },
            }
          : null;
    return payload
      ? { status: 200, response: new TextEncoder().encode(JSON.stringify(payload)).buffer }
      : undefined;
  };
  const first = setup({
    handler: missingSubtitles,
    asr: {
      transcribe: async () => {
        transcribing = true;
        started.resolve();
        await gate.promise;
        transcribing = false;
        return { cues: body };
      },
    },
  });
  await authorize(first);
  await first.runtime.saveSettings({ asrEnabled: true });
  const otherRef = { bvid: "BV1eVaz6UENn", page: 1 };
  const subtitleTab = setup({
    values: first.values,
    locks: first.locks,
    language: "en",
    ref: otherRef,
    asr: { transcribe: () => assert.fail("English subtitles use the subtitle path") },
  });
  const thirdRef = { bvid: "BV1Lmd2BAEad", page: 1 };
  let thirdAsrCalls = 0;
  const third = setup({
    values: first.values,
    locks: first.locks,
    ref: thirdRef,
    handler: missingSubtitles,
    asr: {
      transcribe: async () => {
        thirdAsrCalls++;
        return { cues: body };
      },
    },
  });
  const pending = analyze(first.runtime);
  await started.promise;
  let queuedThird;
  try {
    assert.ok(first.locks.held.has("biliskip:userscript:asr"));
    const result = await subtitleTab.runtime.handle({
      type: "ANALYZE",
      video: otherRef,
      force: false,
      automatic: false,
    });
    assert.equal(result.subtitleSource, "bilibili:en");
    assert.equal(result.record.video.bvid, otherRef.bvid);
    assert.equal(result.job.status, "done");
    assert.equal(calls(subtitleTab, "/chat/completions").length, 1);
    assert.equal(calls(subtitleTab, "/x/player/playurl").length, 0);
    assert.equal(transcribing, true);
    queuedThird = third.runtime.handle({
      type: "ANALYZE",
      video: thirdRef,
      force: false,
      automatic: false,
    });
    await flush();
    assert.equal(calls(third, "/x/player/playurl").length, 0);
    assert.equal(thirdAsrCalls, 0);
  } finally {
    gate.resolve();
    await pending;
  }
  const resumed = await queuedThird;
  assert.equal(resumed.job.status, "done");
  assert.equal(thirdAsrCalls, 1);
  assert.equal(first.locks.held.size, 0);
});

test("different-video model contention queues in FIFO order without BUSY and runs sequentially", async () => {
  const started = deferred();
  const gate = deferred();
  const first = setup({
    handler: (details) => {
      if (new URL(details.url).pathname === "/chat/completions") {
        started.resolve();
        return gate.promise;
      }
    },
  });
  await authorize(first);
  const otherRef = { bvid: "BV1eVaz6UENn", page: 1 };
  const second = setup({ values: first.values, locks: first.locks, ref: otherRef });
  const pending = analyze(first.runtime);
  await started.promise;
  let queuedSecond;
  try {
    queuedSecond = second.runtime.handle({
      type: "ANALYZE",
      video: otherRef,
      force: false,
      automatic: false,
    });
    await flush();
    assert.equal(calls(second, "/chat/completions").length, 0);
    assert.equal((await first.runtime.db.stats()).apiCalls, 1);
  } finally {
    gate.resolve({
      status: 200,
      response: new TextEncoder().encode(
        JSON.stringify({
          usage,
          choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
        }),
      ).buffer,
    });
    await pending;
  }
  const result = await queuedSecond;
  assert.equal(result.job.status, "done");
  assert.equal(calls(second, "/chat/completions").length, 1);
  assert.equal(first.locks.held.size, 0);
});

test("identity, consent, destination and secret validation precede privileged work", async () => {
  const f = setup();
  await assert.rejects(analyze(f.runtime), { code: "CONSENT" });
  assert.equal(calls(f, "/chat/completions").length, 0);
  await assert.rejects(f.runtime.saveKey("short"), { code: "KEY" });
  await assert.rejects(f.runtime.saveSettings({ sharedBaseUrl: "https://other.example" }), {
    code: "SETTINGS",
  });
  await assert.rejects(f.runtime.saveSettings({ autoAnalyze: true }), { code: "SETTINGS" });
  const previous = f.requests.length;
  await assert.rejects(f.runtime.handle({ type: "GET_PAGE_STATE", video: { ...ref, page: 2 } }), {
    code: "SENDER",
  });
  assert.equal(f.requests.length, previous);
  await authorize(f);
  const notifications = [];
  const unsubscribe = f.runtime.subscribe((data) => notifications.push(data));
  await f.runtime.saveSettings({ autoSkip: true });
  assert.equal(notifications.at(-1).settings.apiKey, undefined);
  assert.equal(f.values.get(SETTINGS_KEY).apiKey, undefined);
  unsubscribe();
  await f.runtime.saveKey("");
  assert.equal((await f.runtime.settings()).apiKey, "");
});

test("GM database shares individual cache rows while contexts/jobs remain per-tab", async () => {
  const f = gmFixture();
  const first = new GMStore(f.gm);
  const second = new GMStore(f.gm);
  await f.gm.setValue("biliskip:v1:deepseekKey", "test-only-placeholder");
  await Promise.all([first.put("records", { key: "a" }), second.put("records", { key: "b" })]);
  assert.equal((await first.all("records")).length, 2);
  await first.put("jobs", { route: "example", status: "running" });
  await first.put("contexts", { route: "example", context: { cues: ["private subtitle"] } });
  assert.equal(await second.get("jobs", "example"), undefined);
  assert.equal(
    [...f.values.keys()].some((key) => /:(contexts|jobs):/.test(key)),
    false,
  );
  await first.clearRecords();
  assert.equal((await second.stats()).records, 0);
  assert.equal(await f.gm.getValue("biliskip:v1:deepseekKey"), "test-only-placeholder");
});

test("ASR resource failure gates audio/model work while subtitles, caches and saved settings survive", async () => {
  let missing = true;
  let reads = 0;
  const availability = new AsrResourceGate(() => {
    reads++;
    return loadAsrResources({});
  });
  const asr = {
    ensureAvailable: () => availability.load(),
    transcribe: () => assert.fail("Unavailable ASR must stay dormant"),
  };
  const f = setup({
    asr,
    handler: (details) =>
      missing && new URL(details.url).pathname === "/x/player/wbi/v2"
        ? {
            status: 200,
            response: new TextEncoder().encode(
              JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }),
            ).buffer,
          }
        : undefined,
  });
  await authorize(f);
  await f.runtime.saveSettings({ asrEnabled: true });
  const blocked = await f.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(blocked.error.code, "ASR_UNAVAILABLE");
  assert.equal(blocked.cueCount, 0);
  assert.equal(blocked.asrRequired, undefined);
  await assert.rejects(analyze(f.runtime), { code: "ASR_UNAVAILABLE" });
  assert.equal(reads, 1);
  assert.equal(calls(f, "/x/player/playurl").length, 0);
  assert.equal(calls(f, "/chat/completions").length, 0);
  assert.equal(f.locks.held.size, 0);
  assert.equal((await f.runtime.settings()).asrEnabled, true);
  assert.equal(f.values.get(SETTINGS_KEY).asrEnabled, true);

  missing = false;
  const analyzed = await analyze(f.runtime);
  assert.equal(analyzed.record.source, "deepseek");
  assert.equal(analyzed.record.segments.length, 1);
  assert.equal(calls(f, "/v2/segments").length, 1);
  assert.equal(calls(f, "/chat/completions").length, 1);
  assert.equal(reads, 1);
  assert.equal((await analyze(f.runtime)).record.source, "local-cache");
  assert.equal(calls(f, "/chat/completions").length, 1);

  // Test-only prior ASR transcript: dependency availability must not change cache identity.
  const context = await normalize(video, body, `local-asr:${ASR_VERSION}`);
  await f.runtime.db.put("transcripts", {
    key: await hash({ video, asr: ASR_VERSION }),
    context,
  });
  missing = true;
  const cached = await f.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(cached.record.source, "local-cache");
  assert.equal(cached.subtitleSource, `local-asr:${ASR_VERSION}`);
  assert.equal(reads, 1);
  assert.equal(calls(f, "/x/player/playurl").length, 0);
});

test("userscript supports arbitrary HTTPS Anthropic gateway and keyless Ollama gateway", async () => {
  // 1. Custom HTTPS Anthropic gateway
  const f = setup({
    handler: (details) => {
      const url = new URL(details.url);
      if (url.href === "https://relay.example.com/v1/messages") {
        assert.equal(details.headers["anthropic-version"], "2023-06-01");
        assert.equal(details.headers["x-api-key"], "ant-relay-key");
        assert.equal(details.headers.authorization, undefined);
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              stop_reason: "end_turn",
              content: [{ type: "text", text: twoTierOutput }],
              usage: { input_tokens: 400, output_tokens: 40 },
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const saved = await f.runtime.saveSettings(
    {
      modelProvider: "compatible",
      gatewayUrl: "https://relay.example.com/v1",
      gatewayModel: "claude-sonnet-4-20250514",
      gatewayProtocol: "anthropic",
      gatewayNoKey: false,
      consent: true,
    },
    "ant-relay-key",
  );
  assert.equal(saved.hasKey, true);
  assert.equal(saved.autoAnalyze, false);
  const autoOn = await f.runtime.saveSettings({ autoAnalyze: true });
  assert.equal(autoOn.autoAnalyze, true);
  const analyzed = await analyze(f.runtime);
  assert.equal(analyzed.record.model, "claude-sonnet-4-20250514");
  assert.equal(analyzed.record.segments.length, 1);

  // 2. Keyless Ollama gateway (no Authorization header, autoAnalyze enabled)
  const ollama = setup({
    handler: (details) => {
      const url = new URL(details.url);
      if (url.href === "http://127.0.0.1:11434/v1/chat/completions") {
        assert.equal(details.headers.authorization, undefined);
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const ollamaSaved = await ollama.runtime.saveSettings({
    modelProvider: "compatible",
    gatewayUrl: "http://127.0.0.1:11434/v1",
    gatewayModel: "qwen2.5:14b",
    gatewayProtocol: "openai",
    gatewayNoKey: true,
    consent: true,
  });
  assert.equal(ollamaSaved.hasKey, true);
  assert.equal(ollamaSaved.autoAnalyze, false);
  const ollamaAuto = await ollama.runtime.saveSettings({ autoAnalyze: true });
  assert.equal(ollamaAuto.autoAnalyze, true);
  const ollamaRes = await ollama.runtime.handle({
    type: "ANALYZE",
    video: ref,
    force: false,
    automatic: true,
  });
  assert.equal(ollamaRes.record.model, "qwen2.5:14b");
  assert.equal(ollamaRes.record.segments.length, 1);
});

test("userscript saves isolated ASR API secret and lists prioritized models on HTTP LAN", async () => {
  const f = setup({
    handler: (details) => {
      if (details.url === "http://127.0.0.1:8000/v1/models") {
        assert.equal(details.headers.authorization, "Bearer asr-gm-secret");
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              data: [{ id: "qwen-chat" }, { id: "Qwen/Qwen3-ASR-0.6B" }],
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const saved = await f.runtime.saveSettings(
    {
      asrEnabled: true,
      asrProvider: "api",
      asrApiUrl: "127.0.0.1:8000/v1",
      asrApiProtocol: "openai_audio",
      asrApiModel: "Qwen/Qwen3-ASR-0.6B",
      asrApiNoKey: false,
    },
    undefined,
    undefined,
    { asrApiKey: "asr-gm-secret" },
  );
  assert.equal(saved.asrApiUrl, "http://127.0.0.1:8000/v1");
  assert.equal(saved.hasAsrApiKey, true);
  assert.equal(saved.asrReady, true);
  assert.equal(JSON.stringify(saved).includes("asr-gm-secret"), false);

  const listed = await f.runtime.listAsrModels({
    base: "http://127.0.0.1:8000/v1",
    noKey: false,
    key: "",
  });
  assert.deepEqual(listed, { models: ["Qwen/Qwen3-ASR-0.6B", "qwen-chat"] });

  const cleared = await f.runtime.saveSettings({}, undefined, undefined, {
    clearAsrApiBase: "http://127.0.0.1:8000/v1",
  });
  assert.equal(cleared.hasAsrApiKey, false);
  assert.equal(cleared.asrReady, false);
});

test("userscript runtime testGateway and testAsrApi run isolated probes with real ad and speech payloads", async () => {
  const validAdJson = JSON.stringify({
    topic: "显示器色域科普",
    blocks: [{ start: 2, end: 3, type: "ad", subject: "星云快充", reason: "口播赞助" }],
  });
  const f = setup({
    handler: async (details) => {
      if (details.url === "https://api.deepseek.com/chat/completions") {
        assert.equal(details.headers.authorization, "Bearer sk-saved-deepseek-key");
        return {
          status: 200,
          responseHeaders: "content-type: application/json\r\n",
          response: new TextEncoder().encode(
            JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: validAdJson } }],
            }),
          ).buffer,
        };
      }
      if (details.url === "http://127.0.0.1:11434/v1/chat/completions") {
        assert.equal(details.headers.authorization, undefined);
        return {
          status: 200,
          responseHeaders: "content-type: application/json\r\n",
          response: new TextEncoder().encode(
            JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: validAdJson } }],
            }),
          ).buffer,
        };
      }
      if (details.url === "http://127.0.0.1:8001/v1/audio/transcriptions") {
        assert.ok(details.data instanceof Blob);
        return {
          status: 200,
          responseHeaders: "content-type: application/json\r\n",
          response: new TextEncoder().encode(JSON.stringify({ text: "搓了一个小插件。" })).buffer,
        };
      }
      return undefined;
    },
  });

  await f.runtime.saveKey("sk-saved-deepseek-key");
  const dsRes = await f.runtime.testGateway({ provider: "deepseek", key: "" });
  assert.equal(dsRes.ok, true);
  assert.equal(dsRes.segmentCount, 1);
  assert.equal(dsRes.brand, "星云快充");

  const compatRes = await f.runtime.testGateway({
    provider: "compatible",
    base: "http://127.0.0.1:11434/v1",
    protocol: "openai",
    model: "qwen2.5:14b",
    noKey: true,
    key: "",
  });
  assert.equal(compatRes.ok, true);
  assert.equal(compatRes.endpoint, "chat");
  assert.equal(compatRes.segmentCount, 1);

  const asrRes = await f.runtime.testAsrApi({
    base: "http://127.0.0.1:8001/v1",
    protocol: "openai_audio",
    model: "Qwen/Qwen3-ASR-0.6B-gm-probe",
    noKey: true,
    key: "",
  });
  assert.equal(asrRes.ok, true);
  assert.equal(asrRes.text, "搓了一个小插件。");
  assert.equal(asrRes.detail, "转写结果：搓了一个小插件。");
});

test("userscript runtime verifies watchlater, playlist and av playback URLs", () => {
  const f = setup();
  for (const [href, expected] of [
    [
      "https://www.bilibili.com/list/watchlater?oid=882939610&bvid=BV1hK4y1b7TJ",
      { bvid: "BV1hK4y1b7TJ", page: 1 },
    ],
    [
      "https://www.bilibili.com/list/478691043?bvid=BV1pikzzgEGm",
      { bvid: "BV1pikzzgEGm", page: 1 },
    ],
    ["https://www.bilibili.com/video/av117720590910821/?p=2", { bvid: "BV1pikzzgEGm", page: 2 }],
  ]) {
    f.runtime.location.href = href;
    assert.deepEqual(f.runtime.verify(expected), expected);
  }
});

test("userscript manual record on TOO_LONG video persists across reload and deletes cleanly", async () => {
  const longRef = { bvid: "BV1ZKWg6HEVv", page: 1 };
  const longBody = Array.from({ length: 1800 }, (_, i) => ({
    from: i * 2,
    to: i * 2 + 1.8,
    content: "这是一段超长视频测试字幕内容用于触发十二万字符限制" + String(i).padStart(4, "0"),
  }));
  const longHandler = (details) => {
    const url = new URL(details.url);
    if (url.pathname === "/x/web-interface/view") {
      return {
        status: 200,
        response: new TextEncoder().encode(
          JSON.stringify({
            code: 0,
            data: {
              bvid: longRef.bvid,
              aid: 123456,
              title: "超长测试视频",
              pages: [{ cid: 999001, part: "P1", duration: 3600 }],
            },
          }),
        ).buffer,
      };
    }
    if (url.pathname === "/x/player/wbi/v2") {
      return {
        status: 200,
        response: new TextEncoder().encode(
          JSON.stringify({
            code: 0,
            data: {
              subtitle: {
                subtitles: [
                  {
                    lan: "ai-zh",
                    subtitle_url: "https://aisubtitle.hdslb.com/bfs/ai_subtitle/long.json",
                  },
                ],
              },
            },
          }),
        ).buffer,
      };
    }
    if (url.hostname.endsWith(".hdslb.com")) {
      return {
        status: 200,
        response: new TextEncoder().encode(JSON.stringify({ body: longBody })).buffer,
      };
    }
    return undefined;
  };

  const f = setup({ ref: longRef, handler: longHandler });
  const initial = await f.runtime.handle({ type: "GET_PAGE_STATE", video: longRef });
  assert.equal(initial.record, null);
  assert.equal(initial.error.code, "TOO_LONG");

  const added = await f.runtime.handle({
    type: "UPDATE_RECORD_SEGMENTS",
    video: longRef,
    key: "",
    action: "add",
    start: 60.5,
    end: 120.5,
    brand: "护腰椅",
    duration: 3600,
    title: "超长测试视频",
  });
  assert.equal(added.record.key, "manual:BV1ZKWg6HEVv:p1");
  assert.equal(added.record.segments[0].brand, "护腰椅");

  const edited = await f.runtime.handle({
    type: "UPDATE_RECORD_SEGMENTS",
    video: longRef,
    key: added.record.key,
    action: "edit",
    index: 0,
    start: 61.2,
    end: 121.8,
    brand: "妙界护腰椅",
  });
  assert.equal(edited.record.segments[0].start, 61.2);
  assert.equal(edited.record.segments[0].end, 121.8);
  assert.equal(edited.record.segments[0].brand, "妙界护腰椅");

  // Simulate full page reload with shared GM values.
  const reloaded = setup({ ref: longRef, values: f.values, handler: longHandler });
  const state = await reloaded.runtime.handle({ type: "GET_PAGE_STATE", video: longRef });
  assert.equal(state.error, undefined);
  assert.equal(state.record.source, "manual");
  assert.equal(state.record.segments.length, 1);
  assert.equal(state.record.segments[0].brand, "妙界护腰椅");
  assert.equal(reloaded.requests.length, 0);

  // Deleting the last manual segment clears the GM record and returns record: null.
  const deleted = await reloaded.runtime.request({
    type: "UPDATE_RECORD_SEGMENTS",
    video: longRef,
    key: state.record.key,
    action: "delete",
    index: 0,
  });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.data.record, null);
  assert.equal(f.values.has(`biliskip:v1:records:${state.record.key}`), false);

  const afterDelete = await reloaded.runtime.handle({ type: "GET_PAGE_STATE", video: longRef });
  assert.equal(afterDelete.record, null);
  assert.equal(afterDelete.error.code, "TOO_LONG");
});

test("userscript preserves manual edits on AI records across page reload", async () => {
  const f = setup();
  await authorize(f);
  const first = await analyze(f.runtime);
  await f.runtime.handle({
    type: "UPDATE_RECORD_SEGMENTS",
    video: ref,
    key: first.record.key,
    action: "dismiss",
    index: 0,
  });
  await f.runtime.handle({
    type: "UPDATE_RECORD_SEGMENTS",
    video: ref,
    key: first.record.key,
    action: "add",
    start: 40.5,
    end: 55.5,
    brand: "补充广告",
  });

  const reloaded = setup({ values: f.values });
  const state = await reloaded.runtime.handle({ type: "GET_PAGE_STATE", video: ref });
  assert.equal(state.record.source, "local-cache");
  assert.equal(state.record.segments.length, 2);
  assert.equal(state.record.segments[0].dismissed, true);
  assert.equal(state.record.segments[1].brand, "补充广告");
  assert.equal(calls(reloaded, "/chat/completions").length, 0);
});

test("userscript ABORT_ANALYZE succeeds after SPA switch (collection and multi-P) and releases model lock", async () => {
  const started1 = deferred();
  const started2 = deferred();
  let modelCall = 0;
  const f = setup({
    handler: (details) => {
      const url = new URL(details.url);
      if (url.pathname === "/x/web-interface/view") {
        const bvid = url.searchParams.get("bvid");
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              code: 0,
              data: {
                bvid,
                aid: 100,
                cid: 201,
                title: `Video ${bvid}`,
                duration: 240,
                pages: [
                  { page: 1, cid: 201, part: "P1", duration: 120 },
                  { page: 2, cid: 202, part: "P2", duration: 120 },
                ],
              },
            }),
          ).buffer,
        };
      }
      if (url.pathname === "/chat/completions") {
        modelCall++;
        if (modelCall === 1 || modelCall === 3) {
          (modelCall === 1 ? started1 : started2).resolve();
          return new Promise(() => {});
        }
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              usage,
              choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  await authorize(f);
  await f.runtime.saveSettings({ autoAnalyze: true });
  const ep2 = { bvid: "BV1eVaz6UENn", page: 1 };
  const ep1Pending = analyze(f.runtime).catch((error) => error);
  await started1.promise;
  f.runtime.location.href = `https://www.bilibili.com/video/${ep2.bvid}/`;
  const abort1 = await f.runtime.request({ type: "ABORT_ANALYZE", video: ref });
  assert.equal(abort1.ok, true);
  assert.equal(abort1.data.aborted, true);
  const ep2Done = await f.runtime.handle({
    type: "ANALYZE",
    video: ep2,
    force: false,
    automatic: true,
  });
  assert.equal(ep2Done.job.status, "done");
  assert.equal((await ep1Pending).code, "CANCELLED");

  // 2. Multi-P switch BV2?p=1 -> BV2?p=2
  const p1 = { bvid: "BV1hK4y1b7TJ", page: 1 };
  const p2 = { bvid: "BV1hK4y1b7TJ", page: 2 };
  f.runtime.location.href = `https://www.bilibili.com/video/${p1.bvid}/`;
  const p1Pending = f.runtime
    .handle({ type: "ANALYZE", video: p1, force: false, automatic: true })
    .catch((error) => error);
  await started2.promise;
  f.runtime.location.href = `https://www.bilibili.com/video/${p2.bvid}/?p=2`;
  const abort2 = await f.runtime.request({ type: "ABORT_ANALYZE", video: p1 });
  assert.equal(abort2.ok, true);
  assert.equal(abort2.data.aborted, true);
  const p2Done = await f.runtime.handle({
    type: "ANALYZE",
    video: p2,
    force: false,
    automatic: true,
  });
  assert.equal(p2Done.job.status, "done");
  assert.equal((await p1Pending).code, "CANCELLED");
  assert.equal(f.locks.held.size, 0);
});

test("userscript runs TwoTierClient with stream:false (first-pass + thinking-review) and aborts queued cross-tab waiters", async () => {
  let callIndex = 0;
  const f = setup({
    handler: (details) => {
      if (new URL(details.url).pathname === "/chat/completions") {
        const bodyData = JSON.parse(details.data);
        assert.equal(bodyData.stream, false);
        assert.equal(bodyData.stream_options, undefined);
        callIndex++;
        if (callIndex === 1) {
          return {
            status: 200,
            response: new TextEncoder().encode(
              JSON.stringify({
                usage,
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      content: JSON.stringify({
                        topic: "两阶段测试",
                        blocks: [
                          {
                            start: 2,
                            end: 2,
                            type: "ad",
                            subject: "品牌A",
                            reason: "口播赞助",
                          },
                          {
                            start: 3,
                            end: 3,
                            type: "review",
                            subject: "品牌B",
                            reason: "疑似口播",
                          },
                        ],
                      }),
                    },
                  },
                ],
              }),
            ).buffer,
          };
        }
        return {
          status: 200,
          response: new TextEncoder().encode(
            JSON.stringify({
              usage,
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    reasoning_content: "确认是商业推广",
                    content: JSON.stringify({
                      decisions: [{ candidate_id: 1, is_ad: true }],
                    }),
                  },
                },
              ],
            }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  await authorize(f);
  const res = await analyze(f.runtime);
  assert.equal(f.runtime.service.model.decisionMode, "two-tier");
  assert.equal(f.runtime.service.model.stream, false);
  assert.equal(res.record.decisionMode, "two-tier");
  assert.equal(res.record.promptVersion, TWO_TIER_PROMPT_VERSION);
  assert.equal(res.settings.promptVersion, TWO_TIER_PROMPT_VERSION);
  assert.deepEqual(
    res.record.segments.map((s) => s.decisionSource),
    ["first-pass", "thinking-review"],
  );
  assert.equal(callIndex, 2);

  // Queued waiter in Tab 2 aborts cleanly via ABORT_ANALYZE without disturbing Tab 1.
  const started = deferred();
  const gate = deferred();
  const tab1 = setup({
    handler: (details) => {
      if (new URL(details.url).pathname === "/chat/completions") {
        started.resolve();
        return gate.promise;
      }
      return undefined;
    },
  });
  await authorize(tab1);
  const tab2Ref = { bvid: "BV1eVaz6UENn", page: 1 };
  const tab2 = setup({ values: tab1.values, locks: tab1.locks, ref: tab2Ref });
  const p1 = analyze(tab1.runtime);
  await started.promise;
  const p2 = tab2.runtime.handle({
    type: "ANALYZE",
    video: tab2Ref,
    force: false,
    automatic: false,
  });
  await flush();
  const abortRes = await tab2.runtime.request({ type: "ABORT_ANALYZE", video: tab2Ref });
  assert.equal(abortRes.ok, true);
  assert.equal(abortRes.data.aborted, true);
  await assert.rejects(p2, { code: "CANCELLED" });
  assert.equal(calls(tab2, "/chat/completions").length, 0);
  gate.resolve({
    status: 200,
    response: new TextEncoder().encode(
      JSON.stringify({
        usage,
        choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
      }),
    ).buffer,
  });
  const done1 = await p1;
  assert.equal(done1.job.status, "done");
  assert.equal(tab1.locks.held.size, 0);
});
