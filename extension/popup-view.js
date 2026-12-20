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
    trash:
      "M5.5 2.5h5l.5 1H14V5H2V3.5h3l.5-1zM3.5 6h9l-.7 7.6a1 1 0 0 1-1 .9H5.2a1 1 0 0 1-1-.9L3.5 6z",
  };
  let active;
  let current;
  let sending = false;
  let polling = false;
  let epoch = 0;
  let recordRendered = "";
  let renderedRoute = "";
  let editControls = [];
  let segRows = [];
  let segBars = [];
  let segFlags = [];
  let playheadEl = null;
  let hoveredIndex = -1;
  let openEditIndex = -1;
  let detailsOpen = false;
  let problem = "";
  let problemUntil = 0;
  let problemTimer = null;
  let editSeq = 0;
  let editFlushing = false;
  let queuedEdit = null;
  let lastNotifiedEditing = false;
  let seenEditingExitSeq = 0;
  let disposed = false;

  function reconcileExternalEditExit(snap) {
    const seq = Number(snap?.editingExitSeq ?? snap?.player?.editingExitSeq ?? 0);
    if (Number.isFinite(seq) && seq > seenEditingExitSeq) {
      seenEditingExitSeq = seq;
      const stillEditing = Boolean(snap?.editingActive || snap?.editingMode);
      if (!stillEditing && (openEditIndex >= 0 || lastNotifiedEditing)) {
        openEditIndex = -1;
        lastNotifiedEditing = false;
        return true;
      }
    }
    return false;
  }

  function isPanelEditingActive() {
    return openEditIndex >= 0 || Boolean(current?.editingActive);
  }

  function isEditingMode() {
    const pendingStart = current?.player?.pendingMarkStart ?? current?.pendingMarkStart ?? null;
    const hasPending = Number.isFinite(pendingStart) && pendingStart >= 0;
    return isPanelEditingActive() || Boolean(current?.editingMode) || hasPending;
  }

  function syncEditingState(nextActive, { force = false } = {}) {
    const normalized = Boolean(nextActive);
    if (!force && normalized === lastNotifiedEditing) {
      return;
    }
    lastNotifiedEditing = normalized;
    if (!current?.video || !active) {
      return;
    }
    Promise.resolve(
      command(active.tabId, {
        type: "BILISKIP_CONTROL",
        action: "SET_EDITING_STATE",
        route: current.video.route,
        active: normalized,
      }),
    )
      .then((res) => {
        if (!disposed && res?.ok && res.data) {
          const seq = Number(res.data.editingExitSeq ?? res.data.player?.editingExitSeq ?? 0);
          if (Number.isFinite(seq) && seq > seenEditingExitSeq) {
            seenEditingExitSeq = seq;
          }
        }
      })
      .catch(() => {});
  }

  function clearProblemTimer() {
    if (problemTimer) {
      globalThis.clearTimeout?.(problemTimer);
      problemTimer = null;
    }
  }

  function setProblem(text, ttlMs = 4000) {
    clearProblemTimer();
    problem = text || "";
    problemUntil = problem && ttlMs > 0 ? Date.now() + ttlMs : 0;
    if (problem && ttlMs > 0 && !disposed && typeof globalThis.setTimeout === "function") {
      problemTimer = globalThis.setTimeout(() => {
        problemTimer = null;
        if (!disposed && problem && problemUntil > 0 && Date.now() >= problemUntil) {
          problem = "";
          problemUntil = 0;
          render();
        }
      }, ttlMs + 20);
    }
  }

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

  function hasSubsecond(value) {
    const n = Number(value) || 0;
    return Math.abs(n - Math.round(n)) > 0.01;
  }

  function formatRange(start, end, precise = false) {
    const usePrecise = precise || hasSubsecond(start) || hasSubsecond(end);
    const fmt = (usePrecise ? P.formatClockPrecise : P.formatClock) || P.stamp;
    return `${fmt(start)}–${fmt(end)}`;
  }

  function isManualSegment(record, segment) {
    return Boolean(
      segment?.manual || segment?.decision === "manual" || record?.source === "manual",
    );
  }

  function displayBrand(segment) {
    const raw = String(segment?.brand || "").trim();
    return raw && raw !== "手动标记" ? raw : "广告片段";
  }

  function displayDecisionBadge(record, segment) {
    if (segment.dismissed) {
      return "已取消";
    }
    if (record?.source === "manual" && isManualSegment(record, segment)) {
      return segment.edited ? "已微调" : "";
    }
    return P.decisionLabel(segment);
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
      summaryEl.textContent = `#${hoveredIndex + 1} ${displayBrand(seg)} ${formatRange(seg.start, seg.end)}`;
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
    const route = current?.video?.route || "";
    const segSig = current?.record?.segments
      ? JSON.stringify(
          current.record.segments.map((s) => [
            s.start,
            s.end,
            s.brand || "",
            Boolean(s.dismissed),
            Boolean(s.edited),
          ]),
        )
      : "";
    const token = current?.recordToken
      ? `${current.recordToken}:${segSig}`
      : `none:${Boolean(current?.video)}:${Boolean(current?.busy)}:${current?.stage || ""}`;
    if (!force && token === recordRendered) {
      syncPlaybackHighlight();
      return;
    }
    if (route !== renderedRoute || !current?.record) {
      openEditIndex = -1;
      hoveredIndex = -1;
    } else if (openEditIndex >= current.record.segments.length) {
      openEditIndex = -1;
    }
    syncEditingState(isPanelEditingActive());
    renderedRoute = route;
    recordRendered = token;
    editControls = [];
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
      const segBrand = displayBrand(segment);
      const rangeText = formatRange(segment.start, segment.end, openEditIndex === index);
      if (!segment.dismissed) {
        const startPct = (segment.start / record.video.duration) * 100;
        const widthPct = ((segment.end - segment.start) / record.video.duration) * 100;
        const mark = document.createElement("span");
        mark.className = "mark";
        mark.style.left = `${startPct}%`;
        mark.style.width = `${widthPct}%`;
        mark.title = `#${index + 1} ${segBrand} ${rangeText}`;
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
          flag.title = `#${index + 1} ${segBrand} ${rangeText}`;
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
      brand.textContent = segBrand;
      const decisionText = displayDecisionBadge(record, segment);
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
      reason.textContent =
        segment.reason === "用户手动标记的广告区间" ? "用户手动标记" : segment.reason || "";
      const actions = document.createElement("div");
      actions.className = "segment-actions";
      const segmentButtons = [
        ["preview", "试听", `试听第 ${index + 1} 段广告边界`, "", "play"],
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
          const nextOpen = openEditIndex === index ? -1 : index;
          openEditIndex = nextOpen;
          if (nextOpen < 0 && current) {
            current = {
              ...current,
              editingActive: false,
              editingMode:
                Number.isFinite(current.pendingMarkStart) && current.pendingMarkStart >= 0,
            };
          }
          syncEditingState(nextOpen >= 0, { force: nextOpen < 0 });
          renderRecords(true);
          render();
        }
      });
      actions.append(editToggle);

      const isManual = isManualSegment(record, segment);
      const trailingAction = isManual
        ? ["delete", "删除", `删除第 ${index + 1} 段手动标记`, "dismiss-btn", "trash"]
        : segment.dismissed
          ? ["restore", "恢复标记", `恢复第 ${index + 1} 段广告标记`, "restore-btn", "restore"]
          : ["dismiss", "不是广告", `取消第 ${index + 1} 段误标广告`, "dismiss-btn", "dismiss"];
      const trailingBtn = document.createElement("button");
      trailingBtn.type = "button";
      trailingBtn.className = trailingAction[3];
      setButtonIconLabel(trailingBtn, trailingAction[4], trailingAction[1]);
      trailingBtn.setAttribute("aria-label", trailingAction[2]);
      trailingBtn.dataset.segmentAction = trailingAction[0];
      trailingBtn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          run(trailingAction[0], index);
        }
      });
      actions.append(trailingBtn);

      row.append(head, reason, actions);
      if (openEditIndex === index) {
        const editBox = document.createElement("div");
        editBox.className = "segment-edit";
        const duration = Number(record.video?.duration || current?.player?.duration || 0);
        const rawBrand = String(segment.brand || "").trim();
        const initialBrand = rawBrand === "手动标记" ? "" : rawBrand;
        const brandRow = document.createElement("div");
        brandRow.className = "segment-edit-brand";
        const brandLabel = document.createElement("span");
        brandLabel.textContent = "品牌";
        const brandInput = document.createElement("input");
        brandInput.type = "text";
        brandInput.className = "edit-brand-input";
        brandInput.maxLength = 40;
        brandInput.placeholder = "品牌或备注，可选";
        brandInput.value = initialBrand;
        brandInput.setAttribute("aria-label", "品牌或备注");
        brandInput.dataset.editBrand = "true";
        editControls.push(brandInput);
        const commitBrandIfDirty = () => {
          const trimmed = brandInput.value.trim().slice(0, 40);
          if (trimmed !== initialBrand) {
            queueRapidEdit(index, segment.start, segment.end, trimmed);
          }
        };
        brandInput.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitBrandIfDirty();
          }
        });
        brandInput.addEventListener("blur", () => {
          commitBrandIfDirty();
        });
        brandRow.append(brandLabel, brandInput);
        editBox.append(brandRow);

        for (const [edge, edgeLabel, inspectLabel] of [
          ["start", "起点", "跳起点"],
          ["end", "终点", "跳终点"],
        ]) {
          const edgeHead = document.createElement("div");
          edgeHead.className = "segment-edit-head";
          const labelEl = document.createElement("span");
          labelEl.textContent = edgeLabel;
          const timeInput = document.createElement("input");
          timeInput.type = "text";
          timeInput.className = "edit-time-input";
          timeInput.dataset.editInput = edge;
          timeInput.setAttribute("aria-label", `${edgeLabel}时间`);
          timeInput.title = "可直接输入或滚轮微调（滚轮 ±0.5s，Shift ±2s，Alt ±0.1s）";
          const initialTimeText = (P.formatClockPrecise || P.formatClock)(segment[edge]);
          timeInput.value = initialTimeText;
          editControls.push(timeInput);

          const applyEdgeValue = (rawValue, { clampBoundary = false } = {}) => {
            const liveSeg = current?.record?.segments?.[index] || segment;
            const liveStart = liveSeg.start;
            const liveEnd = liveSeg.end;
            let nextStart = liveStart;
            let nextEnd = liveEnd;
            if (clampBoundary) {
              if (edge === "start") {
                nextStart = Math.round(Math.max(0, Math.min(liveEnd - 1, rawValue)) * 10) / 10;
              } else {
                nextEnd =
                  Math.round(Math.max(liveStart + 1, Math.min(duration, rawValue)) * 10) / 10;
              }
              if (nextStart === liveStart && nextEnd === liveEnd) {
                return;
              }
            } else {
              const clamped = Math.round(Math.max(0, Math.min(duration, rawValue)) * 10) / 10;
              nextStart = edge === "start" ? clamped : liveStart;
              nextEnd = edge === "end" ? clamped : liveEnd;
            }
            if (nextEnd - nextStart >= 1) {
              const trimmedBrand = brandInput.value.trim().slice(0, 40);
              queueRapidEdit(
                index,
                nextStart,
                nextEnd,
                trimmedBrand !== initialBrand ? trimmedBrand : undefined,
              );
            } else {
              timeInput.value = initialTimeText;
              setProblem("区间长度至少需要 1 秒。");
              render();
            }
          };

          const commitTimeInput = () => {
            if (timeInput.value.trim() === initialTimeText) {
              return;
            }
            const parsed = P.parseClockInput?.(timeInput.value);
            if (parsed === null || parsed === undefined) {
              timeInput.value = initialTimeText;
              setProblem("时间格式无效，请输入如 01:05.5 或秒数。");
              render();
              return;
            }
            applyEdgeValue(parsed, { clampBoundary: false });
          };

          timeInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitTimeInput();
            }
          });
          timeInput.addEventListener("blur", () => {
            commitTimeInput();
          });
          timeInput.addEventListener(
            "wheel",
            (event) => {
              event.preventDefault();
              const liveSeg = current?.record?.segments?.[index] || segment;
              const step = event.shiftKey ? 2 : event.altKey ? 0.1 : 0.5;
              const delta = event.deltaY < 0 ? step : -step;
              applyEdgeValue(liveSeg[edge] + delta, { clampBoundary: true });
            },
            { passive: false },
          );

          const inspectBtn = document.createElement("button");
          inspectBtn.type = "button";
          inspectBtn.className = "edit-inspect-btn";
          inspectBtn.textContent = inspectLabel;
          inspectBtn.dataset.inspectEdge = edge;
          inspectBtn.title = "暂停并定位到该边界画面";
          editControls.push(inspectBtn);
          inspectBtn.addEventListener("click", (event) => {
            if (event.isTrusted) {
              run("inspectEdge", index, { edge });
            }
          });
          edgeHead.append(labelEl, timeInput, inspectBtn);
          editBox.append(edgeHead);

          const editRow = document.createElement("div");
          editRow.className = "segment-edit-row";
          for (const [delta, text] of [
            [-2, "-2s"],
            [-0.5, "-0.5s"],
            ["now", "设为当前"],
            [0.5, "+0.5s"],
            [2, "+2s"],
          ]) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = text;
            btn.dataset.editBoundary = `${edge}:${delta}`;
            editControls.push(btn);
            btn.addEventListener("click", (event) => {
              if (!event.isTrusted) {
                return;
              }
              const liveSeg = current?.record?.segments?.[index] || segment;
              const trimmedBrand = brandInput.value.trim().slice(0, 40);
              if (delta === "now") {
                run("captureEdge", index, {
                  edge,
                  ...(trimmedBrand !== initialBrand ? { brand: trimmedBrand } : {}),
                });
                return;
              }
              applyEdgeValue(liveSeg[edge] + delta, { clampBoundary: true });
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
                setProblem(
                  asrOnly
                    ? "未授予转写接口访问权限，请重新允许或前往设置页授权。"
                    : "未授予网关访问权限，请重新允许或前往设置页授权。",
                );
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
    const hintEl = $("mark-hint");
    if (!box || !markBtn || !cancelBtn) {
      return;
    }
    const pendingStart = current?.player?.pendingMarkStart ?? current?.pendingMarkStart ?? null;
    const hasPending = Number.isFinite(pendingStart) && pendingStart >= 0;
    const canMark = available && (current?.player?.duration || 0) > 1;
    box.hidden = !canMark;
    markBtn.disabled = busy || !canMark;
    cancelBtn.disabled = busy;
    if (hasPending) {
      const fmt = P.formatClockPrecise || P.formatClock;
      setButtonIconLabel(markBtn, "check", `设为终点并保存（起点 ${fmt(pendingStart)}）`);
      markBtn.classList.toggle("capturing", true);
      cancelBtn.hidden = false;
      if (hintEl) {
        hintEl.textContent = "已标记起点，播放或拖动进度条后按 ; 或点击上方保存";
      }
    } else {
      const hasSegments = Boolean(current?.record?.segments?.length);
      setButtonIconLabel(markBtn, "plus", hasSegments ? "标记漏标广告" : "手动标记广告");
      markBtn.classList.toggle("capturing", false);
      cancelBtn.hidden = true;
      if (hintEl) {
        hintEl.textContent = "快捷键 ; 开始或结束打点";
      }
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

  // 预读进度：只描述当前列表范围的状态，不暴露其他视频的标题。
  function renderPrefetch(snapshot, available) {
    const bar = $("prefetch-bar");
    const summaryEl = $("prefetch-summary");
    if (!bar || !summaryEl) {
      return;
    }
    const prefetch = snapshot?.prefetch;
    const total = Number(prefetch?.total) || 0;
    // 有范围或正在等待列表解析就显示，预读开始后逐条刷新。
    const show = Boolean(available && (total > 0 || prefetch?.status === "waiting"));
    bar.hidden = !show;
    if (!show) {
      summaryEl.textContent = "";
      return;
    }
    if (!total) {
      summaryEl.textContent = "预读等待列表条目…";
      summaryEl.title = "";
      bar.dataset.status = "waiting";
      return;
    }
    const identified = Number(prefetch.identified) || 0;
    const waitingAnalyze = Number(prefetch.waitingAnalyze) || 0;
    const waitingTranscribe = Number(prefetch.waitingTranscribe) || 0;
    const whitelisted = Number(prefetch.whitelisted) || 0;
    const failed = Number(prefetch.failed) || 0;
    const deferred = Number(prefetch.deferred) || 0;
    // 与 extension/lib/prefetch.js 的估算系数保持一致；仅用于提示剩余条目的粗略耗时。
    const duration = Number(snapshot?.player?.duration) || 0;
    const estimateSeconds = Math.round(
      waitingTranscribe * (duration * 0.25 + 2) + waitingAnalyze * 8,
    );
    const parts = [
      prefetch.status === "running"
        ? `预读中 ${Number(prefetch.done) || 0}/${total}`
        : `预读 ${total} 条`,
      `已转写 ${Number(prefetch.transcribed) || 0}`,
      `待转写 ${waitingTranscribe}`,
      `已识别 ${identified}`,
      `待识别 ${waitingAnalyze}`,
    ];
    if (whitelisted) {
      parts.push(`白名单 ${whitelisted}`);
    }
    if (failed) {
      parts.push(`失败 ${failed}`);
    }
    if (deferred) {
      parts.push(`延后 ${deferred}`);
    }
    if (estimateSeconds > 0) {
      const minutes = Math.floor(estimateSeconds / 60);
      const seconds = estimateSeconds % 60;
      parts.push(`预计剩余约 ${minutes ? `${minutes} 分 ` : ""}${seconds} 秒`);
    }
    summaryEl.textContent = parts.join("，");
    summaryEl.title = prefetch.message || "";
    bar.dataset.status = prefetch.status || "done";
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
    const hasStageError = current?.stage === "error";
    const hasInlineError = !available && Boolean(problem);
    const hasError = hasStageError || hasInlineError;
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
      (hasInlineError ? problem : "") ||
      (!current?.busy && current?.warning) ||
      current?.message ||
      (active?.video ? "正在连接视频页…" : "打开 B站视频后，点击图标即可操作。");
    $("status").classList.toggle("error", hasError);
    $("status").classList.toggle("working", isWorking);
    const statusBar = $("status-bar");
    if (statusBar) {
      const showStatus =
        !available ||
        hasError ||
        hasWarning ||
        isWorking ||
        !record ||
        Boolean(current?.awaitMedia);
      statusBar.hidden = !showStatus;
      statusBar.classList.toggle("is-error", hasError);
      statusBar.classList.toggle("is-working", isWorking);
    }
    const prefetchSnapshot = current ?? active;
    renderPrefetch(prefetchSnapshot, Boolean(prefetchSnapshot?.video));
    const problemLayer = $("problem-layer");
    const problemEl = $("problem");
    const showFloatingProblem = available && Boolean(problem);
    if (problemLayer) {
      problemLayer.hidden = !showFloatingProblem;
    }
    if (problemEl) {
      problemEl.hidden = !showFloatingProblem;
      problemEl.textContent = showFloatingProblem ? problem : "";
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
    const editingModeActive = available && isEditingMode();
    const autoSkipWrap = $("auto-skip-wrap");
    if (autoSkipWrap) {
      autoSkipWrap.hidden = editingModeActive;
    }
    const editModePill = $("edit-mode-pill");
    if (editModePill) {
      editModePill.hidden = !editingModeActive;
    }
    const exitEditBtn = $("exit-edit-mode");
    if (exitEditBtn) {
      exitEditBtn.disabled = busy;
    }
    const canSkip = !busy && Boolean(current?.player?.canSkip);
    const canUndo = !busy && Boolean(current?.player?.canUndo);
    $("skip").disabled = !canSkip;
    $("undo").disabled = !canUndo;
    $("skip").hidden = !canSkip;
    $("undo").hidden = !canUndo;
    const playbackBar = $("playback-bar");
    if (playbackBar) {
      playbackBar.hidden = editingModeActive || (!canSkip && !canUndo);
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
        busy || (!["dismiss", "restore", "delete"].includes(action) && !current?.player?.ready);
    }
    for (const control of editControls) {
      control.disabled = Boolean(current?.busy);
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
    if (disposed || !active?.video || polling || sending || editFlushing || queuedEdit) {
      return;
    }
    polling = true;
    const started = epoch;
    try {
      const result = await page("state", undefined, {
        editing: isPanelEditingActive(),
        editingExitSeq: seenEditingExitSeq,
      });
      if (started === epoch && !editFlushing && !queuedEdit) {
        current = result;
        const exitedExternally = reconcileExternalEditExit(result);
        lastNotifiedEditing = isPanelEditingActive();
        if (exitedExternally) {
          renderRecords(true);
        }
        if (problem && (problemUntil === 0 || Date.now() >= problemUntil)) {
          setProblem("");
        }
      }
    } catch (error) {
      if (started === epoch) {
        current = null;
        setProblem(error.message, 0);
      }
    } finally {
      polling = false;
      render();
    }
  }

  function flushEditQueue() {
    if (disposed || editFlushing || !queuedEdit || !current?.video) {
      return;
    }
    editFlushing = true;
    (async () => {
      try {
        while (!disposed && queuedEdit && current?.video) {
          const item = queuedEdit;
          queuedEdit = null;
          const sentSeq = editSeq;
          epoch++;
          try {
            const result = await page("edit", item.index, {
              start: item.start,
              end: item.end,
              ...(typeof item.brand === "string" ? { brand: item.brand } : {}),
            });
            if (disposed) {
              return;
            }
            if (!queuedEdit && editSeq === sentSeq) {
              current = result;
              render();
            }
          } catch (error) {
            if (!disposed) {
              queuedEdit = null;
              setProblem(error.message);
              render();
            }
            return;
          }
        }
      } finally {
        editFlushing = false;
        if (!disposed && queuedEdit && current?.video) {
          flushEditQueue();
        }
      }
    })();
  }

  function queueRapidEdit(index, nextStart, nextEnd, brand) {
    if (disposed || !current?.video || !current?.record?.segments?.[index]) {
      return;
    }
    const segments = current.record.segments.map((item, idx) =>
      idx === index
        ? {
            ...item,
            start: nextStart,
            end: nextEnd,
            ...(typeof brand === "string" ? { brand } : {}),
            edited: true,
            dismissed: false,
          }
        : item,
    );
    const prevUpdated = current.record.updatedAt || current.record.createdAt || 0;
    const nextUpdated = Math.max(Date.now(), prevUpdated + 1);
    current = {
      ...current,
      record: { ...current.record, segments, localOnly: true, updatedAt: nextUpdated },
    };
    editSeq++;
    epoch++;
    setProblem("");
    queuedEdit = {
      index,
      start: nextStart,
      end: nextEnd,
      ...(typeof brand === "string" ? { brand } : {}),
    };
    render();
    flushEditQueue();
  }

  async function run(action, index, extra) {
    if (disposed || !current?.video || sending) {
      return;
    }
    sending = true;
    epoch++;
    setProblem("");
    render();
    try {
      current = await page(action, index, extra);
      reconcileExternalEditExit(current);
      lastNotifiedEditing = isPanelEditingActive();
    } catch (error) {
      setProblem(error.message);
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
    run("markToggle");
  });
  $("mark-cancel")?.addEventListener("click", (event) => {
    if (event.isTrusted && current?.video) {
      run("markCancel");
    }
  });
  $("problem-close")?.addEventListener("click", (event) => {
    if (event.isTrusted) {
      setProblem("");
      render();
    }
  });
  $("exit-edit-mode")?.addEventListener("click", async (event) => {
    if (!event.isTrusted || !current?.video) {
      return;
    }
    const pendingStart = current?.player?.pendingMarkStart ?? current?.pendingMarkStart ?? null;
    const hasPending = Number.isFinite(pendingStart) && pendingStart >= 0;
    openEditIndex = -1;
    lastNotifiedEditing = false;
    if (current) {
      current = {
        ...current,
        editingActive: false,
        editingMode: false,
        pendingMarkStart: null,
        player: current.player
          ? { ...current.player, editingActive: false, editingMode: false, pendingMarkStart: null }
          : current.player,
      };
    }
    renderRecords(true);
    render();
    if (hasPending) {
      await run("markCancel");
    }
    await run("SET_EDITING_STATE", undefined, { active: false });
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
      setProblem(error.message, 0);
      render();
    });
  // Both platforms stop UI polling when the panel closes; the controller stays alive.
  const interval = setInterval(poll, 500);
  return () => {
    syncEditingState(false, { force: isPanelEditingActive() });
    disposed = true;
    epoch++;
    queuedEdit = null;
    clearProblemTimer();
    clearInterval(interval);
  };
};
