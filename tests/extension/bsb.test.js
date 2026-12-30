import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BsbClient,
  bsbOrigin,
  bsbSubmissionFingerprint,
  generateBsbUserId,
  validBsbUserId,
} from "../../extension/lib/bsb.js";
import { selectV2Match } from "../../extension/lib/providers-v2.js";
import { findRecord } from "../../extension/lib/service-cache.js";
import { hash } from "../../extension/lib/core.js";
import { DEFAULT_SETTINGS } from "../../extension/lib/constants.js";
import { context as makeContext } from "./fixtures.js";

function makeMemoryDb() {
  const rows = new Map();
  return {
    get: async (_store, key) => rows.get(key) || null,
    put: async (_store, value) => {
      rows.set(value.key, value);
    },
    remove: async (_store, key) => {
      rows.delete(key);
    },
    all: async () => [...rows.values()],
    log: async () => {},
    stats: async () => ({}),
    clearRecords: async () => {
      rows.clear();
    },
  };
}

test("BSB origin, user ID and submission fingerprint helpers validate strictly", async () => {
  assert.equal(bsbOrigin("https://bsb.prts.cc"), "https://bsb.prts.cc");
  assert.equal(bsbOrigin("https://bsb.mugendaimewtype.com/"), "https://bsb.mugendaimewtype.com");
  assert.equal(bsbOrigin(""), "");
  for (const invalid of [
    "http://bsb.prts.cc",
    "https://bsb.prts.cc:8443",
    "https://bsb.prts.cc/api",
    "https://127.0.0.1",
    "https://user:pass@bsb.prts.cc",
  ]) {
    assert.throws(() => bsbOrigin(invalid), { code: "SETTINGS" });
  }

  const generated = generateBsbUserId();
  assert.equal(generated.length, 36);
  assert.equal(validBsbUserId(generated), true);
  assert.equal(validBsbUserId("short-id"), false);
  assert.equal(validBsbUserId(`${generated} extra`), false);

  const fpA = await bsbSubmissionFingerprint("BV1pFUDBKE8X", 123, [
    { start: 60, end: 90, category: "sponsor" },
    { start: 10, end: 25, category: "selfpromo" },
  ]);
  const fpB = await bsbSubmissionFingerprint("BV1pFUDBKE8X", 123, [
    { start: 10, end: 25, category: "selfpromo" },
    { start: 60, end: 90, category: "sponsor" },
  ]);
  assert.equal(fpA, fpB);
});

test("BsbClient.lookup fetches prefix buckets, filters sponsor skip segments and degrades silently", async () => {
  const ctx = await makeContext();
  const prefix = (await hash(ctx.video.bvid)).slice(0, 4);
  const calls = [];
  const client = new BsbClient(
    async (url) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify([
          {
            videoID: ctx.video.bvid,
            segments: [
              {
                cid: String(ctx.video.cid),
                category: "sponsor",
                actionType: "skip",
                segment: [20, 40],
                votes: 2,
              },
              {
                cid: String(ctx.video.cid),
                category: "sponsor",
                actionType: "skip",
                segment: [35, 50],
                votes: 1,
              },
              {
                cid: String(ctx.video.cid),
                category: "selfpromo",
                actionType: "skip",
                segment: [60, 75],
                votes: 5,
              },
              {
                cid: String(ctx.video.cid),
                category: "sponsor",
                actionType: "skip",
                segment: [80, 95],
                votes: -2,
              },
              {
                cid: "99999999",
                category: "sponsor",
                actionType: "skip",
                segment: [100, 120],
                votes: 3,
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    async () => true,
  );

  const hit = await client.lookup(ctx, {
    ...DEFAULT_SETTINGS,
    bsbRead: true,
    bsbServerUrl: "https://bsb.prts.cc",
  });
  assert.equal(
    calls[0],
    `https://bsb.prts.cc/api/skipSegments/${prefix}?category=sponsor&actionType=skip`,
  );
  assert.equal(hit.sharedSource, "bsb-live");
  assert.equal(hit.priority, 100);
  assert.deepEqual(hit.segments, [
    { start: 20, end: 50, brand: "赞助广告", reason: "空降助手社区标记" },
  ]);

  const corsFirst = new BsbClient(
    async (url) => {
      if (String(url).startsWith("https://bsb.prts.cc/")) {
        throw new Error("primary timeout");
      }
      return new Response(
        JSON.stringify([
          {
            videoID: ctx.video.bvid,
            segments: [
              {
                cid: String(ctx.video.cid),
                category: "sponsor",
                actionType: "skip",
                segment: [20, 50],
                votes: 1,
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    async () => false,
  );
  const failoverHit = await corsFirst.lookup(ctx, {
    ...DEFAULT_SETTINGS,
    bsbRead: true,
    bsbServerUrl: "https://bsb.prts.cc",
  });
  assert.equal(failoverHit.sharedSource, "bsb-live");
  assert.deepEqual(failoverHit.segments, [
    { start: 20, end: 50, brand: "赞助广告", reason: "空降助手社区标记" },
  ]);

  // Hedged lookup: slow primary (> 1.5s) races against fast secondary primary node.
  const hedgedClient = new BsbClient(
    async (url) => {
      if (String(url).startsWith("https://bsb.prts.cc/")) {
        await new Promise((r) => setTimeout(r, 2000));
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify([
          {
            videoID: ctx.video.bvid,
            segments: [
              {
                cid: String(ctx.video.cid),
                category: "sponsor",
                actionType: "skip",
                segment: [20, 50],
                votes: 2,
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    async () => false,
  );
  const hedgedStart = Date.now();
  const hedgedHit = await hedgedClient.lookup(ctx, {
    ...DEFAULT_SETTINGS,
    bsbRead: true,
    bsbServerUrl: "https://bsb.prts.cc",
  });
  assert.equal(hedgedHit.sharedSource, "bsb-live");
  assert.ok(Date.now() - hedgedStart < 1950, "expected hedged backup to beat slow primary");

  const offline = new BsbClient(
    async () => {
      throw new Error("network down");
    },
    async () => true,
  );
  assert.equal(await offline.lookup(ctx, { ...DEFAULT_SETTINGS, bsbRead: true }), null);
});

test("BsbClient.submitSegments validates payload, enforces permission and maps status codes", async () => {
  const userId = generateBsbUserId();
  let nextStatus = 200;
  let lastRequest = null;
  const client = new BsbClient(
    async (url, init) => {
      lastRequest = { url: String(url), init, body: JSON.parse(init.body) };
      if (nextStatus === 200) {
        return new Response(
          JSON.stringify([{ UUID: "uuid-1", category: "sponsor", segment: [10, 30] }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("err", { status: nextStatus });
    },
    async () => true,
  );

  const settings = {
    ...DEFAULT_SETTINGS,
    bsbServerUrl: "https://bsb.prts.cc",
    bsbUserId: userId,
  };
  const input = {
    bvid: "BV1pFUDBKE8X",
    cid: 123456,
    duration: 300,
    segments: [
      { start: 10, end: 30, category: "sponsor" },
      { start: 60, end: 80, category: "selfpromo" },
    ],
  };

  const receipt = await client.submitSegments(input, settings);
  assert.equal(receipt.count, 2);
  assert.deepEqual(receipt.uuids, ["uuid-1"]);
  assert.equal(lastRequest.url, "https://bsb.prts.cc/api/skipSegments");
  assert.equal(lastRequest.init.method, "POST");
  assert.equal(lastRequest.init.credentials, "omit");
  assert.equal(lastRequest.body.videoID, "BV1pFUDBKE8X");
  assert.equal(lastRequest.body.cid, "123456");
  assert.equal(lastRequest.body.userID, userId);
  assert.equal(lastRequest.body.segments[0].description, "");
  assert.equal(lastRequest.body.segments[1].category, "selfpromo");

  for (const [status, code] of [
    [409, "BSB_DUPLICATE"],
    [403, "BSB_REJECTED"],
    [429, "BSB_RATE_LIMIT"],
    [400, "BSB_BAD_REQUEST"],
  ]) {
    nextStatus = status;
    await assert.rejects(client.submitSegments(input, settings), { code });
  }

  const corsSubmit = new BsbClient(
    async () =>
      new Response(JSON.stringify([{ UUID: "uuid-cors" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    async () => false,
  );
  const corsReceipt = await corsSubmit.submitSegments(input, settings);
  assert.deepEqual(corsReceipt.uuids, ["uuid-cors"]);

  const corsBlocked = new BsbClient(
    async () => {
      throw new TypeError("Failed to fetch");
    },
    async () => false,
  );
  await assert.rejects(corsBlocked.submitSegments(input, settings), { code: "BSB_PERMISSION" });

  const networkDown = new BsbClient(
    async () => {
      throw new TypeError("Failed to fetch");
    },
    async () => true,
  );
  await assert.rejects(networkDown.submitSegments(input, settings), { code: "BSB_NETWORK" });
});

test("bsb-live takes priority over official, bsbsb and custom entries", async () => {
  const ctx = await makeContext();
  const matched = selectV2Match(
    [
      {
        id: 1,
        cid: ctx.video.cid,
        duration: ctx.video.duration,
        source: "official",
        source_version: "v1",
        model: "deepseek-flash",
        priority: 80,
        tsha: ctx.transcript_sha256,
        summary: "official",
        s: [],
      },
      {
        id: 2,
        cid: ctx.video.cid,
        duration: ctx.video.duration,
        source: "bsb-live",
        source_version: "bsb-api-v1",
        model: "bsb-community",
        priority: 100,
        tsha: null,
        summary: "bsb",
        s: [[10, 25, "赞助广告", "空降助手社区标记"]],
      },
    ],
    ctx.video,
    ctx.transcript_sha256,
  );
  assert.equal(matched.source, "bsb-live");

  const db = makeMemoryDb();
  const svc = {
    db,
    settings: async () => ({ ...DEFAULT_SETTINGS, bsbRead: true, sharedRead: true }),
    twoTier: false,
    localOnly: false,
    promptVersion: "v1",
    validate: (_c, l) => ({ summary: l.summary, segments: [] }),
    route: (v) => `${v.bvid}:p${v.page}`,
    bsb: {
      lookup: async () => ({
        schemaVersion: 2,
        skipSetId: null,
        sharedSource: "bsb-live",
        sourceVersion: "bsb-api-v1",
        model: "bsb-community",
        priority: 100,
        tsha: null,
        summary: "空降助手社区实时赞助标记",
        segments: [{ start: 10, end: 25, brand: "赞助广告", reason: "空降助手社区标记" }],
      }),
    },
    shared: {
      lookup: async () => ({
        schemaVersion: 2,
        skipSetId: 9,
        sharedSource: "official",
        sourceVersion: "v1",
        model: "deepseek-flash",
        priority: 80,
        tsha: ctx.transcript_sha256,
        summary: "official",
        segments: [{ start: 30, end: 40, brand: "其他", reason: "official" }],
      }),
    },
  };
  const found = await findRecord(svc, ctx, true, false);
  assert.equal(found.record.source, "bsb-live");
  assert.equal(found.record.segments[0].start, 10);
});

test("Chrome background auto-initializing bsbUserId never writes secrets into stored settings", async () => {
  const { IDBFactory } = await import("fake-indexeddb");
  const original = {
    chrome: globalThis.chrome,
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
  };
  const stored = {
    settings: { ...DEFAULT_SETTINGS, bsbUserId: "" },
    settingsVersion: 2,
    deepseekKey: "sk-test-secret-do-not-leak-123456",
    sharedToken: "tok-test-secret-do-not-leak",
    asrApiSecret: { base: "https://asr.example.com/v1", key: "asr-secret-do-not-leak" },
  };
  const listeners = [];
  globalThis.indexedDB = new IDBFactory();
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  globalThis.chrome = {
    runtime: {
      id: "test-ext-bsb",
      getURL: (p) => `chrome-extension://test-ext-bsb/${p}`,
      openOptionsPage: async () => {},
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) {
            if (Object.hasOwn(stored, key)) {
              out[key] = structuredClone(stored[key]);
            }
          }
          return out;
        },
        set: async (patch) => {
          for (const [key, value] of Object.entries(patch)) {
            stored[key] = structuredClone(value);
          }
        },
      },
      session: { setAccessLevel: async () => {} },
    },
    permissions: { contains: async () => false },
    tabs: {
      onRemoved: { addListener() {} },
      query: async () => [],
      get: async () => ({ id: 1, url: "https://www.bilibili.com/video/BV1pFUDBKE8X" }),
      sendMessage: async () => {},
    },
  };
  try {
    await import("../../extension/background.js?bsb-secret-check=1");
    const uiSender = {
      id: "test-ext-bsb",
      url: "chrome-extension://test-ext-bsb/options.html",
    };
    const response = await new Promise((resolve) => {
      listeners[0]({ type: "GET_SETTINGS" }, uiSender, resolve);
    });
    assert.equal(response.ok, true);
    assert.match(response.data.bsbUserId, /^[a-f0-9]{36}$/);
    assert.equal(stored.settings.bsbUserId, response.data.bsbUserId);
    for (const forbidden of [
      "apiKey",
      "asrApiKey",
      "sharedToken",
      "deepseekKey",
      "gatewaySecret",
      "asrApiSecret",
    ]) {
      assert.equal(
        Object.hasOwn(stored.settings, forbidden),
        false,
        `secret field ${forbidden} must not be written into stored settings`,
      );
    }
    const serialized = JSON.stringify(stored.settings);
    assert.ok(!serialized.includes("sk-test-secret-do-not-leak-123456"));
    assert.ok(!serialized.includes("tok-test-secret-do-not-leak"));
    assert.ok(!serialized.includes("asr-secret-do-not-leak"));
  } finally {
    globalThis.chrome = original.chrome;
    globalThis.indexedDB = original.indexedDB;
    globalThis.fetch = original.fetch;
  }
});
