import type { ActiveSegmentInfo } from "../types.js";
import { isEditingSuppressed, type ControllerContext } from "./playback-state.js";

const PILL_DOT_STYLE =
  "width:7px;height:7px;border-radius:999px;background:#ffb547;box-shadow:0 0 8px rgba(255,181,71,0.8);flex:none";
const PILL_TEXT_STYLE = "display:inline-flex;align-items:center;gap:6px;white-space:nowrap";
const PILL_JUMP_STYLE =
  "display:none;align-items:center;justify-content:center;height:22px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,181,71,0.85);background:#ffb547;color:#18191c;font:600 11.5px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;cursor:pointer;white-space:nowrap;flex:none";
const PILL_EXIT_STYLE =
  "display:inline-flex;align-items:center;justify-content:center;height:22px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,255,255,0.22);background:rgba(255,255,255,0.1);color:#f3f4f6;font:500 11.5px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;cursor:pointer;white-space:nowrap;flex:none";
const PILL_BASE_STYLE =
  "position:absolute;left:14px;bottom:62px;z-index:76;pointer-events:auto;display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 8px 0 11px;border-radius:999px;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#f3f4f6;font:500 12px/1 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;white-space:nowrap;user-select:none;-webkit-user-select:none;transition:background-color 140ms ease,border-color 140ms ease,box-shadow 140ms ease;";

export interface EditPillController {
  clear: () => void;
  exitEditMode: (options?: { cancelPending?: boolean }) => void;
  sync: (activeSeg: ActiveSegmentInfo | null) => void;
}

function createPillButton(
  className: string,
  text: string,
  cssText: string,
  onClick: (btn: HTMLButtonElement) => void,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = text;
  btn.style.cssText = cssText;
  btn.addEventListener("mousedown", (event) => {
    if (event.button === 0) {
      event.preventDefault();
    }
    event.stopPropagation();
  });
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    if (!event.isTrusted) {
      return;
    }
    btn.blur?.();
    onClick(btn);
  });
  return btn;
}

function resolvePillArea(video: HTMLVideoElement | null): HTMLElement | null {
  return (video?.closest?.(".bpx-player-video-area") ||
    video?.closest?.(".bpx-player-container") ||
    null) as HTMLElement | null;
}

class EditPill implements EditPillController {
  private readonly ctx: ControllerContext;
  private readonly setPendingMark: (value: number | null) => void;
  private editPill: HTMLDivElement | null = null;
  private editPillTitle: HTMLSpanElement | null = null;
  private editPillSub: HTMLSpanElement | null = null;
  private editPillJump: HTMLButtonElement | null = null;
  private editPillSig = "";
  private editPillActiveSeg: ActiveSegmentInfo | null = null;

  constructor(ctx: ControllerContext, setPendingMark: (value: number | null) => void) {
    this.ctx = ctx;
    this.setPendingMark = setPendingMark;
  }

  clear = (): void => {
    this.editPill?.remove();
    this.editPill = null;
    this.editPillTitle = null;
    this.editPillSub = null;
    this.editPillJump = null;
    this.editPillSig = "";
    this.editPillActiveSeg = null;
  };

  exitEditMode = ({ cancelPending = false } = {}): void => {
    this.ctx.editingActive = false;
    this.ctx.editingHeartbeatAt = 0;
    if (cancelPending && this.ctx.pendingMarkStart !== null) {
      this.setPendingMark(null);
    }
    this.ctx.ignored.clear();
    this.ctx.manualVisit.clear();
    this.ctx.editingExitSeq++;
    this.ctx.render();
  };

  private ensurePill(): void {
    if (this.editPill) {
      return;
    }
    const pill = document.createElement("div");
    pill.className = "biliskip-edit-pill";
    pill.setAttribute("role", "status");
    pill.setAttribute("aria-live", "polite");

    const dot = document.createElement("span");
    dot.className = "biliskip-edit-pill-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.style.cssText = PILL_DOT_STYLE;

    const textWrap = document.createElement("span");
    textWrap.className = "biliskip-edit-pill-text";
    textWrap.style.cssText = PILL_TEXT_STYLE;
    const titleEl = document.createElement("span");
    titleEl.style.cssText = "font-weight:600;color:#ffd166";
    const subEl = document.createElement("span");
    subEl.style.cssText = "color:rgba(255,255,255,0.72);font-weight:400";
    textWrap.append(titleEl, subEl);

    const jumpBtn = createPillButton("biliskip-edit-pill-jump", "跳至结束", PILL_JUMP_STYLE, () => {
      if (!this.ctx.video || !this.editPillActiveSeg) {
        return;
      }
      this.ctx.editingActive = true;
      this.ctx.editingHeartbeatAt = Date.now();
      const targetEnd = Math.min(
        this.ctx.video.duration || this.editPillActiveSeg.end,
        this.editPillActiveSeg.end,
      );
      this.ctx.seekTo(Math.max(0, targetEnd), "inspect");
      this.ctx.host.dataset.lastAction = "inspect";
      this.ctx.render();
    });
    jumpBtn.hidden = true;

    const exitBtn = createPillButton("biliskip-edit-pill-exit", "退出", PILL_EXIT_STYLE, () => {
      this.exitEditMode({ cancelPending: true });
    });
    exitBtn.setAttribute("aria-label", "退出编辑模式，恢复自动跳过");

    for (const evt of ["pointerdown", "mousedown", "click", "dblclick"]) {
      pill.addEventListener(evt, (event) => {
        event.stopPropagation();
      });
    }
    pill.append(dot, textWrap, jumpBtn, exitBtn);
    this.editPill = pill;
    this.editPillTitle = titleEl;
    this.editPillSub = subEl;
    this.editPillJump = jumpBtn;
    this.editPillSig = "";
  }

  private updateAppearance(inAd: boolean, capturing: boolean, autoSkipOn: boolean): void {
    const nextSig = `${inAd}:${capturing}:${autoSkipOn}`;
    if (
      nextSig === this.editPillSig ||
      !this.editPill ||
      !this.editPillTitle ||
      !this.editPillSub ||
      !this.editPillJump
    ) {
      return;
    }
    this.editPillSig = nextSig;
    this.editPill.className = inAd ? "biliskip-edit-pill is-in-ad" : "biliskip-edit-pill";
    this.editPill.style.cssText =
      PILL_BASE_STYLE +
      (inAd
        ? "background:rgba(34,24,12,0.92);border:1px solid rgba(255,181,71,0.85);box-shadow:0 6px 22px rgba(0,0,0,0.44),0 0 14px rgba(255,181,71,0.28);"
        : "background:rgba(20,21,24,0.84);border:1px solid rgba(255,181,71,0.38);box-shadow:0 6px 18px rgba(0,0,0,0.36);");
    this.editPillTitle.textContent = inAd ? "正在核对广告区间" : capturing ? "打点中" : "编辑中";
    this.editPillSub.textContent = autoSkipOn ? "已暂停自动跳过" : "";
    this.editPillSub.hidden = !autoSkipOn;
    this.editPillJump.hidden = !inAd;
    this.editPillJump.style.display = inAd ? "inline-flex" : "none";
  }

  sync = (activeSeg: ActiveSegmentInfo | null): void => {
    const area = resolvePillArea(this.ctx.video);
    if (!this.ctx.ref || !isEditingSuppressed(this.ctx) || !area) {
      this.clear();
      return;
    }
    this.ensurePill();
    if (this.editPill && this.editPill.parentElement !== area) {
      if (
        typeof globalThis.getComputedStyle === "function" &&
        globalThis.getComputedStyle(area).position === "static"
      ) {
        area.style.position = "relative";
      }
      area.append(this.editPill);
    }
    this.editPillActiveSeg = activeSeg || null;
    this.updateAppearance(
      Boolean(activeSeg),
      this.ctx.pendingMarkStart !== null,
      Boolean(this.ctx.settings.autoSkip),
    );
  };
}

export function createEditPill(
  ctx: ControllerContext,
  setPendingMark: (value: number | null) => void,
): EditPillController {
  return new EditPill(ctx, setPendingMark);
}
