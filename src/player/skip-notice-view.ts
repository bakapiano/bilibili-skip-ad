export type NoticeTimerKind = "none" | "countdown" | "media";
export type NoticeTimerState = "running" | "paused" | "stopped";

export interface NoticeAction {
  label: string;
  kbd?: string;
  onClick: () => void;
}

export interface NoticeModel {
  mode: "skipped" | "segment" | "error" | "flash";
  key: string;
  timerKind: NoticeTimerKind;
  countdownMs?: number;
  segmentStart?: number;
  segmentEnd?: number;
  error?: boolean;
  title: string;
  tooltip: string;
  primary?: NoticeAction;
  secondary?: NoticeAction;
  onClose: () => void;
}

export const NOTICE_STYLES = `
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
.notice-card[data-mode="flash"] {
  height: 32px;
  padding: 5px 11px;
}
.notice-card[data-mode="flash"] .notice-title {
  max-width: 240px;
  font-size: 12px;
  font-weight: 500;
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

// Inline SVG paths: pause, stop/pin, thumbs-down.
const ICON_PAUSE = "M4 3h2.8v10H4V3zm5.2 0H12v10H9.2V3z";
const ICON_STOP = "M4 4h8v8H4V4z";
const ICON_DISMISS =
  "M9.7 13.4c-.4.4-1.1.3-1.4-.2L6.8 10H3.4c-.9 0-1.5-.8-1.3-1.7l1-4.2C3.3 3.4 3.9 3 4.6 3h5.9v7.2l-.8 3.2zM11.7 3H14v7h-2.3V3z";

export function createSvg(pathD: string, viewBox = "0 0 16 16", cls = "notice-svg"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", cls);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.append(path);
  return svg;
}

export function updateTimerUi(
  timerBtn: HTMLButtonElement | null,
  state: NoticeTimerState,
  seconds: number,
): void {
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

function createActionButton(
  action: NoticeAction,
  className: string,
  iconPath?: string,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  if (iconPath) {
    btn.append(createSvg(iconPath));
  }
  btn.append(document.createTextNode(action.label));
  if (action.kbd) {
    const kbd = document.createElement("span");
    kbd.className = "notice-kbd";
    kbd.textContent = action.kbd;
    btn.append(kbd);
  }
  btn.addEventListener("click", (event) => {
    if (event.isTrusted) {
      event.stopPropagation();
      action.onClick();
    }
  });
  return btn;
}

export function buildNoticeCard(
  model: NoticeModel,
  onTogglePin: (timerBtn: HTMLButtonElement) => void,
): { card: HTMLDivElement; timerBtn: HTMLButtonElement | null } {
  const card = document.createElement("div");
  card.className = "notice-card";
  card.setAttribute("role", "status");
  card.dataset.mode = model.mode;

  const title = document.createElement("span");
  title.className = model.error ? "notice-title error" : "notice-title";
  title.textContent = model.title;
  title.title = model.tooltip || model.title;
  card.append(title);

  if (model.primary) {
    card.append(createActionButton(model.primary, "notice-primary-btn"));
  }

  if (model.secondary) {
    card.append(createActionButton(model.secondary, "notice-secondary-btn", ICON_DISMISS));
  }

  let timerBtn: HTMLButtonElement | null = null;
  if (model.timerKind !== "none" && model.mode !== "flash") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "notice-timer";
    if (model.timerKind === "media") {
      btn.dataset.static = "true";
    } else {
      btn.addEventListener("click", (event) => {
        if (event.isTrusted) {
          event.stopPropagation();
          onTogglePin(btn);
        }
      });
    }
    timerBtn = btn;
    card.append(btn);
  }

  if (model.mode !== "flash") {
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
  }

  return { card, timerBtn };
}
