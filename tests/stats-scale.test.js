import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CacheStore } from "../server/store.js";

test("large-payload statistics stream without temp B-trees and update incrementally", (t) => {
  const store = new CacheStore(":memory:");
  t.after(() => store.close());
  store.db.exec("PRAGMA temp_store=FILE;");
  const insert = store.db.prepare(
    "INSERT INTO records(cache_key,id,request_hash,payload,created_at,active) VALUES(?,?,?,?,?,?)",
  );
  const padding = "x".repeat(4000);
  let count = 0;
  // Synthetic storage fixture: repeated large text stresses aggregation, not HTTP validation.
  const add = (bvid, page, id, createdAt, active, segments) => {
    const payload = JSON.stringify({
      video: { bvid, page },
      labels: { summary: padding },
      segments,
    });
    insert.run(`cache-${++count}`, id, `hash-${count}`, payload, createdAt, active);
  };
  store.transaction(() => {
    for (let i = 0; i < 2000; i++) {
      const bvid = `BV${String(i).padStart(10, "0")}`;
      add(bvid, 1, `${i}-old`, 1, 1, [{ start: 0, end: 90 }]);
      // Same timestamp: the lexicographically greater id wins, including a zero-ad winner.
      add(bvid, 1, `${i}-a`, 2, 1, [{ start: 0, end: 80 }]);
      add(bvid, 1, `${i}-z`, 2, 1, i % 2 ? [] : [{ start: 1, end: 2.125 }]);
      add(bvid, 1, `${i}-revoked`, 3, 0, [{ start: 0, end: 100 }]);
      add(bvid, 2, `${i}-page2`, 1, 1, [
        { start: 0, end: 2 },
        { start: 3, end: 6 },
      ]);
    }
  });
  const source = store.db.prepare.bind(store.db);
  const statements = [];
  t.mock.method(store.db, "prepare", (sql) => {
    statements.push(sql);
    return source(sql);
  });
  const stats = store.publicStats(100000);
  assert.deepEqual(
    [
      stats.cached_videos,
      stats.cached_parts,
      stats.cached_records,
      stats.ad_segments,
      stats.saved_seconds,
    ],
    [2000, 4000, 8000, 5000, 11125],
  );
  const scanQueries = statements.filter((sql) => sql.includes("WHERE active = 1"));
  assert.equal(scanQueries.length, 1);
  const plan = source(`EXPLAIN QUERY PLAN ${scanQueries[0]}`).all();
  assert.equal(
    plan.some((row) => /TEMP B-TREE/i.test(row.detail)),
    false,
  );
  assert.strictEqual(store.publicStats(159999), stats);
  assert.equal(statements.filter((sql) => sql.includes("WHERE active = 1")).length, 1);
  // Save updates the in-memory summary without rescanning active records.
  store.consume("192.0.2.10", 160000);
  store.save(
    "cache-incremental-1",
    "hash-incremental-1",
    {
      video: { bvid: "BV0000000001", page: 1 },
      segments: [{ start: 10, end: 25 }],
    },
    "192.0.2.10",
    160000,
  );
  const afterSave = store.publicStats(160000);
  assert.equal(afterSave.cached_records, 8001);
  assert.equal(afterSave.ad_segments, 5001);
  assert.equal(afterSave.saved_seconds, 11140);
  assert.equal(statements.filter((sql) => sql.includes("WHERE active = 1")).length, 1);
  store.revoke("0-z");
  assert.equal(store.publicStats(160001).saved_seconds, 11218.875);
  assert.equal(statements.filter((sql) => sql.includes("WHERE active = 1")).length, 2);
});

test("publicStats reloads after out-of-band SQLite revocation once cache expires", (t) => {
  const root = fileURLToPath(new URL("../.tmp/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(path.join(root, "stats-data-version-"));
  const filename = path.join(folder, "cache.sqlite");
  const store = new CacheStore(filename);
  const external = new DatabaseSync(filename);
  t.after(() => {
    external.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  store.consume("192.0.2.20", 1000);
  const first = store.save(
    "cache-ext-1",
    "hash-ext-1",
    { video: { bvid: "BV1000000001", page: 1 }, segments: [{ start: 0, end: 12 }] },
    "192.0.2.20",
    1000,
  ).receipt.submission_id;
  store.consume("192.0.2.20", 2000);
  const second = store.save(
    "cache-ext-2",
    "hash-ext-2",
    { video: { bvid: "BV1000000001", page: 1 }, segments: [{ start: 0, end: 30 }] },
    "192.0.2.20",
    2000,
  ).receipt.submission_id;
  assert.equal(store.publicStats(3000).saved_seconds, 30);
  external.prepare("UPDATE records SET active = 0 WHERE id = ?").run(second);
  // Within the 60s TTL cache stays warm; after expiry PRAGMA data_version triggers reload.
  assert.equal(store.publicStats(62999).saved_seconds, 30);
  const reloaded = store.publicStats(63000);
  assert.equal(reloaded.cached_records, 1);
  assert.equal(reloaded.saved_seconds, 12);
  external.prepare("UPDATE records SET active = 0 WHERE id = ?").run(first);
  const empty = store.publicStats(123000);
  assert.equal(empty.cached_videos, 0);
  assert.equal(empty.cached_parts, 0);
  assert.equal(empty.saved_seconds, 0);
});
