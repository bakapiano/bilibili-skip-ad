import { matchesShortcut, resolveShortcuts } from "../core/shortcuts.js";
import type { NoticeModel } from "./skip-notice-view.js";
import type { ControllerSnapshot } from "./types.js";

export function findVideo(): HTMLVideoElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLVideoElement>(".bpx-player-container video"))
      .filter((el) => el.getBoundingClientRect().width > 100)
      .sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return br.width * br.height - ar.width * ar.height;
      })[0] || null
  );
}

export function findMountTarget(): HTMLElement | null {
  const video = findVideo();
  return (
    (video?.closest(".bpx-player-video-area") as HTMLElement | null) ||
    (video?.closest(".bpx-player-container") as HTMLElement | null) ||
    (document.fullscreenElement as HTMLElement | null) ||
    null
  );
}

export function cleanBrand(brand: string | undefined): string {
  const text = String(brand || "").trim();
  return text && text !== "广告" ? text : "";
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || (target as Node).nodeType !== 1) {
    return false;
  }
  const el = target as HTMLElement;
  return Boolean(
    el.isContentEditable ||
    el.closest("input, textarea, select") ||
    String(el.id || "")
      .toLowerCase()
      .includes("editable"),
  );
}

export function computeMediaRemainingSec(model: NoticeModel): { seconds: number; paused: boolean } {
  const video = findVideo();
  const rate = Math.max(0.25, Number(video?.playbackRate) || 1);
  const current = Number.isFinite(video?.currentTime)
    ? (video as HTMLVideoElement).currentTime
    : Number(model.segmentStart) || 0;
  const left = Math.max(0, (Number(model.segmentEnd) || 0) - current) / rate;
  return {
    seconds: Math.max(1, Math.ceil(left)),
    paused: Boolean(video?.paused),
  };
}

export function findOpenDrawer(): HTMLElement | null {
  return (
    document.getElementById("biliskip-extension-panel") ||
    document.getElementById("biliskip-userscript-panel")
  );
}

export function isDrawerOpen(): boolean {
  return Boolean(findOpenDrawer());
}

export function isDrawerBlockingShortcut(event: KeyboardEvent): boolean {
  const drawer = findOpenDrawer();
  if (!drawer) {
    return false;
  }
  if (
    drawer.dataset.view === "settings" ||
    drawer.dataset.inputFocused === "true" ||
    drawer.dataset.shortcutRecording === "true"
  ) {
    return true;
  }
  return (
    event.target === drawer &&
    drawer.dataset.interactiveFocused === "true" &&
    (event.key === "Enter" || event.key === " ")
  );
}

export interface HotkeyContext {
  snap: ControllerSnapshot;
  runControl: (payload: Record<string, unknown>) => boolean;
  dismissSkip: (skipId: number) => void;
  dismissSegment: (segKey: string) => void;
  showFlash: (text: string) => void;
}

function stopEvent(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function trySkipShortcut(event: KeyboardEvent, combo: string, ctx: HotkeyContext): boolean {
  const player = ctx.snap.player;
  if (!combo || !matchesShortcut(event, combo) || !player?.ready || !player.activeSegment) {
    return false;
  }
  stopEvent(event);
  ctx.runControl({ action: "skip" });
  document.querySelector<HTMLElement>(".bpx-player-dm-input")?.blur?.();
  return true;
}

function tryDismissShortcut(event: KeyboardEvent, combo: string, ctx: HotkeyContext): boolean {
  const player = ctx.snap.player;
  if (!combo || !matchesShortcut(event, combo) || !player?.ready) {
    return false;
  }
  if (player.canUndo && player.lastSkip) {
    stopEvent(event);
    const ok = ctx.runControl({
      action: "dismiss",
      index: player.lastSkip.index,
      indices: player.lastSkip.indices,
      seekBack: true,
    });
    if (ok) {
      ctx.dismissSkip(player.lastSkip.id);
      ctx.showFlash("已标记不是广告并跳回");
    }
    return true;
  }
  if (player.activeSegment) {
    stopEvent(event);
    const ok = ctx.runControl({
      action: "dismiss",
      index: player.activeSegment.index,
      seekBack: false,
    });
    if (ok) {
      ctx.dismissSegment(`${ctx.snap.recordToken}:${player.activeSegment.index}`);
      ctx.showFlash("已标记不是广告");
    }
    return true;
  }
  return false;
}

function tryToggleAutoSkipShortcut(
  event: KeyboardEvent,
  combo: string,
  ctx: HotkeyContext,
): boolean {
  if (!combo || !matchesShortcut(event, combo)) {
    return false;
  }
  stopEvent(event);
  const nextEnabled = !ctx.snap.settings?.autoSkip;
  if (ctx.runControl({ action: "toggle" })) {
    ctx.showFlash(nextEnabled ? "已开启自动跳过" : "已暂停自动跳过");
  }
  return true;
}

export function dispatchPlayerShortcut(event: KeyboardEvent, ctx: HotkeyContext): boolean {
  if (ctx.snap.settings?.shortcutsEnabled === false) {
    return false;
  }
  const shortcuts = resolveShortcuts(ctx.snap.settings);
  return (
    trySkipShortcut(event, shortcuts.skip, ctx) ||
    tryDismissShortcut(event, shortcuts.dismiss, ctx) ||
    tryToggleAutoSkipShortcut(event, shortcuts.toggleAutoSkip, ctx)
  );
}
