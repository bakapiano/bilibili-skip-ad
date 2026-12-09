import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  av2bv,
  canonical,
  hash,
  normalize,
  fromUrl,
  identity,
  isPlaybackPageUrl,
  validateLabels,
  parseOutput,
  sharedOrigin,
  validateSettings,
  usageCost,
  safeError,
  publicRecord,
  migrateSharedSettings,
} from "../../extension/lib/core.js";
import { publicSettings, trustedUI, verifyPage } from "../../extension/lib/messaging.js";
import { context, labels, body, video, ref, defaults, usage } from "./fixtures.js";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHARED_URL,
  SETTINGS_VERSION,
} from "../../extension/lib/constants.js";

test("automatic upload defaults on, preserves opt-outs and remains behind the upload master switch", () => {
  assert.equal(DEFAULT_SETTINGS.autoUpload, true);
  const legacy = { ...defaults };
  delete legacy.autoUpload;
  const migrated = migrateSharedSettings(legacy, SETTINGS_VERSION);
  assert.equal(migrated.autoUpload, true);
  assert.equal(migrated.sharedUpload, false);
  assert.equal(validateSettings({ autoUpload: false }).autoUpload, false);
  assert.equal(migrateSharedSettings({ autoUpload: false }, 0).autoUpload, false);
  assert.equal(publicSettings(validateSettings({ autoUpload: false })).autoUpload, false);
  for (const autoUpload of ["true", 1, null]) {
    assert.throws(() => validateSettings({ autoUpload }), { code: "SETTINGS" });
  }
});

test("online defaults migrate once and preserve custom servers and later opt-outs", () => {
  const legacy = {
    ...defaults,
    sharedBaseUrl: "",
    sharedRead: false,
    sharedUpload: false,
    autoSkip: true,
  };
  const migrated = migrateSharedSettings(legacy, 0);
  assert.equal(migrated.sharedBaseUrl, DEFAULT_SHARED_URL);
  assert.equal(migrated.sharedRead, true);
  assert.equal(migrated.sharedUpload, true);
  assert.equal(migrated.autoSkip, true);
  assert.equal(migrated.apiKey, undefined);
  const custom = { ...legacy, sharedBaseUrl: "https://private.example.com" };
  assert.equal(migrateSharedSettings(custom, 0).sharedRead, false);
  assert.equal(migrateSharedSettings(custom, 0).sharedBaseUrl, custom.sharedBaseUrl);
  const disabled = { ...migrated, sharedRead: false, sharedUpload: false };
  assert.deepEqual(migrateSharedSettings(disabled, SETTINGS_VERSION), disabled);
});

test("stable canonical hash and subtitle normalization", async () => {
  assert.equal(canonical({ b: 2, a: [1, "中"] }), '{"a":[1,"中"],"b":2}');
  assert.equal(await hash({ b: 2, a: 1 }), await hash({ a: 1, b: 2 }));
  const ctx = await context();
  assert.equal(ctx.cues[0].id, 1);
  assert.match(ctx.transcript_sha256, /^[a-f0-9]{64}$/);
  assert.equal(ctx.transcript_sha256, (await context()).transcript_sha256);
  assert.notEqual(
    ctx.transcript_sha256,
    (await normalize({ ...video, cid: 99 }, body)).transcript_sha256,
  );
  assert.notEqual(
    ctx.transcript_sha256,
    (
      await normalize(
        video,
        body.map((c, i) => ({ ...c, content: c.content + i })),
      )
    ).transcript_sha256,
  );
});
test("invalid subtitle times, ordering, text and limits fail closed", async () => {
  for (const cues of [
    [],
    [{ from: -1, to: 2, content: "x" }],
    [{ from: 2, to: 1, content: "x" }],
    [{ from: 0, to: 102, content: "x" }],
    [{ from: NaN, to: 2, content: "x" }],
    [{ from: 0, to: 1, content: " " }],
    [
      { from: 2, to: 4, content: "x" },
      { from: 1, to: 3, content: "y" },
    ],
  ]) {
    await assert.rejects(normalize(video, cues));
  }
  await assert.rejects(normalize({ ...video, cid: "1" }, body));
  await assert.rejects(
    normalize(
      video,
      Array.from({ length: 20 }, (_, i) => ({ from: i, to: i + 1, content: "字".repeat(9000) })),
    ),
  );
});
test("URL identity pins host and exact BV/P", () => {
  assert.deepEqual(fromUrl(`https://www.bilibili.com/video/${ref.bvid}/?p=2`), { ...ref, page: 2 });
  for (const value of [
    `http://www.bilibili.com/video/${ref.bvid}`,
    `https://evil.test/video/${ref.bvid}`,
    `https://www.bilibili.com/video/${ref.bvid}other`,
    `https://www.bilibili.com/video/${ref.bvid}?p=1.2`,
    `https://www.bilibili.com/video/${ref.bvid}?p=1001`,
  ]) {
    assert.equal(fromUrl(value), null);
  }
  assert.throws(() => identity({ ...ref, page: 0 }));
});
test("labels bind to context and derive exact subtitle boundaries", async () => {
  const ctx = await context();
  const value = labels(ctx);
  const parsed = validateLabels(ctx, value);
  assert.equal(parsed.segments[0].start, 10);
  assert.equal(parsed.segments[0].end, 20);
  assert.deepEqual(parsed.segments[0].evidence, ctx.cues.slice(1, 3));
  assert.deepEqual(validateLabels(ctx, { ...value, segments: [] }).segments, []);
  assert.throws(() => validateLabels(ctx, { ...value, transcript_sha256: "wrong" }), {
    code: "BINDING",
  });
  assert.throws(() => validateLabels(ctx, { ...value, video_key: "wrong" }));
  assert.throws(() => validateLabels(ctx, { ...value, apiKey: "unexpected" }));
});
test("strict validation rejects arbitrary timestamps, overlap, invalid evidence and confidence", async () => {
  const ctx = await context();
  const value = labels(ctx);
  const seg = value.segments[0];
  for (const change of [
    { start: 1 },
    { start_id: 0 },
    { end_id: 5 },
    { start_id: 3, end_id: 2 },
    { confidence: NaN },
    { confidence: 1.1 },
    { confidence: "0.9" },
    { brand: "" },
    { reason: "" },
    { evidence_ids: null },
    { evidence_ids: [1] },
    { evidence_ids: [2.5] },
  ]) {
    assert.throws(() => validateLabels(ctx, { ...value, segments: [{ ...seg, ...change }] }));
  }
  assert.throws(() => validateLabels(ctx, { ...value, segments: [seg, seg] }));
  assert.throws(() => parseOutput("```json\n{}\n```"));
});
test("settings allowlist, explicit opt-in and public HTTPS origin validation", () => {
  assert.equal(validateSettings({ apiKey: "secret" }).apiKey, undefined);
  assert.equal(validateSettings().autoSkip, false);
  assert.equal(validateSettings().sharedRead, true);
  assert.throws(() => validateSettings({ autoAnalyze: true }));
  assert.throws(() => validateSettings({ sharedUpload: true, sharedBaseUrl: "" }));
  assert.throws(() => validateSettings({ confidenceThreshold: 0.2 }));
  assert.equal(sharedOrigin("https://cache.example.com/"), "https://cache.example.com");
  for (const url of [
    "http://cache.example.com",
    "https://127.0.0.1",
    "https://localhost",
    "https://x.local",
    "https://x.internal",
    "https://u:p@cache.example.com",
    "https://cache.example.com/path",
    "https://cache.example.com:8443",
    "https://cache.example.com/?a=b",
  ]) {
    assert.throws(() => sharedOrigin(url));
  }
});
test("usage estimates account for cache hits and protect against malformed accounting", () => {
  const result = usageCost(usage);
  assert.equal(result.offPeakCny, 0.001302);
  assert.equal(result.peakCny, 0.002604);
  assert.equal(result.cacheBasis, "measured");
  assert.equal(
    usageCost({ prompt_tokens: 1000, completion_tokens: 100 }).cacheBasis,
    "all-miss-estimate",
  );
  assert.throws(() => usageCost({ ...usage, prompt_cache_hit_tokens: 200 }));
  assert.throws(() => usageCost({ prompt_tokens: -1, completion_tokens: 0 }));
});
test("secret fields stay outside page-facing settings, records and generic errors", () => {
  const projected = publicSettings({
    ...defaults,
    sharedToken: "private-shared",
    surprise: "private-extra",
  });
  assert.equal(projected.hasKey, true);
  assert.equal(projected.apiKey, undefined);
  assert.equal(projected.sharedToken, undefined);
  assert.equal(projected.surprise, undefined);
  assert.equal(
    publicRecord({ source: "deepseek", apiKey: "private", labels: {} }).apiKey,
    undefined,
  );
  assert.equal(publicRecord({ source: "deepseek", labels: {} }).labels, undefined);
  assert.equal(
    JSON.stringify(safeError(new Error("private-secret"))).includes("private-secret"),
    false,
  );
});
test("sender validation separates extension UI from top-frame matching video pages", () => {
  const runtime = {
    id: "test-extension",
    getURL: (path) => `chrome-extension://test-extension/${path}`,
  };
  const sender = {
    id: runtime.id,
    url: `https://www.bilibili.com/video/${ref.bvid}`,
    frameId: 0,
    tab: { id: 1 },
  };
  assert.deepEqual(verifyPage(sender, ref, runtime.id), ref);
  for (const bad of [
    { ...sender, frameId: 1 },
    { ...sender, id: "other" },
    { ...sender, tab: undefined },
    { ...sender, url: `https://evil.test/video/${ref.bvid}` },
  ]) {
    assert.throws(() => verifyPage(bad, ref, runtime.id));
  }
  assert.throws(() => verifyPage(sender, { ...ref, page: 2 }, runtime.id));
  assert.equal(trustedUI(sender, runtime), false);
  assert.equal(
    trustedUI({ id: runtime.id, url: runtime.getURL("options.html#cache") }, runtime),
    true,
  );
  assert.equal(
    trustedUI({ id: runtime.id, url: runtime.getURL("options.html/evil") }, runtime),
    false,
  );
  assert.equal(trustedUI({ id: "other", url: runtime.getURL("popup.html") }, runtime), false);
});
test("SPA authorization uses current Chrome tab URL while preserving sender origin checks", () => {
  const original = {
    id: "self",
    frameId: 0,
    tab: { id: 1 },
    url: `https://www.bilibili.com/video/${ref.bvid}`,
  };
  const next = { bvid: "BV1WhE1zeEWH", page: 1 };
  const currentUrl = `https://www.bilibili.com/video/${next.bvid}`;
  assert.deepEqual(verifyPage(original, next, "self", currentUrl), next);
  assert.throws(() => verifyPage(original, ref, "self", currentUrl), { code: "SENDER" });
  assert.throws(
    () => verifyPage({ ...original, url: "https://evil.test" }, next, "self", currentUrl),
    { code: "SENDER" },
  );
  // Bare /list/watchlater sender before SPA writes ?bvid=... must pass verifyPageSource & verifyPage.
  const bareWatchlaterSender = {
    id: "self",
    frameId: 0,
    tab: { id: 2 },
    url: "https://www.bilibili.com/list/watchlater",
  };
  const wlVideo = { bvid: "BV1hK4y1b7TJ", page: 1 };
  const wlCurrentUrl =
    "https://www.bilibili.com/list/watchlater?oid=882939610&bvid=BV1hK4y1b7TJ&spm_id_from=333.1007";
  assert.deepEqual(verifyPage(bareWatchlaterSender, wlVideo, "self", wlCurrentUrl), wlVideo);
  assert.throws(
    () =>
      verifyPage(
        { ...bareWatchlaterSender, url: "https://www.bilibili.com/" },
        wlVideo,
        "self",
        wlCurrentUrl,
      ),
    { code: "SENDER" },
  );
});

test("av2bv, all 7 Bilibili playback URL families, isPlaybackPageUrl and player-core parity", () => {
  // Load real extension/player-core.js IIFE into a sandbox to assert 100% parity with core.js.
  const sandbox = { URL, URLSearchParams };
  vm.createContext(sandbox);
  vm.runInContext(
    readFileSync(new URL("../../extension/player-core.js", import.meta.url), "utf8"),
    sandbox,
  );
  const player = sandbox.BiliSkipPlayer;

  const avVectors = [
    [170001, "BV17x411w7KC"],
    ["170001", "BV17x411w7KC"],
    [882939610, "BV1hK4y1b7TJ"],
    ["882939610", "BV1hK4y1b7TJ"],
    [117720590910821, "BV1pikzzgEGm"],
    ["117720590910821", "BV1pikzzgEGm"],
    [117720590910821n, "BV1pikzzgEGm"],
    [0, null],
    [-5, null],
    [1.5, null],
    ["0170001", null],
    ["av170001", null],
    ["", null],
    [1n << 51n, null],
    [(1n << 51n) + 1n, null],
    ["99999999999999999", null],
    [null, null],
  ];
  for (const [input, expected] of avVectors) {
    assert.equal(av2bv(input), expected, `core av2bv(${String(input)})`);
    assert.equal(player.av2bv(input), expected, `player av2bv(${String(input)})`);
  }

  const urlCases = [
    // 1. /video/(BV|av)
    ["https://www.bilibili.com/video/BV1pikzzgEGm/", { bvid: "BV1pikzzgEGm", page: 1 }, true],
    ["https://www.bilibili.com/video/BV1pikzzgEGm?p=3", { bvid: "BV1pikzzgEGm", page: 3 }, true],
    ["https://www.bilibili.com/video/av117720590910821/", { bvid: "BV1pikzzgEGm", page: 1 }, true],
    ["https://www.bilibili.com/video/AV170001?p=2", { bvid: "BV17x411w7KC", page: 2 }, true],
    // 2. /s/video/(BV|av)
    ["https://www.bilibili.com/s/video/BV1hK4y1b7TJ", { bvid: "BV1hK4y1b7TJ", page: 1 }, true],
    ["https://www.bilibili.com/s/video/av882939610/?p=4", { bvid: "BV1hK4y1b7TJ", page: 4 }, true],
    // 3. /list/*
    [
      "https://www.bilibili.com/list/watchlater?oid=882939610&bvid=BV1hK4y1b7TJ&p=2",
      { bvid: "BV1hK4y1b7TJ", page: 2 },
      true,
    ],
    [
      "https://www.bilibili.com/list/watchlater?oid=882939610",
      { bvid: "BV1hK4y1b7TJ", page: 1 },
      true,
    ],
    [
      "https://www.bilibili.com/list/478691043?bvid=BV1pikzzgEGm",
      { bvid: "BV1pikzzgEGm", page: 1 },
      true,
    ],
    [
      "https://www.bilibili.com/list/ml12345/BV17x411w7KC?bvid=BV1hK4y1b7TJ",
      { bvid: "BV17x411w7KC", page: 1 },
      true,
    ],
    ["https://www.bilibili.com/list/ml12345/av170001/", { bvid: "BV17x411w7KC", page: 1 }, true],
    ["https://www.bilibili.com/list/watchlater", null, true],
    ["https://www.bilibili.com/list/watchlater?bvid=invalid&oid=882939610", null, true],
    ["https://www.bilibili.com/list/ml12345/notabv", null, false],
    // 4. /medialist/play/*
    [
      "https://www.bilibili.com/medialist/play/watchlater/BV1hK4y1b7TJ",
      { bvid: "BV1hK4y1b7TJ", page: 1 },
      true,
    ],
    [
      "https://www.bilibili.com/medialist/play/ml12345?aid=170001&p=5",
      { bvid: "BV17x411w7KC", page: 5 },
      true,
    ],
    ["https://www.bilibili.com/medialist/play/watchlater", null, true],
    // 5. /festival/*
    [
      "https://www.bilibili.com/festival/2025bnj?bvid=BV1pikzzgEGm",
      { bvid: "BV1pikzzgEGm", page: 1 },
      true,
    ],
    [
      "https://www.bilibili.com/festival/2025bnj?aid=117720590910821",
      { bvid: "BV1pikzzgEGm", page: 1 },
      true,
    ],
    ["https://www.bilibili.com/festival/2025bnj?bvid=bad&aid=170001", null, true],
    // 6. /watchlater/* (legacy hash & query)
    [
      "https://www.bilibili.com/watchlater/?p=9#/BV1hK4y1b7TJ/p2",
      { bvid: "BV1hK4y1b7TJ", page: 2 },
      true,
    ],
    [
      "https://www.bilibili.com/watchlater/#/BV1hK4y1b7TJ/p2?p=9",
      { bvid: "BV1hK4y1b7TJ", page: 2 },
      true,
    ],
    ["https://www.bilibili.com/watchlater/#/av170001/p3", { bvid: "BV17x411w7KC", page: 3 }, true],
    [
      "https://www.bilibili.com/watchlater/?bvid=BV1pikzzgEGm&p=2",
      { bvid: "BV1pikzzgEGm", page: 2 },
      true,
    ],
    ["https://www.bilibili.com/watchlater/#/BV1hK4y1b7TJ/p1001", null, true],
    ["https://www.bilibili.com/watchlater/", null, true],
    // Invalid / rejected URLs
    ["https://www.bilibili.com/video/bv1pikzzgEGm/", null, false],
    ["http://www.bilibili.com/list/478691043?bvid=BV1pikzzgEGm", null, false],
    ["https://m.bilibili.com/video/BV1pikzzgEGm", null, false],
    ["https://evil.test/list/watchlater?bvid=BV1hK4y1b7TJ", null, false],
    ["https://www.bilibili.com/video/BV1pikzzgEGm?p=0", null, true],
    ["https://www.bilibili.com/video/BV1pikzzgEGm?p=1001", null, true],
    ["https://www.bilibili.com/video/BV1pikzzgEGm?p=1.5", null, true],
    ["https://www.bilibili.com/", null, false],
    ["not a url", null, false],
  ];

  for (const [url, expected, expectedPlayback] of urlCases) {
    const coreRes = fromUrl(url);
    const playerRes = player.parse(url);
    assert.deepEqual(coreRes, expected, `core fromUrl(${url})`);
    assert.deepEqual(
      playerRes ? { ...playerRes } : null,
      expected ? { ...expected, route: `${expected.bvid}:p${expected.page}` } : null,
      `player.parse(${url})`,
    );
    assert.equal(isPlaybackPageUrl(url), expectedPlayback, `core isPlaybackPageUrl(${url})`);
    assert.equal(player.isPlaybackPage(url), expectedPlayback, `player.isPlaybackPage(${url})`);
  }
});
