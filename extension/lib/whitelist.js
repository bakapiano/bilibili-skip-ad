import { AppError } from "./core.js";

// 白名单只接受数字 ID，避免昵称改名的歧义：UP 主用 mid，合集用 season id。
// 每行一个条目，也允许逗号、分号或空格分隔，`#` 之后视为注释。
const UP_LABELS = new Set(["up", "up主", "mid", "uid"]);
const SEASON_LABELS = new Set(["season", "sid", "合集", "collection", "series"]);
const WHITELIST_MAX_LENGTH = 8000;
const WHITELIST_MAX_ENTRIES = 500;

function normalizeId(raw) {
  const text = String(raw ?? "").trim();
  return /^\d{1,20}$/.test(text) ? text.replace(/^0+(?=\d)/, "") : "";
}

/**
 * 解析单个白名单条目，识别 UP 主 mid、合集 season id，以及 B 站页面链接。
 * 无法识别的条目返回 null，由调用方决定是忽略还是报错。
 */
export function parseWhitelistEntry(raw) {
  const entry = String(raw ?? "").trim();
  if (!entry) {
    return null;
  }
  const lowered = entry.toLowerCase();
  const sidMatch = entry.match(/[?&]sid=(\d+)/i);
  if (sidMatch) {
    return { kind: "season", id: sidMatch[1] };
  }
  const spaceMatch = entry.match(/space\.bilibili\.com\/(\d+)/i);
  if (spaceMatch) {
    return { kind: "up", id: spaceMatch[1] };
  }
  const separator = entry.search(/[:：=]/);
  if (separator > 0) {
    const label = lowered.slice(0, separator).trim();
    const id = normalizeId(entry.slice(separator + 1));
    if (id && UP_LABELS.has(label)) {
      return { kind: "up", id };
    }
    if (id && SEASON_LABELS.has(label)) {
      return { kind: "season", id };
    }
    return null;
  }
  const id = normalizeId(entry);
  return id ? { kind: "up", id } : null;
}

export function parseWhitelist(text) {
  const source = typeof text === "string" ? text : "";
  if (source.length > WHITELIST_MAX_LENGTH) {
    throw new AppError("SETTINGS", "白名单内容过长，请精简后再保存。");
  }
  const ups = new Set();
  const seasons = new Set();
  const invalid = [];
  for (const line of source.split(/\r?\n/)) {
    const content = line.split("#")[0];
    for (const token of content.split(/[\s,;，；、]+/)) {
      const trimmed = token.trim();
      if (!trimmed) {
        continue;
      }
      const parsed = parseWhitelistEntry(trimmed);
      if (!parsed) {
        invalid.push(trimmed);
        continue;
      }
      (parsed.kind === "up" ? ups : seasons).add(parsed.id);
    }
  }
  if (ups.size + seasons.size > WHITELIST_MAX_ENTRIES) {
    throw new AppError("SETTINGS", "白名单条目过多，请精简后再保存。");
  }
  return {
    ups: [...ups].sort(),
    seasons: [...seasons].sort(),
    invalid,
  };
}

export function whitelistRules(settings) {
  try {
    return parseWhitelist(settings?.whitelist);
  } catch {
    // 已保存的历史数据不阻塞播放；解析失败时按空白名单处理。
    return { ups: [], seasons: [], invalid: [] };
  }
}

/**
 * 从视频元数据里取出白名单需要的主体信息。合集既可能出现在 ugc_season，
 * 也可能以 season_id 字段返回，两者都按合集处理。
 */
export function whitelistSubjects(metadata) {
  const meta = metadata?.meta || metadata || {};
  const owner = meta.owner || metadata?.owner || {};
  const season = meta.ugc_season || meta.ugcSeason || {};
  const mid = normalizeId(owner.mid ?? meta.mid ?? metadata?.owner?.mid);
  const seasonId = normalizeId(season.id ?? meta.season_id ?? meta.seasonId);
  return { mid, seasonId };
}

export function whitelistMatch(subjects, rules) {
  if (!subjects) {
    return null;
  }
  if (subjects.mid && rules.ups.includes(subjects.mid)) {
    return { kind: "up", id: subjects.mid };
  }
  if (subjects.seasonId && rules.seasons.includes(subjects.seasonId)) {
    return { kind: "season", id: subjects.seasonId };
  }
  return null;
}

export function whitelistReason(hit) {
  if (!hit) {
    return "";
  }
  return hit.kind === "up" ? `UP 主 ${hit.id}` : `合集 ${hit.id}`;
}

export function whitelistNotice(hit) {
  const reason = hit ? `（${whitelistReason(hit)}）` : "";
  return `识别白名单${reason}：只比对公共识别结果，不转写、不调用模型`;
}
