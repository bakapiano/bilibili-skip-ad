globalThis.BiliSkipPopup = function mountPopup({
  root,
  background,
  command,
  openOptions,
  authorizeGateway,
}) {
  const $ = (id) => root.getElementById(id);
  const P = globalThis.BiliSkipPlayer;
  const actionNames = ["analyze", "refresh", "online", "toggle", "skip", "undo", "upload"];
  // Inline SVG paths for panel actions (fill-based 16x16 icons).
  const ICONS = {
    refresh: "M13.5 8a5.5 5.5 0 1 1-1.4-3.7l.9-.9V7H9.4l1.5-1.5A4 4 0 1 0 12 8h1.5z",
    info: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm-.75 3.1h1.5v1.4h-1.5V4.6zm0 2.5h1.5v4.3h-1.5V7.1z",
    play: "M4.5 3.2 12.8 8l-8.3 4.8V3.2z",
    jump: "M3 3.5 8.8 8 3 12.5v-9zm7.8 0h1.7v9h-1.7v-9z",
    sliders:
      "M2 4.5h5v1.5H2V4.5zm7-1h1.5v3.5H9V3.5zm2.5 1H14V6h-2.5V4.5zM2 10h2.5v1.5H2V10zm4-1H7.5v3.5H6V9zm2.5 1H14v1.5H8.5V10z",
    dismiss:
      "M9.7 13.4c-.4.4-1.1.3-1.4-.2L6.8 10H3.4c-.9 0-1.5-.8-1.3-1.7l1-4.2C3.3 3.4 3.9 3 4.6 3h5.9v7.2l-.8 3.2zM11.7 3H14v7h-2.3V3z",
    restore: "M6.5 4.5 3 8l3.5 3.5V9.2c2.8 0 4.6.9 5.9 2.8-.4-2.8-2.1-5.2-5.9-5.6V4.5z",
    plus: "M7.25 3h1.5v4.25H13v1.5H8.75V13h-1.5V8.75H3v-1.5h4.25V3z",
    check: "M6.4 11.7 3.2 8.5l1.1-1.1 2.1 2.1 5.3-5.3 1.1 1.1-6.4 6.4z",
  };
  let active;
  let current;
  let sending = false;
  let polling = false;
  let epoch = 0;
  let recordRendered = "";
  let editButtons = [];
  let segRows = [];
  let segBars = [];
  let segFlags = [];
  let playheadEl = null;
  let hoveredIndex = -1;
  let openEditIndex = -1;
  let detailsOpen = false;
  let problem = "";
  let disposed = false;
  let pendingMarkStart = null;
  let pendingMarkRoute = "";

  function makeIcon(pathD) {
    if (typeof document.createElementNS !== "function") {
      return null;
    }
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ui-icon");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
  }

  function makeText(text) {
    return typeof document.createTextNode === "function"
      ? document.createTextNode(text)
      : { textContent: String(text) };
  }

  function setButtonIconLabel(button, iconKey, label) {
    if (!button) {
      return;
    }
    const sig = `${iconKey}:${label}`;
    if (button.dataset.btnSig === sig) {
      return;
    }
    button.dataset.btnSig = sig;
    const icon = iconKey ? makeIcon(ICONS[iconKey]) : null;
    if (icon) {
      button.replaceChildren(icon, makeText(label));
    } else {
      button.textContent = label;
    }
  }

  function formatRange(start, end) {
    const fmt = P.formatClock || P.stamp;
    return `${fmt(start)}–${fmt(end)}`;
  }

  function formatDurationCompact(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (m > 0) {
      return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
    }
    return `${s}秒`;
  }

  async function page(action, index, extra = {}) {
    let result;
    try {
      result = await command(active.tabId, {
        type: "BILISKIP_CONTROL",
        action,
        route: current?.video?.route,
        recordToken: current?.recordToken || "",
        index,
        ...extra,
      });
    } catch {
      throw new Error("未连接到视频页，请刷新当前 B 站页面");
    }
    if (!result?.ok) {
      throw new Error(result?.error?.message || "未连接到视频页，请刷新当前 B 站页面");
    }
    return result.data;
  }

  function defaultSummaryText() {
    const record = current?.record;
    if (!record) {
      return "广告标记";
    }
    const activeCount = record.segments.filter((item) => !item.dismissed).length;
    const dismissedCount = record.segments.length - activeCount;
    if (dismissedCount > 0) {
      return `${activeCount} 段广告（已取消 ${dismissedCount}）`;
    }
    return `${record.segments.length} 段广告`;
  }

  function syncHoverState() {
    const record = current?.record;
    for (const item of segBars) {
      item.el.classList.toggle("is-active", item.index === hoveredIndex);
      item.el.classList.toggle("is-dim", hoveredIndex !== -1 && item.index !== hoveredIndex);
    }
    for (const item of segFlags) {
      item.el.classList.toggle("is-active", item.index === hoveredIndex);
      item.el.classList.toggle("is-dim", hoveredIndex !== -1 && item.index !== hoveredIndex);
    }
    for (const item of segRows) {
      item.el.classList.toggle("is-hovered", item.index === hoveredIndex);
    }
    const summaryEl = $("summary");
    if (hoveredIndex >= 0 && record?.segments[hoveredIndex]) {
      const seg = record.segments[hoveredIndex];
      summaryEl.textContent = `#${hoveredIndex + 1} ${seg.brand || "广告"} ${formatRange(seg.start, seg.end)}`;
      summaryEl.classList.toggle("is-hover", true);
    } else {
      summaryEl.textContent = defaultSummaryText();
      summaryEl.classList.toggle("is-hover", false);
    }
  }

  function syncPlaybackHighlight() {
    const record = current?.record;
    const activeIdx = current?.player?.activeSegment?.index ?? -1;
    for (const item of segRows) {
      item.el.classList.toggle("is-playing", item.index === activeIdx);
    }
    if (playheadEl && record?.video?.duration > 0) {
      const time = Number(current?.player?.currentTime);
      if (Number.isFinite(time) && time >= 0) {
        const pct = Math.max(0, Math.min(100, (time / record.video.duration) * 100));
        playheadEl.style.left = `${pct.toFixed(2)}%`;
        playheadEl.hidden = false;
      } else {
        playheadEl.hidden = true;
      }
    }
  }

  function renderRecords(force = false) {
    const token =
      current?.recordToken ||
      `none:${Boolean(current?.video)}:${Boolean(current?.busy)}:${current?.stage || ""}`;
    if (!force && token === recordRendered) {
      syncPlaybackHighlight();
      return;
    }
    if (token !== recordRendered) {
      openEditIndex = -1;
      hoveredIndex = -1;
    }
    recordRendered = token;
    editButtons = [];
    segRows = [];
    segBars = [];
    segFlags = [];
    playheadEl = null;
    $("segments").replaceChildren();
    $("meter").replaceChildren();
    const meterFlags = $("meter-flags");
    if (meterFlags) {
      meterFlags.replaceChildren();
      meterFlags.hidden = true;
    }
    const record = current?.record;
    const settings = current?.settings || active?.settings || {};
    const activeCount = record ? record.segments.filter((item) => !item.dismissed).length : 0;
    const meterWrap = $("meter-wrap");
    if (meterWrap) {
      meterWrap.hidden = !record;
    }
    $("summary").textContent = defaultSummaryText();
    $("summary").classList.toggle("is-hover", false);
    const netSummary = $("net-summary");
    if (netSummary) {
      const net = record ? P.netDuration(record, settings.confidenceThreshold ?? 0.9) : null;
      netSummary.textContent = net
        ? `净时长 ${P.formatClock(net.net)}（省 ${formatDurationCompact(net.skipped)}）`
        : "";
    }
    $("meter").hidden = activeCount === 0;
    if (meterFlags) {
      meterFlags.hidden = activeCount === 0;
    }
    if (!record) {
      if (current?.video && !current?.busy) {
        const box = document.createElement("div");
        box.className = "empty-state";
        const p = document.createElement("p");
        p.textContent =
          current?.stage === "error" ? "处理上方提示后可重新识别" : "当前视频尚未识别广告";
        const cta = document.createElement("button");
        cta.type = "button";
        setButtonIconLabel(cta, "refresh", "识别当前视频");
        cta.addEventListener("click", (event) => {
          if (event.isTrusted) {
            run("analyze");
          }
        });
        box.append(p, cta);
        $("segments").append(box);
      }
      return;
    }
    let lastFlagPct = -100;
    for (const [index, segment] of record.segments.entries()) {
      const rangeText = formatRange(segment.start, segment.end);
      if (!segment.dismissed) {
        const startPct = (segment.start / record.video.duration) * 100;
        const widthPct = ((segment.end - segment.start) / record.video.duration) * 100;
        const mark = document.createElement("span");
        mark.className = "mark";
        mark.style.left = `${startPct}%`;
        mark.style.width = `${widthPct}%`;
        mark.title = `#${index + 1} ${segment.brand} ${rangeText}`;
        mark.addEventListener("pointerenter", () => {
          hoveredIndex = index;
          syncHoverState();
        });
        mark.addEventListener("pointerleave", () => {
          hoveredIndex = -1;
          syncHoverState();
        });
        mark.addEventListener("click", (event) => {
          if (event.isTrusted) {
            run("preview", index);
          }
        });
        $("meter").append(mark);
        segBars.push({ index, el: mark });

        if (meterFlags) {
          const rawCenter = Math.max(4, Math.min(96, startPct + widthPct / 2));
          const flagPct = Math.min(96, Math.max(rawCenter, lastFlagPct + 7));
          lastFlagPct = flagPct;
          const flag = document.createElement("button");
          flag.type = "button";
          flag.className = "meter-flag";
          flag.style.left = `${flagPct.toFixed(2)}%`;
          flag.textContent = String(index + 1);
          flag.title = `#${index + 1} ${segment.brand} ${rangeText}`;
          flag.setAttribute("aria-label", `跳转到第 ${index + 1} 段广告`);
          flag.addEventListener("pointerenter", () => {
            hoveredIndex = index;
            syncHoverState();
          });
          flag.addEventListener("pointerleave", () => {
            hoveredIndex = -1;
            syncHoverState();
          });
          flag.addEventListener("click", (event) => {
            if (event.isTrusted) {
              run("preview", index);
            }
          });
          meterFlags.append(flag);
          segFlags.push({ index, el: flag });
        }
      }
      const row = document.createElement("article");
      row.className = segment.dismissed ? "segment dismissed" : "segment";
      row.addEventListener("pointerenter", () => {
        hoveredIndex = index;
        syncHoverState();
      });
      row.addEventListener("pointerleave", () => {
        hoveredIndex = -1;
        syncHoverState();
      });
      const head = document.createElement("div");
      head.className = "segment-head";
      const idxBadge = document.createElement("span");
      idxBadge.className = "seg-idx";
      idxBadge.textContent = String(index + 1);
      const brand = document.createElement("strong");
      brand.textContent = segment.brand;
      const decisionText = P.decisionLabel(segment);
      const time = document.createElement("span");
      time.className = "segment-time";
      time.textContent = rangeText;
      if (decisionText) {
        const decision = document.createElement("span");
        decision.className = "segment-decision";
        decision.textContent = decisionText;
        head.append(idxBadge, brand, decision, time);
      } else {
        head.append(idxBadge, brand, time);
      }
      const reason = document.createElement("p");
      reason.className = "reason";
      reason.textContent = segment.reason;
      const actions = document.createElement("div");
      actions.className = "segment-actions";
      const segmentButtons = [
        ["preview", "试听", `试听第 ${index + 1} 段边界`, "", "play"],
        ["jump", "跳至结束", `跳至第 ${index + 1} 段结束`, "", "jump"],
      ];
      for (const [action, label, accessibleLabel, cls, iconKey] of segmentButtons) {
        const button = document.createElement("button");
        button.type = "button";
        if (cls) {
          button.className = cls;
        }
        setButtonIconLabel(button, iconKey, label);
        button.setAttribute("aria-label", accessibleLabel);
        button.dataset.segmentAction = action;
        button.addEventListener("click", (event) => {
          if (event.isTrusted) {
            run(action, index);
          }
        });
        actions.append(button);
      }
      const editToggle = document.createElement("button");
      editToggle.type = "button";
      setButtonIconLabel(editToggle, "sliders", openEditIndex === index ? "收起" : "微调");
      editToggle.setAttribute("aria-label", `微调第 ${index + 1} 段起止边界`);
      editToggle.addEventListener("click", (event) => {
        if (event.isTrusted) {
          openEditIndex = openEditIndex === index ? -1 : index;
          renderRecords(true);
        }
      });
      actions.append(editToggle);

      const dismissAction = segment.dismissed
        ? ["restore", "恢复标记", `恢复第 ${index + 1} 段广告标记`, "restore-btn", "restore"]
        : ["dismiss", "不是广告", `取消第 ${index + 1} 段误标广告`, "dismiss-btn", "dismiss"];
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = dismissAction[3];
      setButtonIconLabel(dismissBtn, dismissAction[4], dismissAction[1]);
      dismissBtn.setAttribute("aria-label", dismissAction[2]);
      dismissBtn.dataset.segmentAction = dismissAction[0];
      dismissBtn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          run(dismissAction[0], index);
        }
      });
      actions.append(dismissBtn);

      row.append(head, reason, actions);
      if (openEditIndex === index) {
        const editBox = document.createElement("div");
        editBox.className = "segment-edit";
        for (const [edge, edgeLabel] of [
          ["start", "起点"],
          ["end", "终点"],
        ]) {
          const editRow = document.createElement("div");
          editRow.className = "segment-edit-row";
          const labelEl = document.createElement("span");
          labelEl.textContent = edgeLabel;
          editRow.append(labelEl);
          for (const [delta, text] of [
            [-2, "-2s"],
            [-0.5, "-0.5s"],
            [0.5, "+0.5s"],
            [2, "+2s"],
            ["now", "当前"],
          ]) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = text;
            btn.dataset.editBoundary = `${edge}:${delta}`;
            editButtons.push(btn);
            btn.addEventListener("click", (event) => {
              if (!event.isTrusted) {
                return;
              }
              const curTime = current?.player?.currentTime ?? 0;
              const nextStart =
                edge === "start"
                  ? delta === "now"
                    ? curTime
                    : segment.start + delta
                  : segment.start;
              const nextEnd =
                edge === "end" ? (delta === "now" ? curTime : segment.end + delta) : segment.end;
              if (nextEnd - nextStart >= 1) {
                run("edit", index, { start: nextStart, end: nextEnd });
              } else {
                problem = "区间长度至少需要 1 秒。";
                render();
              }
            });
            editRow.append(btn);
          }
          editBox.append(editRow);
        }
        row.append(editBox);
      }
      $("segments").append(row);
      segRows.push({ index, el: row });
    }
    if (activeCount > 0) {
      playheadEl = document.createElement("span");
      playheadEl.className = "meter-playhead";
      playheadEl.hidden = true;
      $("meter").append(playheadEl);
    }
    if (!record.segments.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      const p = document.createElement("p");
      p.textContent = "本轮识别为 0 段广告";
      empty.append(p);
      $("segments").append(empty);
    }
    syncHoverState();
    syncPlaybackHighlight();
  }

  function renderErrorActions() {
    const container = $("error-actions");
    if (!container) {
      return;
    }
    const code = current?.errorCode || "";
    const settings = current?.settings || active?.settings || {};
    const isErr = !problem && current?.stage === "error";
    if (!isErr || !code) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    const items = [];
    if (code === "GATEWAY_PERMISSION") {
      const hasAsrApi = Boolean(
        settings.asrEnabled && settings.asrProvider === "api" && settings.asrApiUrl,
      );
      const hasModelGateway = Boolean(settings.gatewayUrl);
      const isAsrError = /转写|语音/.test(current?.message || "");
      const targets = [];
      if (isAsrError && hasAsrApi) {
        targets.push(settings.asrApiUrl);
        if (hasModelGateway) {
          targets.push(settings.gatewayUrl);
        }
      } else {
        if (hasModelGateway) {
          targets.push(settings.gatewayUrl);
        }
        if (hasAsrApi) {
          targets.push(settings.asrApiUrl);
        }
      }
      const uniqueTargets = [...new Set(targets.filter(Boolean))];
      const asrOnly =
        uniqueTargets.length === 1 && hasAsrApi && uniqueTargets[0] === settings.asrApiUrl;
      if (authorizeGateway && uniqueTargets.length) {
        items.push({
          label: asrOnly ? "一键授权转写接口" : "一键授权本机网关",
          cls: "primary",
          onClick: async () => {
            try {
              const targetArg = uniqueTargets.length === 1 ? uniqueTargets[0] : uniqueTargets;
              const granted = await authorizeGateway(targetArg);
              if (granted) {
                await run("analyze");
              } else {
                problem = asrOnly
                  ? "未授予转写接口访问权限，请重新允许或前往设置页授权。"
                  : "未授予网关访问权限，请重新允许或前往设置页授权。";
                render();
              }
            } catch {
              openOptions();
            }
          },
        });
      } else {
        items.push({
          label: isAsrError && hasAsrApi ? "打开设置授权转写接口" : "打开设置授权网关",
          cls: "primary",
          onClick: () => openOptions(),
        });
      }
      items.push({
        label: "重试分析",
        cls: "",
        onClick: () => run("analyze"),
      });
    } else if (["CONSENT", "KEY"].includes(code)) {
      items.push({
        label: "打开设置",
        cls: "primary",
        onClick: () => openOptions(),
      });
      items.push({
        label: "重试分析",
        cls: "",
        onClick: () => run("analyze"),
      });
    } else if (code === "NO_SUBTITLE") {
      items.push({
        label: "重新读取字幕",
        cls: "",
        onClick: () => run("refresh"),
      });
      items.push({
        label: "设置本地转写",
        cls: "",
        onClick: () => openOptions(),
      });
    }
    if (!items.length) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    const sig = `${code}:${items.map((i) => i.label).join(",")}`;
    if (container.dataset.sig === sig && !container.hidden) {
      return;
    }
    container.dataset.sig = sig;
    container.replaceChildren();
    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      if (item.cls) {
        btn.className = item.cls;
      }
      btn.textContent = item.label;
      btn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          item.onClick();
        }
      });
      container.append(btn);
    }
    container.hidden = false;
  }

  function renderManualMark(available, busy) {
    const box = $("manual-mark");
    const markBtn = $("mark-range");
    const cancelBtn = $("mark-cancel");
    if (!box || !markBtn || !cancelBtn) {
      return;
    }
    const route = current?.video?.route || "";
    if (pendingMarkRoute && pendingMarkRoute !== route) {
      pendingMarkStart = null;
      pendingMarkRoute = "";
    }
    const canMark = available && (current?.player?.duration || 0) > 1;
    box.hidden = !canMark;
    markBtn.disabled = busy || !canMark;
    cancelBtn.disabled = busy;
    if (pendingMarkStart !== null) {
      setButtonIconLabel(
        markBtn,
        "check",
        `设为终点并保存（起点 ${P.formatClock(pendingMarkStart)}）`,
      );
      markBtn.classList.toggle("capturing", true);
      cancelBtn.hidden = false;
    } else {
      setButtonIconLabel(markBtn, "plus", "手动标记漏标广告");
      markBtn.classList.toggle("capturing", false);
      cancelBtn.hidden = true;
    }
  }

  function applyPanelTheme(pref = "auto") {
    const target = root?.host || document?.documentElement;
    if (!target?.dataset) {
      return;
    }
    let resolved = pref === "light" || pref === "dark" ? pref : "dark";
    if (pref === "auto") {
      try {
        const mq = globalThis.matchMedia?.("(prefers-color-scheme: light)");
        if (mq && typeof mq.matches === "boolean") {
          resolved = mq.matches ? "light" : "dark";
        }
      } catch {
        // Keep dark default if matchMedia is unavailable.
      }
    }
    target.dataset.theme = resolved;
  }

  function render() {
    if (disposed) {
      return;
    }
    const settings = current?.settings || active?.settings || {};
    applyPanelTheme(settings.theme || "auto");
    const cacheOnly = !settings.hasKey || !settings.consent;
    const record = current?.record;
    const busy = sending || current?.busy;
    const available = Boolean(current?.video);
    const hasError = Boolean(problem) || current?.stage === "error";
    const hasWarning = !current?.busy && Boolean(current?.warning);
    const isWorking = Boolean(current?.busy);
    $("video-title").textContent =
      record?.video.title || current?.videoTitle || active?.video?.bvid || "请打开 B站视频或播单页";
    const sourceText = record
      ? P.sourceLabel(record.source)
      : current?.analyzing
        ? "分析中"
        : cacheOnly
          ? "缓存模式"
          : "本地优先";
    $("source").textContent = sourceText;
    $("status").textContent =
      problem ||
      (!current?.busy && current?.warning) ||
      current?.message ||
      (active?.video ? "正在连接视频页…" : "打开 B站视频后，点击图标即可操作。");
    $("status").classList.toggle("error", hasError);
    $("status").classList.toggle("working", isWorking);
    const statusBar = $("status-bar");
    if (statusBar) {
      const showStatus = !available || hasError || hasWarning || isWorking || !record;
      statusBar.hidden = !showStatus;
      statusBar.classList.toggle("is-error", hasError);
      statusBar.classList.toggle("is-working", isWorking);
    }
    for (const name of actionNames) {
      $(name).disabled = !available || busy;
    }
    const cancellable = available && Boolean(current?.analyzing) && !sending;
    const analyzeLabel = current?.analyzing
      ? "停止识别"
      : cacheOnly
        ? settings.sharedRead
          ? current?.asrRequired
            ? "转写并查询共享缓存"
            : "查询共享缓存"
          : "读取本地缓存"
        : record
          ? "重新识别"
          : "识别当前视频";
    setButtonIconLabel($("analyze"), "refresh", analyzeLabel);
    if (cancellable) {
      $("analyze").disabled = false;
    }
    $("analyze").classList.toggle("primary", !record && !current?.analyzing);
    $("online").disabled = !available || busy || !settings.sharedRead;
    $("online").hidden = !settings.sharedRead;
    if (current?.exempt) {
      $("analyze").disabled = true;
      $("online").disabled = true;
    }
    $("toggle").textContent = "自动跳过";
    $("toggle").setAttribute("aria-checked", String(Boolean(settings.autoSkip)));
    const canSkip = !busy && Boolean(current?.player?.canSkip);
    const canUndo = !busy && Boolean(current?.player?.canUndo);
    $("skip").disabled = !canSkip;
    $("undo").disabled = !canUndo;
    $("skip").hidden = !canSkip;
    $("undo").hidden = !canUndo;
    const playbackBar = $("playback-bar");
    if (playbackBar) {
      playbackBar.hidden = !canSkip && !canUndo;
      const hint = $("playback-hint");
      if (hint) {
        const activeSeg = current?.player?.activeSegment;
        hint.textContent = canSkip
          ? `当前位于 #${(activeSeg?.index ?? 0) + 1} 广告内`
          : canUndo
            ? "已自动跳过广告"
            : "";
      }
    }
    $("upload").hidden = !record || !settings.sharedUpload || record.localOnly;
    const footerSource = $("footer-source");
    if (footerSource) {
      footerSource.textContent = record
        ? `耗时 ${(record.elapsedMs / 1000).toFixed(1)}s`
        : available
          ? "尚未识别"
          : "";
    }
    const detailsBox = $("meta-details");
    const detailsToggle = $("details-toggle");
    if (detailsBox && detailsToggle) {
      detailsBox.hidden = !detailsOpen;
      detailsToggle.setAttribute("aria-expanded", String(detailsOpen));
    }
    renderRecords();
    renderErrorActions();
    renderManualMark(available, busy);
    for (const button of root.querySelectorAll("[data-segment-action]")) {
      const action = button.dataset.segmentAction;
      button.disabled =
        busy || (!["dismiss", "restore"].includes(action) && !current?.player?.ready);
    }
    for (const button of editButtons) {
      button.disabled = busy;
    }
    const lines = [];
    if (cacheOnly) {
      lines.push("当前仅复用已有缓存，配置 API Key 可识别新视频");
    }
    if (current?.subtitleSource) {
      const subText = P.subtitleLabel(current.subtitleSource);
      lines.push(record ? `${subText}（${record.cueCount} 句）` : subText);
    }
    if (record) {
      lines.push(`模型：${record.model}，耗时 ${(record.elapsedMs / 1000).toFixed(2)} 秒`);
      if (record.usage) {
        const usage = record.usage;
        if (usage.provider === "compatible") {
          if (Number.isFinite(usage.credit)) {
            lines.push(`接口消耗：${usage.credit} 积分`);
          }
        } else if (Number.isFinite(usage.costCny) && usage.costCny >= 0) {
          const cost = usage.costCny.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
          lines.push(`参考费用：¥${cost}`);
        }
      }
    }
    if (current?.metrics) {
      lines.push(
        `本页记录：模型请求 ${current.metrics.apiCalls} 次，缓存命中 ${current.metrics.cacheHits} 次`,
      );
    }
    $("meta").textContent = lines.join("\n");
    $("upload-status").textContent =
      settings.localOnly || record?.localOnly
        ? "结果仅保存在本机"
        : settings.sharedUpload && settings.autoUpload
          ? "识别后自动上传共享：已开启"
          : "自动上传共享：已关闭";
  }

  async function poll() {
    if (disposed || !active?.video || polling || sending) {
      return;
    }
    polling = true;
    const started = epoch;
    try {
      const result = await page("state");
      if (started === epoch) {
        current = result;
        problem = "";
      }
    } catch (error) {
      if (started === epoch) {
        current = null;
        problem = error.message;
      }
    } finally {
      polling = false;
      render();
    }
  }

  async function run(action, index, extra) {
    if (disposed || !current?.video || sending) {
      return;
    }
    sending = true;
    epoch++;
    problem = "";
    render();
    try {
      current = await page(action, index, extra);
    } catch (error) {
      problem = error.message;
    } finally {
      sending = false;
      render();
    }
  }

  for (const action of actionNames) {
    $(action).addEventListener("click", (event) => {
      if (event.isTrusted) {
        run(action === "analyze" && current?.analyzing ? "cancel" : action);
      }
    });
  }
  $("options").addEventListener("click", (event) => {
    if (event.isTrusted) {
      openOptions();
    }
  });
  $("details-toggle")?.addEventListener("click", (event) => {
    if (event.isTrusted) {
      detailsOpen = !detailsOpen;
      render();
    }
  });
  $("mark-range")?.addEventListener("click", (event) => {
    if (!event.isTrusted || !current?.video) {
      return;
    }
    const now = current?.player?.currentTime ?? 0;
    if (pendingMarkStart === null) {
      pendingMarkStart = now;
      pendingMarkRoute = current.video.route;
      render();
      return;
    }
    const start = Math.min(pendingMarkStart, now);
    const end = Math.max(pendingMarkStart, now);
    if (end - start < 1) {
      problem = "手动标记起点与终点间隔至少 1 秒。";
      render();
      return;
    }
    pendingMarkStart = null;
    pendingMarkRoute = "";
    run("add", undefined, { start, end });
  });
  $("mark-cancel")?.addEventListener("click", (event) => {
    if (event.isTrusted) {
      pendingMarkStart = null;
      pendingMarkRoute = "";
      render();
    }
  });
  background({ type: "GET_ACTIVE" })
    .then(async (data) => {
      if (disposed) {
        return;
      }
      active = data;
      render();
      await poll();
    })
    .catch((error) => {
      problem = error.message;
      render();
    });
  // Both platforms stop UI polling when the panel closes; the controller stays alive.
  const interval = setInterval(poll, 500);
  return () => {
    disposed = true;
    epoch++;
    clearInterval(interval);
  };
};
