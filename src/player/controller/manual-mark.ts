import { formatShortcutDisplay, matchesShortcut, resolveShortcuts } from "../../core/shortcuts.js";
import type { PlayerError } from "../types.js";
import { isEditableTarget, isEditingSuppressed, type ControllerContext } from "./playback-state.js";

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

const TOAST_BASE_STYLE =
  "position:absolute;right:12px;bottom:84px;z-index:76;pointer-events:none;padding:6px 10px;border-radius:6px;font:600 12px/1.35 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;box-shadow:0 4px 14px rgba(0,0,0,0.35);white-space:nowrap;";

const EDIT_DOT_STYLE =
  "position:absolute;top:1px;right:2px;width:6px;height:6px;border-radius:999px;background:#ffb547;box-shadow:0 0 0 1.5px rgba(20,21,24,0.85);pointer-events:none";

export interface ManualMarkController {
  loadPendingMark: (route: string) => number | null;
  clearPendingStorage: (route: string) => void;
  setPendingMark: (value: number | null) => void;
  clearMarkToast: () => void;
  showMarkToast: (text: string, isError?: boolean) => void;
  removeMarkButtons: () => void;
  syncMarkButtons: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

function pendingStorageKey(route: string | undefined): string {
  return route ? `biliskip:pending-mark:${route}` : "";
}

function syncPanelEditDot(controls: Element, editingMode: boolean): Element | null {
  const panelBtn = controls.querySelector?.(".biliskip-player-button") as HTMLElement | null;
  if (!panelBtn) {
    return null;
  }
  panelBtn.classList?.toggle?.("is-editing-mode", editingMode);
  let editDot = panelBtn.querySelector?.(".biliskip-player-edit-dot") as HTMLSpanElement | null;
  if (editingMode) {
    if (panelBtn.style.position !== "relative") {
      panelBtn.style.position = "relative";
    }
    if (!editDot) {
      editDot = document.createElement("span");
      editDot.className = "biliskip-player-edit-dot";
      editDot.setAttribute("aria-hidden", "true");
      editDot.style.cssText = EDIT_DOT_STYLE;
      panelBtn.append(editDot);
    }
  } else if (editDot) {
    editDot.remove();
  }
  return panelBtn;
}

function resolveRowHeight(controls: Element): string {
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
  return `${rowHeight}px`;
}

function buildCtrlButton(
  className: string,
  styles: Partial<CSSStyleDeclaration>,
  onTrustedClick: (btn: HTMLButtonElement) => void,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  Object.assign(btn.style, {
    alignItems: "center",
    justifyContent: "center",
    height: "22px",
    boxSizing: "border-box",
    lineHeight: "0",
    padding: "0",
    border: "0",
    borderRadius: "4px",
    background: "transparent",
    cursor: "pointer",
    verticalAlign: "middle",
    ...styles,
  });
  btn.addEventListener("mousedown", (event) => {
    if (event.button === 0) {
      event.preventDefault();
    }
  });
  btn.addEventListener("click", (event) => {
    if (!event.isTrusted) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    btn.blur?.();
    onTrustedClick(btn);
  });
  return btn;
}

function findOpenDrawer(): HTMLElement | null {
  return (
    document.getElementById?.("biliskip-extension-panel") ||
    document.getElementById?.("biliskip-userscript-panel") ||
    null
  );
}

function isDrawerOpen(): boolean {
  return Boolean(findOpenDrawer());
}

function isDrawerBlockingMark(): boolean {
  const drawer = findOpenDrawer();
  return Boolean(
    drawer &&
    (drawer.dataset.view === "settings" ||
      drawer.dataset.inputFocused === "true" ||
      drawer.dataset.shortcutRecording === "true"),
  );
}

class ManualMark implements ManualMarkController {
  private readonly ctx: ControllerContext;
  private markButton: HTMLButtonElement | null = null;
  private cancelMarkButton: HTMLButtonElement | null = null;
  private markToast: HTMLDivElement | null = null;
  private markToastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: ControllerContext) {
    this.ctx = ctx;
  }

  loadPendingMark = (route: string): number | null => {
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
  };

  clearPendingStorage = (route: string): void => {
    const key = pendingStorageKey(route);
    if (!key) {
      return;
    }
    try {
      globalThis.sessionStorage?.removeItem(key);
    } catch {
      // Ignore storage access restrictions.
    }
  };

  setPendingMark = (value: number | null): void => {
    const normalized =
      value !== null && Number.isFinite(value) && value >= 0
        ? Math.round(Number(value) * 10) / 10
        : null;
    this.ctx.pendingMarkStart = normalized;
    const key = pendingStorageKey(this.ctx.ref?.route);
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
  };

  clearMarkToast = (): void => {
    if (this.markToastTimer) {
      clearTimeout(this.markToastTimer);
      this.markToastTimer = null;
    }
    this.markToast?.remove();
    this.markToast = null;
  };

  showMarkToast = (text: string, isError = false): void => {
    const area = (this.ctx.video?.closest?.(".bpx-player-video-area") ||
      this.ctx.video?.closest?.(".bpx-player-container") ||
      null) as HTMLElement | null;
    if (!area || !text) {
      return;
    }
    this.clearMarkToast();
    const toast = document.createElement("div");
    toast.className = "biliskip-mark-toast";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    toast.style.cssText =
      TOAST_BASE_STYLE +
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
    this.markToast = toast;
    this.markToastTimer = setTimeout(() => {
      this.clearMarkToast();
    }, 2800);
  };

  removeMarkButtons = (): void => {
    this.markButton?.remove();
    this.markButton = null;
    this.cancelMarkButton?.remove();
    this.cancelMarkButton = null;
  };

  private ensureButtons(): void {
    if (!this.markButton) {
      this.markButton = buildCtrlButton(
        "bpx-player-ctrl-btn biliskip-mark-button",
        {
          display: "inline-flex",
          flex: "0 0 34px",
          width: "34px",
          margin: "0 4px 0 0",
          color: "#fff",
        },
        () => {
          if (!this.ctx.ref) {
            return;
          }
          try {
            this.ctx.control({
              action: "MARK_TOGGLE",
              route: this.ctx.ref.route,
              fromPlayer: true,
            });
          } catch (error) {
            this.showMarkToast((error as PlayerError)?.message || "打点未完成", true);
          }
        },
      );
    }
    if (!this.cancelMarkButton) {
      this.cancelMarkButton = buildCtrlButton(
        "bpx-player-ctrl-btn biliskip-mark-cancel-button",
        {
          display: "none",
          flex: "0 0 28px",
          width: "28px",
          margin: "0 2px 0 0",
          color: "rgba(255,255,255,0.78)",
        },
        () => {
          if (!this.ctx.ref) {
            return;
          }
          try {
            this.ctx.control({
              action: "MARK_CANCEL",
              route: this.ctx.ref.route,
              fromPlayer: true,
            });
          } catch {
            // Ignore stale clicks.
          }
        },
      );
      this.cancelMarkButton.title = "取消当前打点 (Esc)";
      this.cancelMarkButton.setAttribute("aria-label", "取消当前打点");
      this.cancelMarkButton.innerHTML = MARK_CANCEL_SVG;
    }
  }

  private updateButtonVisuals(capturing: boolean): void {
    if (!this.markButton || !this.cancelMarkButton) {
      return;
    }
    const markKey =
      this.ctx.settings.shortcutsEnabled === false
        ? ""
        : resolveShortcuts(this.ctx.settings).markToggle;
    const keySuffix = markKey ? ` (${formatShortcutDisplay(markKey)})` : "";
    const nextState = capturing ? "end" : "start";
    if (
      this.markButton.dataset.markState !== nextState ||
      this.markButton.dataset.markKey !== markKey
    ) {
      this.markButton.dataset.markState = nextState;
      this.markButton.dataset.markKey = markKey;
      this.markButton.dataset.capturing = String(capturing);
      this.markButton.innerHTML = capturing ? MARK_END_SVG : MARK_START_SVG;
      this.markButton.title = capturing
        ? `标记广告终点并保存${keySuffix}`
        : `标记广告起点${keySuffix}`;
      this.markButton.setAttribute("aria-label", capturing ? "标记广告终点" : "标记广告起点");
      this.markButton.style.color = capturing ? "#ffb547" : "#fff";
      this.markButton.style.background = capturing ? "rgba(255,181,71,0.18)" : "transparent";
    }
    this.cancelMarkButton.hidden = !capturing;
    this.cancelMarkButton.style.display = capturing ? "inline-flex" : "none";
  }

  syncMarkButtons = (): void => {
    const player = this.ctx.video?.closest?.(".bpx-player-container");
    const controls = player?.querySelector?.(
      ".bpx-player-control-bottom-right, .bilibili-player-video-btn-right",
    );
    if (!this.ctx.ref || !controls) {
      this.removeMarkButtons();
      return;
    }
    this.ensureButtons();
    this.updateButtonVisuals(this.ctx.pendingMarkStart !== null);
    if (!this.markButton || !this.cancelMarkButton) {
      return;
    }
    const panelBtn = syncPanelEditDot(controls, isEditingSuppressed(this.ctx));
    if (this.markButton.parentElement !== controls) {
      if (panelBtn && panelBtn.parentElement === controls) {
        panelBtn.before(this.markButton);
      } else {
        controls.prepend(this.markButton);
      }
    }
    if (this.cancelMarkButton.parentElement !== controls) {
      this.markButton.before(this.cancelMarkButton);
    }
    const height = resolveRowHeight(controls);
    if (this.markButton.style.height !== height) {
      this.markButton.style.height = height;
    }
    if (this.cancelMarkButton.style.height !== height) {
      this.cancelMarkButton.style.height = height;
    }
  };

  private isTrustedPlainKey(event: KeyboardEvent): boolean {
    return (
      event.isTrusted &&
      !event.defaultPrevented &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    );
  }

  private tryHandleMarkToggle(event: KeyboardEvent): boolean {
    if (!this.ctx.ref || this.ctx.settings.shortcutsEnabled === false) {
      return false;
    }
    const markKey = resolveShortcuts(this.ctx.settings).markToggle;
    if (!markKey || !matchesShortcut(event, markKey)) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    try {
      this.ctx.control({ action: "MARK_TOGGLE", route: this.ctx.ref.route, fromPlayer: true });
    } catch (error) {
      this.showMarkToast((error as PlayerError)?.message || "打点未完成", true);
    }
    return true;
  }

  onKeyDown = (event: KeyboardEvent): void => {
    if (!this.ctx.ref || !event.isTrusted || event.defaultPrevented) {
      return;
    }
    if (
      isEditableTarget(event.target) ||
      isEditableTarget(document.activeElement) ||
      isDrawerBlockingMark()
    ) {
      return;
    }
    if (this.tryHandleMarkToggle(event)) {
      return;
    }
    if (
      this.isTrustedPlainKey(event) &&
      event.key === "Escape" &&
      this.ctx.pendingMarkStart !== null &&
      !isDrawerOpen()
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.ctx.control({ action: "MARK_CANCEL", route: this.ctx.ref.route, fromPlayer: true });
    }
  };
}

export function createManualMark(ctx: ControllerContext): ManualMarkController {
  return new ManualMark(ctx);
}
