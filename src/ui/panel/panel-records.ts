import type { PanelController } from "./panel-controller";
import { createButton, createEl, onTrusted, setButtonIconLabel } from "./panel-dom";
import { buildEditBox } from "./panel-edit";
import {
  defaultSummaryText,
  displayBrand,
  displayDecisionBadge,
  formatDurationCompact,
  formatRange,
  isManualSegment,
  recordSignature,
} from "./panel-format";
import type { PanelSettings, PlayerRecord, PlayerSegment } from "./panel-types";

type ActionSpec = [action: string, label: string, aria: string, cls: string, icon: string];

export function syncHoverState(c: PanelController): void {
  const record = c.current?.record;
  const hovered = c.hoveredIndex;
  for (const item of [...c.segBars, ...c.segFlags]) {
    item.el.classList.toggle("is-active", item.index === hovered);
    item.el.classList.toggle("is-dim", hovered !== -1 && item.index !== hovered);
  }
  for (const item of c.segRows) {
    item.el.classList.toggle("is-hovered", item.index === hovered);
  }
  const summaryEl = c.el("summary");
  const seg = hovered >= 0 ? record?.segments[hovered] : undefined;
  if (seg) {
    summaryEl.textContent = `#${hovered + 1} ${displayBrand(seg)} ${formatRange(c.P, seg.start, seg.end)}`;
    summaryEl.classList.toggle("is-hover", true);
  } else {
    summaryEl.textContent = defaultSummaryText(record);
    summaryEl.classList.toggle("is-hover", false);
  }
}

function syncPlayhead(c: PanelController, playhead: HTMLElement, duration: number): void {
  const time = Number(c.current?.player?.currentTime);
  if (Number.isFinite(time) && time >= 0) {
    const pct = Math.max(0, Math.min(100, (time / duration) * 100));
    playhead.style.left = `${pct.toFixed(2)}%`;
    playhead.hidden = false;
  } else {
    playhead.hidden = true;
  }
}

export function syncPlaybackHighlight(c: PanelController): void {
  const activeIdx = c.current?.player?.activeSegment?.index ?? -1;
  for (const item of c.segRows) {
    item.el.classList.toggle("is-playing", item.index === activeIdx);
  }
  const duration = c.current?.record?.video?.duration ?? 0;
  if (c.playheadEl && duration > 0) {
    syncPlayhead(c, c.playheadEl, duration);
  }
}

function bindHover(c: PanelController, el: HTMLElement, index: number): void {
  el.addEventListener("pointerenter", () => {
    c.hoveredIndex = index;
    syncHoverState(c);
  });
  el.addEventListener("pointerleave", () => {
    c.hoveredIndex = -1;
    syncHoverState(c);
  });
}

function resetRecordState(c: PanelController, token: string): HTMLElement | null {
  const route = c.current?.video?.route || "";
  const record = c.current?.record;
  if (route !== c.renderedRoute || !record) {
    c.openEditIndex = -1;
    c.hoveredIndex = -1;
  } else if (c.openEditIndex >= record.segments.length) {
    c.openEditIndex = -1;
  }
  c.syncEditingState(c.isPanelEditingActive());
  c.renderedRoute = route;
  c.recordRendered = token;
  c.editControls = [];
  c.segRows = [];
  c.segBars = [];
  c.segFlags = [];
  c.playheadEl = null;
  c.el("segments").replaceChildren();
  c.el("meter").replaceChildren();
  const meterFlags = c.maybe("meter-flags");
  if (meterFlags) {
    meterFlags.replaceChildren();
    meterFlags.hidden = true;
  }
  return meterFlags;
}

function renderMeterHeader(
  c: PanelController,
  record: PlayerRecord | null | undefined,
  settings: PanelSettings,
  activeCount: number,
): void {
  const meterWrap = c.maybe("meter-wrap");
  if (meterWrap) {
    meterWrap.hidden = !record;
  }
  const summary = c.el("summary");
  summary.textContent = defaultSummaryText(record);
  summary.classList.toggle("is-hover", false);
  const netSummary = c.maybe("net-summary");
  if (netSummary) {
    const net = record ? c.P.netDuration(record, settings.confidenceThreshold ?? 0.9) : null;
    netSummary.textContent = net
      ? `净时长 ${c.P.formatClock(net.net)}（省 ${formatDurationCompact(net.skipped)}）`
      : "";
  }
  c.el("meter").hidden = activeCount === 0;
}

function renderNoRecord(c: PanelController): void {
  if (!c.current?.video || c.current?.busy) {
    return;
  }
  const box = createEl("div", "empty-state");
  const text = c.current?.stage === "error" ? "处理上方提示后可重新识别" : "当前视频尚未识别广告";
  const cta = createButton("");
  setButtonIconLabel(cta, "refresh", "识别当前视频");
  onTrusted(cta, "click", () => {
    void c.run("analyze");
  });
  box.append(createEl("p", "", text), cta);
  c.el("segments").append(box);
}

interface MeterFlagState {
  container: HTMLElement | null;
  lastPct: number;
}

function appendMeterMarks(
  c: PanelController,
  record: PlayerRecord,
  index: number,
  flags: MeterFlagState,
): void {
  const segment = record.segments[index];
  const label = `#${index + 1} ${displayBrand(segment)} ${formatRange(c.P, segment.start, segment.end, c.openEditIndex === index)}`;
  const startPct = (segment.start / record.video.duration) * 100;
  const widthPct = ((segment.end - segment.start) / record.video.duration) * 100;
  const mark = createEl("span", "mark");
  mark.style.left = `${startPct}%`;
  mark.style.width = `${widthPct}%`;
  mark.title = label;
  bindHover(c, mark, index);
  onTrusted(mark, "click", () => {
    void c.run("preview", index);
  });
  c.el("meter").append(mark);
  c.segBars.push({ index, el: mark });
  if (!flags.container) {
    return;
  }
  const rawCenter = Math.max(4, Math.min(96, startPct + widthPct / 2));
  const flagPct = Math.min(96, Math.max(rawCenter, flags.lastPct + 7));
  flags.lastPct = flagPct;
  const flag = createButton("meter-flag", String(index + 1));
  flag.style.left = `${flagPct.toFixed(2)}%`;
  flag.title = label;
  flag.setAttribute("aria-label", `跳转到第 ${index + 1} 段广告`);
  bindHover(c, flag, index);
  onTrusted(flag, "click", () => {
    void c.run("preview", index);
  });
  flags.container.append(flag);
  c.segFlags.push({ index, el: flag });
}

function actionButton(c: PanelController, index: number, spec: ActionSpec): HTMLButtonElement {
  const [action, label, aria, cls, icon] = spec;
  const button = createButton(cls);
  setButtonIconLabel(button, icon, label);
  button.setAttribute("aria-label", aria);
  button.dataset.segmentAction = action;
  onTrusted(button, "click", () => {
    void c.run(action, index);
  });
  return button;
}

function trailingSpec(record: PlayerRecord, segment: PlayerSegment, index: number): ActionSpec {
  if (isManualSegment(record, segment)) {
    return ["delete", "删除", `删除第 ${index + 1} 段手动标记`, "dismiss-btn", "trash"];
  }
  if (segment.dismissed) {
    return ["restore", "恢复标记", `恢复第 ${index + 1} 段广告标记`, "restore-btn", "restore"];
  }
  return ["dismiss", "不是广告", `取消第 ${index + 1} 段误标广告`, "dismiss-btn", "dismiss"];
}

function buildActions(c: PanelController, record: PlayerRecord, index: number): HTMLElement {
  const actions = createEl("div", "segment-actions");
  actions.append(
    actionButton(c, index, ["preview", "试听", `试听第 ${index + 1} 段广告边界`, "", "play"]),
    actionButton(c, index, ["jump", "跳至结束", `跳至第 ${index + 1} 段结束`, "", "jump"]),
  );
  const editToggle = createButton("");
  setButtonIconLabel(editToggle, "sliders", c.openEditIndex === index ? "收起" : "微调");
  editToggle.setAttribute("aria-label", `微调第 ${index + 1} 段起止边界`);
  onTrusted(editToggle, "click", () => c.toggleEdit(index));
  actions.append(editToggle);
  actions.append(actionButton(c, index, trailingSpec(record, record.segments[index], index)));
  return actions;
}

function buildHead(c: PanelController, record: PlayerRecord, index: number): HTMLElement {
  const segment = record.segments[index];
  const head = createEl("div", "segment-head");
  const idxBadge = createEl("span", "seg-idx", String(index + 1));
  const brand = createEl("strong", "", displayBrand(segment));
  const time = createEl(
    "span",
    "segment-time",
    formatRange(c.P, segment.start, segment.end, c.openEditIndex === index),
  );
  const decisionText = displayDecisionBadge(c.P, record, segment);
  if (decisionText) {
    head.append(idxBadge, brand, createEl("span", "segment-decision", decisionText), time);
  } else {
    head.append(idxBadge, brand, time);
  }
  return head;
}

function buildRow(c: PanelController, record: PlayerRecord, index: number): HTMLElement {
  const segment = record.segments[index];
  const row = createEl("article", segment.dismissed ? "segment dismissed" : "segment");
  bindHover(c, row, index);
  const reasonText =
    segment.reason === "用户手动标记的广告区间" ? "用户手动标记" : segment.reason || "";
  row.append(buildHead(c, record, index), createEl("p", "reason", reasonText));
  row.append(buildActions(c, record, index));
  if (c.openEditIndex === index) {
    row.append(buildEditBox(c, record, segment, index));
  }
  return row;
}

function appendTail(c: PanelController, record: PlayerRecord, activeCount: number): void {
  if (activeCount > 0) {
    const playhead = createEl("span", "meter-playhead");
    playhead.hidden = true;
    c.playheadEl = playhead;
    c.el("meter").append(playhead);
  }
  if (!record.segments.length) {
    const empty = createEl("div", "empty-state");
    empty.append(createEl("p", "", "本轮识别为 0 段广告"));
    c.el("segments").append(empty);
  }
}

export function renderRecords(c: PanelController, force = false): void {
  const token = recordSignature(c.current);
  if (!force && token === c.recordRendered) {
    syncPlaybackHighlight(c);
    return;
  }
  const meterFlags = resetRecordState(c, token);
  const record = c.current?.record;
  const activeCount = record ? record.segments.filter((item) => !item.dismissed).length : 0;
  renderMeterHeader(c, record, c.settings(), activeCount);
  if (meterFlags) {
    meterFlags.hidden = activeCount === 0;
  }
  if (!record) {
    renderNoRecord(c);
    return;
  }
  const flags: MeterFlagState = { container: meterFlags, lastPct: -100 };
  for (const [index, segment] of record.segments.entries()) {
    if (!segment.dismissed) {
      appendMeterMarks(c, record, index, flags);
    }
    const row = buildRow(c, record, index);
    c.el("segments").append(row);
    c.segRows.push({ index, el: row });
  }
  appendTail(c, record, activeCount);
  syncHoverState(c);
  syncPlaybackHighlight(c);
}
