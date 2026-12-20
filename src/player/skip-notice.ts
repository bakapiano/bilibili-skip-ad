// Floating in-player skip notice card and keyboard shortcuts shared by Chrome and userscript.
import { getPlayerCore, type ControllerSnapshot } from "./types.js";
import {
  buildNoticeCard,
  NOTICE_STYLES,
  updateTimerUi,
  type NoticeModel,
} from "./skip-notice-view.js";

const SKIP_TOAST_MS = 4000;

interface SkipNoticeOptions {
  observe: (listener: (state: ControllerSnapshot) => void) => () => void;
  control: (data: Record<string, unknown>) => unknown;
  openOptions?: () => void | Promise<void>;
  id?: string;
}

function findVideo(): HTMLVideoElement | null {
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

function findMountTarget(): HTMLElement | null {
  const video = findVideo();
  return (
    (video?.closest(".bpx-player-video-area") as HTMLElement | null) ||
    (video?.closest(".bpx-player-container") as HTMLElement | null) ||
    (document.fullscreenElement as HTMLElement | null) ||
    null
  );
}

function cleanBrand(brand: string | undefined): string {
  const text = String(brand || "").trim();
  return text && text !== "广告" ? text : "";
}

function isEditableTarget(target: EventTarget | null): boolean {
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

function computeMediaRemainingSec(model: NoticeModel): { seconds: number; paused: boolean } {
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

function isDrawerOpen(): boolean {
  return Boolean(
    document.getElementById("biliskip-extension-panel") ||
    document.getElementById("biliskip-userscript-panel"),
  );
}

class SkipNoticeController {
  private readonly P = getPlayerCore();
  private readonly abort = new AbortController();
  private readonly control: SkipNoticeOptions["control"];
  private readonly openOptions?: SkipNoticeOptions["openOptions"];
  private readonly id: string;
  private readonly unsubscribe: () => void;

  private host: HTMLDivElement | null = null;
  private wrap: HTMLDivElement | null = null;
  private latest: ControllerSnapshot | null = null;
  private currentViewKey = "";
  private dismissedSkipId = 0;
  private dismissedSegmentKey = "";
  private dismissedErrorKey = "";
  private hovered = false;
  private pinned = false;
  private remainingMs = 0;
  private lastTick = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  constructor({ observe, control, openOptions, id = "biliskip-skip-notice" }: SkipNoticeOptions) {
    this.control = control;
    this.openOptions = openOptions;
    this.id = id;
    document.addEventListener("keydown", this.onKeyDown, {
      capture: true,
      signal: this.abort.signal,
    });
    this.unsubscribe = observe(this.render);
  }

  private formatRange(start: number, end: number): string {
    const fmt = this.P.formatClock || this.P.stamp;
    return `${fmt(start)}–${fmt(end)}`;
  }

  private clearCard(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.currentViewKey = "";
    this.remainingMs = 0;
    this.pinned = false;
    this.wrap?.replaceChildren();
  }

  private unmount(): void {
    this.clearCard();
    if (this.host) {
      this.host.remove();
      this.host = null;
      this.wrap = null;
    }
  }

  private ensureMounted(): boolean {
    const target = findMountTarget();
    if (!target) {
      this.unmount();
      return false;
    }
    if (!this.host) {
      const host = document.createElement("div");
      host.id = this.id;
      host.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:75";
      const shadow = host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = NOTICE_STYLES;
      const wrap = document.createElement("div");
      wrap.className = "notice-wrap";
      shadow.append(style, wrap);
      wrap.addEventListener("pointerenter", () => {
        this.hovered = true;
      });
      wrap.addEventListener("pointerleave", () => {
        this.hovered = false;
        this.lastTick = Date.now();
      });
      // Prevent clicking toast buttons from stealing Space/Arrow keyboard focus from Bilibili player.
      wrap.addEventListener(
        "mousedown",
        (event) => {
          const el = event.target as HTMLElement | null;
          if (event.button === 0 && el?.closest("button")) {
            event.preventDefault();
          }
        },
        true,
      );
      this.host = host;
      this.wrap = wrap;
    }
    if (this.host.parentElement !== target) {
      if (globalThis.getComputedStyle(target).position === "static") {
        target.style.position = "relative";
      }
      target.append(this.host);
    }
    return true;
  }

  private runControl(payload: Record<string, unknown>): void {
    if (!this.latest?.video) {
      return;
    }
    try {
      this.control({
        route: this.latest.video.route,
        recordToken: this.latest.recordToken || "",
        ...payload,
      });
    } catch {
      // Ignore stale toast clicks after route change.
    }
  }

  private computeSkippedModel(snap: ControllerSnapshot): NoticeModel | null {
    const skip = snap.player?.lastSkip;
    if (!skip || !snap.player?.canUndo || skip.id === this.dismissedSkipId) {
      return null;
    }
    const brand = cleanBrand(skip.brand);
    const span = this.formatRange(skip.start, skip.end);
    return {
      mode: "skipped",
      key: `skip:${skip.id}`,
      timerKind: "countdown",
      countdownMs: SKIP_TOAST_MS,
      title: brand ? `已跳过 ${brand}` : "已跳过广告",
      tooltip: brand ? `已跳过 ${brand} ${span}` : `已跳过广告 ${span}`,
      primary: {
        label: "撤销跳过",
        kbd: "↵",
        onClick: () => {
          this.dismissedSkipId = skip.id;
          this.runControl({ action: "undo" });
        },
      },
      secondary: {
        label: "不是广告",
        onClick: () => {
          this.dismissedSkipId = skip.id;
          this.runControl({ action: "dismiss", index: skip.index, seekBack: true });
        },
      },
      onClose: () => {
        this.dismissedSkipId = skip.id;
        this.clearCard();
      },
    };
  }

  private computeSegmentModel(snap: ControllerSnapshot): NoticeModel | null {
    const seg = snap.player?.activeSegment;
    if (!seg || !snap.player?.ready) {
      return null;
    }
    const segKey = `${snap.recordToken}:${seg.index}`;
    if (segKey === this.dismissedSegmentKey) {
      return null;
    }
    const brand = cleanBrand(seg.brand);
    const span = this.formatRange(seg.start, seg.end);
    return {
      mode: "segment",
      key: `seg:${segKey}`,
      timerKind: "media",
      segmentEnd: seg.end,
      segmentStart: seg.start,
      title: brand || "恰饭广告",
      tooltip: brand ? `${brand} ${span}` : `恰饭广告 ${span}`,
      primary: {
        label: "跳过广告",
        kbd: "↵",
        onClick: () => {
          this.runControl({ action: "skip" });
        },
      },
      secondary: {
        label: "不是广告",
        onClick: () => {
          this.dismissedSegmentKey = segKey;
          this.runControl({ action: "dismiss", index: seg.index, seekBack: false });
        },
      },
      onClose: () => {
        this.dismissedSegmentKey = segKey;
        this.clearCard();
      },
    };
  }

  private computeErrorModel(snap: ControllerSnapshot): NoticeModel | null {
    if (!snap.video || snap.stage !== "error" || snap.errorCode !== "GATEWAY_PERMISSION") {
      return null;
    }
    const errKey = `${snap.video.route}:${snap.errorCode}`;
    if (errKey === this.dismissedErrorKey) {
      return null;
    }
    return {
      mode: "error",
      key: `err:${errKey}`,
      timerKind: "none",
      error: true,
      title: "需授权本机网关",
      tooltip: "在设置页点击「获取模型列表」完成一次性授权",
      primary: {
        label: "打开设置授权",
        kbd: "",
        onClick: () => {
          this.dismissedErrorKey = errKey;
          this.clearCard();
          this.openOptions?.();
        },
      },
      onClose: () => {
        this.dismissedErrorKey = errKey;
        this.clearCard();
      },
    };
  }

  private computeModel(snap: ControllerSnapshot | null): NoticeModel | null {
    if (!snap?.video || snap.editingMode || snap.player?.editingMode) {
      return null;
    }
    return (
      this.computeSkippedModel(snap) ||
      this.computeSegmentModel(snap) ||
      this.computeErrorModel(snap)
    );
  }

  private startCountdown(model: NoticeModel, timerBtn: HTMLButtonElement | null): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (model.timerKind === "none" || !timerBtn) {
      return;
    }
    if (model.timerKind === "media") {
      const tickMedia = (): void => {
        if (this.destroyed) {
          this.clearCard();
          return;
        }
        const info = computeMediaRemainingSec(model);
        updateTimerUi(timerBtn, info.paused || this.hovered ? "paused" : "running", info.seconds);
      };
      tickMedia();
      this.timer = setInterval(tickMedia, 200);
      return;
    }
    this.remainingMs = model.countdownMs || SKIP_TOAST_MS;
    this.lastTick = Date.now();
    const tickCountdown = (): void => {
      if (this.destroyed) {
        this.clearCard();
        return;
      }
      const now = Date.now();
      const delta = now - this.lastTick;
      this.lastTick = now;
      if (!this.hovered && !this.pinned) {
        this.remainingMs -= delta;
      }
      if (this.remainingMs <= 0) {
        model.onClose();
        return;
      }
      const seconds = Math.max(1, Math.ceil(this.remainingMs / 1000));
      const state = this.pinned ? "stopped" : this.hovered ? "paused" : "running";
      updateTimerUi(timerBtn, state, seconds);
    };
    updateTimerUi(timerBtn, "running", Math.max(1, Math.ceil(this.remainingMs / 1000)));
    this.timer = setInterval(tickCountdown, 100);
  }

  private render = (snap: ControllerSnapshot): void => {
    this.latest = snap;
    if (this.destroyed) {
      return;
    }
    const model = this.computeModel(snap);
    if (!model) {
      this.clearCard();
      return;
    }
    if (!this.ensureMounted() || !this.wrap) {
      return;
    }
    if (model.key === this.currentViewKey) {
      return;
    }
    this.currentViewKey = model.key;
    this.hovered = false;
    this.pinned = false;

    const { card, timerBtn } = buildNoticeCard(model, (btn) => {
      this.pinned = !this.pinned;
      this.lastTick = Date.now();
      const seconds = Math.max(1, Math.ceil(this.remainingMs / 1000));
      updateTimerUi(btn, this.pinned ? "stopped" : this.hovered ? "paused" : "running", seconds);
    });
    this.wrap.replaceChildren(card);
    this.startCountdown(model, timerBtn);
  };

  private handleHotkeyAction(event: KeyboardEvent, model: NoticeModel): void {
    if (event.key === "Escape") {
      event.preventDefault();
      model.onClose();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      if (model.mode === "skipped" || model.mode === "segment") {
        event.preventDefault();
        event.stopPropagation();
        model.primary.onClick();
        if (model.mode === "segment") {
          // Blur Bilibili danmaku input if fullscreen Enter tried to focus it.
          document.querySelector<HTMLElement>(".bpx-player-dm-input")?.blur?.();
        }
      }
      return;
    }
    if (
      (event.key === "Backspace" || (event.key === "Z" && event.shiftKey)) &&
      model.mode === "skipped"
    ) {
      event.preventDefault();
      model.primary.onClick();
    }
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (
      this.destroyed ||
      !event.isTrusted ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    if (
      isEditableTarget(event.target) ||
      isEditableTarget(document.activeElement) ||
      isDrawerOpen()
    ) {
      return;
    }
    const model = this.computeModel(this.latest);
    if (model) {
      this.handleHotkeyAction(event, model);
    }
  };

  destroy(): void {
    this.destroyed = true;
    this.abort.abort();
    this.unsubscribe();
    this.unmount();
  }
}

globalThis.BiliSkipNotice = ((options: SkipNoticeOptions) =>
  new SkipNoticeController(options)) as unknown as typeof globalThis.BiliSkipNotice;
