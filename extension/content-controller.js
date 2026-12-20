globalThis.BiliSkipContent = function startContent(transport) {
  "use strict";
  const { request, subscribe, hostId } = transport;
  const P = globalThis.BiliSkipPlayer;
  const timeline = new globalThis.BiliSkipTimeline();
  const abort = new AbortController();
  const observers = new Set();
  let ref = null;
  let generation = 0;
  let activityId = 0;
  let routeSince = 0;
  let video = null;
  let observedSource = "";
  let observedDuration = NaN;
  let mediaRoute = null;
  let awaitMedia = false;
  let routeHadReadyMedia = false;
  let mediaSwitchedAt = 0;
  let mediaSwitchedRoute = null;
  let awaitMediaSnapshot = null;
  const MEDIA_SWITCH_WINDOW_MS = 10000;
  let state = {};
  let settings = {
    autoSkip: false,
    autoAnalyze: false,
    confidenceThreshold: 0.9,
    hasKey: false,
    consent: false,
  };
  let settingsReady = false;
  let loading = false;
  let analyzing = false;
  let stage = "loading";
  let message = "正在准备…";
  let lastSkip = null;
  let skipSequence = 0;
  const ignored = new Set();
  const completed = new Set();
  const manualVisit = new Set();
  const autoAttempted = new Set();
  let seekIntent = null;
  let settingCurrentTime = false;
  let externalSeek = false;
  let pendingMarkStart = null;
  let previewSkipIndex = -1;
  let editingActive = false;
  let editingHeartbeatAt = 0;
  let editingExitSeq = 0;
  const EDITING_TTL_MS = 2500;
  let markButton = null;
  let cancelMarkButton = null;
  let markToast = null;
  let markToastTimer = null;
  let editPill = null;
  let editPillTitle = null;
  let editPillSub = null;
  let editPillJump = null;
  let editPillSig = "";
  let editPillActiveSeg = null;
  // Platforms provide transport and controls; playback stays in this shared controller.
  const host = document.createElement("div");
  host.id = hostId;
  host.hidden = true;
  document.body.append(host);
  let uploading = false;
  let displayedMessage = "";
  let mutationSeq = 0;
  let mutationFlushing = false;
  let mutationQueue = [];
  let prefetching = false;
  let prefetchTimer = 0;
  let prefetch = {
    status: "idle",
    total: 0,
    done: 0,
    cached: 0,
    transcribed: 0,
    skipped: 0,
    failed: 0,
  };
  const prefetchAttempted = new Set();
  const prefetchTries = new Map();
  const PREFETCH_MAX = 50;
  const VIDEO_HREF = /\/video\/(BV[0-9A-Za-z]{10})/;
  const PLAYLIST_SELECTORS = [
    ".video-pod",
    ".video-pod__list",
    "#multi_page",
    ".list-container",
    ".watch-later-list",
    "#viewLaterList",
    ".list-content",
    ".action-list-container",
    ".action-list",
  ];

  const MARK_START_SVG =
    '<svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true" style="display:block;flex:none;width:22px;height:22px;pointer-events:none">' +
    '<path fill="currentColor" d="M5.5 4h2v14h-2V4zm3.5 1.5h7.8l-1.9 3.5 1.9 3.5H9V5.5z"/>' +
    "</svg>";
  const MARK_END_SVG =
    '<svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true" style="display:block;flex:none;width:22px;height:22px;pointer-events:none">' +
    '<rect x="5" y="5" width="12" height="12" rx="2.5" fill="currentColor"/>' +
    "</svg>";
  const MARK_CANCEL_SVG =
    '<svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true" style="display:block;flex:none;width:22px;height:22px;pointer-events:none">' +
    '<path d="M7 7l8 8M15 7l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
    "</svg>";

  function pendingStorageKey(route) {
    return route ? `biliskip:pending-mark:${route}` : "";
  }
  function loadPendingMark(route) {
    const key = pendingStorageKey(route);
    if (!key) {
      return null;
    }
    try {
      const raw = globalThis.sessionStorage?.getItem(key);
      if (raw === null || raw === undefined || raw === "") {
        return null;
      }
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 10) / 10 : null;
    } catch {
      return null;
    }
  }
  function clearPendingStorage(route) {
    const key = pendingStorageKey(route);
    if (!key) {
      return;
    }
    try {
      globalThis.sessionStorage?.removeItem(key);
    } catch {
      // Ignore storage access restrictions.
    }
  }
  function setPendingMark(value) {
    const normalized =
      Number.isFinite(value) && value >= 0 ? Math.round(Number(value) * 10) / 10 : null;
    pendingMarkStart = normalized;
    const key = pendingStorageKey(ref?.route);
    if (!key) {
      return;
    }
    try {
      if (normalized === null) {
        globalThis.sessionStorage?.removeItem(key);
      } else {
        globalThis.sessionStorage?.setItem(key, String(normalized));
      }
    } catch {
      // Ignore storage access restrictions.
    }
  }
  function clearMarkToast() {
    if (markToastTimer) {
      clearTimeout(markToastTimer);
      markToastTimer = null;
    }
    markToast?.remove();
    markToast = null;
  }
  function showMarkToast(text, isError = false) {
    const area =
      video?.closest?.(".bpx-player-video-area") ||
      video?.closest?.(".bpx-player-container") ||
      null;
    if (!area || !text) {
      return;
    }
    clearMarkToast();
    const toast = document.createElement("div");
    toast.className = "biliskip-mark-toast";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    toast.style.cssText =
      "position:absolute;right:12px;bottom:84px;z-index:76;pointer-events:none;padding:6px 10px;border-radius:6px;font:600 12px/1.35 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;box-shadow:0 4px 14px rgba(0,0,0,0.35);white-space:nowrap;" +
      (isError
        ? "background:rgba(127,29,29,0.94);border:1px solid rgba(248,113,113,0.65);color:#fecaca;"
        : "background:rgba(20,21,24,0.92);border:1px solid rgba(255,181,71,0.55);color:#ffd166;");
    if (
      typeof globalThis.getComputedStyle === "function" &&
      globalThis.getComputedStyle(area).position === "static"
    ) {
      area.style.position = "relative";
    }
    area.append(toast);
    markToast = toast;
    markToastTimer = setTimeout(() => {
      clearMarkToast();
    }, 2800);
  }
  function clearEditPill() {
    editPill?.remove();
    editPill = null;
    editPillTitle = null;
    editPillSub = null;
    editPillJump = null;
    editPillSig = "";
    editPillActiveSeg = null;
  }
  function exitEditMode({ cancelPending = false } = {}) {
    editingActive = false;
    editingHeartbeatAt = 0;
    if (cancelPending && pendingMarkStart !== null) {
      setPendingMark(null);
    }
    ignored.clear();
    manualVisit.clear();
    editingExitSeq++;
    render();
  }
  function syncEditPill(activeSeg) {
    const editingMode = isEditingSuppressed();
    const area =
      video?.closest?.(".bpx-player-video-area") ||
      video?.closest?.(".bpx-player-container") ||
      null;
    if (!ref || !editingMode || !area) {
      clearEditPill();
      return;
    }
    if (!editPill) {
      const pill = document.createElement("div");
      pill.className = "biliskip-edit-pill";
      pill.setAttribute("role", "status");
      pill.setAttribute("aria-live", "polite");
      const dot = document.createElement("span");
      dot.className = "biliskip-edit-pill-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.style.cssText =
        "width:7px;height:7px;border-radius:999px;background:#ffb547;box-shadow:0 0 8px rgba(255,181,71,0.8);flex:none";
      const textWrap = document.createElement("span");
      textWrap.className = "biliskip-edit-pill-text";
      textWrap.style.cssText = "display:inline-flex;align-items:center;gap:6px;white-space:nowrap";
      const titleEl = document.createElement("span");
      titleEl.style.cssText = "font-weight:600;color:#ffd166";
      const subEl = document.createElement("span");
      subEl.style.cssText = "color:rgba(255,255,255,0.72);font-weight:400";
      textWrap.append(titleEl, subEl);

      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "biliskip-edit-pill-jump";
      jumpBtn.textContent = "跳至结束";
      jumpBtn.hidden = true;
      jumpBtn.style.cssText =
        "display:none;align-items:center;justify-content:center;height:22px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,181,71,0.85);background:#ffb547;color:#18191c;font:600 11.5px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;cursor:pointer;white-space:nowrap;flex:none";
      jumpBtn.addEventListener("mousedown", (event) => {
        if (event.button === 0) {
          event.preventDefault();
        }
        event.stopPropagation();
      });
      jumpBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!event.isTrusted || !video || !editPillActiveSeg) {
          return;
        }
        jumpBtn.blur?.();
        editingActive = true;
        editingHeartbeatAt = Date.now();
        const targetEnd = Math.min(video.duration || editPillActiveSeg.end, editPillActiveSeg.end);
        seekTo(Math.max(0, targetEnd), "inspect");
        host.dataset.lastAction = "inspect";
        render();
      });

      const exitBtn = document.createElement("button");
      exitBtn.type = "button";
      exitBtn.className = "biliskip-edit-pill-exit";
      exitBtn.textContent = "退出";
      exitBtn.setAttribute("aria-label", "退出编辑模式，恢复自动跳过");
      exitBtn.style.cssText =
        "display:inline-flex;align-items:center;justify-content:center;height:22px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,255,255,0.22);background:rgba(255,255,255,0.1);color:#f3f4f6;font:500 11.5px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;cursor:pointer;white-space:nowrap;flex:none";
      exitBtn.addEventListener("mousedown", (event) => {
        if (event.button === 0) {
          event.preventDefault();
        }
        event.stopPropagation();
      });
      exitBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!event.isTrusted) {
          return;
        }
        exitBtn.blur?.();
        exitEditMode({ cancelPending: true });
      });

      for (const evt of ["pointerdown", "mousedown", "click", "dblclick"]) {
        pill.addEventListener(evt, (event) => {
          event.stopPropagation();
        });
      }
      pill.append(dot, textWrap, jumpBtn, exitBtn);
      editPill = pill;
      editPillTitle = titleEl;
      editPillSub = subEl;
      editPillJump = jumpBtn;
      editPillSig = "";
    }
    if (editPill.parentElement !== area) {
      if (
        typeof globalThis.getComputedStyle === "function" &&
        globalThis.getComputedStyle(area).position === "static"
      ) {
        area.style.position = "relative";
      }
      area.append(editPill);
    }
    editPillActiveSeg = activeSeg || null;
    const inAd = Boolean(activeSeg);
    const capturing = pendingMarkStart !== null;
    const autoSkipOn = Boolean(settings.autoSkip);
    const nextSig = `${inAd}:${capturing}:${autoSkipOn}`;
    if (nextSig !== editPillSig) {
      editPillSig = nextSig;
      editPill.className = inAd ? "biliskip-edit-pill is-in-ad" : "biliskip-edit-pill";
      editPill.style.cssText =
        "position:absolute;left:14px;bottom:62px;z-index:76;pointer-events:auto;display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 8px 0 11px;border-radius:999px;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#f3f4f6;font:500 12px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;white-space:nowrap;user-select:none;-webkit-user-select:none;transition:background-color 140ms ease,border-color 140ms ease,box-shadow 140ms ease;" +
        (inAd
          ? "background:rgba(34,24,12,0.92);border:1px solid rgba(255,181,71,0.85);box-shadow:0 6px 22px rgba(0,0,0,0.44),0 0 14px rgba(255,181,71,0.28);"
          : "background:rgba(20,21,24,0.84);border:1px solid rgba(255,181,71,0.38);box-shadow:0 6px 18px rgba(0,0,0,0.36);");
      editPillTitle.textContent = inAd ? "正在核对广告区间" : capturing ? "打点中" : "编辑中";
      editPillSub.textContent = autoSkipOn ? "已暂停自动跳过" : "";
      editPillSub.hidden = !autoSkipOn;
      editPillJump.hidden = !inAd;
      editPillJump.style.display = inAd ? "inline-flex" : "none";
    }
  }
  function removeMarkButtons() {
    markButton?.remove();
    markButton = null;
    cancelMarkButton?.remove();
    cancelMarkButton = null;
  }
  function syncMarkButtons() {
    const player = video?.closest?.(".bpx-player-container");
    const controls = player?.querySelector?.(
      ".bpx-player-control-bottom-right, .bilibili-player-video-btn-right",
    );
    if (!ref || !controls) {
      removeMarkButtons();
      return;
    }
    const capturing = pendingMarkStart !== null;
    if (!markButton) {
      markButton = document.createElement("button");
      markButton.type = "button";
      markButton.className = "bpx-player-ctrl-btn biliskip-mark-button";
      Object.assign(markButton.style, {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flex: "0 0 34px",
        width: "34px",
        height: "22px",
        boxSizing: "border-box",
        lineHeight: "0",
        padding: "0",
        margin: "0 4px 0 0",
        border: "0",
        borderRadius: "4px",
        background: "transparent",
        color: "#fff",
        cursor: "pointer",
        verticalAlign: "middle",
      });
      markButton.addEventListener("mousedown", (event) => {
        if (event.button === 0) {
          event.preventDefault();
        }
      });
      markButton.addEventListener("click", (event) => {
        if (!event.isTrusted || !ref) {
          return;
        }
        event.stopPropagation();
        event.preventDefault();
        markButton.blur?.();
        try {
          control({ action: "MARK_TOGGLE", route: ref.route, fromPlayer: true });
        } catch (error) {
          showMarkToast(error.message || "打点未完成", true);
        }
      });
    }
    if (!cancelMarkButton) {
      cancelMarkButton = document.createElement("button");
      cancelMarkButton.type = "button";
      cancelMarkButton.className = "bpx-player-ctrl-btn biliskip-mark-cancel-button";
      cancelMarkButton.title = "取消当前打点 (Esc)";
      cancelMarkButton.setAttribute("aria-label", "取消当前打点");
      Object.assign(cancelMarkButton.style, {
        display: "none",
        alignItems: "center",
        justifyContent: "center",
        flex: "0 0 28px",
        width: "28px",
        height: "22px",
        boxSizing: "border-box",
        lineHeight: "0",
        padding: "0",
        margin: "0 2px 0 0",
        border: "0",
        borderRadius: "4px",
        background: "transparent",
        color: "rgba(255,255,255,0.78)",
        cursor: "pointer",
        verticalAlign: "middle",
      });
      cancelMarkButton.innerHTML = MARK_CANCEL_SVG;
      cancelMarkButton.addEventListener("mousedown", (event) => {
        if (event.button === 0) {
          event.preventDefault();
        }
      });
      cancelMarkButton.addEventListener("click", (event) => {
        if (!event.isTrusted || !ref) {
          return;
        }
        event.stopPropagation();
        event.preventDefault();
        cancelMarkButton.blur?.();
        try {
          control({ action: "MARK_CANCEL", route: ref.route, fromPlayer: true });
        } catch {
          // Ignore stale clicks.
        }
      });
    }
    const nextSig = capturing ? "end" : "start";
    if (markButton.dataset.markState !== nextSig) {
      markButton.dataset.markState = nextSig;
      markButton.dataset.capturing = String(capturing);
      markButton.innerHTML = capturing ? MARK_END_SVG : MARK_START_SVG;
      markButton.title = capturing ? "标记广告终点并保存 (;)" : "标记广告起点 (;)";
      markButton.setAttribute("aria-label", capturing ? "标记广告终点" : "标记广告起点");
      markButton.style.color = capturing ? "#ffb547" : "#fff";
      markButton.style.background = capturing ? "rgba(255,181,71,0.18)" : "transparent";
    }
    cancelMarkButton.hidden = !capturing;
    cancelMarkButton.style.display = capturing ? "inline-flex" : "none";
    const panelBtn = controls.querySelector?.(".biliskip-player-button");
    if (panelBtn) {
      const editingMode = isEditingSuppressed();
      panelBtn.classList?.toggle?.("is-editing-mode", editingMode);
      let editDot = panelBtn.querySelector?.(".biliskip-player-edit-dot");
      if (editingMode) {
        if (panelBtn.style.position !== "relative") {
          panelBtn.style.position = "relative";
        }
        if (!editDot) {
          editDot = document.createElement("span");
          editDot.className = "biliskip-player-edit-dot";
          editDot.setAttribute("aria-hidden", "true");
          editDot.style.cssText =
            "position:absolute;top:1px;right:2px;width:6px;height:6px;border-radius:999px;background:#ffb547;box-shadow:0 0 0 1.5px rgba(20,21,24,0.85);pointer-events:none";
          panelBtn.append(editDot);
        }
      } else if (editDot) {
        editDot.remove();
      }
    }
    if (markButton.parentElement !== controls) {
      if (panelBtn && panelBtn.parentElement === controls) {
        panelBtn.before(markButton);
      } else {
        controls.prepend(markButton);
      }
    }
    if (cancelMarkButton.parentElement !== controls) {
      markButton.before(cancelMarkButton);
    }
    const reference = controls.querySelector?.(
      ".bpx-player-ctrl-quality, .bpx-player-ctrl-setting, .bilibili-player-video-btn-quality",
    );
    const nativeLineHeight =
      reference && typeof globalThis.getComputedStyle === "function"
        ? Number.parseFloat(globalThis.getComputedStyle(reference).lineHeight)
        : NaN;
    const rowHeight =
      Number.isFinite(nativeLineHeight) && nativeLineHeight >= 16 && nativeLineHeight <= 48
        ? nativeLineHeight
        : 22;
    const height = `${rowHeight}px`;
    if (markButton.style.height !== height) {
      markButton.style.height = height;
    }
    if (cancelMarkButton.style.height !== height) {
      cancelMarkButton.style.height = height;
    }
  }
  function isEditableTarget(target) {
    if (!target || target.nodeType !== 1) {
      return false;
    }
    return Boolean(
      target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.closest?.("input, textarea, select") ||
      String(target.id || "")
        .toLowerCase()
        .includes("editable"),
    );
  }

  async function send(payload) {
    try {
      const response = await request(payload);
      if (!response?.ok) {
        const error = new Error(response?.error?.message || "扩展响应未完成，请刷新视频页。");
        error.code = response?.error?.code || "MESSAGE";
        throw error;
      }
      return response.data;
    } catch (error) {
      if (/context invalidated|Receiving end does not exist/i.test(error.message)) {
        throw new Error("扩展已更新，请刷新视频页面。", { cause: error });
      }
      throw error;
    }
  }
  function showError(error) {
    stage = "error";
    host.dataset.errorCode = error.code || "MESSAGE";
    message = error.message || "操作未完成，请重试。";
    render();
  }
  function valid() {
    return Boolean(
      ref &&
      P.parse(location.href)?.route === ref.route &&
      state.record &&
      !state.exempt &&
      !(
        settings.shortVideoExempt &&
        state.record.source !== "manual" &&
        video?.duration < settings.shortVideoMinutes * 60
      ) &&
      video &&
      !awaitMedia &&
      video.readyState >= 1 &&
      Date.now() - routeSince > 600 &&
      P.matches(state.record, ref, video.duration),
    );
  }
  function currentSegment() {
    return valid() ? P.at(state.record.segments, video.currentTime, ignored) : null;
  }
  function seekTo(target, kind) {
    seekIntent = { video, target, kind, route: ref.route };
    externalSeek = false;
    settingCurrentTime = true;
    try {
      video.currentTime = target;
    } finally {
      settingCurrentTime = false;
    }
  }
  function isOwnSeek() {
    if (!seekIntent || seekIntent.video !== video || seekIntent.route !== ref?.route) {
      return false;
    }
    if (settingCurrentTime) {
      return true;
    }
    const tolerance = seekIntent.kind === "preview" || seekIntent.kind === "inspect" ? 2.0 : 0.35;
    return Math.abs(video.currentTime - seekIntent.target) <= tolerance;
  }
  function seeking() {
    if (!isOwnSeek()) {
      seekIntent = null;
      externalSeek = true;
      previewSkipIndex = -1;
      ignored.clear();
      completed.clear();
      manualVisit.clear();
      lastSkip = null;
    }
  }
  function seeked() {
    if (!video || video.seeking) {
      return;
    }
    const explicit = externalSeek || !isOwnSeek();
    seekIntent = null;
    externalSeek = false;
    if (explicit) {
      previewSkipIndex = -1;
      ignored.clear();
      completed.clear();
      manualVisit.clear();
      lastSkip = null;
      host.dataset.lastAction = "seek";
      // Match SponsorBlock default: manually seeking inside an ad enters manual-visit mode
      // instead of bouncing the user out, while showing the in-player skip/dismiss notice.
      const landed = currentSegment();
      if (landed && state.record) {
        manualVisit.add(state.record.segments.indexOf(landed));
      }
    }
    render();
  }
  function jump(segment, automatic = false) {
    if (!valid() || video.seeking) {
      return;
    }
    const index = state.record.segments.indexOf(segment);
    lastSkip = {
      id: ++skipSequence,
      automatic,
      index,
      brand: segment.brand || "广告",
      start: segment.start,
      end: segment.end,
      from: video.currentTime,
      to: Math.min(video.duration, segment.end + 0.05),
      seconds: Math.max(0, Math.min(video.duration, segment.end) - video.currentTime),
      route: ref.route,
    };
    completed.add(index);
    seekTo(lastSkip.to, "skip");
    host.dataset.lastJump = `${lastSkip.from.toFixed(3)}:${lastSkip.to.toFixed(3)}`;
    host.dataset.lastAction = "skip";
    render();
  }
  function undoSkip() {
    if (!valid() || !lastSkip || lastSkip.route !== ref.route || video.seeking) {
      return;
    }
    ignored.add(lastSkip.index);
    const target = lastSkip.from;
    lastSkip = null;
    seekTo(Math.max(0, target), "undo");
    host.dataset.lastAction = "undo";
    render();
  }
  async function toggleSkip() {
    if (!ref) {
      return;
    }
    const value = !settings.autoSkip;
    const previous = settings.autoSkip;
    settings.autoSkip = value;
    if (value) {
      if (editingActive) {
        editingExitSeq++;
      }
      editingActive = false;
      editingHeartbeatAt = 0;
      ignored.clear();
      completed.clear();
      manualVisit.clear();
      lastSkip = null;
    }
    render();
    try {
      settings = await send({ type: "SET_AUTO_SKIP", video: ref, enabled: value });
      settingsReady = true;
    } catch (error) {
      settings.autoSkip = previous;
      showError(error);
    }
    render();
  }
  function apply(result, epoch) {
    if (epoch !== generation) {
      return;
    }
    const changed =
      state.record?.key !== result.record?.key ||
      state.record?.createdAt !== result.record?.createdAt ||
      state.record?.updatedAt !== result.record?.updatedAt;
    state = result;
    if (result.settings) {
      settings = result.settings;
      settingsReady = true;
    }
    host.dataset.build = settings.buildVersion || "";
    host.dataset.errorCode = result.error?.code || "";
    stage = result.error ? "error" : result.record ? "ready" : "idle";
    const activeCount = result.record
      ? result.record.segments.filter((item) => !item.dismissed).length
      : 0;
    message =
      result.error?.message ||
      result.warning ||
      result.notice ||
      (result.record
        ? `${activeCount} 个广告区间已就绪。`
        : `已读取 ${result.cueCount} 条字幕，等待分析。`);
    if (changed) {
      ignored.clear();
      completed.clear();
      manualVisit.clear();
      lastSkip = null;
    }
    render();
    maybeAuto();
    schedulePrefetch();
  }
  // 播放列表里当前视频之后的条目，按页面顺序取前 N 个，避免预读推荐位。
  // 新版稍后再看与合集的列表项不带 <a> 链接，只用 data-key="BV..." 标记视频。
  function playlistEntryNodes(root) {
    const anchors = [...root.querySelectorAll('a[href*="/video/BV"]')];
    if (anchors.length) {
      return anchors;
    }
    return [...root.querySelectorAll("[data-key]")].filter((node) =>
      /^BV[0-9A-Za-z]{10}$/.test(node.getAttribute("data-key") || ""),
    );
  }
  function playlistCandidates() {
    if (!ref) {
      return [];
    }
    const listPage = /\/(list|medialist|watchlater|festival)\//.test(location.pathname);
    const nodes = [];
    for (const selector of PLAYLIST_SELECTORS) {
      for (const root of document.querySelectorAll(selector)) {
        nodes.push(...playlistEntryNodes(root));
      }
    }
    if (listPage) {
      // 列表页可能使用别的容器类名，data-key 标记的条目不会出现在推荐位里。
      nodes.push(...document.querySelectorAll('[data-key^="BV"]'));
      // 部分列表页（如收藏夹、活动页）仍然只有 <a> 链接，用推荐位特征排除相关推荐。
      nodes.push(
        ...[...document.querySelectorAll('a[href*="/video/BV"]')].filter(
          (anchor) =>
            !anchor.closest(
              ".recommend-list-container, .bili-video-card, .video-page-card-small, .rec-list",
            ),
        ),
      );
    }
    const seen = new Set();
    const links = [];
    for (const node of nodes) {
      const isAnchor = node.matches('a[href*="/video/BV"]');
      const anchor = isAnchor ? node : node.querySelector('a[href*="/video/BV"]');
      const bvid = isAnchor
        ? node.getAttribute("href")?.match(VIDEO_HREF)?.[1] || null
        : node.getAttribute("data-key");
      if (!bvid) {
        continue;
      }
      let page = 1;
      if (anchor) {
        try {
          page = Number(new URL(anchor.href, location.origin).searchParams.get("p")) || 1;
        } catch {
          page = 1;
        }
      }
      const key = `${bvid}:${page > 0 ? page : 1}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      links.push({ bvid, page: page > 0 ? page : 1 });
    }
    let current = links.findIndex((item) => item.bvid === ref.bvid && item.page === ref.page);
    if (current < 0) {
      current = links.findIndex((item) => item.bvid === ref.bvid);
    }
    const ordered = (current >= 0 ? links.slice(current + 1) : links).filter(
      (item) => !(item.bvid === ref.bvid && item.page === ref.page),
    );
    if (settings.prefetchUnlimited) {
      return ordered;
    }
    return ordered.slice(
      0,
      Math.max(1, Math.min(PREFETCH_MAX, Number(settings.prefetchLimit) || 4)),
    );
  }
  function schedulePrefetch() {
    if (!ref || !settings.prefetchEnabled || loading || analyzing || prefetching) {
      return;
    }
    if (document.visibilityState === "hidden" || prefetchAttempted.has(ref.route)) {
      return;
    }
    // 列表页先亮出「等待列表」占位，面板打开时就能看到预读入口。
    if (
      prefetch.status === "idle" &&
      /\/(list|medialist|watchlater|festival)\//.test(location.pathname)
    ) {
      prefetch = { ...prefetch, status: "waiting" };
      render();
    }
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      void runPrefetch();
    }, 1500);
  }
  async function runPrefetch() {
    if (!ref || !settings.prefetchEnabled || loading || analyzing || prefetching) {
      return;
    }
    if (document.visibilityState === "hidden") {
      return;
    }
    const target = ref;
    const videos = playlistCandidates();
    if (!videos.length) {
      // 列表面板通常比播放器晚渲染，取不到条目时先重试几次再放弃。
      const tries = (prefetchTries.get(target.route) || 0) + 1;
      prefetchTries.set(target.route, tries);
      if (tries <= 4 && document.visibilityState !== "hidden") {
        prefetchTimer = setTimeout(() => {
          void runPrefetch();
        }, 1200);
      } else {
        prefetchAttempted.add(target.route);
        prefetch = { ...prefetch, status: "idle" };
        render();
      }
      return;
    }
    prefetchAttempted.add(target.route);
    prefetching = true;
    prefetch = {
      status: "running",
      total: videos.length,
      done: 0,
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
    render();
    try {
      // 当前视频剩余播放时间：后台据此判断新条目能否在切换前完成，超出预算的条目留到下一个视频。
      const remainingSeconds =
        video && Number.isFinite(video.duration)
          ? Math.max(0, video.duration - video.currentTime)
          : undefined;
      const result = await send({
        type: "PREFETCH",
        video: target,
        videos,
        transcribe: Boolean(settings.prefetchTranscribe && settings.asrEnabled),
        analyze: Boolean(settings.prefetchAnalyze && settings.autoAnalyze),
        unlimited: Boolean(settings.prefetchUnlimited),
        remainingSeconds,
      });
      if (ref?.route !== target.route) {
        return;
      }
      prefetch = {
        status: "done",
        total: videos.length,
        done: Number(result?.done) || 0,
        cached: Number(result?.cached) || 0,
        transcribed: Number(result?.transcribed) || 0,
        analyzed: Number(result?.analyzed) || 0,
        skipped: Number(result?.skipped) || 0,
        failed: Number(result?.failed) || 0,
        identified: Number(result?.identified) || 0,
        waitingTranscribe: Number(result?.waitingTranscribe) || 0,
        waitingAnalyze: Number(result?.waitingAnalyze) || 0,
        whitelisted: Number(result?.whitelisted) || 0,
        deferred: Number(result?.deferred) || 0,
      };
    } catch (error) {
      if (ref?.route !== target.route) {
        return;
      }
      prefetch = {
        status: "error",
        total: videos.length,
        done: 0,
        cached: 0,
        transcribed: 0,
        analyzed: 0,
        skipped: 0,
        failed: videos.length,
        identified: 0,
        waitingTranscribe: 0,
        waitingAnalyze: 0,
        whitelisted: 0,
        deferred: 0,
        message: error.message || "预读失败",
      };
    } finally {
      prefetching = false;
      host.dataset.prefetch = prefetch.status;
      render();
      if (ref && ref.route !== target.route) {
        schedulePrefetch();
      }
    }
  }
  async function refresh(preferShared = false, transcribeForCache = false) {
    if (!ref || loading || analyzing) {
      return;
    }
    const epoch = generation;
    activityId++;
    loading = true;
    stage = "loading";
    message = transcribeForCache
      ? "正在准备本地转写并查询共享缓存…"
      : preferShared
        ? "正在读取字幕并查询线上缓存…"
        : "正在读取字幕并查询缓存…";
    render();
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          apply(
            await send({
              type: "GET_PAGE_STATE",
              video: ref,
              preferShared,
              ...(transcribeForCache ? { transcribeForCache: true } : {}),
            }),
            epoch,
          );
          break;
        } catch (error) {
          if (error.code !== "SENDER" || attempt === 2) {
            throw error;
          }
          message = "正在跟随视频页面切换…";
          render();
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (epoch !== generation || abort.signal.aborted) {
            return;
          }
        }
      }
    } catch (error) {
      if (epoch === generation) {
        showError(error);
      }
    } finally {
      if (epoch === generation) {
        loading = false;
        render();
        maybeAuto();
        schedulePrefetch();
      }
    }
  }
  function cancelAnalysis() {
    if (!ref || !analyzing) {
      return;
    }
    const target = ref;
    analyzing = false;
    stage = state.record ? "ready" : "idle";
    host.dataset.errorCode = "";
    message = "已停止广告识别，可随时重新开始。";
    render();
    send({ type: "ABORT_ANALYZE", video: target }).catch(() => {});
  }
  async function analyze(force, automatic) {
    if (!ref || analyzing || loading) {
      return;
    }
    const epoch = generation;
    activityId++;
    analyzing = true;
    stage = "model";
    message = "正在准备广告识别…";
    render();
    try {
      apply(await send({ type: "ANALYZE", video: ref, force, automatic }), epoch);
    } catch (error) {
      if (epoch === generation) {
        if (error.code === "CANCELLED") {
          stage = state.record ? "ready" : "idle";
          host.dataset.errorCode = "";
          message = error.message;
          render();
        } else {
          showError(error);
        }
      }
    } finally {
      if (epoch === generation) {
        analyzing = false;
        render();
        schedulePrefetch();
      }
    }
  }
  function maybeAuto() {
    if (
      !ref ||
      state.record ||
      (!state.cueCount && !state.asrRequired) ||
      state.exempt ||
      state.whitelist ||
      loading ||
      analyzing ||
      document.visibilityState !== "visible" ||
      !settings.autoAnalyze ||
      !settings.consent ||
      !settings.hasKey ||
      autoAttempted.has(ref.route)
    ) {
      return;
    }
    autoAttempted.add(ref.route);
    analyze(false, true);
  }
  async function upload() {
    if (!state.record || !ref || uploading) {
      return;
    }
    const epoch = generation;
    uploading = true;
    state.warning = "";
    message = "正在上传线上缓存…";
    render();
    try {
      const receipt = await send({ type: "UPLOAD", video: ref, key: state.record.key });
      if (epoch !== generation) {
        return;
      }
      message =
        receipt.status === "accepted"
          ? "已提交线上缓存，可点击「读取线上缓存」验证。"
          : "候选已提交，状态：" + receipt.status;
      host.dataset.errorCode = "";
      stage = "ready";
    } catch (error) {
      if (epoch === generation) {
        showError(error);
      }
    } finally {
      if (epoch === generation) {
        uploading = false;
        render();
      }
    }
  }
  function flushMutationQueue(epoch) {
    if (mutationFlushing || epoch !== generation) {
      return;
    }
    mutationFlushing = true;
    (async () => {
      try {
        while (mutationQueue.length && epoch === generation) {
          const item = mutationQueue.shift();
          const sentSeq = mutationSeq;
          const keyForSend = state.record?.key || item.fallbackKey || "";
          try {
            const response = await send({
              type: "UPDATE_RECORD_SEGMENTS",
              video: ref,
              key: keyForSend,
              action: item.action,
              index: item.index,
              start: item.start,
              end: item.end,
              ...(typeof item.brand === "string" ? { brand: item.brand } : {}),
              duration: video?.duration || item.duration || 0,
              title: document.title || state.video?.title || "",
            });
            if (epoch !== generation) {
              return;
            }
            if (response && Object.prototype.hasOwnProperty.call(response, "record")) {
              const nextRecord = response.record || null;
              // If newer optimistic edits arrived while this IPC was in flight, do not clobber them
              // with stale intermediate boundaries; wait for the final queued write to settle.
              if (mutationSeq !== sentSeq || mutationQueue.length > 0) {
                if (nextRecord && state.record && !state.record.key) {
                  state = { ...state, record: { ...state.record, key: nextRecord.key } };
                }
                continue;
              }
              const mergedRecord =
                nextRecord && state.record && nextRecord.key === state.record.key
                  ? {
                      ...nextRecord,
                      updatedAt: Math.max(nextRecord.updatedAt || 0, state.record.updatedAt || 0),
                    }
                  : nextRecord;
              state = {
                ...state,
                record: mergedRecord,
                ...(item.action === "add" ? { error: null } : {}),
                ...(response.settings ? { settings: response.settings } : {}),
              };
              if (item.action === "add" && mergedRecord) {
                host.dataset.lastAction = "add";
                host.dataset.errorCode = "";
                stage = "ready";
                message = "已保存手动标记的广告区间。";
                if (item.fromPlayer) {
                  const fmt = P.formatClockPrecise || P.formatClock;
                  showMarkToast(`已保存广告 ${fmt(item.start)}–${fmt(item.end)}`);
                }
              } else if (item.action === "delete" && !mergedRecord) {
                host.dataset.lastAction = "delete";
                host.dataset.errorCode = "";
                stage = "idle";
                message = "已删除手动标记。";
                ignored.clear();
                completed.clear();
                manualVisit.clear();
                previewSkipIndex = -1;
                lastSkip = null;
              }
              render();
            }
          } catch (error) {
            if (epoch === generation) {
              mutationQueue = [];
              state = { ...state, record: item.previousRecord, error: item.previousError };
              stage = item.previousStage;
              host.dataset.errorCode = item.previousErrorCode;
              showError(error);
              if (item.fromPlayer) {
                showMarkToast(error.message || "保存失败", true);
              }
            }
            return;
          }
        }
      } finally {
        mutationFlushing = false;
        if (mutationQueue.length && epoch === generation) {
          flushMutationQueue(epoch);
        }
      }
    })();
  }
  function mutateSegment(payload) {
    if (!ref) {
      return;
    }
    const epoch = generation;
    const previousRecord = state.record;
    const previousStage = stage;
    const previousError = state.error;
    const previousErrorCode = host.dataset.errorCode || "";
    const { action, index, start, end, brand, seekBack, fromPlayer } = payload;
    const now = Math.max(Date.now(), (state.record?.updatedAt || state.record?.createdAt || 0) + 1);
    let resolvedStart = start;
    let resolvedEnd = end;
    // Apply optimistic local update immediately so timeline and playback react without waiting on IPC.
    if (state.record && ["dismiss", "restore", "edit", "delete"].includes(action)) {
      const segments = state.record.segments.map((item) => ({ ...item }));
      const target = segments[index];
      if (!target) {
        return;
      }
      if (action === "dismiss") {
        target.dismissed = true;
        ignored.add(index);
        if (seekBack && lastSkip && lastSkip.route === ref.route && lastSkip.index === index) {
          const backTo = Math.max(0, lastSkip.from);
          lastSkip = null;
          if (video && !video.seeking) {
            seekTo(backTo, "undo");
          }
        } else if (lastSkip?.index === index) {
          lastSkip = null;
        }
        host.dataset.lastAction = "dismiss";
      } else if (action === "restore") {
        target.dismissed = false;
        ignored.delete(index);
        completed.delete(index);
        host.dataset.lastAction = "restore";
      } else if (action === "edit") {
        const duration = Number(state.record.video?.duration || video?.duration || 0);
        const rawStart = start !== undefined ? Number(start) : target.start;
        const rawEnd = end !== undefined ? Number(end) : target.end;
        const nextStart = Math.round(Math.max(0, Math.min(duration - 1, rawStart)) * 10) / 10;
        const nextEnd = Math.round(Math.max(nextStart + 1, Math.min(duration, rawEnd)) * 10) / 10;
        if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd - nextStart < 1) {
          return;
        }
        resolvedStart = nextStart;
        resolvedEnd = nextEnd;
        target.start = nextStart;
        target.end = nextEnd;
        if (typeof brand === "string") {
          target.brand = brand.trim().slice(0, 40);
        }
        target.edited = true;
        target.dismissed = false;
        ignored.delete(index);
        completed.delete(index);
        host.dataset.lastAction = "edit";
      } else if (action === "delete") {
        segments.splice(index, 1);
        ignored.clear();
        completed.clear();
        manualVisit.clear();
        previewSkipIndex = -1;
        lastSkip = null;
        host.dataset.lastAction = "delete";
      }
      mutationSeq++;
      if (action === "delete" && state.record.source === "manual" && segments.length === 0) {
        state = { ...state, record: null };
        stage = "idle";
        message = "已删除手动标记。";
      } else {
        state = {
          ...state,
          record: { ...state.record, segments, localOnly: true, updatedAt: now },
        };
        const activeCount = segments.filter((item) => !item.dismissed).length;
        message =
          action === "dismiss"
            ? "已取消该误标广告区间（本地已保存）。"
            : action === "restore"
              ? `已恢复该广告区间，共 ${activeCount} 段生效。`
              : action === "delete"
                ? `已删除广告区间，剩余 ${activeCount} 段生效。`
                : "已微调广告区间边界（本地已保存）。";
      }
      render();
    } else {
      mutationSeq++;
    }
    const job = {
      action,
      index,
      start: resolvedStart,
      end: resolvedEnd,
      ...(typeof brand === "string" ? { brand } : {}),
      fromPlayer: Boolean(fromPlayer),
      fallbackKey: previousRecord?.key || "",
      duration: video?.duration || previousRecord?.video?.duration || 0,
      previousRecord,
      previousStage,
      previousError,
      previousErrorCode,
    };
    // Coalesce back-to-back queued edits on the same segment index before sending IPC.
    const lastQueued = mutationQueue.at(-1);
    if (
      action === "edit" &&
      lastQueued &&
      lastQueued.action === "edit" &&
      lastQueued.index === index
    ) {
      lastQueued.start = job.start;
      lastQueued.end = job.end;
      if (typeof job.brand === "string") {
        lastQueued.brand = job.brand;
      }
    } else {
      mutationQueue.push(job);
    }
    flushMutationQueue(epoch);
  }
  function isEditingSuppressed() {
    if (
      editingActive &&
      editingHeartbeatAt > 0 &&
      Date.now() - editingHeartbeatAt > EDITING_TTL_MS
    ) {
      editingActive = false;
      editingHeartbeatAt = 0;
    }
    return editingActive || pendingMarkStart !== null;
  }
  function render() {
    if (valid() && manualVisit.size && state.record?.segments) {
      const time = video.currentTime;
      for (const index of [...manualVisit]) {
        const item = state.record.segments[index];
        if (!item || (time < item.start && !ignored.has(index)) || time >= item.end) {
          manualVisit.delete(index);
        }
      }
    }
    const segment = currentSegment();
    const segmentIndex = segment && state.record ? state.record.segments.indexOf(segment) : -1;
    const forcePreviewSkip = previewSkipIndex >= 0 && previewSkipIndex === segmentIndex;
    const suppressedByEditing = isEditingSuppressed();
    if (
      segment &&
      ((settings.autoSkip && !suppressedByEditing) || forcePreviewSkip) &&
      valid() &&
      !video.paused &&
      !video.seeking &&
      !externalSeek &&
      !completed.has(segmentIndex) &&
      !manualVisit.has(segmentIndex) &&
      P.automatic(state.record, segment, settings.confidenceThreshold)
    ) {
      if (forcePreviewSkip) {
        previewSkipIndex = -1;
      }
      jump(segment, true);
      return;
    }
    host.dataset.state = stage;
    host.dataset.cacheSource = state.record?.source || "";
    host.dataset.subtitleSource = state.subtitleSource || "";
    host.dataset.video = ref?.route || "";
    const playback = segment
      ? `当前广告：${segment.brand || "广告"} ${P.formatClock(segment.start)}–${P.formatClock(segment.end)}`
      : lastSkip
        ? `已跳过 ${state.record?.segments[lastSkip.index]?.brand || "广告"}，可随时撤销`
        : "";
    displayedMessage =
      stage === "error" || loading || analyzing || uploading
        ? message
        : awaitMedia
          ? "视频正在加载，请稍候…"
          : playback || message;
    const markerRecord = valid() ? state.record : null;
    const markerSegments = markerRecord
      ? markerRecord.segments.filter(
          (item, index) =>
            !item.dismissed &&
            !ignored.has(index) &&
            P.automatic(markerRecord, item, settings.confidenceThreshold),
        )
      : [];
    const netInfo = markerRecord
      ? P.netDuration?.(markerRecord, settings.confidenceThreshold) || null
      : null;
    timeline.sync(markerRecord, video, markerSegments, netInfo, pendingMarkStart);
    syncMarkButtons();
    syncEditPill(activeVisibleSegment());
    if (state.metrics) {
      host.dataset.apiCalls = String(state.metrics.apiCalls);
      host.dataset.cacheHits = String(state.metrics.cacheHits);
    } else {
      delete host.dataset.apiCalls;
      delete host.dataset.cacheHits;
    }
    for (const listener of observers) {
      try {
        listener(snapshot());
      } catch {
        // Optional decorations must remain isolated from video playback.
      }
    }
  }
  function activeVisibleSegment() {
    if (!valid() || !state.record?.segments?.length) {
      return null;
    }
    const time = video.currentTime;
    for (const [index, item] of state.record.segments.entries()) {
      if (!item.dismissed && time >= item.start && time < item.end) {
        return {
          index,
          start: item.start,
          end: item.end,
          brand: item.brand || "广告",
          automatic: P.automatic(state.record, item, settings.confidenceThreshold),
          ignored: ignored.has(index),
        };
      }
    }
    return null;
  }
  function snapshot() {
    const busy = loading || analyzing || uploading;
    const activeSeg = activeVisibleSegment();
    const editingMode = isEditingSuppressed();
    return {
      ...state,
      activityId,
      video: ref,
      videoTitle: state.video?.title || "",
      settings,
      settingsReady,
      stage,
      errorCode: host.dataset.errorCode || "",
      message: displayedMessage,
      busy,
      analyzing,
      uploading,
      awaitMedia,
      prefetch: { ...prefetch },
      recordToken: state.record
        ? `${state.record.key}:${state.record.updatedAt || state.record.createdAt}`
        : "",
      pendingMarkStart,
      editingActive,
      editingMode,
      editingExitSeq,
      player: {
        ready: valid() && !video.seeking,
        canSkip: Boolean(currentSegment() && !video?.seeking),
        canUndo: Boolean(lastSkip && valid() && !video.seeking),
        lastSkip: lastSkip && valid() ? { ...lastSkip } : null,
        activeSegment: activeSeg,
        currentTime: video?.currentTime || 0,
        duration: Number.isFinite(video?.duration) ? video.duration : 0,
        paused: video?.paused ?? true,
        pendingMarkStart,
        editingActive,
        editingMode,
        editingExitSeq,
      },
    };
  }
  function control(data) {
    // Polling reads existing page state; only explicit refresh reloads subtitles.
    tick();
    if (data.action === "state") {
      if (typeof data.editing === "boolean") {
        const staleExit =
          typeof data.editingExitSeq === "number" && data.editingExitSeq < editingExitSeq;
        if (data.editing && !staleExit) {
          editingActive = true;
          editingHeartbeatAt = Date.now();
        } else if (!data.editing && !staleExit) {
          const wasEditing = editingActive;
          editingActive = false;
          editingHeartbeatAt = 0;
          if (wasEditing) {
            render();
          }
        }
      }
      return snapshot();
    }
    const fail = (code, text) => {
      throw Object.assign(new Error(text), { code });
    };
    if (!ref || data.route !== ref.route) {
      fail("SENDER", "视频已切换，请等待弹窗更新后重试。");
    }
    if (data.action === "SET_EDITING_STATE" || data.action === "setEditingState") {
      if (data.active) {
        editingActive = true;
        editingHeartbeatAt = Date.now();
        render();
      } else {
        exitEditMode({ cancelPending: Boolean(data.cancelPending) });
      }
      return snapshot();
    }
    if (
      editingActive &&
      ["edit", "captureEdge", "inspectEdge", "INSPECT_EDGE"].includes(data.action)
    ) {
      editingHeartbeatAt = Date.now();
    }
    if (data.action === "cancel") {
      cancelAnalysis();
      return snapshot();
    }
    if (
      (loading || analyzing || uploading) &&
      !["MARK_START", "markStart", "MARK_CANCEL", "markCancel"].includes(data.action) &&
      !(["MARK_TOGGLE", "markToggle"].includes(data.action) && pendingMarkStart === null)
    ) {
      fail("BUSY", "当前任务正在进行，请稍后操作。");
    }
    if (state.exempt && ["analyze", "skip", "preview", "jump", "upload"].includes(data.action)) {
      fail("EXEMPT", "视频短于设定时长，已按设置跳过识别");
    }
    const currentToken = snapshot().recordToken;
    const isRapidEditAction = ["edit", "captureEdge"].includes(data.action);
    const sameRecordKey =
      Boolean(state.record?.key) &&
      typeof data.recordToken === "string" &&
      data.recordToken.startsWith(`${state.record.key}:`);
    if (
      [
        "analyze",
        "skip",
        "undo",
        "preview",
        "previewSkip",
        "PREVIEW_SKIP",
        "inspectEdge",
        "INSPECT_EDGE",
        "captureEdge",
        "jump",
        "upload",
        "dismiss",
        "restore",
        "edit",
        "delete",
      ].includes(data.action) &&
      data.recordToken !== currentToken &&
      !(isRapidEditAction && sameRecordKey)
    ) {
      fail("CACHE", "广告标记已更新，请等待面板刷新后重试");
    }
    if (
      [
        "skip",
        "undo",
        "preview",
        "previewSkip",
        "PREVIEW_SKIP",
        "inspectEdge",
        "INSPECT_EDGE",
        "jump",
      ].includes(data.action) &&
      (!valid() || video.seeking)
    ) {
      fail("PLAYER", "视频正在加载，请稍候…");
    }
    switch (data.action) {
      case "analyze":
        if (!settings.hasKey || !settings.consent) {
          refresh(Boolean(settings.sharedRead), Boolean(state.asrRequired && settings.sharedRead));
        } else {
          analyze(Boolean(state.record), false);
        }
        break;
      case "refresh":
        refresh();
        break;
      case "online":
        if (!settings.sharedRead) {
          fail("SHARED_DISABLED", "请在设置中开启线上查询。");
        }
        refresh(true);
        break;
      case "toggle":
        toggleSkip();
        break;
      case "skip": {
        const segment =
          currentSegment() ||
          (activeVisibleSegment() ? state.record.segments[activeVisibleSegment().index] : null);
        if (segment) {
          jump(segment);
        }
        break;
      }
      case "undo":
        undoSkip();
        break;
      case "preview":
      case "jump": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record.segments[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        if (data.action === "jump") {
          jump(state.record.segments[index]);
        } else {
          previewSkipIndex = -1;
          editingActive = true;
          editingHeartbeatAt = Date.now();
          ignored.add(index);
          manualVisit.add(index);
          lastSkip = null;
          seekTo(Math.max(0, state.record.segments[index].start - 2), "preview");
          if (typeof video.play === "function") {
            Promise.resolve(video.play()).catch(() => {});
          }
          host.dataset.lastAction = "preview";
          render();
        }
        break;
      }
      case "previewSkip":
      case "PREVIEW_SKIP": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record?.segments?.[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        const seg = state.record.segments[index];
        ignored.delete(index);
        completed.delete(index);
        manualVisit.delete(index);
        previewSkipIndex = index;
        lastSkip = null;
        const preTarget = seg.start < 0.2 ? seg.start : Math.max(0, seg.start - 2);
        seekTo(preTarget, "previewSkip");
        if (typeof video.play === "function") {
          Promise.resolve(video.play()).catch(() => {});
        }
        host.dataset.lastAction = "previewSkip";
        render();
        break;
      }
      case "inspectEdge":
      case "INSPECT_EDGE": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record?.segments?.[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        const seg = state.record.segments[index];
        const edge = data.edge === "end" ? "end" : "start";
        if (typeof video.pause === "function") {
          video.pause();
        }
        previewSkipIndex = -1;
        editingActive = true;
        editingHeartbeatAt = Date.now();
        ignored.add(index);
        manualVisit.add(index);
        lastSkip = null;
        const target =
          edge === "end" ? Math.min(video.duration, Math.max(0, seg.end)) : Math.max(0, seg.start);
        seekTo(target, "inspect");
        host.dataset.lastAction = "inspect";
        render();
        break;
      }
      case "captureEdge": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record?.segments?.[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        if (!video || !Number.isFinite(video.duration) || video.duration <= 1) {
          fail("PLAYER", "请等待当前视频媒体就绪。");
        }
        const seg = state.record.segments[index];
        const edge = data.edge === "end" ? "end" : "start";
        const liveNow =
          Math.round(Math.max(0, Math.min(video.duration, video.currentTime || 0)) * 10) / 10;
        const nextStart = edge === "start" ? liveNow : seg.start;
        const nextEnd = edge === "end" ? liveNow : seg.end;
        if (nextEnd - nextStart < 1) {
          fail("SEGMENT", "区间长度至少需要 1 秒。");
        }
        mutateSegment({
          action: "edit",
          index,
          start: nextStart,
          end: nextEnd,
          brand: typeof data.brand === "string" ? data.brand : undefined,
        });
        break;
      }
      case "MARK_START":
      case "markStart": {
        if (!video || !Number.isFinite(video.duration) || video.duration <= 1) {
          fail("PLAYER", "请等待当前视频媒体就绪。");
        }
        const liveNow =
          Math.round(Math.max(0, Math.min(video.duration, video.currentTime || 0)) * 10) / 10;
        setPendingMark(liveNow);
        if (data.fromPlayer) {
          const fmt = P.formatClockPrecise || P.formatClock;
          showMarkToast(`已标记起点 ${fmt(liveNow)}`);
        }
        render();
        break;
      }
      case "MARK_END":
      case "markEnd": {
        if (pendingMarkStart === null) {
          fail("SEGMENT", "请先标记广告起点。");
        }
        if (!video || !Number.isFinite(video.duration) || video.duration <= 1) {
          fail("PLAYER", "请等待当前视频媒体就绪。");
        }
        const liveNow =
          Math.round(Math.max(0, Math.min(video.duration, video.currentTime || 0)) * 10) / 10;
        const start = Math.min(pendingMarkStart, liveNow);
        const end = Math.max(pendingMarkStart, liveNow);
        if (end - start < 1) {
          if (data.fromPlayer) {
            showMarkToast("标记区间至少需要 1 秒", true);
          }
          fail("SEGMENT", "手动标记起点与终点间隔至少 1 秒。");
        }
        setPendingMark(null);
        mutateSegment({
          action: "add",
          start,
          end,
          brand: typeof data.brand === "string" ? data.brand : undefined,
          fromPlayer: Boolean(data.fromPlayer),
        });
        break;
      }
      case "MARK_TOGGLE":
      case "markToggle": {
        if (pendingMarkStart === null) {
          return control({ ...data, action: "MARK_START" });
        }
        return control({ ...data, action: "MARK_END" });
      }
      case "MARK_CANCEL":
      case "markCancel": {
        setPendingMark(null);
        if (data.fromPlayer) {
          showMarkToast("已取消当前打点");
        }
        render();
        break;
      }
      case "dismiss":
      case "restore":
      case "edit":
      case "delete": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record?.segments?.[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        mutateSegment({
          action: data.action,
          index,
          start: data.start,
          end: data.end,
          brand: typeof data.brand === "string" ? data.brand : undefined,
          seekBack: data.seekBack === true,
        });
        break;
      }
      case "add": {
        if (!video || !Number.isFinite(video.duration) || video.duration <= 1) {
          fail("PLAYER", "请等待当前视频媒体就绪。");
        }
        mutateSegment({
          action: "add",
          start: data.start,
          end: data.end,
          brand: data.brand,
        });
        break;
      }
      case "upload":
        if (!settings.sharedUpload || !state.record) {
          fail("SHARED_DISABLED", "请开启共享上传并准备当前视频标记。");
        }
        upload();
        break;
      default:
        fail("MESSAGE", "播放器操作类型异常。");
    }
    return snapshot();
  }
  function validDuration(value) {
    return Number.isFinite(value) && value > 0 ? value : NaN;
  }
  function clearAwaitMedia(route = ref?.route || null) {
    awaitMedia = false;
    awaitMediaSnapshot = null;
    if (route) {
      mediaRoute = route;
    }
  }
  function noteMediaSwitch(markEmptied = false) {
    mediaSwitchedAt = Date.now();
    mediaSwitchedRoute = ref?.route || null;
    if (awaitMedia && awaitMediaSnapshot && markEmptied) {
      awaitMediaSnapshot.emptied = true;
    }
  }
  function maybeRecoverAwaitMedia() {
    if (!awaitMedia || !video || !ref) {
      return false;
    }
    const currentDuration = validDuration(video.duration);
    const snap = awaitMediaSnapshot;
    const emptiedReady = Boolean(snap?.emptied && video.readyState >= 1);
    const durationChanged = Boolean(
      Number.isFinite(currentDuration) &&
      Number.isFinite(snap?.duration) &&
      Math.abs(currentDuration - snap.duration) > 2 &&
      (!state.record || P.matches(state.record, ref, currentDuration)),
    );
    const rewoundToStart = Boolean(
      video.readyState >= 2 &&
      Number.isFinite(snap?.currentTime) &&
      snap.currentTime > 3 &&
      Number.isFinite(video.currentTime) &&
      video.currentTime < 2 &&
      (!state.record || P.matches(state.record, ref, currentDuration)),
    );
    if (emptiedReady || durationChanged || rewoundToStart) {
      observedSource = video.currentSrc || "";
      observedDuration = currentDuration;
      routeHadReadyMedia = video.readyState >= 1;
      clearAwaitMedia(ref.route);
      return true;
    }
    return false;
  }
  function mediaEmptied() {
    if (routeHadReadyMedia || awaitMedia) {
      noteMediaSwitch(true);
    }
  }
  function mediaLoadStart() {
    if (routeHadReadyMedia || awaitMedia) {
      noteMediaSwitch(true);
    }
  }
  function mediaDurationChange() {
    const nextDuration = validDuration(video?.duration);
    const changed =
      Number.isFinite(nextDuration) &&
      Number.isFinite(observedDuration) &&
      Math.abs(nextDuration - observedDuration) > 2;
    if (changed) {
      noteMediaSwitch(false);
    }
    if (Number.isFinite(nextDuration)) {
      observedDuration = nextDuration;
    }
    if (video?.readyState >= 1) {
      routeHadReadyMedia = true;
    }
    if (maybeRecoverAwaitMedia()) {
      render();
    }
  }
  function mediaLoaded() {
    const parsedRoute = P.parse(location.href)?.route || null;
    const nextSrc = video?.currentSrc || "";
    const nextDuration = validDuration(video?.duration);
    const switched =
      routeHadReadyMedia &&
      (nextSrc !== observedSource ||
        (Number.isFinite(nextDuration) &&
          Number.isFinite(observedDuration) &&
          Math.abs(nextDuration - observedDuration) > 2) ||
        (ref && mediaSwitchedRoute === ref.route));
    if (switched) {
      noteMediaSwitch(false);
    }
    mediaRoute = parsedRoute;
    awaitMedia = Boolean(ref && mediaRoute !== ref.route);
    if (!awaitMedia) {
      awaitMediaSnapshot = null;
    }
    observedSource = nextSrc;
    if (Number.isFinite(nextDuration)) {
      observedDuration = nextDuration;
    }
    routeHadReadyMedia = true;
    seekIntent = null;
    externalSeek = false;
    render();
  }
  function detachMedia() {
    if (!video) {
      return;
    }
    video.removeEventListener("timeupdate", render);
    video.removeEventListener("loadedmetadata", mediaLoaded);
    video.removeEventListener("durationchange", mediaDurationChange);
    video.removeEventListener("emptied", mediaEmptied);
    video.removeEventListener("loadstart", mediaLoadStart);
    video.removeEventListener("seeking", seeking);
    video.removeEventListener("seeked", seeked);
  }
  function tick() {
    const next = P.parse(location.href);
    const candidate =
      Array.from(document.querySelectorAll("video"))
        .filter((element) => element.getBoundingClientRect().width > 100)
        .sort((a, b) => {
          const x = a.getBoundingClientRect();
          const y = b.getBoundingClientRect();
          return y.width * y.height - x.width * x.height;
        })[0] || null;
    if (next?.route !== ref?.route) {
      if (analyzing && ref) {
        send({ type: "ABORT_ANALYZE", video: ref }).catch(() => {});
      }
      if (ref?.route) {
        clearPendingStorage(ref.route);
        pendingMarkStart = null;
      } else {
        pendingMarkStart = next?.route ? loadPendingMark(next.route) : null;
      }
      previewSkipIndex = -1;
      editingActive = false;
      editingHeartbeatAt = 0;
      mutationQueue = [];
      mutationSeq++;
      clearMarkToast();
      clearEditPill();
      const currentDuration = validDuration(video?.duration);
      const durationSwitched = Boolean(
        candidate &&
        candidate === video &&
        Number.isFinite(currentDuration) &&
        Number.isFinite(observedDuration) &&
        Math.abs(currentDuration - observedDuration) > 2,
      );
      const mediaJustChanged = Boolean(
        durationSwitched ||
        (ref &&
          mediaSwitchedRoute === ref.route &&
          Date.now() - mediaSwitchedAt <= MEDIA_SWITCH_WINDOW_MS),
      );
      awaitMedia = Boolean(
        ref &&
        candidate &&
        candidate === video &&
        candidate.currentSrc === observedSource &&
        mediaRoute !== next?.route &&
        !mediaJustChanged,
      );
      if (awaitMedia) {
        awaitMediaSnapshot = {
          duration: Number.isFinite(observedDuration) ? observedDuration : currentDuration,
          currentTime: Number.isFinite(video?.currentTime) ? video.currentTime : NaN,
          emptied: false,
        };
      } else {
        awaitMediaSnapshot = null;
        if (
          next?.route &&
          candidate &&
          candidate === video &&
          (mediaJustChanged || candidate.readyState >= 1)
        ) {
          mediaRoute = next.route;
        }
      }
      ref = next;
      generation++;
      routeSince = Date.now();
      routeHadReadyMedia = Boolean(
        !awaitMedia && candidate && candidate === video && candidate.readyState >= 1,
      );
      if (!awaitMedia && Number.isFinite(currentDuration)) {
        observedDuration = currentDuration;
      }
      state = {};
      lastSkip = null;
      seekIntent = null;
      externalSeek = false;
      timeline.clear();
      if (!ref) {
        removeMarkButtons();
      }
      delete host.dataset.lastJump;
      delete host.dataset.lastAction;
      loading = false;
      analyzing = false;
      uploading = false;
      clearTimeout(prefetchTimer);
      prefetch = {
        status: "idle",
        total: 0,
        done: 0,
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
      ignored.clear();
      completed.clear();
      manualVisit.clear();
      stage = "loading";
      message = "正在准备当前视频…";
      if (!ref) {
        render();
      }
      if (ref) {
        refresh();
      }
    }
    if (candidate !== video) {
      const hadVideo = Boolean(video);
      detachMedia();
      video = candidate;
      observedSource = video?.currentSrc || "";
      observedDuration = validDuration(video?.duration);
      routeHadReadyMedia = Boolean(video && video.readyState >= 1);
      if (hadVideo && video && ref) {
        noteMediaSwitch(false);
      }
      clearAwaitMedia(video?.readyState >= 1 ? ref?.route || null : null);
      seekIntent = null;
      externalSeek = false;
      if (video) {
        video.addEventListener("timeupdate", render);
        video.addEventListener("loadedmetadata", mediaLoaded);
        video.addEventListener("durationchange", mediaDurationChange);
        video.addEventListener("emptied", mediaEmptied);
        video.addEventListener("loadstart", mediaLoadStart);
        video.addEventListener("seeking", seeking);
        video.addEventListener("seeked", seeked);
      }
    } else if (video && video.currentSrc !== observedSource) {
      observedSource = video.currentSrc;
      const nextDuration = validDuration(video.duration);
      if (Number.isFinite(nextDuration)) {
        observedDuration = nextDuration;
      }
      if (ref) {
        noteMediaSwitch(false);
      }
      clearAwaitMedia(ref?.route || null);
    } else if (video) {
      const nextDuration = validDuration(video.duration);
      if (!awaitMedia) {
        if (
          Number.isFinite(nextDuration) &&
          Number.isFinite(observedDuration) &&
          Math.abs(nextDuration - observedDuration) > 2 &&
          ref
        ) {
          noteMediaSwitch(false);
        }
        if (Number.isFinite(nextDuration)) {
          observedDuration = nextDuration;
        }
        if (video.readyState >= 1) {
          routeHadReadyMedia = true;
        }
      } else {
        maybeRecoverAwaitMedia();
      }
    }
    if (ref) {
      render();
      maybeAuto();
    }
  }
  const onMessage = (data) => {
    if (data.type === "BILISKIP_PROGRESS" && data.route === ref?.route) {
      if (prefetch.status === "running" && data.prefetch && typeof data.prefetch === "object") {
        prefetch = { ...prefetch, ...data.prefetch, status: "running" };
      }
      if (data.job) {
        state = { ...state, job: data.job };
      }
      if (data.job?.status === "error") {
        stage = "error";
        message = data.job.message;
      } else if (loading || analyzing) {
        message = data.job?.message || data.message || message;
      }
      render();
    } else if (data.type === "BILISKIP_SETTINGS") {
      const policyChanged = ["shortVideoExempt", "shortVideoMinutes", "asrEnabled"].some(
        (key) => settings[key] !== data.settings[key],
      );
      const wasAutomatic = settings.autoAnalyze;
      const wasSkip = settings.autoSkip;
      settings = data.settings;
      settingsReady = true;
      if (policyChanged && ref) {
        state = { ...state, record: null };
        autoAttempted.delete(ref.route);
        refresh();
      }
      if (!wasSkip && settings.autoSkip) {
        ignored.clear();
        completed.clear();
        lastSkip = null;
      }
      if (!wasAutomatic && settings.autoAnalyze && ref) {
        autoAttempted.delete(ref.route);
      }
      render();
      maybeAuto();
      // 设置通常异步到达；若首次路由解析时还没拿到预读开关，补偿调度一次。
      schedulePrefetch();
    }
  };
  const unsubscribe = subscribe(onMessage);
  function onKeyDown(event) {
    if (
      !ref ||
      !event.isTrusted ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }
    if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
      return;
    }
    if (event.key === ";") {
      event.preventDefault();
      event.stopPropagation();
      try {
        control({ action: "MARK_TOGGLE", route: ref.route, fromPlayer: true });
      } catch (error) {
        showMarkToast(error.message || "打点未完成", true);
      }
      return;
    }
    if (event.key === "Escape" && pendingMarkStart !== null) {
      const drawerOpen = Boolean(
        document.getElementById?.("biliskip-extension-panel") ||
        document.getElementById?.("biliskip-userscript-panel"),
      );
      if (!drawerOpen) {
        event.preventDefault();
        event.stopPropagation();
        control({ action: "MARK_CANCEL", route: ref.route, fromPlayer: true });
      }
    }
  }
  document.addEventListener("keydown", onKeyDown, { signal: abort.signal });
  document.addEventListener("visibilitychange", maybeAuto, { signal: abort.signal });
  const interval = setInterval(tick, 400);
  tick();
  return {
    control,
    observe(listener) {
      observers.add(listener);
      listener(snapshot());
      return () => observers.delete(listener);
    },
    destroy() {
      generation++;
      ref = null;
      pendingMarkStart = null;
      previewSkipIndex = -1;
      editingActive = false;
      editingHeartbeatAt = 0;
      mutationQueue = [];
      mutationSeq++;
      clearInterval(interval);
      clearMarkToast();
      clearEditPill();
      removeMarkButtons();
      abort.abort();
      unsubscribe();
      observers.clear();
      detachMedia();
      timeline.clear();
      host.remove();
    },
  };
};
