(() => {
  "use strict";
  class Timeline {
    constructor(doc = document) {
      this.document = doc;
      this.layers = new Map();
      this.tooltip = null;
      this.tooltipTarget = null;
      this.tooltipCleanup = null;
      this.activeRecord = null;
      this.activeSegments = [];
      this.netEl = null;
    }
    remove(wrap, entry) {
      entry.layer.remove();
      if (entry.positionChanged && wrap.style.position === "relative") {
        wrap.style.position = entry.previousPosition;
      }
      this.layers.delete(wrap);
    }
    clearTooltip() {
      this.tooltipCleanup?.();
      this.tooltipCleanup = null;
      this.tooltip?.remove();
      this.tooltip = null;
      this.tooltipTarget = null;
    }
    clearNetDuration() {
      this.netEl?.remove();
      this.netEl = null;
    }
    clear() {
      for (const [wrap, entry] of this.layers) {
        this.remove(wrap, entry);
      }
      this.activeRecord = null;
      this.activeSegments = [];
      this.clearTooltip();
      this.clearNetDuration();
    }
    syncTooltip(player) {
      const seekBar =
        player?.querySelector?.(".bpx-player-progress-wrap") ||
        player?.querySelector?.(".bpx-player-progress-schedule-wrap") ||
        null;
      if (!seekBar || !this.activeRecord || !this.activeSegments.length) {
        this.clearTooltip();
        return;
      }
      if (this.tooltipTarget === seekBar && this.tooltip?.isConnected) {
        return;
      }
      this.clearTooltip();
      const tip = this.document.createElement("div");
      tip.className = "biliskip-timeline-tooltip";
      tip.setAttribute("aria-hidden", "true");
      tip.style.cssText =
        "position:absolute;bottom:calc(100% + 10px);left:0;transform:translateX(-50%);display:none;pointer-events:none;z-index:60;white-space:nowrap;padding:3px 8px;border-radius:6px;background:rgba(24,25,28,0.92);border:1px solid rgba(255,181,71,0.55);color:#fff;font:600 11px/1.4 system-ui,'Microsoft YaHei',sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.3)";
      if (globalThis.getComputedStyle(seekBar).position === "static") {
        seekBar.style.position = "relative";
      }
      seekBar.append(tip);
      const onMove = (event) => {
        const record = this.activeRecord;
        const segments = this.activeSegments;
        if (!record?.video?.duration || !segments.length) {
          tip.style.display = "none";
          return;
        }
        const rect = seekBar.getBoundingClientRect();
        if (rect.width <= 0) {
          tip.style.display = "none";
          return;
        }
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const time = ratio * record.video.duration;
        const hit = segments.find((item) => time >= item.start && time <= item.end);
        if (!hit) {
          tip.style.display = "none";
          return;
        }
        const P = globalThis.BiliSkipPlayer;
        const range = P ? `${P.stamp(hit.start)}–${P.stamp(hit.end)}` : "";
        tip.textContent = `恰饭 · ${hit.brand || "广告"} ${range}`.trim();
        const clampedX = Math.max(56, Math.min(rect.width - 56, event.clientX - rect.left));
        tip.style.left = `${clampedX}px`;
        tip.style.display = "block";
      };
      const onLeave = () => {
        tip.style.display = "none";
      };
      seekBar.addEventListener("mousemove", onMove);
      seekBar.addEventListener("mouseleave", onLeave);
      this.tooltip = tip;
      this.tooltipTarget = seekBar;
      this.tooltipCleanup = () => {
        seekBar.removeEventListener("mousemove", onMove);
        seekBar.removeEventListener("mouseleave", onLeave);
      };
    }
    syncNetDuration(player, netInfo) {
      const durationEl = player?.querySelector?.(".bpx-player-ctrl-time-duration") || null;
      const P = globalThis.BiliSkipPlayer;
      if (!durationEl || !netInfo || !P?.formatClock) {
        this.clearNetDuration();
        return;
      }
      if (!this.netEl || this.netEl.parentElement !== durationEl.parentElement) {
        this.clearNetDuration();
        const span = this.document.createElement("span");
        span.className = "biliskip-net-duration";
        span.style.cssText =
          "margin-left:4px;color:#ffb547;font-size:11px;font-variant-numeric:tabular-nums;opacity:0.92";
        durationEl.after(span);
        this.netEl = span;
      }
      const nextText = `(${P.formatClock(netInfo.net)})`;
      if (this.netEl.textContent !== nextText) {
        this.netEl.textContent = nextText;
        this.netEl.title = `跳过 ${Math.round(netInfo.skipped)} 秒恰饭后的净时长`;
      }
    }
    sync(record, video, segments = record?.segments || [], netInfo = null) {
      const player = video?.closest(".bpx-player-container");
      this.activeRecord = record && segments.length ? record : null;
      this.activeSegments = record && segments.length ? segments : [];
      const targets =
        record && segments.length && player
          ? Array.from(
              player.querySelectorAll(
                ".bpx-player-progress-schedule-wrap,.bpx-player-shadow-progress-schedule-wrap",
              ),
            )
          : [];
      const active = new Set(targets);
      for (const [wrap, entry] of this.layers) {
        if (!active.has(wrap) || !entry.layer.isConnected) {
          this.remove(wrap, entry);
        }
      }
      for (const wrap of targets) {
        let entry = this.layers.get(wrap);
        if (!entry) {
          const previousPosition = wrap.style.position;
          const positionChanged = globalThis.getComputedStyle(wrap).position === "static";
          if (positionChanged) {
            wrap.style.position = "relative";
          }
          const layer = this.document.createElement("div");
          layer.className = "biliskip-native-markers";
          layer.setAttribute("aria-hidden", "true");
          layer.style.cssText =
            "position:absolute;inset:0;display:block;pointer-events:none;z-index:2;overflow:hidden;border-radius:inherit";
          wrap.append(layer);
          entry = { layer, previousPosition, positionChanged, token: "" };
          this.layers.set(wrap, entry);
        }
        // A settings/preview change can alter the visible subset of the same record.
        const token = JSON.stringify([record.key, record.updatedAt || record.createdAt, segments]);
        if (entry.token === token) {
          continue;
        }
        entry.token = token;
        entry.layer.replaceChildren();
        for (const segment of segments) {
          const marker = this.document.createElement("span");
          marker.className = "biliskip-native-marker";
          marker.dataset.start = String(segment.start);
          marker.dataset.end = String(segment.end);
          marker.dataset.brand = segment.brand;
          marker.style.cssText =
            "position:absolute;top:0;height:100%;display:block;pointer-events:none;background:#ffb547;box-shadow:inset 0 0 0 1px #8b580044";
          marker.style.left = `${(segment.start / record.video.duration) * 100}%`;
          marker.style.width = `${((segment.end - segment.start) / record.video.duration) * 100}%`;
          entry.layer.append(marker);
        }
      }
      this.syncTooltip(player);
      this.syncNetDuration(player, netInfo);
    }
  }
  globalThis.BiliSkipTimeline = Timeline;
})();
