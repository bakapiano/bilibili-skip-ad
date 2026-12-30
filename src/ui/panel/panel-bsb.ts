import type { PanelController } from "./panel-controller";
import { createButton, onTrusted } from "./panel-dom";
import type { PlayerRecord } from "./panel-types";

type BsbCategory = "sponsor" | "selfpromo";

interface BsbFeedback {
  kind: "ok" | "warn" | "error";
  text: string;
  needAuth?: boolean;
}

interface BsbPanelState {
  recordKey: string;
  expanded: boolean;
  selected: Set<number>;
  categories: Map<number, BsbCategory>;
  submitting: boolean;
  feedback: BsbFeedback | null;
  lastSig: string;
}

const DEFAULT_BSB_ORIGIN = "https://bsb.prts.cc";
const panelStates = new WeakMap<PanelController, BsbPanelState>();

function getState(c: PanelController): BsbPanelState {
  let state = panelStates.get(c);
  if (!state) {
    state = {
      recordKey: "",
      expanded: false,
      selected: new Set(),
      categories: new Map(),
      submitting: false,
      feedback: null,
      lastSig: "",
    };
    panelStates.set(c, state);
  }
  return state;
}

function activeSegmentEntries(record: PlayerRecord) {
  return record.segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => !segment.dismissed && segment.end - segment.start >= 1);
}

function isBsbEligible(record: PlayerRecord | null | undefined, available: boolean): boolean {
  if (!available || !record || !record.key) {
    return false;
  }
  if (record.source === "bsb-live" || record.sharedSource === "bsb-live") {
    return false;
  }
  const cid = Number(record.video?.cid || 0);
  const duration = Number(record.video?.duration || 0);
  if (!Number.isSafeInteger(cid) || cid <= 0 || !Number.isFinite(duration) || duration <= 1) {
    return false;
  }
  return activeSegmentEntries(record).length > 0;
}

function isAlreadySubmitted(record: PlayerRecord): boolean {
  const meta = record.bsbSubmitted;
  if (!meta?.submittedAt) {
    return false;
  }
  return !record.updatedAt || record.updatedAt <= meta.submittedAt;
}

function syncRecordState(state: BsbPanelState, record: PlayerRecord): void {
  const key = String(record.key || "");
  if (state.recordKey === key) {
    return;
  }
  state.recordKey = key;
  state.expanded = false;
  state.submitting = false;
  state.feedback = null;
  state.selected = new Set(activeSegmentEntries(record).map((item) => item.index));
  state.categories = new Map();
  state.lastSig = "";
}

function nodeHost(serverUrl: string | undefined): string {
  try {
    return new URL(serverUrl || DEFAULT_BSB_ORIGIN).hostname;
  } catch {
    return "bsb.prts.cc";
  }
}

function formatErrorFeedback(error: unknown): BsbFeedback {
  const err = error as { code?: string; message?: string };
  const code = err?.code || "";
  const text = err?.message || "提交到空降助手社区失败，请稍后重试。";
  if (code === "BSB_PERMISSION") {
    return { kind: "warn", text, needAuth: true };
  }
  if (code === "BSB_DUPLICATE") {
    return { kind: "warn", text };
  }
  return { kind: "error", text };
}

async function sendBsbSubmission(
  c: PanelController,
  state: BsbPanelState,
  record: PlayerRecord,
  active: ReturnType<typeof activeSegmentEntries>,
): Promise<BsbFeedback> {
  const payloadSegments = active.map(({ segment, index }) => ({
    start: segment.start,
    end: segment.end,
    category: state.categories.get(index) || "sponsor",
  }));
  const result = (await c.adapter.background({
    type: "SUBMIT_BSB",
    video: c.current?.video,
    key: record.key,
    segments: payloadSegments,
  })) as { count?: number; record?: PlayerRecord } | undefined;
  if (result?.record && c.current) {
    c.current = { ...c.current, record: result.record };
  }
  return {
    kind: "ok",
    text: `已提交 ${result?.count ?? active.length} 段至空降助手社区，感谢贡献`,
  };
}

async function submitSelectedSegments(
  c: PanelController,
  state: BsbPanelState,
  record: PlayerRecord,
): Promise<void> {
  if (state.submitting || !c.current?.video || !record.key) {
    return;
  }
  const active = activeSegmentEntries(record).filter(({ index }) => state.selected.has(index));
  if (!active.length) {
    state.feedback = { kind: "warn", text: "请至少勾选 1 段要提交的广告。" };
    state.lastSig = "";
    renderBsbSync(c, true, Boolean(c.current.busy));
    return;
  }
  state.submitting = true;
  state.feedback = null;
  state.lastSig = "";
  renderBsbSync(c, true, Boolean(c.current.busy));
  try {
    state.feedback = await sendBsbSubmission(c, state, record, active);
  } catch (error) {
    state.feedback = formatErrorFeedback(error);
  } finally {
    state.submitting = false;
    state.lastSig = "";
    if (!c.disposed) {
      c.render();
    }
  }
}

function buildFeedbackNode(c: PanelController, feedback: BsbFeedback): HTMLElement {
  const box = document.createElement("div");
  box.className = `bsb-feedback is-${feedback.kind}`;
  const text = document.createElement("span");
  text.textContent = feedback.text;
  box.append(text);
  if (feedback.needAuth) {
    const canPopupAuth = Boolean(c.adapter.authorizeBsb);
    const authBtn = createButton(
      "bsb-inline-link",
      canPopupAuth ? "授权该节点" : "打开设置授权节点",
    );
    onTrusted(authBtn, "click", () => {
      if (canPopupAuth) {
        const serverUrl = c.settings().bsbServerUrl || DEFAULT_BSB_ORIGIN;
        void c.adapter.authorizeBsb?.(serverUrl).then((granted) => {
          const state = getState(c);
          state.feedback = granted
            ? { kind: "ok", text: "已授权该节点，请重新点击提交" }
            : {
                kind: "warn",
                text: "未授予该节点域名权限，请重新允许或前往设置页授权。",
                needAuth: true,
              };
          state.lastSig = "";
          if (!c.disposed) {
            c.render();
          }
        });
        return;
      }
      void c.adapter.openOptions();
    });
    box.append(authBtn);
  }
  return box;
}

function buildSegmentRow(
  c: PanelController,
  state: BsbPanelState,
  entry: { segment: PlayerRecord["segments"][number]; index: number },
  disabled: boolean,
): HTMLElement {
  const { segment, index } = entry;
  const row = document.createElement("div");
  row.className = "bsb-seg-row";

  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "bsb-seg-check";
  check.checked = state.selected.has(index);
  check.disabled = disabled;
  check.addEventListener("change", (event) => {
    if (!event.isTrusted) {
      return;
    }
    if (check.checked) {
      state.selected.add(index);
    } else {
      state.selected.delete(index);
    }
    state.lastSig = "";
    renderBsbSync(c, true, Boolean(c.current?.busy));
  });

  const info = document.createElement("div");
  info.className = "bsb-seg-info";
  const timeEl = document.createElement("span");
  timeEl.className = "bsb-seg-time";
  timeEl.textContent = `${c.P.formatClock(segment.start)}–${c.P.formatClock(segment.end)}`;
  const brandEl = document.createElement("span");
  brandEl.className = "bsb-seg-brand";
  brandEl.textContent = segment.brand || "广告";
  info.append(timeEl, brandEl);

  const previewBtn = createButton("bsb-preview-btn", "试听");
  previewBtn.disabled = disabled || !c.current?.player?.ready;
  onTrusted(previewBtn, "click", () => {
    void c.run("preview", index);
  });

  const select = document.createElement("select");
  select.className = "bsb-cat-select";
  select.disabled = disabled;
  select.setAttribute("aria-label", "选择空降助手分类");
  const optSponsor = document.createElement("option");
  optSponsor.value = "sponsor";
  optSponsor.textContent = "赞助广告";
  const optSelf = document.createElement("option");
  optSelf.value = "selfpromo";
  optSelf.textContent = "自我推广";
  select.append(optSponsor, optSelf);
  select.value = state.categories.get(index) || "sponsor";
  select.addEventListener("change", (event) => {
    if (!event.isTrusted) {
      return;
    }
    state.categories.set(index, select.value === "selfpromo" ? "selfpromo" : "sponsor");
  });

  row.append(check, info, previewBtn, select);
  return row;
}

function buildExpandedPanel(
  c: PanelController,
  state: BsbPanelState,
  record: PlayerRecord,
  busy: boolean,
): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "bsb-sync-panel";
  const tip = document.createElement("p");
  tip.className = "bsb-sync-tip";
  tip.textContent = "人工确认后将直接提交至空降助手节点（不会自动上传）";
  panel.append(tip);

  const disabled = busy || state.submitting;
  const active = activeSegmentEntries(record);
  for (const entry of active) {
    panel.append(buildSegmentRow(c, state, entry, disabled));
  }

  const nodeRow = document.createElement("div");
  nodeRow.className = "bsb-node-row";
  const nodeLabel = document.createElement("span");
  nodeLabel.textContent = `提交节点 ${nodeHost(c.settings().bsbServerUrl)}`;
  const switchBtn = createButton("bsb-inline-link", "切换节点");
  onTrusted(switchBtn, "click", () => {
    void c.adapter.openOptions();
  });
  nodeRow.append(nodeLabel, switchBtn);
  panel.append(nodeRow);

  if (state.feedback) {
    panel.append(buildFeedbackNode(c, state.feedback));
  }

  const selectedCount = active.filter(({ index }) => state.selected.has(index)).length;
  const actions = document.createElement("div");
  actions.className = "bsb-panel-actions";
  const cancelBtn = createButton("bsb-cancel-btn", "收起");
  cancelBtn.disabled = state.submitting;
  onTrusted(cancelBtn, "click", () => {
    state.expanded = false;
    state.feedback = null;
    state.lastSig = "";
    renderBsbSync(c, true, busy);
  });
  const submitLabel = state.submitting ? "正在提交…" : `确认提交（${selectedCount} 段）`;
  const submitBtn = createButton("bsb-submit-btn", submitLabel);
  submitBtn.disabled = disabled || selectedCount === 0;
  onTrusted(submitBtn, "click", () => {
    void submitSelectedSegments(c, state, record);
  });
  actions.append(cancelBtn, submitBtn);
  panel.append(actions);
  return panel;
}

function buildSyncSignature(
  c: PanelController,
  state: BsbPanelState,
  record: PlayerRecord,
  submitted: boolean,
  busy: boolean,
): string {
  const active = activeSegmentEntries(record);
  const selectedKey = [...state.selected].sort((a, b) => a - b).join(",");
  const catKey = active
    .map(({ index }) => `${index}:${state.categories.get(index) || "s"}`)
    .join(",");
  return JSON.stringify([
    record.key,
    record.updatedAt || 0,
    submitted,
    state.expanded,
    state.submitting,
    busy,
    c.settings().bsbServerUrl || DEFAULT_BSB_ORIGIN,
    selectedKey,
    catKey,
    active.map(({ index, segment }) => `${index}:${segment.start}:${segment.end}:${segment.brand}`),
    state.feedback,
  ]);
}

function buildSyncBar(
  c: PanelController,
  state: BsbPanelState,
  submitted: boolean,
  available: boolean,
  busy: boolean,
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "bsb-sync-bar";
  const label = document.createElement("span");
  label.className = `bsb-sync-label${submitted ? " is-done" : ""}`;
  label.textContent = submitted ? "已同步到空降助手社区" : "同步给空降助手社区";
  const toggleText = state.expanded ? "收起核对" : submitted ? "再次核对" : "核对并提交";
  const toggleBtn = createButton("bsb-toggle-btn", toggleText);
  toggleBtn.disabled = state.submitting;
  onTrusted(toggleBtn, "click", () => {
    state.expanded = !state.expanded;
    state.lastSig = "";
    renderBsbSync(c, available, busy);
  });
  bar.append(label, toggleBtn);
  return bar;
}

export function renderBsbSync(c: PanelController, available: boolean, busy: boolean): void {
  const wrap = c.maybe("bsb-sync-wrap");
  if (!wrap) {
    return;
  }
  const record = c.current?.record;
  if (!isBsbEligible(record, available) || !record) {
    wrap.hidden = true;
    wrap.replaceChildren();
    const prev = panelStates.get(c);
    if (prev) {
      prev.lastSig = "";
    }
    return;
  }
  const state = getState(c);
  syncRecordState(state, record);
  const submitted = isAlreadySubmitted(record);
  const sig = buildSyncSignature(c, state, record, submitted, busy);
  if (state.lastSig === sig && !wrap.hidden) {
    return;
  }
  state.lastSig = sig;
  wrap.replaceChildren(buildSyncBar(c, state, submitted, available, busy));
  if (state.expanded) {
    wrap.append(buildExpandedPanel(c, state, record, busy));
  } else if (state.feedback) {
    wrap.append(buildFeedbackNode(c, state.feedback));
  }
  wrap.hidden = false;
}
