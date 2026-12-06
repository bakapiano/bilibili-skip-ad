import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  DEFAULT_BSBSB_BRAND,
  DEFAULT_BSBSB_MODEL,
  DEFAULT_BSBSB_REASON,
  DEFAULT_SOURCE_VERSION,
  ensureSkipSetsSchema,
  hashPrefix,
  importBsbsbCsv,
  iterateCsvRecords,
  main,
  migrateV1Records,
  parseArgs,
  selectNonOverlappingSegments,
} from "../scripts/import-bsbsb.mjs";

const CSV_HEADER = [
  "videoID",
  "startTime",
  "endTime",
  "votes",
  "locked",
  "incorrectVotes",
  "UUID",
  "userID",
  "timeSubmitted",
  "views",
  "category",
  "actionType",
  "service",
  "videoDuration",
  "hidden",
  "reputation",
  "shadowHidden",
  "hashedVideoID",
  "userAgent",
  "description",
  "ytbID",
  "ytbSegmentUUID",
  "portUUID",
  "cid",
].join(",");

function csvRow(overrides = {}) {
  const row = {
    videoID: "BV1xx411c7mD",
    startTime: "60",
    endTime: "95.5",
    votes: "2",
    locked: "0",
    incorrectVotes: "1",
    UUID: "uuid-1",
    userID: "user-1",
    timeSubmitted: "1730000000000",
    views: "10",
    category: "sponsor",
    actionType: "skip",
    service: "YouTube",
    videoDuration: "300",
    hidden: "0",
    reputation: "0",
    shadowHidden: "0",
    hashedVideoID: "",
    userAgent: "test/1.0",
    description: "",
    ytbID: "",
    ytbSegmentUUID: "",
    portUUID: "",
    cid: "123456",
    ...overrides,
  };
  return [
    row.videoID,
    row.startTime,
    row.endTime,
    row.votes,
    row.locked,
    row.incorrectVotes,
    row.UUID,
    row.userID,
    row.timeSubmitted,
    row.views,
    row.category,
    row.actionType,
    row.service,
    row.videoDuration,
    row.hidden,
    row.reputation,
    row.shadowHidden,
    row.hashedVideoID,
    row.userAgent,
    row.description,
    row.ytbID,
    row.ytbSegmentUUID,
    row.portUUID,
    row.cid,
  ].join(",");
}

function createLegacyRecordsTable(db) {
  db.exec(`
    CREATE TABLE records (
      cache_key TEXT PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
  `);
}

test("iterateCsvRecords parses BOM, quoted commas, escaped quotes, and CRLF", async () => {
  const csv = '\uFEFFa,b,c\r\n"hello, world","say ""hi""",line1\n1,2,"multi\nline"\r\n';
  const rows = [];
  for await (const row of iterateCsvRecords(Readable.from([csv.slice(0, 15), csv.slice(15)]))) {
    rows.push(row);
  }
  assert.deepEqual(rows, [
    ["a", "b", "c"],
    ["hello, world", 'say "hi"', "line1"],
    ["1", "2", "multi\nline"],
  ]);
});

test("selectNonOverlappingSegments prefers locked, then votes, then timeSubmitted", () => {
  const { segments, overlapsDropped } = selectNonOverlappingSegments([
    { start: 100, end: 150, locked: 0, votes: 99, timeSubmitted: 9000, reason: "high-votes" },
    { start: 105, end: 145, locked: 1, votes: 0, timeSubmitted: 1000, reason: "locked-winner" },
    { start: 200, end: 230, locked: 0, votes: 3, timeSubmitted: 2000, reason: "older" },
    { start: 210, end: 240, locked: 0, votes: 3, timeSubmitted: 5000, reason: "newer-winner" },
    { start: 20, end: 50, locked: 0, votes: 1, timeSubmitted: 1000, reason: "disjoint-early" },
  ]);
  assert.equal(overlapsDropped, 2);
  assert.deepEqual(
    segments.map((item) => [item.start, item.end, item.reason]),
    [
      [20, 50, "disjoint-early"],
      [105, 145, "locked-winner"],
      [210, 240, "newer-winner"],
    ],
  );
});

test("importBsbsbCsv filters invalid rows, enforces coverage < 50%, deduplicates, and sets priority", async () => {
  const db = new DatabaseSync(":memory:");
  const lines = [
    CSV_HEADER,
    // Valid unlocked + overlapping higher-vote + disjoint locked for same (bvid, cid)
    csvRow({
      videoID: "BV1Aa411b7Cc",
      cid: "1001",
      startTime: "50",
      endTime: "90",
      votes: "1",
      locked: "0",
      timeSubmitted: "1700000000001",
      videoDuration: "300",
    }),
    csvRow({
      videoID: "BV1Aa411b7Cc",
      cid: "1001",
      startTime: "52",
      endTime: "88",
      votes: "5",
      locked: "0",
      timeSubmitted: "1700000000002",
      videoDuration: "300",
    }),
    csvRow({
      videoID: "BV1Aa411b7Cc",
      cid: "1001",
      startTime: "200",
      endTime: "240",
      votes: "0",
      locked: "1",
      timeSubmitted: "1700000000003",
      videoDuration: "300",
      description: '"品牌推广, 含优惠券"',
    }),
    // Valid unlocked group with endTime slightly past duration (+1.5s, clamped to duration) and empty cid -> 0
    csvRow({
      videoID: "BV1Bb411c7Dd",
      cid: "",
      startTime: "280",
      endTime: "301.5",
      votes: "0",
      locked: "0",
      timeSubmitted: "1710000000000",
      videoDuration: "300",
    }),
    // Rejected: non-sponsor / non-skip / hidden / shadowHidden / negative votes / bad BV / too short / past duration+2
    csvRow({ videoID: "BV1Cc411d7Ee", category: "intro" }),
    csvRow({ videoID: "BV1Cc411d7Ee", actionType: "full" }),
    csvRow({ videoID: "BV1Cc411d7Ee", hidden: "1" }),
    csvRow({ videoID: "BV1Cc411d7Ee", shadowHidden: "1" }),
    csvRow({ videoID: "BV1Cc411d7Ee", votes: "-1" }),
    csvRow({ videoID: "av123456" }),
    csvRow({ videoID: "BV1Cc411d7Ee", startTime: "10", endTime: "11" }),
    csvRow({ videoID: "BV1Cc411d7Ee", startTime: "290", endTime: "303", videoDuration: "300" }),
    // Rejected group: coverage >= 50% (160s out of 300s)
    csvRow({
      videoID: "BV1Dd411e7Ff",
      cid: "2002",
      startTime: "20",
      endTime: "180",
      videoDuration: "300",
    }),
  ];

  const stats = await importBsbsbCsv(db, null, {
    stream: Readable.from([lines.join("\n")]),
    batchSize: 1,
  });

  assert.equal(stats.totalRows, 13);
  assert.equal(stats.sponsorSkipRows, 11);
  assert.equal(stats.cleanedRows, 5);
  assert.equal(stats.groupsTotal, 3);
  assert.equal(stats.groupsImported, 2);
  assert.equal(stats.groupsLocked, 1);
  assert.equal(stats.groupsUnlocked, 1);
  assert.equal(stats.droppedCoverage, 1);
  assert.equal(stats.overlapsDropped, 1);
  assert.equal(stats.segmentsWritten, 3);

  const rows = db.prepare("SELECT * FROM skip_sets ORDER BY bvid ASC").all();
  assert.equal(rows.length, 2);

  assert.equal(rows[0].bvid, "BV1Aa411b7Cc");
  assert.equal(rows[0].hash_prefix, hashPrefix("BV1Aa411b7Cc"));
  assert.equal(rows[0].cid, 1001);
  assert.equal(rows[0].duration, 300);
  assert.equal(rows[0].transcript_sha256, null);
  assert.equal(rows[0].source, "bsbsb");
  assert.equal(rows[0].source_version, DEFAULT_SOURCE_VERSION);
  assert.equal(rows[0].model, DEFAULT_BSBSB_MODEL);
  assert.equal(rows[0].priority, 25);
  assert.equal(rows[0].updated_at, 1700000000003);
  assert.deepEqual(JSON.parse(rows[0].segments_json), [
    [52, 88, DEFAULT_BSBSB_BRAND, DEFAULT_BSBSB_REASON],
    [200, 240, DEFAULT_BSBSB_BRAND, "品牌推广, 含优惠券"],
  ]);

  assert.equal(rows[1].bvid, "BV1Bb411c7Dd");
  assert.equal(rows[1].cid, 0);
  assert.equal(rows[1].priority, 10);
  assert.deepEqual(JSON.parse(rows[1].segments_json), [
    [280, 300, DEFAULT_BSBSB_BRAND, DEFAULT_BSBSB_REASON],
  ]);

  db.close();
});

test("importBsbsbCsv is idempotent and preserves row id, downvotes, and active state on re-import", async () => {
  const db = new DatabaseSync(":memory:");
  const firstCsv = [
    CSV_HEADER,
    csvRow({
      videoID: "BV1Ee411f7Gg",
      cid: "3003",
      startTime: "30",
      endTime: "60",
      votes: "1",
      locked: "0",
      timeSubmitted: "1710000000001",
    }),
  ].join("\n");

  await importBsbsbCsv(db, null, { stream: Readable.from([firstCsv]) });
  const before = db.prepare("SELECT * FROM skip_sets").get();
  assert.equal(before.priority, 10);

  db.prepare("UPDATE skip_sets SET downvotes = 2, active = 0 WHERE id = ?").run(before.id);

  const secondCsv = [
    CSV_HEADER,
    csvRow({
      videoID: "BV1Ee411f7Gg",
      cid: "3003",
      startTime: "32",
      endTime: "62",
      votes: "4",
      locked: "1",
      timeSubmitted: "1710000000009",
    }),
  ].join("\n");

  await importBsbsbCsv(db, null, { stream: Readable.from([secondCsv]) });
  const rows = db.prepare("SELECT * FROM skip_sets").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, before.id);
  assert.equal(rows[0].priority, 25);
  assert.equal(rows[0].downvotes, 2);
  assert.equal(rows[0].active, 0);
  assert.deepEqual(JSON.parse(rows[0].segments_json), [
    [32, 62, DEFAULT_BSBSB_BRAND, DEFAULT_BSBSB_REASON],
  ]);

  db.close();
});

test("migrateV1Records migrates active legacy records, skips revoked/malformed rows, and is idempotent", () => {
  const db = new DatabaseSync(":memory:");
  createLegacyRecordsTable(db);
  const tsha1 = "a".repeat(64);
  const tsha2 = "b".repeat(64);

  const validPayload = {
    schema_version: 1,
    video: { bvid: "BV1Ff411g7Hh", page: 1, cid: 5555, duration: 420.5, title: "t", part: "p" },
    transcript_sha256: tsha1,
    model: "deepseek-flash",
    prompt_version: "ad-cues-v6-json",
    labels: {
      video_key: "BV1Ff411g7Hh:p1:5555",
      transcript_sha256: tsha1,
      summary: "含一段品牌口播",
      segments: [],
    },
    segments: [
      {
        start_id: 10,
        end_id: 20,
        brand: "某品牌",
        confidence: 0.95,
        reason: "引导点击置顶链接下单",
        evidence_ids: [10],
        start: 120.1234,
        end: 175.6789,
        evidence: [],
      },
    ],
  };

  const zeroAdPayload = {
    schema_version: 1,
    video: { bvid: "BV1Gg411h7Jj", page: 1, cid: 6666, duration: 200, title: "t2", part: "p1" },
    transcript_sha256: tsha2,
    model: "deepseek-flash",
    prompt_version: "ad-cues-v5-obvious",
    labels: {
      video_key: "BV1Gg411h7Jj:p1:6666",
      transcript_sha256: tsha2,
      summary: "未发现广告",
      segments: [],
    },
    segments: [],
  };

  const insertLegacy = db.prepare(
    "INSERT INTO records(cache_key, id, request_hash, payload, created_at, active) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insertLegacy.run("k1", "id-1", "h1", JSON.stringify(validPayload), 1720000001000, 1);
  insertLegacy.run("k2", "id-2", "h2", JSON.stringify(zeroAdPayload), 1720000002000, 1);
  insertLegacy.run("k3", "id-3", "h3", JSON.stringify(validPayload), 1720000003000, 0);
  insertLegacy.run("k4", "id-4", "h4", "{bad-json", 1720000004000, 1);

  const dryStats = migrateV1Records(db, { dryRun: true });
  assert.equal(dryStats.scanned, 3);
  assert.equal(dryStats.migrated, 2);
  assert.equal(dryStats.skipped, 1);
  assert.equal(dryStats.segmentsWritten, 1);
  assert.equal(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'skip_sets'").get(),
    undefined,
  );

  const firstStats = migrateV1Records(db);
  assert.equal(firstStats.migrated, 2);
  assert.equal(firstStats.skipped, 1);

  const secondStats = migrateV1Records(db);
  assert.equal(secondStats.migrated, 2);

  const rows = db.prepare("SELECT * FROM skip_sets ORDER BY bvid ASC").all();
  assert.equal(rows.length, 2);

  assert.equal(rows[0].bvid, "BV1Ff411g7Hh");
  assert.equal(rows[0].hash_prefix, hashPrefix("BV1Ff411g7Hh"));
  assert.equal(rows[0].cid, 5555);
  assert.equal(rows[0].duration, 420.5);
  assert.equal(rows[0].transcript_sha256, tsha1);
  assert.equal(rows[0].source, "official");
  assert.equal(rows[0].source_version, "ad-cues-v6-json");
  assert.equal(rows[0].model, "deepseek-flash");
  assert.equal(rows[0].priority, 30);
  assert.equal(rows[0].summary, "含一段品牌口播");
  assert.equal(rows[0].updated_at, 1720000001000);
  assert.deepEqual(JSON.parse(rows[0].segments_json), [
    [120.123, 175.679, "某品牌", "引导点击置顶链接下单"],
  ]);

  assert.equal(rows[1].bvid, "BV1Gg411h7Jj");
  assert.equal(rows[1].transcript_sha256, tsha2);
  assert.equal(rows[1].source, "official");
  assert.equal(rows[1].priority, 30);
  assert.deepEqual(JSON.parse(rows[1].segments_json), []);

  db.close();
});

test("migrateV1Records handles missing legacy records table cleanly", () => {
  const db = new DatabaseSync(":memory:");
  ensureSkipSetsSchema(db);
  const stats = migrateV1Records(db);
  assert.equal(stats.scanned, 0);
  assert.equal(stats.migrated, 0);
  db.close();
});

test("parseArgs validates required options and CLI main runs end-to-end on temp sqlite", async (t) => {
  assert.throws(() => parseArgs([]), /--bsbsb/);
  assert.throws(() => parseArgs(["--migrate-v1"]), /--db/);
  assert.throws(() => parseArgs(["--bsbsb=a.csv", "--db=x.db", "--batch-size=0"]), /--batch-size/);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), "biliskip-import-test-"));
  t.after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  const dbPath = path.join(tempDir, "cache.sqlite");
  const csvPath = path.join(tempDir, "sponsorTimes.csv");
  writeFileSync(
    csvPath,
    [
      CSV_HEADER,
      csvRow({ videoID: "BV1Hh411j7Kk", cid: "7777", startTime: "10", endTime: "40" }),
    ].join("\n"),
    "utf8",
  );

  // Dry-run BSBSB without opening DB
  const drySummary = await main(["--bsbsb", csvPath, "--dry-run"]);
  assert.equal(drySummary.dryRun, true);
  assert.equal(drySummary.bsbsb.groupsImported, 1);

  // Real import into temp SQLite + migrate-v1 (no records table yet)
  const summary = await main([`--db=${dbPath}`, `--bsbsb=${csvPath}`, "--migrate-v1"]);
  assert.equal(summary.bsbsb.groupsImported, 1);
  assert.equal(summary.migrateV1.scanned, 0);

  const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
  const row = verifyDb.prepare("SELECT * FROM skip_sets WHERE bvid = ?").get("BV1Hh411j7Kk");
  assert.equal(row.cid, 7777);
  assert.equal(row.source, "bsbsb");
  assert.equal(row.priority, 10);
  assert.equal(row.transcript_sha256, null);
  verifyDb.close();
});
