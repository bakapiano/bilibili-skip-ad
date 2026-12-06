#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const DEFAULT_SOURCE_VERSION = "bsbsb-2026-11-22";
export const DEFAULT_BSBSB_MODEL = "bsbsb";
export const DEFAULT_BSBSB_BRAND = "赞助商";
export const DEFAULT_BSBSB_REASON = "BSBSB 社区赞助标记";
export const DEFAULT_BATCH_SIZE = 5000;
export const MAX_SEGMENTS_PER_SET = 50;

const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const DIGITS_RE = /^\d+$/;

const REQUIRED_CSV_COLUMNS = [
  "videoID",
  "startTime",
  "endTime",
  "votes",
  "locked",
  "timeSubmitted",
  "category",
  "actionType",
  "videoDuration",
  "hidden",
  "shadowHidden",
  "cid",
];

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

export function hashPrefix(bvid) {
  return createHash("sha256").update(bvid, "utf8").digest("hex").slice(0, 4);
}

export function ensureSkipSetsSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -32000;
    PRAGMA busy_timeout = 3000;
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
    CREATE TABLE IF NOT EXISTS skip_feedback (
      skip_set_id INTEGER NOT NULL,
      ip_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (skip_set_id, ip_hash)
    );
  `);
}

function prepareUpsertStatement(db) {
  return db.prepare(`
    INSERT INTO skip_sets (
      hash_prefix,
      bvid,
      cid,
      duration,
      transcript_sha256,
      source,
      source_version,
      model,
      priority,
      segments_json,
      summary,
      downvotes,
      active,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
    ON CONFLICT(bvid, cid, source, source_version, COALESCE(transcript_sha256, ''))
    DO UPDATE SET
      hash_prefix = excluded.hash_prefix,
      duration = excluded.duration,
      model = excluded.model,
      priority = excluded.priority,
      segments_json = excluded.segments_json,
      summary = excluded.summary,
      updated_at = excluded.updated_at
  `);
}

function runBatch(db, statement, batch) {
  if (batch.length === 0) {
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of batch) {
      statement.run(
        row.hashPrefix,
        row.bvid,
        row.cid,
        row.duration,
        row.transcriptSha256,
        row.source,
        row.sourceVersion,
        row.model,
        row.priority,
        row.segmentsJson,
        row.summary,
        row.updatedAt,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function parseQuotedCsvRecord(buffer, startPos, isEof) {
  const record = [];
  let field = "";
  let inQuotes = false;
  let justClosedQuote = false;
  let i = startPos;

  for (; i < buffer.length; i += 1) {
    const ch = buffer[i];
    if (inQuotes) {
      if (ch === '"') {
        inQuotes = false;
        justClosedQuote = true;
      } else {
        field += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      justClosedQuote = false;
      if (ch === '"') {
        field += '"';
        inQuotes = true;
        continue;
      }
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\r") {
      // Ignore CR and terminate on LF.
    } else if (ch === "\n") {
      if (record.length > 0 || field.length > 0) {
        record.push(field);
        return { record, nextPos: i + 1 };
      }
      return { record: null, nextPos: i + 1 };
    } else {
      field += ch;
    }
  }

  if (!isEof) {
    return null;
  }

  if (record.length > 0 || field.length > 0) {
    record.push(field);
    return { record, nextPos: buffer.length };
  }
  return { record: null, nextPos: buffer.length };
}

function drainCsvBuffer(buffer, isEof, onRow) {
  let pos = 0;
  const len = buffer.length;

  while (pos < len) {
    const nlIndex = buffer.indexOf("\n", pos);
    if (nlIndex === -1 && !isEof) {
      break;
    }

    const lineEnd = nlIndex === -1 ? len : nlIndex;
    const quoteIndex = buffer.indexOf('"', pos);
    if (quoteIndex === -1 || quoteIndex >= lineEnd) {
      const trimmedEnd = lineEnd > pos && buffer[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
      if (trimmedEnd > pos) {
        onRow(buffer.slice(pos, trimmedEnd).split(","));
      }
      pos = nlIndex === -1 ? len : nlIndex + 1;
      continue;
    }

    const parsed = parseQuotedCsvRecord(buffer, pos, isEof);
    if (!parsed) {
      break;
    }
    if (parsed.record) {
      onRow(parsed.record);
    }
    pos = parsed.nextPos;
  }

  return pos === 0 ? buffer : buffer.slice(pos);
}

export async function parseCsvStream(stream, onRow) {
  let buffer = "";
  let isFirstChunk = true;

  for await (const rawChunk of stream) {
    let chunk = typeof rawChunk === "string" ? rawChunk : rawChunk.toString("utf8");
    if (isFirstChunk) {
      isFirstChunk = false;
      if (chunk.startsWith("\uFEFF")) {
        chunk = chunk.slice(1);
      }
    }
    buffer += chunk;
    buffer = drainCsvBuffer(buffer, false, onRow);
  }

  if (buffer.length > 0) {
    drainCsvBuffer(buffer, true, onRow);
  }
}

export async function* iterateCsvRecords(stream) {
  let buffer = "";
  let isFirstChunk = true;
  const pending = [];
  const collect = (row) => {
    pending.push(row);
  };

  for await (const rawChunk of stream) {
    let chunk = typeof rawChunk === "string" ? rawChunk : rawChunk.toString("utf8");
    if (isFirstChunk) {
      isFirstChunk = false;
      if (chunk.startsWith("\uFEFF")) {
        chunk = chunk.slice(1);
      }
    }
    buffer += chunk;
    buffer = drainCsvBuffer(buffer, false, collect);
    for (const row of pending) {
      yield row;
    }
    pending.length = 0;
  }

  if (buffer.length > 0) {
    drainCsvBuffer(buffer, true, collect);
    for (const row of pending) {
      yield row;
    }
    pending.length = 0;
  }
}

function parseFiniteNumber(raw) {
  if (raw === undefined || raw === null) {
    return Number.NaN;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return Number.NaN;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : Number.NaN;
}

function parseNonNegativeInt(raw, allowEmptyAsZero = false) {
  if (raw === undefined || raw === null) {
    return allowEmptyAsZero ? 0 : null;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return allowEmptyAsZero ? 0 : null;
  }
  if (!DIGITS_RE.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

function compareCandidatePriority(a, b) {
  if (b.locked !== a.locked) {
    return b.locked - a.locked;
  }
  if (b.votes !== a.votes) {
    return b.votes - a.votes;
  }
  if (b.timeSubmitted !== a.timeSubmitted) {
    return b.timeSubmitted - a.timeSubmitted;
  }
  const spanDiff = b.end - b.start - (a.end - a.start);
  if (spanDiff !== 0) {
    return spanDiff;
  }
  if (a.start !== b.start) {
    return a.start - b.start;
  }
  return a.end - b.end;
}

export function selectNonOverlappingSegments(candidates, maxSegments = MAX_SEGMENTS_PER_SET) {
  const ranked = [...candidates].sort(compareCandidatePriority);
  const kept = [];
  let overlapsDropped = 0;

  for (const candidate of ranked) {
    let overlaps = false;
    for (const existing of kept) {
      if (candidate.start < existing.end && existing.start < candidate.end) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) {
      overlapsDropped += 1;
      continue;
    }
    if (kept.length >= maxSegments) {
      overlapsDropped += 1;
      continue;
    }
    kept.push(candidate);
  }

  const ordered = [...kept].sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    ranked: kept,
    segments: ordered,
    overlapsDropped,
  };
}

export async function importBsbsbCsv(db, csvPath, options = {}) {
  const startedAt = Date.now();
  const dryRun = Boolean(options.dryRun);
  const sourceVersion = options.sourceVersion || DEFAULT_SOURCE_VERSION;
  const model = options.model || DEFAULT_BSBSB_MODEL;
  const batchSize =
    Number.isSafeInteger(options.batchSize) && options.batchSize > 0
      ? options.batchSize
      : DEFAULT_BATCH_SIZE;
  const now = Number.isSafeInteger(options.now) ? options.now : Date.now();
  const stream = options.stream || createReadStream(csvPath, { encoding: "utf8" });

  let header = null;
  let colIndex = null;

  const stats = {
    totalRows: 0,
    sponsorSkipRows: 0,
    cleanedRows: 0,
    filteredOutRows: 0,
    groupsTotal: 0,
    groupsImported: 0,
    groupsLocked: 0,
    groupsUnlocked: 0,
    droppedCoverage: 0,
    overlapsDropped: 0,
    segmentsWritten: 0,
    dryRun,
    elapsedMs: 0,
  };

  const groups = new Map();

  await parseCsvStream(stream, (cols) => {
    if (!header) {
      header = cols.map((item) => item.trim());
      colIndex = Object.create(null);
      for (let i = 0; i < header.length; i += 1) {
        colIndex[header[i]] = i;
      }
      const missing = REQUIRED_CSV_COLUMNS.filter((name) => colIndex[name] === undefined);
      if (missing.length > 0) {
        throw new Error(`CSV 缺少必要列: ${missing.join(", ")}`);
      }
      return;
    }

    stats.totalRows += 1;
    if (cols.length < header.length) {
      stats.filteredOutRows += 1;
      return;
    }

    const category = cols[colIndex.category];
    const actionType = cols[colIndex.actionType];
    if (category !== "sponsor" || actionType !== "skip") {
      stats.filteredOutRows += 1;
      return;
    }
    stats.sponsorSkipRows += 1;

    const hidden = parseFiniteNumber(cols[colIndex.hidden]);
    const shadowHidden = parseFiniteNumber(cols[colIndex.shadowHidden]);
    const votes = parseFiniteNumber(cols[colIndex.votes]);
    const lockedRaw = parseNonNegativeInt(cols[colIndex.locked], true);
    const bvid = cols[colIndex.videoID]?.trim() || "";
    const cid = parseNonNegativeInt(cols[colIndex.cid], true);
    const startTime = parseFiniteNumber(cols[colIndex.startTime]);
    const endTime = parseFiniteNumber(cols[colIndex.endTime]);
    const videoDurationRaw = cols[colIndex.videoDuration]?.trim() || "";
    const videoDuration = videoDurationRaw === "" ? 0 : parseFiniteNumber(videoDurationRaw);
    const timeSubmitted = parseNonNegativeInt(cols[colIndex.timeSubmitted], true) ?? 0;

    if (
      hidden !== 0 ||
      shadowHidden !== 0 ||
      !Number.isFinite(votes) ||
      votes < 0 ||
      (lockedRaw !== 0 && lockedRaw !== 1) ||
      !BVID_RE.test(bvid) ||
      cid === null ||
      !Number.isFinite(startTime) ||
      !Number.isFinite(endTime) ||
      startTime < 0 ||
      !(endTime > startTime + 1) ||
      !Number.isFinite(videoDuration) ||
      videoDuration < 0
    ) {
      stats.filteredOutRows += 1;
      return;
    }

    if (videoDuration > 0 && endTime > videoDuration + 2) {
      stats.filteredOutRows += 1;
      return;
    }

    const start = round3(startTime);
    const effectiveEnd = videoDuration > 0 ? Math.min(endTime, videoDuration) : endTime;
    const end = round3(effectiveEnd);
    if (!(end > start)) {
      stats.filteredOutRows += 1;
      return;
    }

    const description =
      colIndex.description !== undefined ? (cols[colIndex.description] || "").trim() : "";
    const reason = description ? description.slice(0, 2000) : DEFAULT_BSBSB_REASON;

    stats.cleanedRows += 1;
    const key = `${bvid}:${cid}`;
    let group = groups.get(key);
    if (!group) {
      group = { bvid, cid, candidates: [] };
      groups.set(key, group);
    }
    group.candidates.push({
      start,
      end,
      locked: lockedRaw,
      votes,
      timeSubmitted,
      duration: round3(videoDuration),
      reason,
    });
  });

  stats.groupsTotal = groups.size;

  let upsertStatement = null;
  if (!dryRun) {
    if (!db) {
      throw new Error("非 dry-run 模式必须提供 SQLite 数据库实例。");
    }
    ensureSkipSetsSchema(db);
    upsertStatement = prepareUpsertStatement(db);
  }

  const batch = [];
  for (const group of groups.values()) {
    const { ranked, segments, overlapsDropped } = selectNonOverlappingSegments(group.candidates);
    stats.overlapsDropped += overlapsDropped;

    let groupDuration = 0;
    for (const candidate of ranked) {
      if (candidate.duration > 0) {
        groupDuration = candidate.duration;
        break;
      }
    }

    const finalSegments = [];
    let totalAdDuration = 0;
    let hasLocked = false;
    let maxSubmitted = 0;

    for (const seg of segments) {
      const clampedEnd = groupDuration > 0 ? round3(Math.min(seg.end, groupDuration)) : seg.end;
      if (!(clampedEnd > seg.start)) {
        continue;
      }
      if (finalSegments.length > 0 && seg.start < finalSegments[finalSegments.length - 1][1]) {
        continue;
      }
      finalSegments.push([seg.start, clampedEnd, DEFAULT_BSBSB_BRAND, seg.reason]);
      totalAdDuration += clampedEnd - seg.start;
      if (seg.locked === 1) {
        hasLocked = true;
      }
      if (seg.timeSubmitted > maxSubmitted) {
        maxSubmitted = seg.timeSubmitted;
      }
    }

    if (finalSegments.length === 0) {
      continue;
    }

    if (groupDuration > 0 && totalAdDuration >= groupDuration * 0.5) {
      stats.droppedCoverage += 1;
      continue;
    }

    const priority = hasLocked ? 25 : 10;
    stats.groupsImported += 1;
    if (hasLocked) {
      stats.groupsLocked += 1;
    } else {
      stats.groupsUnlocked += 1;
    }
    stats.segmentsWritten += finalSegments.length;

    if (!dryRun) {
      batch.push({
        hashPrefix: hashPrefix(group.bvid),
        bvid: group.bvid,
        cid: group.cid,
        duration: groupDuration,
        transcriptSha256: null,
        source: "bsbsb",
        sourceVersion,
        model,
        priority,
        segmentsJson: JSON.stringify(finalSegments),
        summary: "",
        updatedAt: maxSubmitted > 0 ? maxSubmitted : now,
      });
      if (batch.length >= batchSize) {
        runBatch(db, upsertStatement, batch);
        batch.length = 0;
      }
    }
  }

  if (!dryRun && batch.length > 0) {
    runBatch(db, upsertStatement, batch);
    batch.length = 0;
  }

  stats.elapsedMs = Date.now() - startedAt;
  return stats;
}

function normalizeV1Row(row, now) {
  let payload;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const video = payload.video;
  if (!video || typeof video !== "object") {
    return null;
  }
  const bvid = typeof video.bvid === "string" ? video.bvid.trim() : "";
  const cid = video.cid;
  const duration = video.duration;
  const transcriptSha256 =
    typeof payload.transcript_sha256 === "string" ? payload.transcript_sha256.trim() : "";
  const model = typeof payload.model === "string" ? payload.model.trim() : "";
  const sourceVersion =
    typeof payload.prompt_version === "string" ? payload.prompt_version.trim() : "";

  if (
    !BVID_RE.test(bvid) ||
    !Number.isSafeInteger(cid) ||
    cid <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 86400 ||
    !SHA256_RE.test(transcriptSha256) ||
    !model ||
    model.length > 120 ||
    !sourceVersion ||
    sourceVersion.length > 80 ||
    !Array.isArray(payload.segments) ||
    payload.segments.length > MAX_SEGMENTS_PER_SET
  ) {
    return null;
  }

  const tuples = [];
  let prevEnd = 0;
  for (const segment of payload.segments) {
    if (!segment || typeof segment !== "object") {
      return null;
    }
    const start = round3(Number(segment.start));
    const end = round3(Number(segment.end));
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < prevEnd ||
      !(start < end) ||
      end > duration + 0.001
    ) {
      return null;
    }
    const clampedEnd = round3(Math.min(end, duration));
    if (!(clampedEnd > start)) {
      return null;
    }
    const brand =
      typeof segment.brand === "string" && segment.brand.trim()
        ? segment.brand.trim().slice(0, 200)
        : "广告";
    const reason =
      typeof segment.reason === "string" && segment.reason.trim()
        ? segment.reason.trim().slice(0, 2000)
        : "AI 识别广告";
    tuples.push([start, clampedEnd, brand, reason]);
    prevEnd = clampedEnd;
  }

  const summary =
    typeof payload.labels?.summary === "string" ? payload.labels.summary.slice(0, 2000) : "";
  const updatedAt =
    Number.isSafeInteger(row.created_at) && row.created_at > 0 ? row.created_at : now;

  return {
    hashPrefix: hashPrefix(bvid),
    bvid,
    cid,
    duration: round3(duration),
    transcriptSha256,
    source: "official",
    sourceVersion,
    model,
    priority: 30,
    segmentsJson: JSON.stringify(tuples),
    segmentCount: tuples.length,
    summary,
    updatedAt,
  };
}

export function migrateV1Records(db, options = {}) {
  const startedAt = Date.now();
  const dryRun = Boolean(options.dryRun);
  const batchSize =
    Number.isSafeInteger(options.batchSize) && options.batchSize > 0
      ? options.batchSize
      : DEFAULT_BATCH_SIZE;
  const now = Number.isSafeInteger(options.now) ? options.now : Date.now();

  const stats = {
    scanned: 0,
    migrated: 0,
    skipped: 0,
    segmentsWritten: 0,
    dryRun,
    elapsedMs: 0,
  };

  const hasRecordsTable = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'records'")
    .get();
  if (!hasRecordsTable) {
    stats.elapsedMs = Date.now() - startedAt;
    return stats;
  }

  let upsertStatement = null;
  if (!dryRun) {
    ensureSkipSetsSchema(db);
    upsertStatement = prepareUpsertStatement(db);
  }

  const rows = db
    .prepare(
      "SELECT cache_key, id, payload, created_at FROM records WHERE active = 1 ORDER BY created_at ASC, id ASC",
    )
    .all();

  const batch = [];
  for (const row of rows) {
    stats.scanned += 1;
    const normalized = normalizeV1Row(row, now);
    if (!normalized) {
      stats.skipped += 1;
      continue;
    }
    stats.migrated += 1;
    stats.segmentsWritten += normalized.segmentCount;
    if (!dryRun) {
      batch.push(normalized);
      if (batch.length >= batchSize) {
        runBatch(db, upsertStatement, batch);
        batch.length = 0;
      }
    }
  }

  if (!dryRun && batch.length > 0) {
    runBatch(db, upsertStatement, batch);
    batch.length = 0;
  }

  stats.elapsedMs = Date.now() - startedAt;
  return stats;
}

export function parseArgs(argv) {
  const args = {
    db: null,
    bsbsb: null,
    migrateV1: false,
    dryRun: false,
    sourceVersion: DEFAULT_SOURCE_VERSION,
    batchSize: DEFAULT_BATCH_SIZE,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--migrate-v1") {
      args.migrateV1 = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token.startsWith("--db=")) {
      args.db = token.slice("--db=".length);
    } else if (token === "--db") {
      args.db = argv[i + 1] ?? null;
      i += 1;
    } else if (token.startsWith("--bsbsb=")) {
      args.bsbsb = token.slice("--bsbsb=".length);
    } else if (token === "--bsbsb") {
      args.bsbsb = argv[i + 1] ?? null;
      i += 1;
    } else if (token.startsWith("--source-version=")) {
      args.sourceVersion = token.slice("--source-version=".length);
    } else if (token === "--source-version") {
      args.sourceVersion = argv[i + 1] ?? DEFAULT_SOURCE_VERSION;
      i += 1;
    } else if (token.startsWith("--batch-size=")) {
      args.batchSize = Number(token.slice("--batch-size=".length));
    } else if (token === "--batch-size") {
      args.batchSize = Number(argv[i + 1]);
      i += 1;
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }

  if (!args.help) {
    if (!args.bsbsb && !args.migrateV1) {
      throw new Error("必须至少指定 --bsbsb=<csv路径> 或 --migrate-v1 之一。");
    }
    if (!args.db && (!args.dryRun || args.migrateV1)) {
      throw new Error("必须通过 --db=<sqlite路径> 指定数据库文件。");
    }
    if (!Number.isSafeInteger(args.batchSize) || args.batchSize <= 0) {
      throw new Error("--batch-size 必须为正整数。");
    }
    if (!args.sourceVersion || args.sourceVersion.length > 80) {
      throw new Error("--source-version 不能为空且长度不能超过 80。");
    }
  }

  return args;
}

function usageText() {
  return [
    "用法: node scripts/import-bsbsb.mjs --db=<sqlite-path> [--bsbsb=<sponsorTimes.csv>] [--migrate-v1] [--dry-run]",
    "选项:",
    "  --db=<path>              目标 SQLite 数据库路径（写入时自动创建目录与表结构）",
    "  --bsbsb=<path>           导入 BSBSB sponsorTimes.csv（source=bsbsb）",
    "  --migrate-v1             将同库 legacy records 表的活跃记录迁移到 skip_sets（source=official）",
    "  --dry-run                仅解析与统计，不写入数据库",
    `  --source-version=<ver>   BSBSB 数据版本号（默认 ${DEFAULT_SOURCE_VERSION}）`,
    `  --batch-size=<n>         单事务批量写入条数（默认 ${DEFAULT_BATCH_SIZE}）`,
  ].join("\n");
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usageText());
    return { help: true };
  }

  let db = null;
  if (args.db) {
    if (args.db !== ":memory:" && !args.dryRun) {
      mkdirSync(path.dirname(path.resolve(args.db)), { recursive: true, mode: 0o700 });
    }
    db = args.dryRun ? new DatabaseSync(args.db, { readOnly: true }) : new DatabaseSync(args.db);
  }

  const summary = {
    db: args.db,
    dryRun: args.dryRun,
  };

  try {
    if (args.migrateV1) {
      summary.migrateV1 = migrateV1Records(db, {
        dryRun: args.dryRun,
        batchSize: args.batchSize,
      });
    }
    if (args.bsbsb) {
      summary.bsbsb = await importBsbsbCsv(db, args.bsbsb, {
        dryRun: args.dryRun,
        sourceVersion: args.sourceVersion,
        batchSize: args.batchSize,
      });
    }
  } finally {
    db?.close();
  }

  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
