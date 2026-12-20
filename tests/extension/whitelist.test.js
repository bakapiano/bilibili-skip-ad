import { test } from "node:test";
import assert from "node:assert/strict";
import { validateSettings } from "../../extension/lib/core.js";
import {
  estimateEntrySeconds,
  prefetchTargets,
  prefetchVideos,
} from "../../extension/lib/prefetch.js";
import {
  parseWhitelist,
  parseWhitelistEntry,
  whitelistMatch,
  whitelistNotice,
  whitelistRules,
  whitelistSubjects,
} from "../../extension/lib/whitelist.js";

test("whitelist entries accept ids, prefixes and bilibili links", () => {
  assert.deepEqual(parseWhitelistEntry("123456"), { kind: "up", id: "123456" });
  assert.deepEqual(parseWhitelistEntry("up:42"), { kind: "up", id: "42" });
  assert.deepEqual(parseWhitelistEntry("UP主：0042"), { kind: "up", id: "42" });
  assert.deepEqual(parseWhitelistEntry("season:88"), { kind: "season", id: "88" });
  assert.deepEqual(parseWhitelistEntry("合集: 0099"), { kind: "season", id: "99" });
  assert.deepEqual(parseWhitelistEntry("https://space.bilibili.com/123456"), {
    kind: "up",
    id: "123456",
  });
  assert.deepEqual(
    parseWhitelistEntry("https://www.bilibili.com/video/BV1xx411c7mD?from=search&sid=7788"),
    { kind: "season", id: "7788" },
  );
  assert.equal(parseWhitelistEntry(""), null);
  assert.equal(parseWhitelistEntry("# 注释"), null);
  assert.equal(parseWhitelistEntry("abc"), null);
  assert.equal(parseWhitelistEntry("123456789012345678901"), null);
});

test("whitelist text splits on lines, commas and Chinese punctuation", () => {
  const parsed = parseWhitelist("123\n# 忽略我\nseason:456, 789；up:1011");
  assert.deepEqual(parsed.ups, ["1011", "123", "789"]);
  assert.deepEqual(parsed.seasons, ["456"]);
  assert.deepEqual(parsed.invalid, []);
  const invalid = parseWhitelist("123\nnot-a-link");
  assert.deepEqual(invalid.invalid, ["not-a-link"]);
});

test("whitelist rules and subjects expose the expected match shape", () => {
  const rules = whitelistRules({ whitelist: "123\nseason:456" });
  assert.deepEqual(whitelistMatch({ mid: "123", seasonId: "" }, rules), { kind: "up", id: "123" });
  assert.deepEqual(whitelistMatch({ mid: "1", seasonId: "456" }, rules), {
    kind: "season",
    id: "456",
  });
  assert.equal(whitelistMatch({ mid: "999", seasonId: "" }, rules), null);
  assert.deepEqual(
    whitelistSubjects({
      meta: { owner: { mid: 123 }, ugc_season: { id: 456 } },
      video: {},
    }),
    { mid: "123", seasonId: "456" },
  );
  assert.deepEqual(whitelistSubjects({ meta: { season_id: 456 } }), { mid: "", seasonId: "456" });
  assert.equal(whitelistRules({ whitelist: "整体非法" }).ups.length, 0);
  assert.match(whitelistNotice({ kind: "up", id: "456" }), /456/);
});

test("settings reject invalid whitelist text and unsafe prefetch values", () => {
  assert.equal(validateSettings({ whitelist: "123\nseason:456" }).whitelist, "123\nseason:456");
  assert.throws(() => validateSettings({ whitelist: "not-a-link" }), { code: "SETTINGS" });
  assert.equal(validateSettings({ prefetchLimit: 4 }).prefetchLimit, 4);
  assert.equal(validateSettings({ prefetchLimit: 50 }).prefetchLimit, 50);
  assert.equal(validateSettings({ prefetchUnlimited: true }).prefetchUnlimited, true);
  for (const prefetchLimit of [0, 51, 2.5, "4", null]) {
    assert.throws(() => validateSettings({ prefetchLimit }), { code: "SETTINGS" });
  }
  // 预读转写与语音转写的耦合只在运行时判断，避免用户后来关闭转写后无法保存其他设置。
  assert.equal(
    validateSettings({ prefetchTranscribe: true, asrEnabled: false }).prefetchTranscribe,
    true,
  );
  assert.equal(
    validateSettings({ prefetchTranscribe: true, asrEnabled: true }).prefetchTranscribe,
    true,
  );
  assert.equal(validateSettings({ prefetchAnalyze: true }).prefetchAnalyze, true);
});

test("prefetch targets dedupe and cap the playlist candidates", () => {
  const targets = prefetchTargets([
    { bvid: "BV1xx411c7mD", page: 1 },
    { bvid: "BV1xx411c7mD", page: 1 },
    { bvid: "BV1xx411c7mD", page: 2 },
  ]);
  assert.deepEqual(
    targets.map((item) => `${item.bvid}:${item.page}`),
    ["BV1xx411c7mD:1", "BV1xx411c7mD:2"],
  );
  assert.throws(() => prefetchTargets(new Array(51).fill({ bvid: "BV1xx411c7mD", page: 1 })), {
    code: "MESSAGE",
  });
  assert.throws(() => prefetchTargets([{ bvid: "not-a-bvid", page: 1 }]), { code: "VIDEO" });
});

test("unlimited prefetch accepts the whole playlist within its safety cap", () => {
  const videos = Array.from({ length: 120 }, (_, index) => ({
    bvid: `BV1xx411c7${String.fromCharCode(97 + (index % 26))}${Math.floor(index / 26)}`,
    page: 1,
  }));
  assert.equal(prefetchTargets(videos, { unlimited: true }).length, videos.length);
  assert.throws(() => prefetchTargets(videos), { code: "MESSAGE" });
  assert.throws(
    () =>
      prefetchTargets(new Array(501).fill({ bvid: "BV1xx411c7mD", page: 1 }), { unlimited: true }),
    { code: "MESSAGE" },
  );
});

test("prefetch counts prepared, cached, transcribed and skipped entries", async () => {
  const seen = [];
  const service = {
    async prepare(ref) {
      seen.push(ref.bvid);
      if (ref.bvid === "BV1xx411c7mD") {
        return { exempt: true };
      }
      if (ref.bvid === "BV1yy411c7mD") {
        throw new Error("offline");
      }
      return { record: { source: "shared-cache" }, subtitleSource: "transcription" };
    },
  };
  const summary = await prefetchVideos(
    service,
    [
      { bvid: "BV1xx411c7mD", page: 1 },
      { bvid: "BV1yy411c7mD", page: 1 },
      { bvid: "BV1zz411c7mD", page: 1 },
    ],
    { transcribe: true },
  );
  assert.deepEqual(summary, {
    total: 3,
    done: 3,
    prefetched: 1,
    cached: 1,
    transcribed: 1,
    analyzed: 0,
    skipped: 1,
    failed: 1,
    identified: 1,
    waitingTranscribe: 0,
    waitingAnalyze: 0,
    whitelisted: 0,
    deferred: 0,
  });
  assert.equal(seen.length, 3);
});

test("prefetch can run automatic analysis for uncached entries", async () => {
  const analyzed = [];
  const service = {
    async prepare(ref) {
      if (ref.bvid === "BV1xx411c7mD") {
        return { record: { source: "shared-cache" } };
      }
      return { record: null, cueCount: 5, subtitleSource: "subtitle" };
    },
    async analyze(ref, options) {
      analyzed.push([ref.bvid, options]);
      return { record: { source: "deepseek" } };
    },
  };
  const summary = await prefetchVideos(
    service,
    [
      { bvid: "BV1xx411c7mD", page: 1 },
      { bvid: "BV1zz411c7mD", page: 1 },
    ],
    { analyze: true },
  );
  assert.equal(summary.analyzed, 1);
  assert.deepEqual(analyzed, [["BV1zz411c7mD", { force: false, automatic: true }]]);
});

test("prefetch report separates identified, waiting and whitelisted entries", async () => {
  const analyzed = [];
  const service = {
    async prepare(ref) {
      if (ref.bvid === "BV1aa411c7mD") {
        return { record: { source: "shared-cache" }, cueCount: 12 };
      }
      if (ref.bvid === "BV1bb411c7mD") {
        return { record: null, cueCount: 10, subtitleSource: "subtitle" };
      }
      if (ref.bvid === "BV1cc411c7mD") {
        return { record: null, cueCount: 0, asrRequired: true };
      }
      return { record: null, cueCount: 0, whitelist: { kind: "up", id: "123" } };
    },
    async analyze(ref) {
      analyzed.push(ref.bvid);
      return { record: { source: "deepseek" } };
    },
  };
  const summary = await prefetchVideos(
    service,
    [
      { bvid: "BV1aa411c7mD", page: 1 },
      { bvid: "BV1bb411c7mD", page: 1 },
      { bvid: "BV1cc411c7mD", page: 1 },
      { bvid: "BV1dd411c7mD", page: 1 },
    ],
    { analyze: true },
  );
  assert.equal(summary.total, 4);
  assert.equal(summary.identified, 2);
  assert.equal(summary.waitingAnalyze, 0);
  assert.equal(summary.waitingTranscribe, 1);
  assert.equal(summary.whitelisted, 1);
  assert.deepEqual(analyzed, ["BV1bb411c7mD"]);
});

test("prefetch analyzes each video right after its transcript is ready", async () => {
  const events = [];
  const service = {
    async prepare(ref) {
      events.push(`prepare:${ref.bvid}`);
      return { record: null, cueCount: 10, subtitleSource: "subtitle" };
    },
    async analyze(ref) {
      events.push(`analyze:${ref.bvid}`);
      return { record: { source: "deepseek" } };
    },
  };
  const summary = await prefetchVideos(
    service,
    [
      { bvid: "BV1aa411c7mD", page: 1 },
      { bvid: "BV1bb411c7mD", page: 1 },
    ],
    { analyze: true },
  );
  assert.deepEqual(events, [
    "prepare:BV1aa411c7mD",
    "analyze:BV1aa411c7mD",
    "prepare:BV1bb411c7mD",
    "analyze:BV1bb411c7mD",
  ]);
  assert.equal(summary.analyzed, 2);
  assert.equal(summary.waitingAnalyze, 0);
});

test("prefetch reports progress after every item", async () => {
  const snapshots = [];
  const service = {
    async prepare() {
      return { record: null, cueCount: 10, subtitleSource: "subtitle" };
    },
    async analyze() {
      return { record: { source: "deepseek" } };
    },
  };
  const summary = await prefetchVideos(
    service,
    [
      { bvid: "BV1aa411c7mD", page: 1 },
      { bvid: "BV1bb411c7mD", page: 1 },
    ],
    { analyze: true, onProgress: (snapshot) => snapshots.push(snapshot) },
  );
  assert.equal(snapshots[0].done, 0);
  assert.equal(snapshots[0].total, 2);
  assert.deepEqual(
    snapshots.map((snapshot) => snapshot.done),
    [0, 1, 2],
  );
  assert.equal(summary.done, 2);
});

test("estimateEntrySeconds covers transcription and analysis phases", () => {
  assert.equal(estimateEntrySeconds(null), 0);
  assert.equal(estimateEntrySeconds({ record: { source: "shared-cache" } }), 0);
  assert.equal(estimateEntrySeconds({ whitelist: { type: "uploader" } }), 0);
  assert.equal(estimateEntrySeconds({ asrRequired: true, video: { duration: 400 } }), 102);
  assert.equal(estimateEntrySeconds({ cueCount: 12 }), 8);
});

test("prefetch defers entries when the remaining playback time cannot cover them", async () => {
  const service = {
    async prepare() {
      return { record: null, asrRequired: true, video: { duration: 600 } };
    },
  };
  const videos = Array.from({ length: 30 }, (_, index) => ({
    bvid: "BV1aa411c7mD",
    page: index + 1,
  }));
  const summary = await prefetchVideos(service, videos, {
    transcribe: true,
    remainingSeconds: 10,
  });
  assert.equal(summary.total, 30);
  assert.equal(summary.prefetched, 0);
  assert.equal(summary.deferred, 30);
});
