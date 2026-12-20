import type { PanelController } from "./panel-controller";
import { createButton, createEl, onTrusted } from "./panel-dom";
import { preciseClock } from "./panel-format";
import type { PlayerRecord, PlayerSegment } from "./panel-types";

type Edge = "start" | "end";

interface EditContext {
  c: PanelController;
  segment: PlayerSegment;
  index: number;
  duration: number;
  brandInput: HTMLInputElement;
  initialBrand: string;
}

interface EdgeEditor {
  ctx: EditContext;
  edge: Edge;
  timeInput: HTMLInputElement;
  initialTimeText: string;
}

const EDGES: ReadonlyArray<[Edge, string, string]> = [
  ["start", "起点", "跳起点"],
  ["end", "终点", "跳终点"],
];

const NUDGES: ReadonlyArray<[number | "now", string]> = [
  [-2, "-2s"],
  [-0.5, "-0.5s"],
  ["now", "设为当前"],
  [0.5, "+0.5s"],
  [2, "+2s"],
];

const round1 = (value: number): number => Math.round(value * 10) / 10;

function liveSegment(ctx: EditContext): PlayerSegment {
  return ctx.c.current?.record?.segments?.[ctx.index] || ctx.segment;
}

function changedBrand(ctx: EditContext): string | undefined {
  const trimmed = ctx.brandInput.value.trim().slice(0, 40);
  return trimmed !== ctx.initialBrand ? trimmed : undefined;
}

function nextRange(
  editor: EdgeEditor,
  rawValue: number,
  clampBoundary: boolean,
): { start: number; end: number } | null {
  const live = liveSegment(editor.ctx);
  const duration = editor.ctx.duration;
  if (!clampBoundary) {
    const clamped = round1(Math.max(0, Math.min(duration, rawValue)));
    return {
      start: editor.edge === "start" ? clamped : live.start,
      end: editor.edge === "end" ? clamped : live.end,
    };
  }
  const start =
    editor.edge === "start" ? round1(Math.max(0, Math.min(live.end - 1, rawValue))) : live.start;
  const end =
    editor.edge === "end"
      ? round1(Math.max(live.start + 1, Math.min(duration, rawValue)))
      : live.end;
  return start === live.start && end === live.end ? null : { start, end };
}

function applyEdgeValue(editor: EdgeEditor, rawValue: number, clampBoundary: boolean): void {
  const range = nextRange(editor, rawValue, clampBoundary);
  if (!range) {
    return;
  }
  const { c, index } = editor.ctx;
  if (range.end - range.start >= 1) {
    c.queueRapidEdit(index, range.start, range.end, changedBrand(editor.ctx));
    return;
  }
  editor.timeInput.value = editor.initialTimeText;
  c.setProblem("区间长度至少需要 1 秒。");
  c.render();
}

function commitTimeInput(editor: EdgeEditor): void {
  const { timeInput, initialTimeText, ctx } = editor;
  if (timeInput.value.trim() === initialTimeText) {
    return;
  }
  const parsed = ctx.c.P.parseClockInput?.(timeInput.value);
  if (parsed === null || parsed === undefined) {
    timeInput.value = initialTimeText;
    ctx.c.setProblem("时间格式无效，请输入如 01:05.5 或秒数。");
    ctx.c.render();
    return;
  }
  applyEdgeValue(editor, parsed, false);
}

function bindTimeInput(editor: EdgeEditor): void {
  const { timeInput } = editor;
  timeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitTimeInput(editor);
    }
  });
  timeInput.addEventListener("blur", () => commitTimeInput(editor));
  timeInput.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const step = event.shiftKey ? 2 : event.altKey ? 0.1 : 0.5;
      const delta = event.deltaY < 0 ? step : -step;
      applyEdgeValue(editor, liveSegment(editor.ctx)[editor.edge] + delta, true);
    },
    { passive: false },
  );
}

function nudgeButton(editor: EdgeEditor, delta: number | "now", text: string): HTMLButtonElement {
  const { ctx, edge } = editor;
  const btn = createButton("", text);
  btn.dataset.editBoundary = `${edge}:${delta}`;
  ctx.c.editControls.push(btn);
  onTrusted(btn, "click", () => {
    if (delta === "now") {
      const brand = changedBrand(ctx);
      void ctx.c.run("captureEdge", ctx.index, {
        edge,
        ...(brand !== undefined ? { brand } : {}),
      });
      return;
    }
    applyEdgeValue(editor, liveSegment(ctx)[edge] + delta, true);
  });
  return btn;
}

function appendEdgeEditor(
  ctx: EditContext,
  editBox: HTMLElement,
  [edge, edgeLabel, inspectLabel]: [Edge, string, string],
): void {
  const edgeHead = createEl("div", "segment-edit-head");
  const timeInput = createEl("input", "edit-time-input");
  timeInput.type = "text";
  timeInput.dataset.editInput = edge;
  timeInput.setAttribute("aria-label", `${edgeLabel}时间`);
  timeInput.title = "可直接输入或滚轮微调（滚轮 ±0.5s，Shift ±2s，Alt ±0.1s）";
  const initialTimeText = preciseClock(ctx.c.P)(ctx.segment[edge]);
  timeInput.value = initialTimeText;
  ctx.c.editControls.push(timeInput);
  const editor: EdgeEditor = { ctx, edge, timeInput, initialTimeText };
  bindTimeInput(editor);

  const inspectBtn = createButton("edit-inspect-btn", inspectLabel);
  inspectBtn.dataset.inspectEdge = edge;
  inspectBtn.title = "暂停并定位到该边界画面";
  ctx.c.editControls.push(inspectBtn);
  onTrusted(inspectBtn, "click", () => {
    void ctx.c.run("inspectEdge", ctx.index, { edge });
  });
  edgeHead.append(createEl("span", "", edgeLabel), timeInput, inspectBtn);
  editBox.append(edgeHead);

  const editRow = createEl("div", "segment-edit-row");
  for (const [delta, text] of NUDGES) {
    editRow.append(nudgeButton(editor, delta, text));
  }
  editBox.append(editRow);
}

function buildBrandInput(c: PanelController, initialBrand: string): HTMLInputElement {
  const brandInput = createEl("input", "edit-brand-input");
  brandInput.type = "text";
  brandInput.maxLength = 40;
  brandInput.placeholder = "品牌或备注，可选";
  brandInput.value = initialBrand;
  brandInput.setAttribute("aria-label", "品牌或备注");
  brandInput.dataset.editBrand = "true";
  c.editControls.push(brandInput);
  return brandInput;
}

function bindBrandInput(ctx: EditContext): void {
  const commitBrandIfDirty = (): void => {
    const trimmed = ctx.brandInput.value.trim().slice(0, 40);
    if (trimmed !== ctx.initialBrand) {
      ctx.c.queueRapidEdit(ctx.index, ctx.segment.start, ctx.segment.end, trimmed);
    }
  };
  ctx.brandInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitBrandIfDirty();
    }
  });
  ctx.brandInput.addEventListener("blur", commitBrandIfDirty);
}

export function buildEditBox(
  c: PanelController,
  record: PlayerRecord,
  segment: PlayerSegment,
  index: number,
): HTMLElement {
  const editBox = createEl("div", "segment-edit");
  const duration = Number(record.video?.duration || c.current?.player?.duration || 0);
  const rawBrand = String(segment.brand || "").trim();
  const initialBrand = rawBrand === "手动标记" ? "" : rawBrand;
  const brandInput = buildBrandInput(c, initialBrand);
  const ctx: EditContext = { c, segment, index, duration, brandInput, initialBrand };
  bindBrandInput(ctx);
  const brandRow = createEl("div", "segment-edit-brand");
  brandRow.append(createEl("span", "", "品牌"), brandInput);
  editBox.append(brandRow);
  for (const spec of EDGES) {
    appendEdgeEditor(ctx, editBox, spec);
  }
  return editBox;
}
