(() => {
  "use strict";
  const api = {
    parse(value) {
      try {
        const url = new URL(value);
        const match = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/);
        const page = Number(url.searchParams.get("p") || 1);
        return url.protocol === "https:" &&
          url.hostname === "www.bilibili.com" &&
          match &&
          Number.isSafeInteger(page) &&
          page > 0 &&
          page <= 1000
          ? { bvid: match[1], page, route: `${match[1]}:p${page}` }
          : null;
      } catch {
        return null;
      }
    },
    stamp(value) {
      return `${String(Math.floor(value / 60)).padStart(2, "0")}:${(value % 60).toFixed(1).padStart(4, "0")}`;
    },
    formatClock(seconds) {
      const total = Math.max(0, Math.round(Number(seconds) || 0));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      if (h > 0) {
        return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
      }
      return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    },
    matches(record, ref, duration) {
      return Boolean(
        record &&
        ref &&
        record.video?.bvid === ref.bvid &&
        record.video.page === ref.page &&
        Number.isFinite(duration) &&
        duration > 0 &&
        Math.abs(record.video.duration - duration) <= 2,
      );
    },
    at(segments, time, ignored = new Set()) {
      return segments.find(
        (segment, index) =>
          !segment.dismissed && !ignored.has(index) && time >= segment.start && time < segment.end,
      );
    },
    automatic(record, segment, threshold) {
      if (!record || !segment || segment.dismissed) {
        return false;
      }
      const activeTotal = record.segments
        .filter((item) => !item.dismissed)
        .reduce((sum, item) => sum + item.end - item.start, 0);
      return (
        (segment.manual ||
          (record.decisionMode === "confirmed"
            ? true
            : record.decisionMode === "two-tier"
              ? ["first-pass", "thinking-review"].includes(segment.decisionSource)
              : segment.confidence >= threshold)) &&
        activeTotal < record.video.duration * 0.5
      );
    },
    netDuration(record, threshold) {
      if (!record?.video?.duration || !Array.isArray(record.segments)) {
        return null;
      }
      const active = record.segments.filter(
        (item) => !item.dismissed && api.automatic(record, item, threshold),
      );
      if (!active.length) {
        return null;
      }
      // Merge overlapping intervals before subtracting.
      const sorted = active.map((item) => [item.start, item.end]).sort((a, b) => a[0] - b[0]);
      const merged = [sorted[0]];
      for (const [start, end] of sorted.slice(1)) {
        const last = merged.at(-1);
        if (start <= last[1]) {
          last[1] = Math.max(last[1], end);
        } else {
          merged.push([start, end]);
        }
      }
      const skipped = merged.reduce((sum, [start, end]) => sum + Math.max(0, end - start), 0);
      if (skipped < 1) {
        return null;
      }
      return {
        total: record.video.duration,
        skipped,
        net: Math.max(0, record.video.duration - skipped),
      };
    },
    decisionLabel(segment) {
      if (segment.dismissed) {
        return "已取消";
      }
      const base = segment.manual
        ? "手动标记"
        : segment.decisionSource === "thinking-review"
          ? "已复核"
          : "";
      if (segment.edited) {
        return base ? `${base}（已微调）` : "已微调";
      }
      return base;
    },
    sourceLabel(source) {
      return (
        {
          "local-cache": "本地缓存",
          shared: "线上缓存",
          deepseek: "DeepSeek",
          compatible: "自定义接口",
          manual: "手动标记",
        }[source] || "本地标记"
      );
    },
    subtitleLabel(source) {
      if (source?.startsWith("local-asr:")) {
        return "字幕：本机语音转写";
      }
      if (typeof source !== "string" || !source.startsWith("bilibili:")) {
        return "";
      }
      const code = source.slice("bilibili:".length);
      const language = code.replace(/^ai-/, "").split("-")[0];
      const label = { zh: "中文", en: "英文", ja: "日文", ko: "韩文" }[language] || language;
      return `字幕：${label}${code.startsWith("ai-") ? "（AI）" : ""}`;
    },
  };
  globalThis.BiliSkipPlayer = api;
})();
