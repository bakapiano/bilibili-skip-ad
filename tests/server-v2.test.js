import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCacheServer } from "../server/app.js";
import { normalizeIp } from "../server/config.js";
import { CacheStore } from "../server/store.js";
import {
  bvidPrefix,
  HttpError,
  validatePrefix,
  validateV2Feedback,
  validateV2Segments,
} from "../server/validation.js";

const SAMPLE_BVID = "BV1pFUDBKE8X";
const SAMPLE_TSHA = "a".repeat(64);

function sampleV2Payload(overrides = {}) {
  return {
    schema_version: 2,
    bvid: SAMPLE_BVID,
    cid: 34253507696,
    duration: 600,
    transcript_sha256: SAMPLE_TSHA,
    source: "official",
    source_version: "ad-cues-v6-json",
    model: "deepseek-flash",
    summary: "包含 1 段推广口播",
    segments: [[10.5, 42.25, "示例品牌", "口播推广"]],
    ...overrides,
  };
}

async function fixture(t, options = {}) {
  const store = new CacheStore(":memory:", { feedbackSalt: "test-feedback-salt" });
  const clock = { value: 1700000000000 };
  const server = createCacheServer({ store, now: () => clock.value, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const postJson = (pathname, body, headers = {}) =>
    fetch(`${origin}${pathname}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { store, clock, origin, postJson };
}

test("SQLite initializes WAL tuning pragmas and v2 tables/indexes", () => {
  const root = fileURLToPath(new URL("../.tmp/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(path.join(root, "server-v2-"));
  const filename = path.join(folder, "cache.sqlite");
  let store;
  try {
    store = new CacheStore(filename);
    assert.equal(store.db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
    assert.equal(store.db.prepare("PRAGMA synchronous").get().synchronous, 1);
    assert.equal(store.db.prepare("PRAGMA temp_store").get().temp_store, 2);
    assert.equal(store.db.prepare("PRAGMA cache_size").get().cache_size, -32000);
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    assert.ok(tables.includes("skip_sets"));
    assert.ok(tables.includes("skip_feedback"));
    assert.ok(tables.includes("records"));
    const indexes = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => row.name);
    assert.ok(indexes.includes("idx_skip_prefix"));
    assert.ok(indexes.includes("idx_skip_identity"));
  } finally {
    store?.close();
    rmSync(folder, { recursive: true });
  }
});

test("GET /v2/skip/:prefix4 validates prefix, returns empty cacheable buckets and honors ETag 304", async (t) => {
  const app = await fixture(t);
  for (const invalid of ["", "abc", "abcde", "ABCD", "000g", "0000?extra=1"]) {
    const response = await fetch(`${app.origin}/v2/skip/${invalid}`);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).schema_version, 2);
  }
  const empty = await fetch(`${app.origin}/v2/skip/0000`);
  assert.equal(empty.status, 200);
  assert.equal(
    empty.headers.get("cache-control"),
    "public, max-age=120, stale-while-revalidate=600",
  );
  const emptyEtag = empty.headers.get("etag");
  assert.ok(emptyEtag);
  assert.match(empty.headers.get("access-control-expose-headers"), /ETag/);
  assert.deepEqual(await empty.json(), {
    schema_version: 2,
    prefix: "0000",
    videos: {},
  });

  const notModified = await fetch(`${app.origin}/v2/skip/0000`, {
    headers: { "If-None-Match": emptyEtag },
  });
  assert.equal(notModified.status, 304);
  assert.equal(await notModified.text(), "");

  const weakMatch = await fetch(`${app.origin}/v2/skip/0000`, {
    headers: { "If-None-Match": `W/${emptyEtag}` },
  });
  assert.equal(weakMatch.status, 304);

  const head = await fetch(`${app.origin}/v2/skip/0000`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("etag"), emptyEtag);

  assert.equal((await fetch(`${app.origin}/v2/skip/0000`, { method: "OPTIONS" })).status, 204);
  assert.equal((await fetch(`${app.origin}/v2/skip/0000`, { method: "POST" })).status, 405);
});

test("POST /v2/segments accepts official and custom gateways, upserts idempotently and sorts by priority", async (t) => {
  const app = await fixture(t);
  const prefix = bvidPrefix(SAMPLE_BVID);

  const customRes = await app.postJson(
    "/v2/segments",
    sampleV2Payload({
      source: "custom",
      source_version: "custom-v1",
      model: "openai/gpt-4o-mini",
      segments: [[15, 45, "自定义品牌", "第三方模型识别"]],
    }),
  );
  assert.equal(customRes.status, 201);
  const customReceipt = await customRes.json();
  assert.equal(customReceipt.schema_version, 2);
  assert.equal(customReceipt.priority, 20);
  assert.equal(customReceipt.prefix, prefix);
  assert.equal(customReceipt.created, true);

  app.clock.value += 1000;
  const officialRes = await app.postJson("/v2/segments", sampleV2Payload());
  assert.equal(officialRes.status, 201);
  const officialReceipt = await officialRes.json();
  assert.equal(officialReceipt.priority, 30);

  // Insert a BSBSB row with transcript_sha256 = NULL to verify priority ordering & null tsha
  app.store.db
    .prepare(
      `
      INSERT INTO skip_sets(
        hash_prefix, bvid, cid, duration, transcript_sha256, source, source_version,
        model, priority, segments_json, summary, downvotes, active, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 'bsbsb', 'bsbsb-2026', 'bsbsb', 25, ?, '', 0, 1, ?)
    `,
    )
    .run(prefix, SAMPLE_BVID, 0, 600, JSON.stringify([[11, 41, "", "BSBSB"]]), app.clock.value);

  const bucketRes = await fetch(`${app.origin}/v2/skip/${prefix}`);
  assert.equal(bucketRes.status, 200);
  const etagBefore = bucketRes.headers.get("etag");
  const bucket = await bucketRes.json();
  assert.equal(bucket.schema_version, 2);
  assert.equal(bucket.prefix, prefix);
  const sets = bucket.videos[SAMPLE_BVID];
  assert.equal(sets.length, 3);
  assert.deepEqual(
    sets.map((item) => [item.source, item.priority, item.tsha]),
    [
      ["official", 30, SAMPLE_TSHA],
      ["bsbsb", 25, null],
      ["custom", 20, SAMPLE_TSHA],
    ],
  );
  assert.deepEqual(sets[0].s, [[10.5, 42.25, "示例品牌", "口播推广"]]);

  // Upsert same official identity (NO 409 conflict!) updates segments & bumps ETag
  app.clock.value += 1000;
  const updatedRes = await app.postJson(
    "/v2/segments",
    sampleV2Payload({
      summary: "更新后的识别结论",
      segments: [[12, 40, "示例品牌", "更精确起止时间"]],
    }),
  );
  assert.equal(updatedRes.status, 200);
  const updatedReceipt = await updatedRes.json();
  assert.equal(updatedReceipt.id, officialReceipt.id);
  assert.equal(updatedReceipt.created, false);

  const bucketAfter = await fetch(`${app.origin}/v2/skip/${prefix}`);
  assert.notEqual(bucketAfter.headers.get("etag"), etagBefore);
  const afterJson = await bucketAfter.json();
  assert.deepEqual(afterJson.videos[SAMPLE_BVID][0].s, [[12, 40, "示例品牌", "更精确起止时间"]]);
  assert.equal(afterJson.videos[SAMPLE_BVID][0].summary, "更新后的识别结论");

  // Zero-ad submission is valid
  app.clock.value += 1000;
  const zeroRes = await app.postJson(
    "/v2/segments",
    sampleV2Payload({
      bvid: "BV191Yr6bEYy",
      segments: [],
      summary: "无广告",
    }),
  );
  assert.equal(zeroRes.status, 201);
});

test("POST /v2/segments enforces rate limit, secret/URL rejection and segment invariants", async (t) => {
  const app = await fixture(t);
  assert.equal((await app.postJson("/v2/segments", sampleV2Payload())).status, 201);
  assert.equal((await app.postJson("/v2/segments", sampleV2Payload())).status, 429);

  const invalidPatches = [
    (p) => {
      p.schema_version = 1;
    },
    (p) => {
      p.bvid = "av12345";
    },
    (p) => {
      p.cid = 0;
    },
    (p) => {
      p.duration = 0;
    },
    (p) => {
      p.duration = 86401;
    },
    (p) => {
      p.transcript_sha256 = "not-a-hash";
    },
    (p) => {
      p.source = "bsbsb";
    },
    (p) => {
      p.source_version = "";
    },
    (p) => {
      p.model = "https://my-gateway.example/v1/chat";
    },
    (p) => {
      p.model = "http://127.0.0.1:8000";
    },
    (p) => {
      p.model = "sk-1234567890abcdef";
    },
    (p) => {
      p.model = "gpt-4o sk-secret";
    },
    (p) => {
      p.model = "Bearer-token";
    },
    (p) => {
      p.model = "x".repeat(121);
    },
    (p) => {
      p.summary = "x".repeat(2001);
    },
    (p) => {
      p.segments = [[20, 10, "品牌", "反转区间"]];
    },
    (p) => {
      p.segments = [[-1, 10, "品牌", "负时间"]];
    },
    (p) => {
      p.segments = [[10, 601, "品牌", "超出时长"]];
    },
    (p) => {
      p.segments = [
        [10, 30, "品牌", "段1"],
        [25, 45, "品牌", "重叠段2"],
      ];
    },
    (p) => {
      // Exact 50% total duration must be rejected (requires strictly < 0.5)
      p.segments = [[0, 300, "品牌", "过长广告"]];
    },
    (p) => {
      p.segments = [[10, 20, "", "空品牌"]];
    },
    (p) => {
      p.segments = [[10, 20, "品牌", ""]];
    },
    (p) => {
      p.extra = "unexpected";
    },
  ];
  for (const patch of invalidPatches) {
    const payload = sampleV2Payload();
    patch(payload);
    assert.throws(() => validateV2Segments(payload), HttpError);
  }
  assert.throws(() => validatePrefix("ZZZZ"), HttpError);
});

test("POST /v2/feedback deduplicates by hashed IP and auto-deactivates at 3 downvotes", async (t) => {
  const app = await fixture(t, { trustedProxies: [normalizeIp("127.0.0.1")] });
  const prefix = bvidPrefix(SAMPLE_BVID);
  const upload = await (
    await app.postJson("/v2/segments", sampleV2Payload(), { "X-Real-IP": "198.51.100.10" })
  ).json();
  const skipSetId = upload.id;

  const beforeEtag = (await fetch(`${app.origin}/v2/skip/${prefix}`)).headers.get("etag");

  // 1st downvote from IP 1
  const v1 = await app.postJson(
    "/v2/feedback",
    { skip_set_id: skipSetId, vote: "down" },
    { "X-Real-IP": "198.51.100.1" },
  );
  assert.equal(v1.status, 200);
  assert.deepEqual(await v1.json(), {
    schema_version: 2,
    status: "recorded",
    skip_set_id: skipSetId,
    counted: true,
    downvotes: 1,
    active: true,
  });

  // Duplicate downvote from same IP 1 (after rate-limit interval) is deduplicated
  app.clock.value += 1000;
  const dup = await app.postJson(
    "/v2/feedback",
    { schema_version: 2, skip_set_id: skipSetId, vote: "down" },
    { "X-Real-IP": "198.51.100.1" },
  );
  assert.equal(dup.status, 200);
  assert.deepEqual(await dup.json(), {
    schema_version: 2,
    status: "recorded",
    skip_set_id: skipSetId,
    counted: false,
    downvotes: 1,
    active: true,
  });

  // Ensure raw IP is NEVER stored in skip_feedback
  const feedbackRows = app.store.db.prepare("SELECT ip_hash FROM skip_feedback").all();
  assert.equal(feedbackRows.length, 1);
  assert.match(feedbackRows[0].ip_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(feedbackRows[0].ip_hash, "198.51.100.1");

  // 2nd downvote from IP 2 via natural identity
  const v2 = await app.postJson(
    "/v2/feedback",
    {
      bvid: SAMPLE_BVID,
      cid: 34253507696,
      source: "official",
      source_version: "ad-cues-v6-json",
      vote: "down",
    },
    { "X-Real-IP": "198.51.100.2" },
  );
  assert.equal(v2.status, 200);
  assert.equal((await v2.json()).downvotes, 2);

  // 3rd downvote from IP 3 deactivates skip_set
  const v3 = await app.postJson(
    "/v2/feedback",
    { skip_set_id: skipSetId, vote: "down" },
    { "X-Real-IP": "198.51.100.3" },
  );
  assert.equal(v3.status, 200);
  assert.deepEqual(await v3.json(), {
    schema_version: 2,
    status: "recorded",
    skip_set_id: skipSetId,
    counted: true,
    downvotes: 3,
    active: false,
  });

  // Bucket no longer serves deactivated skip_set and ETag changed
  const afterRes = await fetch(`${app.origin}/v2/skip/${prefix}`);
  assert.notEqual(afterRes.headers.get("etag"), beforeEtag);
  assert.deepEqual((await afterRes.json()).videos, {});

  // Re-submitting deactivated exact identity returns 410 REVOKED
  app.clock.value += 1000;
  const revokedRes = await app.postJson("/v2/segments", sampleV2Payload(), {
    "X-Real-IP": "198.51.100.10",
  });
  assert.equal(revokedRes.status, 410);
  assert.equal((await revokedRes.json()).error.code, "REVOKED");

  // Unknown skip_set_id returns 404
  const missing = await app.postJson(
    "/v2/feedback",
    { skip_set_id: 999999, vote: "down" },
    { "X-Real-IP": "198.51.100.4" },
  );
  assert.equal(missing.status, 404);

  // Invalid feedback payloads rejected
  assert.throws(() => validateV2Feedback({ skip_set_id: skipSetId, vote: "up" }), HttpError);
  assert.throws(() => validateV2Feedback({ skip_set_id: 0, vote: "down" }), HttpError);
});

test("public /v1/stats and /v1/badges exclude only-bsbsb sets while /v2/skip still serves them", async (t) => {
  const app = await fixture(t);
  const bvidA = "BV11H4y1c7gh";
  const bvidB = "BV191Yr6bEYy";
  const insertBsbsb = app.store.db.prepare(
    `
    INSERT INTO skip_sets(
      hash_prefix, bvid, cid, duration, transcript_sha256, source, source_version,
      model, priority, segments_json, summary, downvotes, active, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 'bsbsb', 'bsbsb-2026-11-22', 'bsbsb', ?, ?, '', 0, 1, ?)
  `,
  );
  insertBsbsb.run(
    bvidPrefix(bvidA),
    bvidA,
    111111,
    600,
    25,
    JSON.stringify([[10, 70, "", "BSBSB locked"]]),
    app.clock.value,
  );
  insertBsbsb.run(
    bvidPrefix(bvidB),
    bvidB,
    222222,
    400,
    10,
    JSON.stringify([[20, 50, "", "BSBSB unlocked"]]),
    app.clock.value + 1000,
  );

  const stats = await (await fetch(`${app.origin}/v1/stats`)).json();
  assert.equal(stats.cached_videos, 0);
  assert.equal(stats.cached_parts, 0);
  assert.equal(stats.cached_records, 0);
  assert.equal(stats.ad_segments, 0);
  assert.equal(stats.saved_seconds, 0);

  const badges = await Promise.all(
    ["videos", "segments", "saved-time"].map(async (metric) =>
      (await fetch(`${app.origin}/v1/badges/${metric}`)).json(),
    ),
  );
  assert.deepEqual(
    badges.map((badge) => [badge.label, badge.message, badge.color]),
    [
      ["缓存视频", "0 个", "fb7299"],
      ["广告片段", "0 段", "f59e0b"],
      ["节省时间", "0 秒", "10b981"],
    ],
  );

  // Historical BSBSB sets remain directly readable through /v2/skip/:prefix4
  const bucket = await (await fetch(`${app.origin}/v2/skip/${bvidPrefix(bvidA)}`)).json();
  assert.equal(bucket.videos[bvidA].length, 1);
  assert.equal(bucket.videos[bvidA][0].source, "bsbsb");
  assert.equal(bucket.videos[bvidA][0].priority, 25);
});

test("public /v1/stats deduplicates migrated legacy records and counts mixed official/custom while excluding bsbsb with zero temp B-trees", async (t) => {
  const app = await fixture(t, { trustedProxies: [normalizeIp("127.0.0.1")] });
  const plan = app.store.db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT id, bvid, cid, source, source_version, transcript_sha256, priority, segments_json, updated_at FROM skip_sets WHERE active = 1 AND source IN ('official', 'custom') ORDER BY bvid, cid",
    )
    .all()
    .map((row) => row.detail)
    .join(" | ");
  assert.doesNotMatch(plan, /TEMP B-TREE/i);
  assert.match(plan, /idx_skip_own_bvid/);

  // 1) Legacy v1 record + its migrated official skip_sets copy must NOT double-count
  const legacyBvid = "BV1pFUDBKE8X";
  const legacyCid = 34253507696;
  const legacyTsha = "b".repeat(64);
  app.store.db
    .prepare(
      "INSERT INTO records(cache_key, id, request_hash, payload, created_at, active) VALUES (?, ?, ?, ?, ?, 1)",
    )
    .run(
      `${legacyBvid}:p1:${legacyCid}:${legacyTsha}:deepseek-flash:ad-cues-v6-json`,
      "11111111-1111-1111-1111-111111111111",
      "c".repeat(64),
      JSON.stringify({
        video: { bvid: legacyBvid, page: 1, cid: legacyCid, duration: 600 },
        transcript_sha256: legacyTsha,
        prompt_version: "ad-cues-v6-json",
        segments: [{ start: 10, end: 40 }],
      }),
      app.clock.value,
    );
  app.store.db
    .prepare(
      `
      INSERT INTO skip_sets(
        hash_prefix, bvid, cid, duration, transcript_sha256, source, source_version,
        model, priority, segments_json, summary, downvotes, active, updated_at
      ) VALUES (?, ?, ?, 600, ?, 'official', 'ad-cues-v6-json', 'deepseek-flash', 30, ?, 'migrated', 0, 1, ?)
    `,
    )
    .run(
      bvidPrefix(legacyBvid),
      legacyBvid,
      legacyCid,
      legacyTsha,
      JSON.stringify([[10, 40, "旧品牌", "旧理由"]]),
      app.clock.value,
    );

  const migratedOnly = await (await fetch(`${app.origin}/v1/stats`)).json();
  assert.equal(migratedOnly.cached_videos, 1);
  assert.equal(migratedOnly.cached_parts, 1);
  assert.equal(migratedOnly.cached_records, 1);
  assert.equal(migratedOnly.ad_segments, 1);
  assert.equal(migratedOnly.saved_seconds, 30);

  // 2) Add mixed v2 official + v2 custom (same part & new video) + bsbsb (same part & new video)
  const customVideoBvid = "BV191Yr6bEYy";
  const officialUpload = await (
    await app.postJson(
      "/v2/segments",
      sampleV2Payload({
        bvid: customVideoBvid,
        cid: 555001,
        duration: 500,
        source: "official",
        segments: [[10.5, 42.25, "自有品牌", "官方识别"]],
      }),
      { "X-Real-IP": "198.51.100.1" },
    )
  ).json();

  const customSamePart = await (
    await app.postJson(
      "/v2/segments",
      sampleV2Payload({
        bvid: customVideoBvid,
        cid: 555001,
        duration: 500,
        source: "custom",
        source_version: "custom-v1",
        model: "openai/gpt-4o-mini",
        segments: [[20, 40, "自定义品牌", "第三方识别"]],
      }),
      { "X-Real-IP": "198.51.100.2" },
    )
  ).json();
  assert.equal(customSamePart.priority, 20);

  // BSBSB on same (bvid, cid) AND on a third distinct BSBSB-only video must both be excluded
  const bsbsbOnlyBvid = "BV11H4y1c7gh";
  const insertBsbsb = app.store.db.prepare(
    `
    INSERT INTO skip_sets(
      hash_prefix, bvid, cid, duration, transcript_sha256, source, source_version,
      model, priority, segments_json, summary, downvotes, active, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 'bsbsb', 'bsbsb-2026-11-22', 'bsbsb', 25, ?, '', 0, 1, ?)
  `,
  );
  insertBsbsb.run(
    bvidPrefix(customVideoBvid),
    customVideoBvid,
    555001,
    500,
    JSON.stringify([[5, 105, "", "BSBSB"]]),
    app.clock.value + 5000,
  );
  insertBsbsb.run(
    bvidPrefix(bsbsbOnlyBvid),
    bsbsbOnlyBvid,
    999001,
    300,
    JSON.stringify([[20, 50, "", "BSBSB"]]),
    app.clock.value + 6000,
  );

  // Totals: legacy (30s) + official (31.75s, winning over custom 20s) = 2 videos, 2 parts, 3 own records, 2 segments, 61.75s
  const stats1 = await (await fetch(`${app.origin}/v1/stats`)).json();
  assert.equal(stats1.cached_videos, 2);
  assert.equal(stats1.cached_parts, 2);
  assert.equal(stats1.cached_records, 3);
  assert.equal(stats1.ad_segments, 2);
  assert.equal(stats1.saved_seconds, 61.75);

  const badges = await Promise.all(
    ["videos", "segments", "saved-time"].map(async (metric) =>
      (await fetch(`${app.origin}/v1/badges/${metric}`)).json(),
    ),
  );
  assert.deepEqual(
    badges.map((badge) => [badge.label, badge.message, badge.color]),
    [
      ["缓存视频", "2 个", "fb7299"],
      ["广告片段", "2 段", "f59e0b"],
      ["节省时间", "1.0 分钟", "10b981"],
    ],
  );

  // Revoking official on customVideoBvid falls back to custom (20s), NOT bsbsb (100s) -> 30s + 20s = 50s
  app.store.revokeV2(officialUpload.id, app.clock.value + 7000);
  const stats2 = await (await fetch(`${app.origin}/v1/stats`)).json();
  assert.equal(stats2.cached_videos, 2);
  assert.equal(stats2.cached_parts, 2);
  assert.equal(stats2.cached_records, 2);
  assert.equal(stats2.saved_seconds, 50);

  // Revoking custom too leaves only legacy (30s) — bsbsb on the same part is still excluded from stats,
  // while /v2/skip/:prefix4 still serves the active bsbsb set!
  app.store.revokeV2(customSamePart.id, app.clock.value + 8000);
  const stats3 = await (await fetch(`${app.origin}/v1/stats`)).json();
  assert.equal(stats3.cached_videos, 1);
  assert.equal(stats3.cached_parts, 1);
  assert.equal(stats3.cached_records, 1);
  assert.equal(stats3.saved_seconds, 30);

  const bsbsbBucket = await (
    await fetch(`${app.origin}/v2/skip/${bvidPrefix(customVideoBvid)}`)
  ).json();
  assert.equal(bsbsbBucket.videos[customVideoBvid].length, 1);
  assert.equal(bsbsbBucket.videos[customVideoBvid][0].source, "bsbsb");
});
