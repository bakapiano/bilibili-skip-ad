import { test } from "node:test";
import assert from "node:assert/strict";
import { AnalysisService } from "../../extension/lib/service.js";
import { BilibiliClient } from "../../extension/lib/bilibili.js";
import { SharedClient } from "../../extension/lib/providers.js";
import { AppError, cacheKey } from "../../extension/lib/core.js";
import { MODEL, PROMPT_VERSION } from "../../extension/lib/constants.js";
import {
  context,
  labels,
  sharedMatch,
  video,
  ref,
  defaults,
  database,
  deferred,
  flush,
  json,
} from "./fixtures.js";

async function fixture(overrides = {}) {
  const ctx = await context();
  const db = database();
  const count = { model: 0, bili: 0, shared: 0 };
  const service = new AnalysisService({
    db,
    bili: {
      load: async () => {
        count.bili++;
        return ctx;
      },
    },
    model: {
      analyze: async () => {
        count.model++;
        return { labels: labels(ctx), usage: { promptTokens: 1000 }, elapsedMs: 123 };
      },
    },
    shared: {
      lookup: async () => {
        count.shared++;
        return null;
      },
    },
    settings: async () => ({ ...defaults }),
    ...overrides,
  });
  return { ctx, db, service, count };
}

async function uploadFixture(overrides = {}) {
  const settings = { ...defaults, sharedUpload: true, autoUpload: true };
  const requests = [];
  const shared = new SharedClient(
    async (url, init) => {
      requests.push({ url, init });
      return json({
        schema_version: 2,
        status: "accepted",
        id: 101,
        prefix: "0000",
        priority: 30,
        created: true,
      });
    },
    async () => true,
  );
  const f = await fixture({ shared, settings: async () => settings, ...overrides });
  return { ...f, settings, requests, shared };
}

test("a prompt upgrade preserves prior records while creating and reusing the new cache", async (t) => {
  const f = await fixture();
  t.after(async () => (await f.db.open()).close());
  const previous = f.service.makeRecord(f.ctx, labels(f.ctx));
  previous.promptVersion = "ad-cues-v3-pipe";
  previous.key = previous.key.replace(PROMPT_VERSION, previous.promptVersion);
  await f.db.put("records", previous);
  assert.equal((await f.service.prepare(ref)).record, null);
  assert.equal(f.count.model, 0);
  const current = await f.service.analyze(ref);
  assert.equal(current.record.promptVersion, "ad-cues-v6-json");
  assert.equal(current.record.key, cacheKey(f.ctx));
  assert.equal(f.count.model, 1);
  assert.deepEqual(await f.db.get("records", previous.key), previous);
  assert.equal((await f.db.all("records")).length, 2);
  assert.equal((await f.service.prepare(ref)).record.source, "local-cache");
  await f.service.analyze(ref);
  assert.equal(f.count.model, 1);
});

test("new analysis automatically uploads once after local save and reuses its receipt", async () => {
  const f = await uploadFixture();
  f.service.notify = (_route, { job }) => {
    if (job?.stage === "upload") {
      assert.equal(job.status, "running");
    }
  };
  const originalUpload = f.shared.upload.bind(f.shared);
  f.shared.upload = async (candidate, settings) => {
    assert.ok(await f.db.get("records", candidate.recordKey), "local result is already persisted");
    return originalUpload(candidate, settings);
  };
  const result = await f.service.analyze(ref);
  assert.equal(result.job.status, "done");
  assert.equal(result.record.source, "deepseek");
  assert.match(result.notice, /已上传共享缓存/);
  assert.equal(result.warning, "");
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].init.method, "POST");
  assert.equal(f.requests[0].init.credentials, "omit");
  assert.equal(new URL(f.requests[0].url).pathname, "/v2/segments");
  assert.equal(f.requests[0].init.body.includes(defaults.apiKey), false);
  const row = (await f.db.all("outbox"))[0];
  assert.equal(row.status, "sent");
  assert.equal(row.receipt.id, 101);
  await f.service.prepare(ref);
  await f.service.analyze(ref);
  await f.service.upload(result.record.key);
  assert.equal(f.requests.length, 1, "cache hits and confirmed manual resubmits reuse state");
  assert.equal(f.count.model, 1);
});

test("automatic-upload opt-out keeps manual upload and the master opt-out gates both", async () => {
  const f = await uploadFixture();
  f.settings.autoUpload = false;
  const result = await f.service.analyze(ref);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.db.all("outbox")).length, 0);
  assert.equal(result.warning, "");
  await f.service.upload(result.record.key);
  assert.equal(f.requests.length, 1);

  const disabled = await uploadFixture();
  disabled.settings.sharedUpload = false;
  const local = await disabled.service.analyze(ref);
  assert.equal(disabled.requests.length, 0);
  await assert.rejects(disabled.service.upload(local.record.key), { code: "SHARED_DISABLED" });
});

test("cache-only analysis and page preparation keep automatic upload dormant", async () => {
  const f = await uploadFixture();
  f.settings.sharedRead = true;
  f.shared.lookup = async () => sharedMatch(f.ctx);
  assert.equal((await f.service.analyze(ref)).record.source, "shared");
  assert.equal((await f.service.prepare(ref)).record.source, "local-cache");
  assert.equal(f.requests.length, 0);
  assert.equal(f.count.model, 0);
  assert.equal((await f.db.all("outbox")).length, 0);
});

test("automatic upload includes a successfully validated zero-ad result", async () => {
  const f = await uploadFixture();
  f.service.model.analyze = async () => ({ labels: { ...labels(f.ctx), segments: [] } });
  const result = await f.service.analyze(ref);
  assert.equal(result.record.segments.length, 0);
  assert.deepEqual(JSON.parse(f.requests[0].init.body).segments, []);
});

test("automatic-upload failures keep analysis successful with one attempt and a manual retry", async (t) => {
  for (const status of [429, 409, 503]) {
    await t.test(`HTTP ${status}`, async () => {
      const f = await uploadFixture();
      let attempts = 0;
      const sentBodies = [];
      f.shared.fetcher = async (_url, init) => {
        sentBodies.push(init.body);
        attempts++;
        return attempts === 1
          ? json({ error: "synthetic" }, { status })
          : json({
              schema_version: 2,
              status: "accepted",
              id: 202,
              prefix: "0000",
              priority: 30,
              created: true,
            });
      };
      const result = await f.service.analyze(ref);
      assert.equal(result.job.status, "done");
      assert.equal(result.record.segments.length, 1);
      assert.match(result.warning, /已保存在本机.*自动上传未完成/);
      assert.equal(attempts, 1);
      assert.equal((await f.db.all("outbox"))[0].status, "error");
      assert.equal((await f.service.prepare(ref)).record.source, "local-cache");
      await f.service.upload(result.record.key);
      assert.equal(attempts, 2);
      assert.equal(sentBodies[0], sentBodies[1]);
      assert.equal((await f.db.all("outbox"))[0].status, "sent");
      assert.equal(f.count.model, 1);
      assert.equal(
        (await f.db.all("events")).some((row) => row.type === "analysis-error"),
        false,
      );
    });
  }
});

test("missing host permission preserves the local analysis and a safe upload warning", async () => {
  const f = await uploadFixture();
  f.shared.hasPermission = async () => false;
  const result = await f.service.analyze(ref);
  assert.equal(result.job.status, "done");
  assert.match(result.warning, /共享域名授权/);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.db.all("outbox"))[0].error.code, "SHARED_PERMISSION");
});

test("failed or invalid model output leaves automatic upload dormant", async () => {
  for (const invalid of [false, true]) {
    const f = await uploadFixture();
    f.service.model.analyze = async () => {
      if (invalid) {
        return { labels: { ...labels(f.ctx), transcript_sha256: "a".repeat(64) } };
      }
      throw new AppError("OUTPUT", "合成模型错误");
    };
    await assert.rejects(f.service.analyze(ref));
    assert.equal(f.requests.length, 0);
    assert.equal((await f.db.all("outbox")).length, 0);
  }
});

test("settings changed during analysis are rechecked before automatic upload", async () => {
  for (const key of ["autoUpload", "sharedUpload"]) {
    const f = await uploadFixture();
    const gate = deferred();
    const started = deferred();
    f.service.model.analyze = async () => {
      started.resolve();
      await gate.promise;
      return { labels: labels(f.ctx) };
    };
    const task = f.service.analyze(ref);
    assert.equal(f.service.analyze(ref), task);
    await started.promise;
    f.settings[key] = false;
    gate.resolve();
    assert.equal((await task).job.status, "done");
    assert.equal(f.requests.length, 0);
  }
  const f = await uploadFixture();
  f.service.notify = (_route, { job }) => {
    if (job?.stage === "upload") {
      f.settings.autoUpload = false;
    }
  };
  const result = await f.service.analyze(ref);
  assert.equal(result.job.status, "done");
  assert.equal(f.requests.length, 0);
  assert.equal(result.warning, "");
  assert.equal(result.notice.includes("已自动上传"), false);
});

test("explicit online refresh queries the server even with a local record and keeps identical undo identity", async () => {
  const ctx = await context();
  const settings = { ...defaults, sharedRead: true };
  let remote = null;
  let requests = 0;
  const f = await fixture({
    settings: async () => settings,
    shared: {
      lookup: async () => {
        requests++;
        return remote;
      },
    },
  });
  const first = await f.service.analyze(ref);
  remote = sharedMatch(ctx);
  const before = requests;
  assert.equal((await f.service.prepare(ref)).record.source, "local-cache");
  assert.equal(requests, before);
  const online = await f.service.prepare(ref, { preferShared: true });
  assert.equal(online.record.source, "shared");
  assert.equal(online.record.createdAt, first.record.createdAt);
  assert.equal(requests, before + 1);
  assert.equal(f.count.model, 1);
  assert.equal((await f.db.all("events")).filter((row) => row.type === "shared-hit").length, 1);
  settings.sharedRead = false;
  assert.equal((await f.service.prepare(ref, { preferShared: true })).record.source, "local-cache");
  assert.equal(requests, before + 1);
});

test("online refresh keeps a valid local result on miss or service failure", async () => {
  const f = await fixture({ settings: async () => ({ ...defaults, sharedRead: true }) });
  const first = await f.service.analyze(ref);
  const miss = await f.service.prepare(ref, { preferShared: true });
  assert.equal(miss.record.createdAt, first.record.createdAt);
  assert.match(miss.warning, /线上暂无/);
  f.service.shared.lookup = async () => {
    throw new AppError("SHARED_NETWORK", "服务暂时不可用");
  };
  const failed = await f.service.prepare(ref, { preferShared: true });
  assert.equal(failed.record.source, "local-cache");
  assert.equal(failed.record.createdAt, first.record.createdAt);
  assert.match(failed.warning, /服务暂时不可用/);
  assert.equal(f.count.model, 1);
});
test("IndexedDB CRUD, interrupted job recovery and bounded event history", async () => {
  const db = database();
  await db.put("jobs", { route: "route", status: "running", usage: { promptTokens: 99 } });
  await db.recoverJobs();
  const job = await db.get("jobs", "route");
  assert.equal(job.status, "error");
  assert.equal(job.stage, "interrupted");
  assert.equal(job.usage.promptTokens, 99);
  for (let i = 0; i < 205; i++) {
    await db.log({ type: i % 2 ? "cache-hit" : "api-call" });
  }
  assert.equal((await db.all("events")).length, 200);
  await db.put("records", { key: "k" });
  assert.equal((await db.stats()).records, 1);
  await db.remove("records", "k");
  assert.equal((await db.stats()).records, 0);
  await db.put("outbox", { id: "x", status: "pending" });
  assert.equal((await db.stats()).pendingUploads, 1);
  await db.clearRecords();
  assert.equal((await db.stats()).pendingUploads, 0);
  assert.equal((await db.all("events")).length, 200);
});
test("first analysis persists result; reload and non-forced analysis use zero extra model calls", async () => {
  const { service, count, db } = await fixture();
  const first = await service.analyze(ref);
  assert.equal(first.record.source, "deepseek");
  assert.equal(count.model, 1);
  const second = await service.prepare(ref);
  assert.equal(second.record.source, "local-cache");
  const third = await service.analyze(ref);
  assert.equal(third.job.stage, "cached");
  assert.equal(count.model, 1);
  assert.equal(count.shared, 0);
  assert.equal((await db.stats()).apiCalls, 1);
  assert.equal((await db.stats()).cacheHits, 2);
  assert.equal(count.bili, 2, "reload checks metadata and subtitles afresh");
  assert.deepEqual(first.metrics, { apiCalls: 1, cacheHits: 0 });
  assert.deepEqual(third.metrics, { apiCalls: 1, cacheHits: 2 });
  await db.log({ type: "api-call", route: "unrelated-video" });
  assert.equal((await service.prepare(ref)).metrics.apiCalls, 1);
});
test("same-video requests share one in-flight job and concurrent videos queue in FIFO order", async () => {
  const gate1 = deferred();
  const started1 = deferred();
  const order = [];
  const ctx = await context();
  let calls = 0;
  const { service } = await fixture({
    bili: {
      load: async (input) => ({
        ...ctx,
        video: { ...ctx.video, page: input.page },
        video_key: `${ctx.video.bvid}:p${input.page}:${ctx.video.cid}`,
      }),
    },
    model: {
      analyze: async (currentCtx) => {
        calls++;
        order.push(currentCtx.video.page);
        if (currentCtx.video.page === 1) {
          started1.resolve();
          await gate1.promise;
        }
        return { labels: labels(currentCtx) };
      },
    },
  });
  const a = service.analyze(ref);
  const b = service.analyze(ref);
  assert.equal(a, b);
  await started1.promise;
  const page2 = service.analyze({ ...ref, page: 2 });
  await flush();
  assert.equal(calls, 1, "page 2 waits in FIFO queue while page 1 holds model resource");
  gate1.resolve();
  const [res1, res2, res3] = await Promise.all([a, b, page2]);
  assert.equal(res1.record.video.page, 1);
  assert.equal(res2.record.video.page, 1);
  assert.equal(res3.record.video.page, 2);
  assert.deepEqual(order, [1, 2]);
  assert.equal(calls, 2);
  assert.equal(service.resources.size, 0);
  assert.equal(service.inflight.size, 0);
});
test("context loads deduplicate independently", async () => {
  const gate = deferred();
  const ctx = await context();
  let calls = 0;
  const { service } = await fixture({
    bili: {
      load: async () => {
        calls++;
        await gate.promise;
        return ctx;
      },
    },
  });
  const a = service.load(ref);
  const b = service.load(ref);
  gate.resolve();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
});
test("failed forced analysis retains old cache and records billed error usage", async () => {
  const { service, db, ctx } = await fixture();
  await service.analyze(ref);
  const before = await db.get("records", cacheKey(ctx));
  service.model = {
    analyze: async () => {
      throw new AppError("OUTPUT", "合成错误", { usage: { promptTokens: 99 } });
    },
  };
  await assert.rejects(service.analyze(ref, { force: true }), { code: "OUTPUT" });
  assert.deepEqual(await db.get("records", cacheKey(ctx)), before);
  const job = await db.get("jobs", service.route(ref));
  assert.equal(job.status, "error");
  assert.equal(job.usage.promptTokens, 99);
  assert.equal((await db.stats()).apiCalls, 2);
});
test("consent and automatic-analysis setting gate model access", async () => {
  for (const settings of [
    { ...defaults, consent: false },
    { ...defaults, apiKey: "" },
    { ...defaults, autoAnalyze: false },
  ]) {
    const { service, count, db } = await fixture({ settings: async () => settings });
    await assert.rejects(service.analyze(ref, { automatic: true }));
    assert.equal(count.model, 0);
    assert.equal((await db.stats()).apiCalls, 0);
  }
});
test("changed transcript cannot consume stale cache, and cached boundaries are rederived", async () => {
  const { service, db, ctx, count } = await fixture();
  await service.analyze(ref);
  const record = await db.get("records", cacheKey(ctx));
  record.segments[0].end = 90;
  record.video.duration = 1;
  await db.put("records", record);
  const cached = await service.prepare(ref);
  assert.equal(cached.record.segments[0].end, 20);
  assert.equal(cached.record.video.duration, 100);
  const other = { ...ctx, transcript_sha256: "a".repeat(64) };
  service.bili.load = async () => other;
  assert.equal((await service.prepare(ref)).record, null);
  assert.equal(count.model, 1);
});
test("shared hit becomes local cache and shared failure allows explicit local analysis", async () => {
  const ctx = await context();
  const hit = await fixture({
    settings: async () => ({ ...defaults, sharedRead: true }),
    shared: { lookup: async () => sharedMatch(ctx) },
  });
  assert.equal((await hit.service.analyze(ref)).record.source, "shared");
  assert.equal(hit.count.model, 0);
  assert.equal((await hit.service.prepare(ref)).record.source, "local-cache");
  const failed = await fixture({
    settings: async () => ({ ...defaults, sharedRead: true }),
    shared: {
      lookup: async () => {
        throw new AppError("SHARED_NETWORK", "共享服务暂时不可用");
      },
    },
  });
  assert.match((await failed.service.prepare(ref)).warning, /共享服务/);
  assert.equal((await failed.service.analyze(ref)).record.source, "deepseek");
  assert.equal(failed.count.model, 1);
});

test("keyless cache mode applies shared and zero-ad records with model consent disabled", async () => {
  for (const zeroAds of [false, true]) {
    const ctx = await context();
    const remote = sharedMatch(ctx, zeroAds ? { segments: [] } : {});
    const f = await fixture({
      settings: async () => ({ ...defaults, apiKey: "", consent: false, sharedRead: true }),
      shared: {
        lookup: async () => remote,
        upload: () => assert.fail("Cache reads keep upload dormant"),
      },
    });
    const result = await f.service.prepare(ref);
    assert.equal(result.record.source, "shared");
    assert.equal(result.record.decisionMode, "confirmed");
    assert.equal(result.record.segments.length, zeroAds ? 0 : 1);
    assert.equal((await f.service.prepare(ref)).record.source, "local-cache");
    assert.equal(f.count.model, 0);
    assert.equal((await f.db.stats()).apiCalls, 0);
  }
});

test("BSBSB historical record hits with no subtitles, no API key and no ASR, and caches locally", async () => {
  let lookups = 0;
  let asrCalls = 0;
  const f = await fixture({
    settings: async () => ({
      ...defaults,
      apiKey: "",
      consent: false,
      sharedRead: true,
      asrEnabled: false,
    }),
    bili: {
      metadata: async () => ({ video }),
      load: async () => {
        throw new AppError("NO_SUBTITLE", "未获取到字幕");
      },
    },
    asr: {
      transcribe: async () => {
        asrCalls++;
        return assert.fail("BSBSB hit must not run ASR");
      },
    },
    shared: {
      lookup: async (ctx) => {
        lookups++;
        assert.equal(ctx.transcript_sha256, "");
        return sharedMatch(ctx, {
          skipSetId: 888,
          sharedSource: "bsbsb",
          sourceVersion: "bsbsb-2026-11-22",
          model: "bsbsb",
          priority: 25,
          tsha: null,
        });
      },
    },
  });
  const first = await f.service.prepare(ref);
  assert.equal(first.record.source, "shared");
  assert.equal(first.record.decisionMode, "confirmed");
  assert.equal(first.record.skipSetId, 888);
  assert.equal(first.record.sharedSource, "bsbsb");
  assert.equal(Object.hasOwn(first.record.segments[0], "confidence"), false);
  assert.equal(lookups, 1);
  assert.equal(asrCalls, 0);
  assert.equal(f.count.model, 0);

  // Reload hits local cache with 0 network lookups.
  const second = await f.service.prepare(ref);
  assert.equal(second.record.source, "local-cache");
  assert.equal(second.record.skipSetId, 888);
  assert.equal(lookups, 1);
});

test("exact-cid fallback reuses ASR shared records (with ads or official zero-ad) and bypasses on force analyze", async () => {
  const otherTsha = "c".repeat(64);
  for (const zeroAds of [false, true]) {
    let lookups = 0;
    let asrCalls = 0;
    const feedbackCalls = [];
    const f = await fixture({
      settings: async () => ({
        ...defaults,
        sharedRead: true,
        asrEnabled: true,
      }),
      bili: {
        metadata: async () => ({ video }),
        load: async () => {
          throw new AppError("NO_SUBTITLE", "未获取到字幕");
        },
      },
      asr: {
        transcribe: async () => {
          asrCalls++;
          return { cues: (await context()).cues };
        },
      },
      shared: {
        lookup: async (ctx) => {
          lookups++;
          if (ctx.transcript_sha256 === "") {
            return sharedMatch(ctx, {
              skipSetId: zeroAds ? 902 : 901,
              sharedSource: zeroAds ? "official" : "custom",
              sourceVersion: PROMPT_VERSION,
              model: zeroAds ? MODEL : "local-model",
              priority: zeroAds ? 30 : 20,
              tsha: otherTsha,
              cidFallback: true,
              ...(zeroAds ? { segments: [] } : {}),
            });
          }
          return null;
        },
        feedback: async (skipSetId) => {
          feedbackCalls.push(skipSetId);
          return { schema_version: 2, status: "recorded", skip_set_id: skipSetId };
        },
      },
    });
    const first = await f.service.prepare(ref);
    assert.equal(first.record.source, "shared");
    assert.equal((await f.db.get("records", first.record.key)).cidFallback, true);
    assert.equal(first.record.segments.length, zeroAds ? 0 : 1);
    assert.ok(first.record.key.endsWith(":cid"));
    assert.equal(asrCalls, 0);
    assert.equal(f.count.model, 0);

    // Reload hits local-cache under :cid without network lookup or ASR.
    const second = await f.service.prepare(ref);
    assert.equal(second.record.source, "local-cache");
    assert.equal(second.record.segments.length, zeroAds ? 0 : 1);
    assert.equal(lookups, 1);
    assert.equal(asrCalls, 0);

    if (!zeroAds) {
      await f.service.updateSegments(ref, {
        key: second.record.key,
        action: "dismiss",
        index: 0,
      });
      assert.deepEqual(feedbackCalls, [901]);
    }

    // Force re-analyze bypasses cid fallback and runs ASR + model.
    await f.service.analyze(ref, { force: true });
    assert.equal(asrCalls, 1);
    assert.equal(f.count.model, 1);
  }
});

test("dismissing a shared segment fires best-effort POST /v2/feedback once without breaking local dismiss", async () => {
  const ctx = await context();
  const feedbackCalls = [];
  let failFeedback = false;
  const f = await fixture({
    settings: async () => ({ ...defaults, apiKey: "", consent: false, sharedRead: true }),
    shared: {
      lookup: async () => sharedMatch(ctx, { skipSetId: 555 }),
      feedback: async (skipSetId) => {
        feedbackCalls.push(skipSetId);
        if (failFeedback) {
          throw new AppError("SHARED_NETWORK", "offline");
        }
        return { schema_version: 2, status: "recorded", skip_set_id: skipSetId };
      },
    },
  });
  const prepared = await f.service.prepare(ref);
  const dismissed = await f.service.updateSegments(ref, {
    key: prepared.record.key,
    action: "dismiss",
    index: 0,
  });
  assert.equal(dismissed.record.segments[0].dismissed, true);
  assert.deepEqual(feedbackCalls, [555]);
  // Restoring and dismissing again does not duplicate feedback.
  await f.service.updateSegments(ref, { key: prepared.record.key, action: "restore", index: 0 });
  await f.service.updateSegments(ref, { key: prepared.record.key, action: "dismiss", index: 0 });
  assert.deepEqual(feedbackCalls, [555]);

  // Network failure on feedback still persists local dismiss cleanly.
  failFeedback = true;
  const g = await fixture({
    settings: async () => ({ ...defaults, apiKey: "", consent: false, sharedRead: true }),
    shared: {
      lookup: async () => sharedMatch(ctx, { skipSetId: 556 }),
      feedback: async (skipSetId) => {
        feedbackCalls.push(skipSetId);
        throw new AppError("SHARED_NETWORK", "offline");
      },
    },
  });
  const p2 = await g.service.prepare(ref);
  const d2 = await g.service.updateSegments(ref, {
    key: p2.record.key,
    action: "dismiss",
    index: 0,
  });
  assert.equal(d2.record.segments[0].dismissed, true);
  assert.deepEqual(feedbackCalls, [555, 556]);
});

test("keyless cache miss and unavailable shared records remain cache-only results", async () => {
  const f = await fixture({
    settings: async () => ({ ...defaults, apiKey: "", consent: false, sharedRead: true }),
  });
  const miss = await f.service.prepare(ref);
  assert.equal(miss.record, null);
  assert.match(miss.notice, /线上暂无该视频缓存/);
  assert.equal(f.count.model, 0);
  f.service.shared.lookup = async () => ({ schemaVersion: 1, segments: [] });
  const invalid = await f.service.prepare(ref);
  assert.equal(invalid.record, null);
  assert.match(invalid.warning, /不匹配/);
  assert.equal((await f.db.all("records")).length, 0);
  assert.equal((await f.db.stats()).apiCalls, 0);
});
test("outbox retries keep idempotency and confirmed submissions are reused", async () => {
  const shared = new SharedClient();
  const { service, db } = await fixture({
    shared,
    settings: async () => ({
      ...defaults,
      sharedUpload: true,
      sharedBaseUrl: "https://cache.example.com",
    }),
  });
  const result = await service.analyze(ref);
  let calls = 0;
  shared.upload = async () => {
    calls++;
    if (calls === 1) {
      throw new AppError("SHARED_NETWORK", "暂时不可用");
    }
    return { schema_version: 1, status: "pending", submission_id: "one" };
  };
  await assert.rejects(service.upload(result.record.key));
  const failed = (await db.all("outbox"))[0];
  assert.equal(failed.status, "error");
  assert.equal((await service.upload(result.record.key)).submission_id, "one");
  assert.equal((await db.all("outbox"))[0].id, failed.id);
  await service.upload(result.record.key);
  assert.equal(calls, 2);
});
test("changing shared servers keeps separate receipts and stable per-payload HTTP keys", async () => {
  const shared = new SharedClient();
  let origin = "https://a.example.com";
  const { service, db } = await fixture({
    shared,
    settings: async () => ({ ...defaults, sharedUpload: true, sharedBaseUrl: origin }),
  });
  const result = await service.analyze(ref);
  const calls = [];
  shared.upload = async (candidate, settings) => {
    calls.push({ key: candidate.id, origin: settings.sharedBaseUrl });
    return { schema_version: 1, status: "pending", submission_id: settings.sharedBaseUrl };
  };
  assert.equal((await service.upload(result.record.key)).submission_id, "https://a.example.com");
  origin = "https://b.example.com";
  assert.equal((await service.upload(result.record.key)).submission_id, "https://b.example.com");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].key, calls[1].key);
  assert.equal((await db.all("outbox")).length, 2);
  origin = "https://a.example.com";
  assert.equal((await service.upload(result.record.key)).submission_id, "https://a.example.com");
  assert.equal(calls.length, 2);
});

test("manual record on TOO_LONG video survives refresh with zero subtitle or model calls", async () => {
  const longRef = { bvid: "BV1ZKWg6HEVv", page: 1 };
  let biliCalls = 0;
  let modelCalls = 0;
  const f = await fixture({
    bili: {
      metadata: async () => ({ video: { ...longRef, cid: 999, duration: 3600, title: "长视频" } }),
      load: async () => {
        biliCalls++;
        throw new AppError("TOO_LONG", "本版单次字幕上限为 12 万字符，请选择较短视频。");
      },
    },
    model: {
      analyze: async () => {
        modelCalls++;
        return { labels: labels(f.ctx) };
      },
    },
    settings: async () => ({
      ...defaults,
      autoAnalyze: true,
      sharedRead: true,
    }),
  });

  await assert.rejects(f.service.prepare(longRef), { code: "TOO_LONG" });
  assert.equal(biliCalls, 1);

  const created = await f.service.updateSegments(longRef, {
    key: "",
    action: "add",
    start: 60.4,
    end: 120.6,
    brand: "赞助品牌",
    duration: 3600,
    title: "长视频",
  });
  assert.equal(created.record.key, "manual:BV1ZKWg6HEVv:p1");
  assert.equal(created.record.source, "manual");
  assert.equal(created.record.segments[0].brand, "赞助品牌");

  // Refresh hits local manual record directly without loading subtitles or calling the model.
  const reloaded = await f.service.prepare(longRef);
  assert.equal(reloaded.record.source, "manual");
  assert.equal(reloaded.record.key, "manual:BV1ZKWg6HEVv:p1");
  assert.equal(reloaded.record.segments.length, 1);
  assert.equal(reloaded.record.segments[0].start, 60.4);
  assert.equal(reloaded.record.segments[0].end, 120.6);
  assert.equal(reloaded.warning, "");
  assert.equal(biliCalls, 1);
  assert.equal(modelCalls, 0);

  // Non-forced analyze also reuses the manual record with zero extra work.
  const cachedAnalyze = await f.service.analyze(longRef, { force: false, automatic: true });
  assert.equal(cachedAnalyze.job.stage, "cached");
  assert.equal(cachedAnalyze.record.source, "manual");
  assert.equal(biliCalls, 1);
  assert.equal(modelCalls, 0);

  // Explicit online refresh attempts load, falls back to manual record with warning.
  const online = await f.service.prepare(longRef, { preferShared: true });
  assert.equal(online.record.source, "manual");
  assert.match(online.warning, /12 万字符/);
  assert.equal(biliCalls, 2);

  // Forced re-analysis still surfaces TOO_LONG without destroying the saved manual record.
  await assert.rejects(f.service.analyze(longRef, { force: true, automatic: false }), {
    code: "TOO_LONG",
  });
  assert.ok(await f.db.get("records", "manual:BV1ZKWg6HEVv:p1"));
  assert.equal((await f.service.prepare(longRef)).record.source, "manual");
  assert.equal(modelCalls, 0);
});

test("normal video manual mark bypasses auto-analyze and yields to newer forced or shared results", async () => {
  const ctx = await context();
  let remote = null;
  const f = await fixture({
    settings: async () => ({ ...defaults, autoAnalyze: true, sharedRead: true }),
    shared: { lookup: async () => remote },
  });

  await f.service.updateSegments(ref, {
    action: "add",
    start: 30,
    end: 50,
    duration: ctx.video.duration,
    title: ctx.video.title,
  });
  const reloaded = await f.service.prepare(ref);
  assert.equal(reloaded.record.source, "manual");
  assert.equal(reloaded.record.segments[0].brand, "");
  assert.equal(reloaded.record.segments[0].reason, "用户手动标记");
  assert.equal(f.count.bili, 0);
  assert.equal(f.count.model, 0);

  const nonForced = await f.service.analyze(ref, { force: false, automatic: true });
  assert.equal(nonForced.record.source, "manual");
  assert.equal(f.count.bili, 0);
  assert.equal(f.count.model, 0);

  // Explicit online refresh upgrades when a shared match exists.
  remote = sharedMatch(ctx);
  const upgraded = await f.service.prepare(ref, { preferShared: true });
  assert.equal(upgraded.record.source, "shared");
  assert.equal((await f.service.prepare(ref)).record.source, "local-cache");

  // Forced re-analysis supersedes manual record on subsequent reload.
  const f2 = await fixture({ settings: async () => ({ ...defaults, autoAnalyze: true }) });
  await f2.service.updateSegments(ref, {
    action: "add",
    start: 30,
    end: 50,
    duration: ctx.video.duration,
  });
  const forced = await f2.service.analyze(ref, { force: true, automatic: false });
  assert.equal(forced.record.source, "deepseek");
  assert.equal(f2.count.model, 1);
  const afterForced = await f2.service.prepare(ref);
  assert.equal(afterForced.record.source, "local-cache");
  assert.equal(afterForced.record.key, forced.record.key);
});

test("manual edits, dismissals, additions and deletions on AI records survive page refresh", async () => {
  const f = await fixture();
  const analyzed = await f.service.analyze(ref);
  assert.equal(analyzed.record.segments.length, 1);

  await f.service.updateSegments(ref, {
    key: analyzed.record.key,
    action: "dismiss",
    index: 0,
  });
  await f.service.updateSegments(ref, {
    key: analyzed.record.key,
    action: "add",
    start: 50.2,
    end: 70.8,
    brand: "新增赞助",
  });
  await f.service.updateSegments(ref, {
    key: analyzed.record.key,
    action: "edit",
    index: 1,
    start: 51.5,
    end: 72.1,
    brand: "微调后品牌",
  });

  const reloaded = await f.service.prepare(ref);
  assert.equal(reloaded.record.source, "local-cache");
  assert.equal(reloaded.record.segments.length, 2);
  assert.equal(reloaded.record.segments[0].dismissed, true);
  assert.equal(reloaded.record.segments[1].start, 51.5);
  assert.equal(reloaded.record.segments[1].end, 72.1);
  assert.equal(reloaded.record.segments[1].brand, "微调后品牌");
  assert.equal(reloaded.record.segments[1].manual, true);

  // Deleting a segment on an AI record persists across reload.
  await f.service.updateSegments(ref, {
    key: analyzed.record.key,
    action: "delete",
    index: 0,
  });
  const afterDelete = await f.service.prepare(ref);
  assert.equal(afterDelete.record.segments.length, 1);
  assert.equal(afterDelete.record.segments[0].brand, "微调后品牌");
});

test("manual records survive NO_SUBTITLE (ASR on/off), SHORT_VIDEO and isolate multi-P routes", async () => {
  for (const mode of ["NO_SUBTITLE_ASR_OFF", "NO_SUBTITLE_ASR_ON", "SHORT_VIDEO"]) {
    const v = {
      bvid: "BV1pFUDBKE8Y",
      page: 1,
      cid: 222,
      duration: mode === "SHORT_VIDEO" ? 60 : 300,
      title: mode,
      part: "P1",
    };
    let biliLoads = 0;
    const f = await fixture({
      bili: {
        metadata: async (input) => ({
          video: { ...v, page: input.page, cid: 222 + input.page, part: `P${input.page}` },
        }),
        load: async () => {
          biliLoads++;
          throw new AppError("NO_SUBTITLE", "未获取到字幕");
        },
      },
      asr: mode === "NO_SUBTITLE_ASR_ON" ? { transcribe: async () => ({ cues: [] }) } : null,
      settings: async () => ({
        ...defaults,
        asrEnabled: mode === "NO_SUBTITLE_ASR_ON",
        shortVideoExempt: mode === "SHORT_VIDEO",
        shortVideoMinutes: 2,
      }),
    });
    const p1 = { bvid: v.bvid, page: 1 };
    const p2 = { bvid: v.bvid, page: 2 };
    await f.service.updateSegments(p1, {
      action: "add",
      start: 10,
      end: 25,
      duration: v.duration,
      title: mode,
    });
    const r1 = await f.service.prepare(p1);
    assert.equal(r1.record.source, "manual", mode);
    assert.equal(r1.exempt, false, mode);
    assert.equal(r1.asrRequired, false, mode);
    assert.equal(biliLoads, 0, mode);

    // Multi-P isolation: p2 does not inherit p1's manual record.
    if (mode === "NO_SUBTITLE_ASR_OFF") {
      await assert.rejects(f.service.prepare(p2), { code: "NO_SUBTITLE" });
    } else {
      const r2 = await f.service.prepare(p2);
      assert.equal(r2.record, null, mode);
    }
  }
});

test("aborting a queued FIFO waiter removes it cleanly without interrupting active or later waiters", async () => {
  const gate1 = deferred();
  const started1 = deferred();
  const ctx = await context();
  const order = [];
  const { service } = await fixture({
    bili: {
      load: async (input) => ({
        ...ctx,
        video: { ...ctx.video, page: input.page },
        video_key: `${ctx.video.bvid}:p${input.page}:${ctx.video.cid}`,
      }),
    },
    model: {
      analyze: async (currentCtx) => {
        order.push(currentCtx.video.page);
        if (currentCtx.video.page === 1) {
          started1.resolve();
          await gate1.promise;
        }
        return { labels: labels(currentCtx) };
      },
    },
  });
  const p1 = service.analyze({ ...ref, page: 1 });
  await started1.promise;
  const p2 = service.analyze({ ...ref, page: 2 });
  const p3 = service.analyze({ ...ref, page: 3 });
  await flush();
  assert.equal(service.abort({ ...ref, page: 2 }), true);
  await assert.rejects(p2, { code: "CANCELLED" });
  gate1.resolve();
  const [r1, r3] = await Promise.all([p1, p3]);
  assert.equal(r1.record.video.page, 1);
  assert.equal(r3.record.video.page, 3);
  assert.deepEqual(order, [1, 3]);
  assert.equal(service.resources.size, 0);
  assert.equal(service.resourceQueues.size, 0);
});

test("BilibiliClient.load aborts mid-fetch with CANCELLED and leaves no leaked locks", async () => {
  const fetchStarted = deferred();
  let aborted = false;
  const bili = new BilibiliClient(async (_url, init) => {
    fetchStarted.resolve();
    return new Promise((_resolve, reject) => {
      const onAbort = () => {
        aborted = true;
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      };
      if (init.signal?.aborted) {
        onAbort();
        return;
      }
      init.signal?.addEventListener("abort", onAbort, { once: true });
    });
  });
  const { service } = await fixture({ bili });
  const pending = service.analyze(ref);
  await fetchStarted.promise;
  assert.equal(service.abort(ref), true);
  await assert.rejects(pending, { code: "CANCELLED" });
  assert.equal(aborted, true);
  assert.equal(service.inflight.size, 0);
  assert.equal(service.loading.size, 0);
  assert.equal(service.resources.size, 0);
});
