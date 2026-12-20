import { assert, identity } from "./core.js";

// 有限预读的上限与设置页保持一致；无限模式只受页面里实际候选数量的安全上限约束。
export const PREFETCH_LIMIT = 50;
export const PREFETCH_UNLIMITED_LIMIT = 500;

// 转写耗时大致与视频时长成正比；识别按每次模型调用计固定开销。
// 数值偏保守，用于在播放剩余时间不足时把预读让给下一个视频，避免半途而废。
export const ASR_SECONDS_PER_MEDIA_SECOND = 0.25;
export const ANALYZE_SECONDS = 8;
export const PREFETCH_MARGIN_SECONDS = 20;

export function estimateEntrySeconds(result) {
  if (!result || result.exempt || result.record || result.whitelist) {
    return 0;
  }
  if (result.asrRequired) {
    const duration = Number(result.video?.duration) || 0;
    return Math.round(duration * ASR_SECONDS_PER_MEDIA_SECOND + 2);
  }
  if (result.cueCount) {
    return ANALYZE_SECONDS;
  }
  return 0;
}

// 校验播放列表候选并去重；身份仍走 core 的 identity，避免接受任意来路参数。
export function prefetchTargets(videos, { unlimited = false } = {}) {
  const limit = unlimited ? PREFETCH_UNLIMITED_LIMIT : PREFETCH_LIMIT;
  assert(Array.isArray(videos), "MESSAGE", "预读列表异常。");
  assert(videos.length <= limit, "MESSAGE", `单次最多预读${limit}个视频。`);
  const seen = new Set();
  const targets = [];
  for (const item of videos) {
    const ref = identity({ bvid: item?.bvid, page: item?.page });
    const key = `${ref.bvid}:p${ref.page}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    targets.push(ref);
  }
  return targets;
}

// 逐个准备后续视频：读字幕、按需转写并写入共享缓存；失败只影响该条目。
// analyze 为真时继续调用模型识别，让到达该视频前就已有可跳过的结果。
// guard 允许平台把单个视频的预读放进自己的互斥锁，避免多标签页重复消耗。
export async function prefetchVideos(
  service,
  videos,
  {
    transcribe = false,
    analyze = false,
    unlimited = false,
    remainingSeconds,
    guard,
    onProgress,
  } = {},
) {
  const targets = prefetchTargets(videos, { unlimited });
  // 报告口径：已识别 = 有可用结果；待识别 = 已有字幕等模型；待转写 = 还没有字幕。
  const summary = {
    total: targets.length,
    done: 0,
    prefetched: 0,
    cached: 0,
    transcribed: 0,
    analyzed: 0,
    skipped: 0,
    failed: 0,
    identified: 0,
    waitingTranscribe: 0,
    waitingAnalyze: 0,
    whitelisted: 0,
    deferred: 0,
  };
  // 面板按进度事件逐条刷新，不必等整个预读结束。
  const emit = async () => {
    if (typeof onProgress !== "function") {
      return;
    }
    try {
      await onProgress({ ...summary });
    } catch {
      // 进度通知失败不影响预读本身。
    }
  };
  await emit();
  // 当前视频剩余时间不足时不再开启新的条目，留给下一个视频继续预读。
  const budget =
    Number.isFinite(remainingSeconds) && remainingSeconds > 0
      ? Math.max(0, remainingSeconds - PREFETCH_MARGIN_SECONDS) * 1000
      : Number.POSITIVE_INFINITY;
  const startedAt = Date.now();
  for (const [index, ref] of targets.entries()) {
    if (Date.now() - startedAt >= budget) {
      summary.deferred += targets.length - index;
      break;
    }
    const task = () =>
      service.prepare(ref, { preferShared: true, transcribeForCache: transcribe === true });
    try {
      const result = await (typeof guard === "function" ? guard(ref, task) : task());
      if (result?.exempt) {
        summary.skipped += 1;
        summary.done += 1;
        await emit();
        continue;
      }
      summary.prefetched += 1;
      summary.done += 1;
      if (result?.record) {
        summary.cached += 1;
        summary.identified += 1;
      } else if (result?.whitelist) {
        // 白名单视频只比对公共结果，不会为它转写或调用模型。
        summary.whitelisted += 1;
      } else if (result?.asrRequired) {
        summary.waitingTranscribe += 1;
      } else if (result?.cueCount) {
        summary.waitingAnalyze += 1;
      } else {
        summary.skipped += 1;
      }
      if (result?.subtitleSource === "transcription") {
        summary.transcribed += 1;
      }
      // 每条转写完立即比对并识别，下一条视频在切换前尽早拿到结论。
      // 待转写条目没有字幕可分析，预读识别只处理已有字幕的视频。
      if (analyze === true && !result?.record && !result?.whitelist && result?.cueCount) {
        const analysisTask = () => service.analyze(ref, { force: false, automatic: true });
        try {
          const outcome = await (typeof guard === "function"
            ? guard(ref, analysisTask)
            : analysisTask());
          if (outcome?.record) {
            summary.analyzed += 1;
            summary.identified += 1;
            summary.waitingAnalyze = Math.max(0, summary.waitingAnalyze - 1);
          }
        } catch {
          summary.failed += 1;
        }
      }
      await emit();
    } catch {
      summary.failed += 1;
      summary.done += 1;
      await emit();
    }
  }
  return summary;
}
