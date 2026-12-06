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
  let mediaRoute = null;
  let awaitMedia = false;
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
  let externalSeek = false;
  // Platforms provide transport and controls; playback stays in this shared controller.
  const host = document.createElement("div");
  host.id = hostId;
  host.hidden = true;
  document.body.append(host);
  let uploading = false;
  let displayedMessage = "";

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
      !(settings.shortVideoExempt && video?.duration < settings.shortVideoMinutes * 60) &&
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
    video.currentTime = target;
  }
  function isOwnSeek() {
    return Boolean(
      seekIntent &&
      seekIntent.video === video &&
      seekIntent.route === ref?.route &&
      Math.abs(video.currentTime - seekIntent.target) <= 0.35,
    );
  }
  function seeking() {
    if (!isOwnSeek()) {
      seekIntent = null;
      externalSeek = true;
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
      }
    }
  }
  function maybeAuto() {
    if (
      !ref ||
      state.record ||
      (!state.cueCount && !state.asrRequired) ||
      state.exempt ||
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
  async function mutateSegment(payload) {
    if (!ref) {
      return;
    }
    const epoch = generation;
    const previousRecord = state.record;
    const { action, index, start, end, brand, seekBack } = payload;
    const now = Date.now();
    // Apply optimistic local update immediately so timeline and playback react without waiting on IPC.
    if (state.record && ["dismiss", "restore", "edit"].includes(action)) {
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
        const nextStart = Math.round(Math.max(0, Number(start)) * 10) / 10;
        const nextEnd = Math.round(Math.min(duration, Number(end)) * 10) / 10;
        if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd - nextStart < 1) {
          return;
        }
        target.start = nextStart;
        target.end = nextEnd;
        target.edited = true;
        target.dismissed = false;
        ignored.delete(index);
        completed.delete(index);
        host.dataset.lastAction = "edit";
      }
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
            : "已微调广告区间边界（本地已保存）。";
      render();
    }
    try {
      const response = await send({
        type: "UPDATE_RECORD_SEGMENTS",
        video: ref,
        key: previousRecord?.key || "",
        action,
        index,
        start,
        end,
        brand,
        duration: video?.duration || previousRecord?.video?.duration || 0,
        title: document.title || state.video?.title || "",
      });
      if (epoch !== generation) {
        return;
      }
      if (response?.record) {
        state = {
          ...state,
          record: response.record,
          ...(response.settings ? { settings: response.settings } : {}),
        };
        if (action === "add") {
          host.dataset.lastAction = "add";
          stage = "ready";
          message = "已保存手动标记的广告区间。";
        }
        render();
      }
    } catch (error) {
      if (epoch === generation) {
        state = { ...state, record: previousRecord };
        showError(error);
      }
    }
  }
  function render() {
    if (valid() && manualVisit.size && state.record?.segments) {
      const time = video.currentTime;
      for (const index of [...manualVisit]) {
        const item = state.record.segments[index];
        if (!item || time < item.start || time >= item.end) {
          manualVisit.delete(index);
        }
      }
    }
    const segment = currentSegment();
    const segmentIndex = segment && state.record ? state.record.segments.indexOf(segment) : -1;
    if (
      segment &&
      settings.autoSkip &&
      valid() &&
      !video.paused &&
      !video.seeking &&
      !externalSeek &&
      !completed.has(segmentIndex) &&
      !manualVisit.has(segmentIndex) &&
      P.automatic(state.record, segment, settings.confidenceThreshold)
    ) {
      jump(segment, true);
      return;
    }
    host.dataset.state = stage;
    host.dataset.cacheSource = state.record?.source || "";
    host.dataset.subtitleSource = state.subtitleSource || "";
    host.dataset.video = ref?.route || "";
    const playback = segment
      ? `当前广告：${segment.brand} ${P.formatClock(segment.start)}–${P.formatClock(segment.end)}`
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
    timeline.sync(markerRecord, video, markerSegments, netInfo);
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
      recordToken: state.record
        ? `${state.record.key}:${state.record.updatedAt || state.record.createdAt}`
        : "",
      player: {
        ready: valid() && !video.seeking,
        canSkip: Boolean(currentSegment() && !video?.seeking),
        canUndo: Boolean(lastSkip && valid() && !video.seeking),
        lastSkip: lastSkip && valid() ? { ...lastSkip } : null,
        activeSegment: activeSeg,
        currentTime: video?.currentTime || 0,
        duration: Number.isFinite(video?.duration) ? video.duration : 0,
        paused: video?.paused ?? true,
      },
    };
  }
  function control(data) {
    // Polling reads existing page state; only explicit refresh reloads subtitles.
    tick();
    if (data.action === "state") {
      return snapshot();
    }
    const fail = (code, text) => {
      throw Object.assign(new Error(text), { code });
    };
    if (!ref || data.route !== ref.route) {
      fail("SENDER", "视频已切换，请等待弹窗更新后重试。");
    }
    if (data.action === "cancel") {
      cancelAnalysis();
      return snapshot();
    }
    if (loading || analyzing || uploading) {
      fail("BUSY", "当前任务正在进行，请稍后操作。");
    }
    if (state.exempt && ["analyze", "skip", "preview", "jump", "upload"].includes(data.action)) {
      fail("EXEMPT", "视频短于设定时长，已按设置跳过识别");
    }
    if (
      [
        "analyze",
        "skip",
        "undo",
        "preview",
        "jump",
        "upload",
        "dismiss",
        "restore",
        "edit",
      ].includes(data.action) &&
      data.recordToken !== snapshot().recordToken
    ) {
      fail("CACHE", "广告标记已更新，请等待面板刷新后重试");
    }
    if (["skip", "undo", "preview", "jump"].includes(data.action) && (!valid() || video.seeking)) {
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
          ignored.add(index);
          lastSkip = null;
          seekTo(Math.max(0, state.record.segments[index].start - 2), "preview");
          host.dataset.lastAction = "preview";
          render();
        }
        break;
      }
      case "dismiss":
      case "restore":
      case "edit": {
        const index = data.index;
        if (!Number.isInteger(index) || index < 0 || !state.record?.segments?.[index]) {
          fail("MESSAGE", "广告区间编号异常。");
        }
        mutateSegment({
          action: data.action,
          index,
          start: data.start,
          end: data.end,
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
  function mediaLoaded() {
    mediaRoute = P.parse(location.href)?.route || null;
    awaitMedia = Boolean(ref && mediaRoute !== ref.route);
    observedSource = video?.currentSrc || "";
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
      awaitMedia = Boolean(
        ref &&
        candidate &&
        candidate === video &&
        candidate.currentSrc === observedSource &&
        mediaRoute !== next?.route,
      );
      ref = next;
      generation++;
      routeSince = Date.now();
      state = {};
      lastSkip = null;
      seekIntent = null;
      externalSeek = false;
      timeline.clear();
      delete host.dataset.lastJump;
      delete host.dataset.lastAction;
      loading = false;
      analyzing = false;
      uploading = false;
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
      detachMedia();
      video = candidate;
      observedSource = video?.currentSrc || "";
      awaitMedia = false;
      mediaRoute = video?.readyState >= 1 ? ref?.route || null : null;
      seekIntent = null;
      externalSeek = false;
      if (video) {
        video.addEventListener("timeupdate", render);
        video.addEventListener("loadedmetadata", mediaLoaded);
        video.addEventListener("seeking", seeking);
        video.addEventListener("seeked", seeked);
      }
    } else if (video && video.currentSrc !== observedSource) {
      observedSource = video.currentSrc;
      mediaRoute = ref?.route || null;
      awaitMedia = false;
    }
    if (ref) {
      render();
      maybeAuto();
    }
  }
  const onMessage = (data) => {
    if (data.type === "BILISKIP_PROGRESS" && data.route === ref?.route) {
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
    }
  };
  const unsubscribe = subscribe(onMessage);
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
      clearInterval(interval);
      abort.abort();
      unsubscribe();
      observers.clear();
      detachMedia();
      timeline.clear();
      host.remove();
    },
  };
};
