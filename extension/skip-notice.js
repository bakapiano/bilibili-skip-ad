// Floating in-player skip notice card and keyboard shortcuts shared by Chrome and userscript.
(() => {
  "use strict";
  const SKIP_TOAST_MS = 4000;

  const STYLES = `
:host {
  all: initial;
  font: 12.5px/1.3 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  color: #f1f2f3;
}
.notice-wrap {
  position: absolute;
  right: 12px;
  bottom: 84px;
  z-index: 75;
  pointer-events: none;
  max-width: calc(100% - 24px);
}
.notice-card {
  position: relative;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 6px 8px 6px 10px;
  box-sizing: border-box;
  border-radius: 6px;
  background: rgba(20, 21, 24, 0.92);
  color: #f1f2f3;
  max-width: 100%;
  animation: bs-fade-in 160ms ease-out;
}
.notice-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 132px;
  font-size: 12.5px;
  font-weight: 600;
  color: #f1f2f3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.notice-title.error {
  color: #fca5a5;
  max-width: 160px;
}
.notice-primary-btn {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  background: rgba(255, 255, 255, 0.16);
  color: #f5f6f7;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.notice-primary-btn:hover {
  background: rgba(255, 255, 255, 0.26);
  border-color: rgba(255, 255, 255, 0.42);
  color: #ffffff;
}
.notice-kbd {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  height: 15px;
  font-size: 10px;
  line-height: 1;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.14);
  color: #e5e7eb;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.notice-secondary-btn {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid rgba(239, 68, 68, 0.5);
  background: rgba(220, 38, 38, 0.24);
  color: #fecaca;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.notice-secondary-btn:hover {
  background: rgba(220, 38, 38, 0.42);
  border-color: rgba(248, 113, 113, 0.78);
  color: #ffffff;
}
.notice-timer {
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.58);
  background: none;
  border: 0;
  border-radius: 4px;
  min-width: 28px;
  height: 22px;
  padding: 0 4px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
  transition: background-color 120ms ease, color 120ms ease;
}
.notice-timer:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
.notice-timer[data-state="stopped"] {
  color: #ffb547;
  background: rgba(255, 181, 71, 0.14);
}
.notice-timer[data-static="true"] {
  cursor: default;
}
.notice-timer[data-static="true"]:hover {
  background: none;
  color: rgba(255, 255, 255, 0.58);
}
.notice-close {
  flex: none;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: rgba(255, 255, 255, 0.56);
  font-size: 15px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  transition: background-color 120ms ease, color 120ms ease;
}
.notice-close:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}
.notice-svg {
  width: 12px;
  height: 12px;
  display: block;
  fill: currentColor;
  flex: none;
}
@keyframes bs-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
`;

  function createSvg(pathD, viewBox = "0 0 16 16", cls = "notice-svg") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", cls);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
  }

  // Inline SVG paths: pause, stop/pin, thumbs-down.
  const ICON_PAUSE = "M4 3h2.8v10H4V3zm5.2 0H12v10H9.2V3z";
  const ICON_STOP = "M4 4h8v8H4V4z";
  const ICON_DISMISS =
    "M9.7 13.4c-.4.4-1.1.3-1.4-.2L6.8 10H3.4c-.9 0-1.5-.8-1.3-1.7l1-4.2C3.3 3.4 3.9 3 4.6 3h5.9v7.2l-.8 3.2zM11.7 3H14v7h-2.3V3z";

  globalThis.BiliSkipNotice = function createSkipNotice({
    observe,
    control,
    openOptions,
    id = "biliskip-skip-notice",
  }) {
    const P = globalThis.BiliSkipPlayer;
    const abort = new AbortController();
    let host = null;
    let shadow = null;
    let wrap = null;
    let latest = null;
    let currentViewKey = "";
    let dismissedSkipId = 0;
    let dismissedSegmentKey = "";
    let dismissedErrorKey = "";
    let hovered = false;
    let pinned = false;
    let remainingMs = 0;
    let lastTick = 0;
    let timer = null;
    let destroyed = false;

    function findVideo() {
      return (
        Array.from(document.querySelectorAll(".bpx-player-container video"))
          .filter((el) => el.getBoundingClientRect().width > 100)
          .sort((a, b) => {
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            return br.width * br.height - ar.width * ar.height;
          })[0] || null
      );
    }

    function findMountTarget() {
      const video = findVideo();
      return (
        video?.closest(".bpx-player-video-area") ||
        video?.closest(".bpx-player-container") ||
        document.fullscreenElement ||
        null
      );
    }

    function ensureMounted() {
      const target = findMountTarget();
      if (!target) {
        unmount();
        return false;
      }
      if (!host) {
        host = document.createElement("div");
        host.id = id;
        host.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:75";
        shadow = host.attachShadow({ mode: "closed" });
        const style = document.createElement("style");
        style.textContent = STYLES;
        wrap = document.createElement("div");
        wrap.className = "notice-wrap";
        shadow.append(style, wrap);
        wrap.addEventListener("pointerenter", () => {
          hovered = true;
        });
        wrap.addEventListener("pointerleave", () => {
          hovered = false;
          lastTick = Date.now();
        });
        // Prevent clicking toast buttons from stealing Space/Arrow keyboard focus from Bilibili player.
        wrap.addEventListener(
          "mousedown",
          (event) => {
            if (event.button === 0 && event.target.closest("button")) {
              event.preventDefault();
            }
          },
          true,
        );
      }
      if (host.parentElement !== target) {
        if (globalThis.getComputedStyle(target).position === "static") {
          target.style.position = "relative";
        }
        target.append(host);
      }
      return true;
    }

    function unmount() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      currentViewKey = "";
      remainingMs = 0;
      pinned = false;
      if (wrap) {
        wrap.replaceChildren();
      }
      if (host) {
        host.remove();
        host = null;
        shadow = null;
        wrap = null;
      }
    }

    function clearCard() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      currentViewKey = "";
      remainingMs = 0;
      pinned = false;
      if (wrap) {
        wrap.replaceChildren();
      }
    }

    function runControl(payload) {
      if (!latest?.video) {
        return;
      }
      try {
        control({
          route: latest.video.route,
          recordToken: latest.recordToken || "",
          ...payload,
        });
      } catch {
        // Ignore stale toast clicks after route change.
      }
    }

    function formatRange(start, end) {
      const fmt = P.formatClock || P.stamp;
      return `${fmt(start)}–${fmt(end)}`;
    }

    function cleanBrand(brand) {
      const text = String(brand || "").trim();
      return text && text !== "广告" ? text : "";
    }

    function computeModel(snap) {
      if (!snap?.video || snap.editingMode || snap.player?.editingMode) {
        return null;
      }
      const skip = snap.player?.lastSkip;
      if (skip && snap.player?.canUndo && skip.id !== dismissedSkipId) {
        const brand = cleanBrand(skip.brand);
        const span = formatRange(skip.start, skip.end);
        return {
          mode: "skipped",
          key: `skip:${skip.id}`,
          timerKind: "countdown",
          countdownMs: SKIP_TOAST_MS,
          title: brand ? `已跳过 ${brand}` : "已跳过广告",
          tooltip: brand ? `已跳过 ${brand} ${span}` : `已跳过广告 ${span}`,
          primary: {
            label: "撤销跳过",
            kbd: "↵",
            onClick: () => {
              dismissedSkipId = skip.id;
              runControl({ action: "undo" });
            },
          },
          secondary: {
            label: "不是广告",
            onClick: () => {
              dismissedSkipId = skip.id;
              runControl({ action: "dismiss", index: skip.index, seekBack: true });
            },
          },
          onClose: () => {
            dismissedSkipId = skip.id;
            clearCard();
          },
        };
      }
      const seg = snap.player?.activeSegment;
      if (seg && snap.player?.ready) {
        const segKey = `${snap.recordToken}:${seg.index}`;
        if (segKey !== dismissedSegmentKey) {
          const brand = cleanBrand(seg.brand);
          const span = formatRange(seg.start, seg.end);
          return {
            mode: "segment",
            key: `seg:${segKey}`,
            timerKind: "media",
            segmentEnd: seg.end,
            segmentStart: seg.start,
            title: brand || "恰饭广告",
            tooltip: brand ? `${brand} ${span}` : `恰饭广告 ${span}`,
            primary: {
              label: "跳过广告",
              kbd: "↵",
              onClick: () => {
                runControl({ action: "skip" });
              },
            },
            secondary: {
              label: "不是广告",
              onClick: () => {
                dismissedSegmentKey = segKey;
                runControl({ action: "dismiss", index: seg.index, seekBack: false });
              },
            },
            onClose: () => {
              dismissedSegmentKey = segKey;
              clearCard();
            },
          };
        }
      }
      if (snap.stage === "error" && snap.errorCode === "GATEWAY_PERMISSION") {
        const errKey = `${snap.video.route}:${snap.errorCode}`;
        if (errKey !== dismissedErrorKey) {
          return {
            mode: "error",
            key: `err:${errKey}`,
            timerKind: "none",
            error: true,
            title: "需授权本机网关",
            tooltip: "在设置页点击「获取模型列表」完成一次性授权",
            primary: {
              label: "打开设置授权",
              kbd: "",
              onClick: () => {
                dismissedErrorKey = errKey;
                clearCard();
                openOptions?.();
              },
            },
            onClose: () => {
              dismissedErrorKey = errKey;
              clearCard();
            },
          };
        }
      }
      return null;
    }

    function computeMediaRemainingSec(model) {
      const video = findVideo();
      const rate = Math.max(0.25, Number(video?.playbackRate) || 1);
      const current = Number.isFinite(video?.currentTime)
        ? video.currentTime
        : Number(model.segmentStart) || 0;
      const left = Math.max(0, (Number(model.segmentEnd) || 0) - current) / rate;
      return {
        seconds: Math.max(1, Math.ceil(left)),
        paused: Boolean(video?.paused),
      };
    }

    function updateTimerUi(timerBtn, state, seconds) {
      if (!timerBtn) {
        return;
      }
      const nextKey = `${state}:${seconds}`;
      if (timerBtn.dataset.renderKey === nextKey) {
        return;
      }
      timerBtn.dataset.renderKey = nextKey;
      timerBtn.dataset.state = state;
      if (state === "stopped") {
        timerBtn.replaceChildren(createSvg(ICON_STOP));
        timerBtn.title = "已定住提示（点击恢复倒计时）";
        timerBtn.setAttribute("aria-label", "已定住提示");
      } else if (state === "paused") {
        timerBtn.replaceChildren(createSvg(ICON_PAUSE));
        timerBtn.title = "倒计时已暂停";
        timerBtn.setAttribute("aria-label", "倒计时已暂停");
      } else {
        timerBtn.textContent = `${seconds}s`;
        timerBtn.title =
          timerBtn.dataset.static === "true"
            ? `广告剩余约 ${seconds} 秒`
            : `${seconds} 秒后关闭（点击定住）`;
        timerBtn.setAttribute("aria-label", `${seconds}秒`);
      }
    }

    function startCountdown(model, timerBtn) {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (model.timerKind === "none" || !timerBtn) {
        return;
      }
      if (model.timerKind === "media") {
        const tickMedia = () => {
          if (destroyed) {
            clearCard();
            return;
          }
          const info = computeMediaRemainingSec(model);
          updateTimerUi(timerBtn, info.paused || hovered ? "paused" : "running", info.seconds);
        };
        tickMedia();
        timer = setInterval(tickMedia, 200);
        return;
      }
      remainingMs = model.countdownMs;
      lastTick = Date.now();
      const tickCountdown = () => {
        if (destroyed) {
          clearCard();
          return;
        }
        const now = Date.now();
        const delta = now - lastTick;
        lastTick = now;
        if (!hovered && !pinned) {
          remainingMs -= delta;
        }
        if (remainingMs <= 0) {
          model.onClose();
          return;
        }
        const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
        const state = pinned ? "stopped" : hovered ? "paused" : "running";
        updateTimerUi(timerBtn, state, seconds);
      };
      updateTimerUi(timerBtn, "running", Math.max(1, Math.ceil(remainingMs / 1000)));
      timer = setInterval(tickCountdown, 100);
    }

    function render(snap) {
      latest = snap;
      if (destroyed) {
        return;
      }
      const model = computeModel(snap);
      if (!model) {
        clearCard();
        return;
      }
      if (!ensureMounted()) {
        return;
      }
      if (model.key === currentViewKey) {
        return;
      }
      currentViewKey = model.key;
      hovered = false;
      pinned = false;

      const card = document.createElement("div");
      card.className = "notice-card";
      card.setAttribute("role", "status");
      card.dataset.mode = model.mode;

      const title = document.createElement("span");
      title.className = model.error ? "notice-title error" : "notice-title";
      title.textContent = model.title;
      title.title = model.tooltip || model.title;

      const primaryBtn = document.createElement("button");
      primaryBtn.type = "button";
      primaryBtn.className = "notice-primary-btn";
      primaryBtn.append(document.createTextNode(model.primary.label));
      if (model.primary.kbd) {
        const kbd = document.createElement("span");
        kbd.className = "notice-kbd";
        kbd.textContent = model.primary.kbd;
        primaryBtn.append(kbd);
      }
      primaryBtn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          event.stopPropagation();
          model.primary.onClick();
        }
      });

      card.append(title, primaryBtn);

      if (model.secondary) {
        const secBtn = document.createElement("button");
        secBtn.type = "button";
        secBtn.className = "notice-secondary-btn";
        secBtn.append(createSvg(ICON_DISMISS), document.createTextNode(model.secondary.label));
        secBtn.addEventListener("click", (event) => {
          if (event.isTrusted) {
            event.stopPropagation();
            model.secondary.onClick();
          }
        });
        card.append(secBtn);
      }

      let timerBtn = null;
      if (model.timerKind !== "none") {
        timerBtn = document.createElement("button");
        timerBtn.type = "button";
        timerBtn.className = "notice-timer";
        if (model.timerKind === "media") {
          timerBtn.dataset.static = "true";
        } else {
          timerBtn.addEventListener("click", (event) => {
            if (event.isTrusted) {
              event.stopPropagation();
              pinned = !pinned;
              lastTick = Date.now();
              const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
              updateTimerUi(timerBtn, pinned ? "stopped" : hovered ? "paused" : "running", seconds);
            }
          });
        }
        card.append(timerBtn);
      }

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "notice-close";
      closeBtn.setAttribute("aria-label", "关闭提示");
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          event.stopPropagation();
          model.onClose();
        }
      });
      card.append(closeBtn);

      wrap.replaceChildren(card);
      startCountdown(model, timerBtn);
    }

    function isEditableTarget(target) {
      if (!target || target.nodeType !== 1) {
        return false;
      }
      return Boolean(
        target.isContentEditable ||
        target.closest("input, textarea, select") ||
        String(target.id || "")
          .toLowerCase()
          .includes("editable"),
      );
    }

    function onKeyDown(event) {
      if (
        destroyed ||
        !event.isTrusted ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
        return;
      }
      // Do not intercept keys while the BiliSkip drawer itself is open.
      if (
        document.getElementById("biliskip-extension-panel") ||
        document.getElementById("biliskip-userscript-panel")
      ) {
        return;
      }
      const model = computeModel(latest);
      if (!model) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        model.onClose();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        if (model.mode === "skipped") {
          event.preventDefault();
          event.stopPropagation();
          model.primary.onClick();
        } else if (model.mode === "segment") {
          event.preventDefault();
          event.stopPropagation();
          model.primary.onClick();
          // Blur Bilibili danmaku input if fullscreen Enter tried to focus it.
          const dmInput = document.querySelector(".bpx-player-dm-input");
          if (dmInput && typeof dmInput.blur === "function") {
            dmInput.blur();
          }
        }
        return;
      }
      if (
        (event.key === "Backspace" || (event.key === "Z" && event.shiftKey)) &&
        model.mode === "skipped"
      ) {
        event.preventDefault();
        model.primary.onClick();
      }
    }

    document.addEventListener("keydown", onKeyDown, { capture: true, signal: abort.signal });
    const unsubscribe = observe(render);

    return {
      destroy() {
        destroyed = true;
        abort.abort();
        unsubscribe();
        unmount();
      },
    };
  };
})();
