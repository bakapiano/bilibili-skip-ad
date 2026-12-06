import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "./validation.js";

const DAY_MS = 86400000;
export const SUBMIT_INTERVAL_MS = 1000;
export const FEEDBACK_DEACTIVATE_THRESHOLD = 3;

function segmentTotals(segments) {
  let savedSeconds = 0;
  for (const segment of segments) {
    savedSeconds += Array.isArray(segment) ? segment[1] - segment[0] : segment.end - segment.start;
  }
  return {
    adSegments: segments.length,
    savedSeconds,
  };
}

function isNewerWinner(candidate, current) {
  if (!current) {
    return true;
  }
  const candidatePriority = candidate.priority ?? 30;
  const currentPriority = current.priority ?? 30;
  if (candidatePriority !== currentPriority) {
    return candidatePriority > currentPriority;
  }
  return (
    candidate.createdAt > current.createdAt ||
    (candidate.createdAt === current.createdAt && String(candidate.id) > String(current.id))
  );
}

function applyRecordStatsRow(index, row) {
  index.cachedRecords += 1;
  if (row.bvid !== null && row.bvid !== undefined) {
    index.videos.add(row.bvid);
  }
  const key = `${row.bvid}:${row.page}`;
  if (row.cid !== null && row.cid !== undefined && row.bvid !== null && row.bvid !== undefined) {
    index.cidToWinnerKey.set(`${row.bvid}:${row.cid}`, key);
  }
  if (isNewerWinner(row, index.winners.get(key))) {
    index.winners.set(key, {
      id: row.id,
      priority: row.priority ?? 30,
      createdAt: row.createdAt,
      adSegments: row.adSegments,
      savedSeconds: row.savedSeconds,
    });
  }
}

export class CacheStore {
  constructor(filename, options = {}) {
    if (filename !== ":memory:") {
      mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -32000;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS records (
        cache_key TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        request_hash TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS ip_counts (
        ip TEXT NOT NULL,
        day INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        limited INTEGER NOT NULL DEFAULT 0,
        stored INTEGER NOT NULL DEFAULT 0,
        last_admitted_at INTEGER,
        PRIMARY KEY (ip, day)
      );
      CREATE INDEX IF NOT EXISTS ip_counts_day ON ip_counts(day);
      CREATE TABLE IF NOT EXISTS transcripts (
        transcript_key TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        request_hash TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        review_status TEXT NOT NULL DEFAULT 'unreviewed'
      );
      CREATE TABLE IF NOT EXISTS server_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS skip_sets (
        id INTEGER PRIMARY KEY,
        hash_prefix TEXT NOT NULL,
        bvid TEXT NOT NULL,
        cid INTEGER NOT NULL,
        duration REAL NOT NULL,
        transcript_sha256 TEXT,
        source TEXT NOT NULL,
        source_version TEXT NOT NULL,
        model TEXT NOT NULL,
        priority INTEGER NOT NULL,
        segments_json TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        downvotes INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_skip_prefix ON skip_sets(hash_prefix, active);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_skip_identity
        ON skip_sets(bvid, cid, source, source_version, COALESCE(transcript_sha256, ''));
      CREATE INDEX IF NOT EXISTS idx_skip_own_bvid
        ON skip_sets(bvid, cid)
        WHERE source IN ('official', 'custom');
      CREATE TABLE IF NOT EXISTS skip_feedback (
        skip_set_id INTEGER NOT NULL,
        ip_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (skip_set_id, ip_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_skip_feedback_created ON skip_feedback(created_at);
    `);
    this.feedbackSalt = this.resolveFeedbackSalt(options.feedbackSalt);
    this.nextCleanup = 0;
    this.publicStatsCache = null;
    this.publicStatsIndex = null;
  }

  resolveFeedbackSalt(configuredSalt) {
    if (typeof configuredSalt === "string" && configuredSalt.trim().length > 0) {
      return configuredSalt.trim();
    }
    const existing = this.db
      .prepare("SELECT value FROM server_meta WHERE key = 'feedback_salt'")
      .get();
    if (existing) {
      return existing.value;
    }
    const generated = randomBytes(32).toString("hex");
    this.db
      .prepare("INSERT OR IGNORE INTO server_meta(key, value) VALUES ('feedback_salt', ?)")
      .run(generated);
    return this.db.prepare("SELECT value FROM server_meta WHERE key = 'feedback_salt'").get().value;
  }

  transaction(callback) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  prune(now) {
    if (now >= this.nextCleanup) {
      this.db.prepare("DELETE FROM ip_counts WHERE day < ?").run(Math.floor(now / DAY_MS) - 6);
      this.nextCleanup = now + 600000;
    }
  }

  consume(ip, now = Date.now()) {
    this.prune(now);
    return this.transaction(() => {
      const { last } = this.db
        .prepare("SELECT MAX(last_admitted_at) AS last FROM ip_counts WHERE ip = ?")
        .get(ip);
      const allowed = last === null || now - last >= SUBMIT_INTERVAL_MS;
      const day = Math.floor(now / DAY_MS);
      this.db
        .prepare(
          `
        INSERT INTO ip_counts(ip, day, attempts, limited, last_admitted_at)
        VALUES (?, ?, 1, ?, ?)
        ON CONFLICT(ip, day) DO UPDATE SET
          attempts = attempts + 1,
          limited = limited + excluded.limited,
          last_admitted_at = COALESCE(excluded.last_admitted_at, ip_counts.last_admitted_at)
      `,
        )
        .run(ip, day, allowed ? 0 : 1, allowed ? now : null);
      return {
        allowed,
        day,
        retryAfter: allowed ? 0 : Math.max(1, Math.ceil((last + SUBMIT_INTERVAL_MS - now) / 1000)),
      };
    });
  }

  save(cacheKey, requestHash, payload, ip, now) {
    const result = this.transaction(() => {
      const previous = this.db
        .prepare("SELECT id, request_hash, active FROM records WHERE cache_key = ?")
        .get(cacheKey);
      if (previous) {
        if (!previous.active) {
          throw new HttpError(410, "REVOKED", "该缓存记录已由维护者撤销。");
        }
        if (previous.request_hash !== requestHash) {
          throw new HttpError(409, "CACHE_EXISTS", "该视频与字幕版本已有共享标记。");
        }
        return {
          created: false,
          receipt: { schema_version: 1, status: "accepted", submission_id: previous.id },
        };
      }
      const id = randomUUID();
      this.db
        .prepare(
          "INSERT INTO records(cache_key, id, request_hash, payload, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(cacheKey, id, requestHash, JSON.stringify(payload), now);
      this.db
        .prepare("UPDATE ip_counts SET stored = stored + 1 WHERE ip = ? AND day = ?")
        .run(ip, Math.floor(now / DAY_MS));
      return {
        created: true,
        receipt: { schema_version: 1, status: "accepted", submission_id: id },
      };
    });
    if (result.created) {
      if (this.publicStatsIndex) {
        if (this.publicStatsIndex.hasOwnSkipSets) {
          this.publicStatsIndex = null;
        } else {
          const totals = segmentTotals(payload.segments);
          this.publicStatsIndex.seenV1Keys.add(
            `${payload.video.bvid}:${payload.video.cid}:${payload.transcript_sha256 || ""}:${payload.prompt_version || ""}`,
          );
          applyRecordStatsRow(this.publicStatsIndex, {
            id: result.receipt.submission_id,
            priority: 30,
            createdAt: now,
            bvid: payload.video.bvid,
            page: payload.video.page,
            cid: payload.video.cid,
            adSegments: totals.adSegments,
            savedSeconds: totals.savedSeconds,
          });
        }
      }
      this.publicStatsCache = null;
    }
    return result;
  }

  lookup(cacheKey) {
    const row = this.db
      .prepare("SELECT payload FROM records WHERE cache_key = ? AND active = 1")
      .get(cacheKey);
    if (!row) {
      return null;
    }
    const payload = JSON.parse(row.payload);
    return {
      schema_version: 1,
      status: "published",
      model: payload.model,
      prompt_version: payload.prompt_version,
      labels: payload.labels,
    };
  }

  lookupPrefix(prefix) {
    const rows = this.db
      .prepare(
        `
        SELECT id, bvid, cid, duration, transcript_sha256, source, source_version,
          model, priority, segments_json, summary, updated_at
        FROM skip_sets
        WHERE hash_prefix = ? AND active = 1
        ORDER BY priority DESC, updated_at DESC, id DESC
      `,
      )
      .all(prefix);
    const videos = {};
    let maxUpdatedAt = 0;
    let idSum = 0;
    for (const row of rows) {
      if (row.updated_at > maxUpdatedAt) {
        maxUpdatedAt = row.updated_at;
      }
      idSum += row.id;
      if (!Object.prototype.hasOwnProperty.call(videos, row.bvid)) {
        videos[row.bvid] = [];
      }
      videos[row.bvid].push({
        id: row.id,
        cid: row.cid,
        duration: row.duration,
        source: row.source,
        source_version: row.source_version,
        model: row.model,
        priority: row.priority,
        tsha: row.transcript_sha256 || null,
        summary: row.summary,
        s: JSON.parse(row.segments_json),
      });
    }
    return {
      etag: `"v2-${prefix}-${rows.length}-${maxUpdatedAt}-${idSum}"`,
      body: {
        schema_version: 2,
        prefix,
        videos,
      },
    };
  }

  saveV2(entry, ip, now) {
    const segmentsJson = JSON.stringify(entry.segments);
    const result = this.transaction(() => {
      const existing = this.db
        .prepare(
          `
          SELECT id, active, downvotes
          FROM skip_sets
          WHERE bvid = ?
            AND cid = ?
            AND source = ?
            AND source_version = ?
            AND COALESCE(transcript_sha256, '') = COALESCE(?, '')
        `,
        )
        .get(
          entry.bvid,
          entry.cid,
          entry.source,
          entry.source_version,
          entry.transcript_sha256 || null,
        );
      if (existing) {
        if (!existing.active) {
          throw new HttpError(410, "REVOKED", "该缓存记录已由社区反馈或维护者撤销。");
        }
        this.db
          .prepare(
            `
            UPDATE skip_sets
            SET hash_prefix = ?,
              duration = ?,
              model = ?,
              priority = ?,
              segments_json = ?,
              summary = ?,
              updated_at = ?
            WHERE id = ?
          `,
          )
          .run(
            entry.hash_prefix,
            entry.duration,
            entry.model,
            entry.priority,
            segmentsJson,
            entry.summary,
            now,
            existing.id,
          );
        return {
          created: false,
          receipt: {
            schema_version: 2,
            status: "accepted",
            id: existing.id,
            prefix: entry.hash_prefix,
            priority: entry.priority,
            created: false,
          },
        };
      }
      const inserted = this.db
        .prepare(
          `
          INSERT INTO skip_sets(
            hash_prefix, bvid, cid, duration, transcript_sha256, source, source_version,
            model, priority, segments_json, summary, downvotes, active, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
        `,
        )
        .run(
          entry.hash_prefix,
          entry.bvid,
          entry.cid,
          entry.duration,
          entry.transcript_sha256 || null,
          entry.source,
          entry.source_version,
          entry.model,
          entry.priority,
          segmentsJson,
          entry.summary,
          now,
        );
      this.db
        .prepare("UPDATE ip_counts SET stored = stored + 1 WHERE ip = ? AND day = ?")
        .run(ip, Math.floor(now / DAY_MS));
      return {
        created: true,
        receipt: {
          schema_version: 2,
          status: "accepted",
          id: Number(inserted.lastInsertRowid),
          prefix: entry.hash_prefix,
          priority: entry.priority,
          created: true,
        },
      };
    });
    this.publicStatsCache = null;
    this.publicStatsIndex = null;
    return result;
  }

  recordFeedback(target, ip, now) {
    const ipHash = createHmac("sha256", this.feedbackSalt).update(ip).digest("hex");
    const result = this.transaction(() => {
      let row;
      if (target.by === "id") {
        row = this.db
          .prepare("SELECT id, source, downvotes, active FROM skip_sets WHERE id = ?")
          .get(target.skip_set_id);
      } else if (target.hasTsha) {
        row = this.db
          .prepare(
            `
            SELECT id, source, downvotes, active
            FROM skip_sets
            WHERE bvid = ?
              AND cid = ?
              AND source = ?
              AND source_version = ?
              AND COALESCE(transcript_sha256, '') = COALESCE(?, '')
          `,
          )
          .get(
            target.bvid,
            target.cid,
            target.source,
            target.source_version,
            target.transcript_sha256,
          );
      } else {
        row = this.db
          .prepare(
            `
            SELECT id, source, downvotes, active
            FROM skip_sets
            WHERE bvid = ? AND cid = ? AND source = ? AND source_version = ?
            ORDER BY active DESC, updated_at DESC, id DESC
            LIMIT 1
          `,
          )
          .get(target.bvid, target.cid, target.source, target.source_version);
      }
      if (!row) {
        throw new HttpError(404, "NOT_FOUND", "未找到对应的跳过标记。");
      }
      const inserted =
        this.db
          .prepare(
            "INSERT OR IGNORE INTO skip_feedback(skip_set_id, ip_hash, created_at) VALUES (?, ?, ?)",
          )
          .run(row.id, ipHash, now).changes > 0;
      let downvotes = row.downvotes;
      let active = row.active;
      if (inserted) {
        downvotes = row.downvotes + 1;
        active = downvotes >= FEEDBACK_DEACTIVATE_THRESHOLD ? 0 : row.active;
        this.db
          .prepare("UPDATE skip_sets SET downvotes = ?, active = ?, updated_at = ? WHERE id = ?")
          .run(downvotes, active, now, row.id);
      }
      return {
        skip_set_id: row.id,
        source: row.source,
        counted: inserted,
        downvotes,
        active: Boolean(active),
        deactivated: Boolean(row.active) && !active,
      };
    });
    if (result.deactivated && (result.source === "official" || result.source === "custom")) {
      this.publicStatsCache = null;
      this.publicStatsIndex = null;
    }
    return result;
  }

  saveTranscript(transcriptKey, requestHash, payload, ip, now) {
    return this.transaction(() => {
      const previous = this.db
        .prepare("SELECT id FROM transcripts WHERE transcript_key = ?")
        .get(transcriptKey);
      if (previous) {
        return {
          created: false,
          receipt: { schema_version: 1, status: "accepted", submission_id: previous.id },
        };
      }
      const id = randomUUID();
      this.db
        .prepare(
          "INSERT INTO transcripts(transcript_key, id, request_hash, payload, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(transcriptKey, id, requestHash, JSON.stringify(payload), now);
      this.db
        .prepare("UPDATE ip_counts SET stored = stored + 1 WHERE ip = ? AND day = ?")
        .run(ip, Math.floor(now / DAY_MS));
      return {
        created: true,
        receipt: { schema_version: 1, status: "accepted", submission_id: id },
      };
    });
  }

  transcriptStats() {
    return this.db
      .prepare(
        "SELECT COUNT(*) AS transcripts, COUNT(DISTINCT json_extract(payload, '$.video.bvid')) AS videos, MAX(created_at) AS latest_at FROM transcripts",
      )
      .get();
  }

  buildPublicStatsIndex() {
    // Public stats count only BiliSkip-owned active cache (legacy records + v2 official/custom)
    // while excluding imported third-party historical sets (bsbsb). Stream records without
    // ORDER BY/GROUP BY/DISTINCT and stream own skip_sets via partial index idx_skip_own_bvid
    // so SQLite creates zero temp B-trees and skips all bsbsb rows in O(1) memory.
    const dataVersion = this.db.prepare("PRAGMA data_version").get().data_version;
    const index = {
      dataVersion,
      hasOwnSkipSets: false,
      cachedRecords: 0,
      videos: new Set(),
      winners: new Map(),
      cidToWinnerKey: new Map(),
      seenV1Keys: new Set(),
      extraVideos: 0,
      extraParts: 0,
      extraAdSegments: 0,
      extraSavedSeconds: 0,
    };
    const recordStatement = this.db.prepare(
      `
      SELECT id,
        created_at,
        json_extract(payload, '$.video.bvid') AS bvid,
        json_extract(payload, '$.video.page') AS page,
        json_extract(payload, '$.video.cid') AS cid,
        json_extract(payload, '$.transcript_sha256') AS transcript_sha256,
        json_extract(payload, '$.prompt_version') AS prompt_version,
        COALESCE(json_array_length(payload, '$.segments'), 0) AS ad_segments,
        COALESCE((SELECT SUM(json_extract(segment.value, '$.end') -
          json_extract(segment.value, '$.start'))
          FROM json_each(payload, '$.segments') AS segment), 0) AS saved_seconds
      FROM records
      WHERE active = 1
    `,
    );
    for (const row of recordStatement.iterate()) {
      index.seenV1Keys.add(
        `${row.bvid}:${row.cid}:${row.transcript_sha256 || ""}:${row.prompt_version || ""}`,
      );
      applyRecordStatsRow(index, {
        id: row.id,
        priority: 30,
        createdAt: row.created_at,
        bvid: row.bvid,
        page: row.page,
        cid: row.cid,
        adSegments: row.ad_segments,
        savedSeconds: row.saved_seconds,
      });
    }
    if (
      !this.db
        .prepare("SELECT 1 FROM skip_sets WHERE source IN ('official', 'custom') LIMIT 1")
        .get()
    ) {
      return index;
    }
    index.hasOwnSkipSets = true;
    let prevBvid = null;
    let partBvid = null;
    let partCid = null;
    let partWinner = null;
    const flushPart = () => {
      if (partWinner) {
        index.extraParts += 1;
        index.extraAdSegments += partWinner.adSegments;
        index.extraSavedSeconds += partWinner.savedSeconds;
        partWinner = null;
      }
    };
    const v2Statement = this.db.prepare(
      `
      SELECT id, bvid, cid, source, source_version, transcript_sha256, priority, segments_json, updated_at
      FROM skip_sets
      WHERE active = 1 AND source IN ('official', 'custom')
      ORDER BY bvid, cid
    `,
    );
    for (const row of v2Statement.iterate()) {
      if (
        row.source === "official" &&
        index.seenV1Keys.has(
          `${row.bvid}:${row.cid}:${row.transcript_sha256 || ""}:${row.source_version}`,
        )
      ) {
        continue;
      }
      index.cachedRecords += 1;
      if (row.bvid !== prevBvid) {
        if (!index.videos.has(row.bvid)) {
          index.extraVideos += 1;
        }
        prevBvid = row.bvid;
      }
      const segments = JSON.parse(row.segments_json);
      const totals = segmentTotals(segments);
      const candidate = {
        id: `v2:${row.id}`,
        priority: row.priority,
        createdAt: row.updated_at,
        adSegments: totals.adSegments,
        savedSeconds: totals.savedSeconds,
      };
      const recordKey = index.cidToWinnerKey.get(`${row.bvid}:${row.cid}`);
      if (recordKey) {
        if (isNewerWinner(candidate, index.winners.get(recordKey))) {
          index.winners.set(recordKey, candidate);
        }
        continue;
      }
      if (row.bvid !== partBvid || row.cid !== partCid) {
        flushPart();
        partBvid = row.bvid;
        partCid = row.cid;
      }
      if (isNewerWinner(candidate, partWinner)) {
        partWinner = candidate;
      }
    }
    flushPart();
    return index;
  }

  publicStats(now = Date.now()) {
    if (this.publicStatsCache && now < this.publicStatsCache.expiresAt) {
      return this.publicStatsCache.value;
    }
    if (
      !this.publicStatsIndex ||
      this.db.prepare("PRAGMA data_version").get().data_version !==
        this.publicStatsIndex.dataVersion
    ) {
      this.publicStatsIndex = this.buildPublicStatsIndex();
    }
    let adSegments = this.publicStatsIndex.extraAdSegments;
    let savedSeconds = this.publicStatsIndex.extraSavedSeconds;
    for (const winner of this.publicStatsIndex.winners.values()) {
      adSegments += winner.adSegments;
      savedSeconds += winner.savedSeconds;
    }
    const value = {
      schema_version: 1,
      cached_videos: this.publicStatsIndex.videos.size + this.publicStatsIndex.extraVideos,
      cached_parts: this.publicStatsIndex.winners.size + this.publicStatsIndex.extraParts,
      cached_records: this.publicStatsIndex.cachedRecords,
      ad_segments: adSegments,
      saved_seconds: Math.round(savedSeconds * 1000) / 1000,
      basis: "latest-active-per-video-part-ad-duration",
      updated_at: new Date(now).toISOString(),
    };
    this.publicStatsCache = { value, expiresAt: now + 60000 };
    return value;
  }

  stats() {
    this.prune(Date.now());
    return this.db
      .prepare(
        "SELECT ip, day, attempts, limited, stored FROM ip_counts ORDER BY day DESC, attempts DESC LIMIT 100",
      )
      .all()
      .map((row) => ({ ...row, day: new Date(row.day * DAY_MS).toISOString().slice(0, 10) }));
  }

  recent() {
    return this.db
      .prepare(
        "SELECT id, active, created_at, payload FROM records ORDER BY created_at DESC LIMIT 20",
      )
      .all()
      .map(({ payload, ...row }) => ({ ...row, video: JSON.parse(payload).video }));
  }

  revoke(id) {
    const changes = this.db.prepare("UPDATE records SET active = 0 WHERE id = ?").run(id).changes;
    if (changes) {
      this.publicStatsCache = null;
      this.publicStatsIndex = null;
    }
    return changes;
  }

  revokeV2(id, now = Date.now()) {
    const changes = this.db
      .prepare("UPDATE skip_sets SET active = 0, updated_at = ? WHERE id = ? AND active = 1")
      .run(now, id).changes;
    if (changes) {
      this.publicStatsCache = null;
      this.publicStatsIndex = null;
    }
    return changes;
  }

  close() {
    this.db.close();
  }
}
