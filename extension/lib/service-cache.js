import { MODEL } from "./constants.js";
import { gatewayConfig, gatewayNamespace } from "./gateway.js";
import {
  assert,
  cacheKey,
  canonical,
  identity,
  isNumber,
  publicRecord,
  safeError
} from "./core.js";
function manualRecordKey(routeFn, input) {
  return `manual:${routeFn(input)}`;
}
function manualContext(routeFn, record) {
  return {
    version: 1,
    video: record.video,
    cues: [],
    source: "",
    video_key: record.video_key || `${routeFn(record.video)}:manual`,
    transcript_sha256: ""
  };
}
function recordTimestamp(record) {
  return Number(record?.updatedAt || record?.savedAt || record?.createdAt || 0);
}
function sharedRecordKey(context, tsha = null) {
  return `v2:shared:${context.video_key}:${tsha || "bsbsb"}`;
}
function validateConfirmedSegments(video, segments) {
  assert(
    Array.isArray(segments) && segments.length <= 50,
    "CACHE",
    "本地共享标记格式异常，请重新获取。"
  );
  return segments.map((segment) => {
    assert(
      segment && isNumber(segment.start) && isNumber(segment.end) && segment.start >= 0 && segment.start < segment.end && segment.end <= video.duration + 2,
      "CACHE",
      "本地共享标记时间越界，请重新获取。"
    );
    return {
      ...segment,
      end: Math.round(Math.min(segment.end, video.duration) * 1e3) / 1e3
    };
  });
}
function validateManualRecord(routeFn, ref, cached, expectedDuration = null) {
  const id = identity(ref);
  const cachedVideo = cached?.video;
  assert(
    cached && cached.source === "manual" && cachedVideo?.bvid === id.bvid && cachedVideo?.page === id.page && isNumber(cachedVideo?.duration) && cachedVideo.duration > 1 && (expectedDuration === null || Math.abs(cachedVideo.duration - expectedDuration) <= 2),
    "CACHE",
    "本地手动标记与当前视频不匹配。"
  );
  const duration = expectedDuration ?? cachedVideo.duration;
  const video = { ...cachedVideo, ...id, duration };
  const segments = validateConfirmedSegments(video, cached.segments);
  return {
    ...cached,
    video,
    video_key: cached.video_key || `${routeFn(id)}:manual`,
    segments
  };
}
async function findManualRecord(svc, input) {
  const id = identity(input);
  const key = manualRecordKey(svc.route.bind(svc), id);
  const manual = await svc.db.get("records", key);
  if (!manual || manual.source !== "manual") {
    return { manual: null, isLatest: false };
  }
  const manualTs = recordTimestamp(manual);
  const rows = typeof svc.db.all === "function" ? await svc.db.all("records") : [];
  const hasNewer = rows.some(
    (row) => row && row.key !== key && row.video?.bvid === id.bvid && row.video?.page === id.page && recordTimestamp(row) > manualTs
  );
  return { manual, isLatest: !hasNewer };
}
async function manualResult(svc, ref, cached, warning = "", expectedDuration = null) {
  const routeFn = svc.route.bind(svc);
  const validated = validateManualRecord(routeFn, ref, cached, expectedDuration);
  const context = manualContext(routeFn, validated);
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return { context, record: publicRecord(validated, "manual"), warning };
}
function makeRecord(svc, context, labels, details = {}) {
  const namespace = gatewayNamespace(details.gateway);
  const validated = svc.validate(context, labels);
  const now = Date.now();
  return {
    key: cacheKey(context, svc.promptVersion) + (namespace ? ":" + namespace : ""),
    version: 1,
    video: context.video,
    video_key: context.video_key,
    transcript_sha256: context.transcript_sha256,
    cueCount: context.cues.length,
    labels,
    ...validated,
    model: details.gateway?.model || MODEL,
    ...namespace ? { gatewayNamespace: namespace } : {},
    promptVersion: svc.promptVersion,
    ...svc.twoTier ? { decisionMode: "two-tier", analysis: details.analysis || null } : {},
    ...svc.localOnly ? { localOnly: true } : {},
    createdAt: now,
    savedAt: now,
    source: details.source || (namespace ? "compatible" : "deepseek"),
    usage: details.usage || null,
    elapsedMs: details.elapsedMs || 0
  };
}
function makeSharedRecord(context, matched, existing = null) {
  const rawSegments = matched.segments || [];
  const segments = rawSegments.map(({ start, end, brand, reason }) => ({
    start,
    end,
    brand,
    reason
  }));
  const signature = (list) => canonical((list || []).map(({ start, end, brand, reason }) => [start, end, brand, reason]));
  const sameSegments = existing && signature(existing.segments) === signature(segments);
  const now = Date.now();
  return {
    key: sharedRecordKey(context, matched.tsha || null),
    version: 2,
    video: context.video,
    video_key: context.video_key,
    transcript_sha256: matched.tsha || "",
    cueCount: context.cues.length,
    summary: matched.summary || "",
    segments,
    model: matched.model,
    promptVersion: matched.sourceVersion || "v2",
    decisionMode: "confirmed",
    skipSetId: matched.skipSetId,
    sharedSource: matched.sharedSource,
    createdAt: sameSegments ? existing.createdAt : now,
    savedAt: now,
    source: "shared",
    usage: null,
    elapsedMs: 0
  };
}
async function findLocalRecord(svc, context, ns) {
  const keys = [];
  if (context.transcript_sha256) {
    keys.push(cacheKey(context, svc.promptVersion) + (ns ? ":" + ns : ""));
    keys.push(sharedRecordKey(context, context.transcript_sha256));
  }
  keys.push(sharedRecordKey(context, null));
  keys.push(manualRecordKey(svc.route.bind(svc), context.video));
  const found = [];
  for (const key of keys) {
    const row = await svc.db.get("records", key);
    if (row) {
      found.push(row);
    }
  }
  if (!found.length) {
    return null;
  }
  found.sort((a, b) => recordTimestamp(b) - recordTimestamp(a));
  return found[0];
}
async function resolveConfirmedLocal(svc, context, cached, warning) {
  const cachedVideo = cached.video;
  assert(
    cachedVideo?.bvid === context.video.bvid && Math.abs((cachedVideo?.duration || 0) - context.video.duration) <= 2 && (!cached.transcript_sha256 || cached.transcript_sha256 === context.transcript_sha256),
    "CACHE",
    "本地共享标记与当前视频不匹配，请重新获取。"
  );
  const segments = validateConfirmedSegments(context.video, cached.segments);
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return {
    record: publicRecord(
      {
        ...cached,
        segments,
        video: context.video,
        video_key: context.video_key,
        cueCount: context.cues.length
      },
      "local-cache"
    ),
    warning
  };
}
async function resolveLocalResult({
  svc,
  context,
  cached,
  gateway,
  ns,
  warning
}) {
  if (cached.source === "manual") {
    const validated2 = validateManualRecord(
      svc.route.bind(svc),
      context.video,
      cached,
      context.video.duration
    );
    await svc.db.log({ type: "cache-hit", route: context.video_key });
    return {
      record: publicRecord(
        {
          ...validated2,
          video: context.video,
          video_key: context.video_key,
          cueCount: context.cues.length
        },
        "manual"
      ),
      warning
    };
  }
  if (cached.decisionMode === "confirmed") {
    return resolveConfirmedLocal(svc, context, cached, warning);
  }
  const validated = svc.validate(context, cached.labels);
  const versionOk = cached.model === (gateway?.model || MODEL) && (cached.gatewayNamespace || "") === ns && cached.promptVersion === svc.promptVersion && (!svc.twoTier || cached.decisionMode === "two-tier") && (!svc.localOnly || cached.localOnly === true);
  assert(versionOk, "CACHE", "本地标记版本异常，请重新分析。");
  const segments = cached.userModified ? validateConfirmedSegments(context.video, cached.segments) : validated.segments;
  await svc.db.log({ type: "cache-hit", route: context.video_key });
  return {
    record: publicRecord(
      {
        ...cached,
        ...validated,
        segments,
        video: context.video,
        video_key: context.video_key,
        transcript_sha256: context.transcript_sha256,
        cueCount: context.cues.length
      },
      "local-cache"
    ),
    warning
  };
}
async function lookupSharedRecord(svc, context, settings, cached, preferShared) {
  try {
    const matched = await svc.shared.lookup(context, settings);
    if (matched) {
      assert(
        matched.schemaVersion === 2 && Array.isArray(matched.segments) && (context.transcript_sha256 || matched.tsha === null),
        "SHARED_SCHEMA",
        "共享数据版本与当前视频不匹配。"
      );
      const record = makeSharedRecord(context, matched, cached);
      if (cached?.source === "manual") {
        record.savedAt = Math.max(record.savedAt, recordTimestamp(cached) + 1);
      }
      await svc.db.put("records", record);
      await svc.db.log({ type: "shared-hit", route: context.video_key });
      return { hit: { record: publicRecord(record), warning: "" }, warning: "" };
    }
    const warning = preferShared ? cached ? "线上暂无该视频缓存，继续使用本地记录" : "线上暂无该视频缓存，配置 API Key 可直接识别" : "";
    return { hit: null, warning };
  } catch (error) {
    return { hit: null, warning: safeError(error).message };
  }
}
async function findRecord(svc, context, allowShared = true, preferShared = false) {
  const settings = await svc.settings();
  const gateway = gatewayConfig(settings);
  const ns = gatewayNamespace(gateway);
  const cached = await findLocalRecord(svc, context, ns);
  if (cached && !preferShared) {
    return resolveLocalResult({ svc, context, cached, gateway, ns, warning: "" });
  }
  let warning = "";
  if (!svc.localOnly && allowShared && settings.sharedRead && svc.shared?.lookup) {
    const remote = await lookupSharedRecord(svc, context, settings, cached, preferShared);
    if (remote.hit) {
      return remote.hit;
    }
    warning = remote.warning;
  } else if (preferShared) {
    warning = svc.localOnly ? "当前模式的结果仅保存在本机，暂不读取线上缓存" : "线上缓存查询已关闭，可在设置中开启";
  }
  return cached ? resolveLocalResult({ svc, context, cached, gateway, ns, warning }) : { record: null, warning };
}
export {
  findLocalRecord,
  findManualRecord,
  findRecord,
  makeRecord,
  makeSharedRecord,
  manualContext,
  manualRecordKey,
  manualResult,
  recordTimestamp,
  sharedRecordKey,
  validateConfirmedSegments,
  validateManualRecord
};
