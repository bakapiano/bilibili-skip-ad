import type { PanelController } from "./panel-controller";
import { setButtonIconLabel } from "./panel-dom";
import { renderErrorActions, renderManualMark } from "./panel-actions";
import { renderBsbSync } from "./panel-bsb";
import { usageLine } from "./panel-format";
import { ACTION_NAMES } from "./panel-types";
import type { PanelSettings, PlayerRecord } from "./panel-types";

interface PanelView {
  settings: PanelSettings;
  cacheOnly: boolean;
  record: PlayerRecord | null | undefined;
  busy: boolean;
  available: boolean;
  hasError: boolean;
  hasInlineError: boolean;
  hasWarning: boolean;
  isWorking: boolean;
}

function computeView(c: PanelController): PanelView {
  const settings = c.settings();
  const available = Boolean(c.current?.video);
  const hasInlineError = !available && Boolean(c.problem);
  return {
    settings,
    cacheOnly: !settings.hasKey || !settings.consent,
    record: c.current?.record,
    busy: Boolean(c.sending || c.current?.busy),
    available,
    hasError: c.current?.stage === "error" || hasInlineError,
    hasInlineError,
    hasWarning: !c.current?.busy && Boolean(c.current?.warning),
    isWorking: Boolean(c.current?.busy),
  };
}

function resolveTheme(pref: string): string {
  if (pref === "light" || pref === "dark") {
    return pref;
  }
  if (pref !== "auto") {
    return "dark";
  }
  try {
    const mq = globalThis.matchMedia?.("(prefers-color-scheme: light)");
    if (mq && typeof mq.matches === "boolean") {
      return mq.matches ? "light" : "dark";
    }
  } catch {
    // Keep dark default if matchMedia is unavailable.
  }
  return "dark";
}

function applyPanelTheme(root: Document | ShadowRoot, pref: string): void {
  const host = (root as ShadowRoot).host as HTMLElement | undefined;
  const target = host || globalThis.document?.documentElement;
  if (!target?.dataset) {
    return;
  }
  target.dataset.theme = resolveTheme(pref);
}

function sourceText(c: PanelController, view: PanelView): string {
  if (view.record) {
    return c.P.sourceLabel(view.record.source);
  }
  if (c.current?.analyzing) {
    return "分析中";
  }
  return view.cacheOnly ? "缓存模式" : "本地优先";
}

function statusText(c: PanelController, view: PanelView): string {
  return (
    (view.hasInlineError ? c.problem : "") ||
    (!c.current?.busy && c.current?.warning) ||
    c.current?.message ||
    (c.active?.video ? "正在连接视频页…" : "打开 B站视频后，点击图标即可操作。")
  );
}

function isBsbRecord(record: PlayerRecord | null | undefined): boolean {
  return Boolean(record && (record.source === "bsb-live" || record.sharedSource === "bsb-live"));
}

function renderStatus(c: PanelController, view: PanelView): void {
  c.el("video-title").textContent =
    view.record?.video.title ||
    c.current?.videoTitle ||
    c.active?.video?.bvid ||
    "请打开 B站视频或播单页";
  const sourceEl = c.el("source");
  sourceEl.textContent = sourceText(c, view);
  sourceEl.classList.toggle("is-bsb", isBsbRecord(view.record));
  const status = c.el("status");
  status.textContent = statusText(c, view);
  status.classList.toggle("error", view.hasError);
  status.classList.toggle("working", view.isWorking);
  const statusBar = c.maybe("status-bar");
  if (statusBar) {
    const showStatus =
      !view.available ||
      view.hasError ||
      view.hasWarning ||
      view.isWorking ||
      !view.record ||
      Boolean(c.current?.awaitMedia);
    statusBar.hidden = !showStatus;
    statusBar.classList.toggle("is-error", view.hasError);
    statusBar.classList.toggle("is-working", view.isWorking);
  }
}

function renderProblem(c: PanelController, view: PanelView): void {
  const showFloatingProblem = view.available && Boolean(c.problem);
  const problemLayer = c.maybe("problem-layer");
  if (problemLayer) {
    problemLayer.hidden = !showFloatingProblem;
  }
  const problemEl = c.maybe("problem");
  if (problemEl) {
    problemEl.hidden = !showFloatingProblem;
    problemEl.textContent = showFloatingProblem ? c.problem : "";
  }
}

function analyzeLabel(c: PanelController, view: PanelView): string {
  if (c.current?.analyzing) {
    return "停止识别";
  }
  if (view.cacheOnly) {
    if (!view.settings.sharedRead) {
      return "读取本地缓存";
    }
    return c.current?.asrRequired ? "转写并查询共享缓存" : "查询共享缓存";
  }
  return view.record ? "重新识别" : "识别当前视频";
}

function renderActionButtons(c: PanelController, view: PanelView): void {
  for (const name of ACTION_NAMES) {
    c.el(name).disabled = !view.available || view.busy;
  }
  const analyze = c.el("analyze");
  setButtonIconLabel(analyze, "refresh", analyzeLabel(c, view));
  if (view.available && Boolean(c.current?.analyzing) && !c.sending) {
    analyze.disabled = false;
  }
  analyze.classList.toggle("primary", !view.record && !c.current?.analyzing);
  const online = c.el("online");
  online.disabled = !view.available || view.busy || !view.settings.sharedRead;
  online.hidden = !view.settings.sharedRead;
  if (c.current?.exempt) {
    analyze.disabled = true;
    online.disabled = true;
  }
  const toggle = c.el("toggle");
  toggle.textContent = "自动跳过";
  toggle.setAttribute("aria-checked", String(Boolean(view.settings.autoSkip)));
}

function renderEditingChrome(c: PanelController, view: PanelView): boolean {
  const editingModeActive = view.available && c.isEditingMode();
  const autoSkipWrap = c.maybe("auto-skip-wrap");
  if (autoSkipWrap) {
    autoSkipWrap.hidden = editingModeActive;
  }
  const editModePill = c.maybe("edit-mode-pill");
  if (editModePill) {
    editModePill.hidden = !editingModeActive;
  }
  const exitEditBtn = c.maybe<HTMLButtonElement>("exit-edit-mode");
  if (exitEditBtn) {
    exitEditBtn.disabled = view.busy;
  }
  return editingModeActive;
}

function playbackHint(c: PanelController, canSkip: boolean, canUndo: boolean): string {
  if (canSkip) {
    return `当前位于 #${(c.current?.player?.activeSegment?.index ?? 0) + 1} 广告内`;
  }
  return canUndo ? "已自动跳过广告" : "";
}

function renderPlayback(c: PanelController, view: PanelView, editingModeActive: boolean): void {
  const canSkip = !view.busy && Boolean(c.current?.player?.canSkip);
  const canUndo = !view.busy && Boolean(c.current?.player?.canUndo);
  c.el("skip").disabled = !canSkip;
  c.el("undo").disabled = !canUndo;
  c.el("skip").hidden = !canSkip;
  c.el("undo").hidden = !canUndo;
  const playbackBar = c.maybe("playback-bar");
  if (!playbackBar) {
    return;
  }
  playbackBar.hidden = editingModeActive || (!canSkip && !canUndo);
  const hint = c.maybe("playback-hint");
  if (hint) {
    hint.textContent = playbackHint(c, canSkip, canUndo);
  }
}

function renderFooter(c: PanelController, view: PanelView): void {
  const record = view.record;
  c.el("upload").hidden = !record || !view.settings.sharedUpload || Boolean(record.localOnly);
  const footerSource = c.maybe("footer-source");
  if (footerSource) {
    footerSource.textContent = record
      ? `耗时 ${(Number(record.elapsedMs) / 1000).toFixed(1)}s`
      : view.available
        ? "尚未识别"
        : "";
  }
  const detailsBox = c.maybe("meta-details");
  const detailsToggle = c.maybe("details-toggle");
  if (detailsBox && detailsToggle) {
    detailsBox.hidden = !c.detailsOpen;
    detailsToggle.setAttribute("aria-expanded", String(c.detailsOpen));
  }
}

function syncSegmentControls(c: PanelController, busy: boolean): void {
  for (const button of c.root.querySelectorAll<HTMLButtonElement>("[data-segment-action]")) {
    const action = button.dataset.segmentAction || "";
    button.disabled =
      busy || (!["dismiss", "restore", "delete"].includes(action) && !c.current?.player?.ready);
  }
  for (const control of c.editControls) {
    control.disabled = Boolean(c.current?.busy);
  }
}

function metaLines(c: PanelController, view: PanelView): string[] {
  const lines: string[] = [];
  const record = view.record;
  if (view.cacheOnly) {
    lines.push("当前仅复用已有缓存，配置 API Key 可识别新视频");
  }
  if (c.current?.subtitleSource) {
    const subText = c.P.subtitleLabel(c.current.subtitleSource);
    lines.push(record ? `${subText}（${record.cueCount} 句）` : subText);
  }
  if (record) {
    lines.push(`模型：${record.model}，耗时 ${(Number(record.elapsedMs) / 1000).toFixed(2)} 秒`);
    const usage = usageLine(record);
    if (usage) {
      lines.push(usage);
    }
  }
  if (c.current?.metrics) {
    lines.push(
      `本页记录：模型请求 ${c.current.metrics.apiCalls} 次，缓存命中 ${c.current.metrics.cacheHits} 次`,
    );
  }
  return lines;
}

function renderMeta(c: PanelController, view: PanelView): void {
  c.el("meta").textContent = metaLines(c, view).join("\n");
  const settings = view.settings;
  c.el("upload-status").textContent =
    settings.localOnly || view.record?.localOnly
      ? "结果仅保存在本机"
      : settings.sharedUpload && settings.autoUpload
        ? "识别后自动上传共享：已开启"
        : "自动上传共享：已关闭";
}

export function renderPanel(c: PanelController): void {
  if (c.disposed) {
    return;
  }
  const view = computeView(c);
  applyPanelTheme(c.root, view.settings.theme || "auto");
  renderStatus(c, view);
  renderProblem(c, view);
  renderActionButtons(c, view);
  const editingModeActive = renderEditingChrome(c, view);
  renderPlayback(c, view, editingModeActive);
  renderFooter(c, view);
  c.renderRecords();
  renderErrorActions(c);
  renderBsbSync(c, view.available, view.busy);
  renderManualMark(c, view.available, view.busy);
  syncSegmentControls(c, view.busy);
  renderMeta(c, view);
}
