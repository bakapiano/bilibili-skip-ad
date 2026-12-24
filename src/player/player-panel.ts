// Shared Chrome/userscript drawer and native player entry. Only trusted UI events initiate actions.
import {
  getPlayerAssets,
  getPlayerCore,
  type BiliSkipPlayerPanelHandle,
  type BiliSkipPlayerPanelOptions,
} from "./types.js";

const PASSTHROUGH_KEYS = new Set([" ", "Spacebar", "ArrowLeft", "ArrowRight", ";", "'"]);

function isEditable(target: EventTarget | null): boolean {
  if (!target || (target as Node).nodeType !== 1) {
    return false;
  }
  const el = target as HTMLElement;
  return Boolean(
    el.isContentEditable ||
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.closest?.("input, textarea, select") ||
    String(el.id || "")
      .toLowerCase()
      .includes("editable"),
  );
}

function isUnmodifiedPassthrough(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.altKey && !event.metaKey && PASSTHROUGH_KEYS.has(event.key);
}

function findControls(): Element | null {
  const video = Array.from(
    document.querySelectorAll<HTMLVideoElement>(".bpx-player-container video"),
  )
    .filter((element) => element.getBoundingClientRect().width > 100)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
  const player = video?.closest(".bpx-player-container");
  return (
    player?.querySelector(".bpx-player-control-bottom-right, .bilibili-player-video-btn-right") ||
    null
  );
}

function isRecordingShortcut(target: HTMLElement | null): boolean {
  return Boolean(target?.closest?.('[data-shortcut-recording="true"]'));
}

function isInteractiveControl(target: HTMLElement | null): boolean {
  return Boolean(target?.closest?.('button, a[href], summary, [role="button"], [role="tab"]'));
}

function syncDrawerFocusDataset(host: HTMLDivElement, active: HTMLElement | null): void {
  host.dataset.inputFocused = isEditable(active) ? "true" : "";
  host.dataset.shortcutRecording = isRecordingShortcut(active) ? "true" : "";
  host.dataset.interactiveFocused = isInteractiveControl(active) ? "true" : "";
}

function handleEditableKeyDown(event: KeyboardEvent, target: HTMLElement | null): void {
  event.stopPropagation();
  if (event.isTrusted && event.key === "Escape") {
    event.preventDefault();
    target?.blur?.();
  }
}

function handleShadowKeyDown(event: KeyboardEvent, close: () => void): void {
  const target = event.target as HTMLElement | null;
  if (isRecordingShortcut(target)) {
    event.stopPropagation();
    return;
  }
  if (isEditable(target)) {
    handleEditableKeyDown(event, target);
    return;
  }
  if (event.isTrusted && event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (isUnmodifiedPassthrough(event)) {
    // Allow playback (Space/Arrows) and global marking shortcuts (;/') to pass through.
    if ((event.key === " " || event.key === "Spacebar") && target?.tagName === "BUTTON") {
      target.blur?.();
    }
    return;
  }
  event.stopPropagation();
}

function bindShadowEvents(root: ShadowRoot, host: HTMLDivElement, close: () => void): void {
  const closeButton = root.getElementById("close-panel");
  closeButton?.addEventListener("click", (event) => {
    if (event.isTrusted) {
      close();
    }
  });
  root.addEventListener("focusin", () => {
    syncDrawerFocusDataset(host, root.activeElement as HTMLElement | null);
  });
  root.addEventListener("focusout", (rawEvent) => {
    const related = (rawEvent as FocusEvent).relatedTarget as Node | null;
    const next = related && root.contains(related) ? (related as HTMLElement) : null;
    syncDrawerFocusDataset(host, next);
  });
  root.addEventListener("keydown", (rawEvent) => {
    handleShadowKeyDown(rawEvent as KeyboardEvent, close);
  });
  root.addEventListener("keyup", (rawEvent) => {
    const event = rawEvent as KeyboardEvent;
    if (!isEditable(event.target) && isUnmodifiedPassthrough(event)) {
      return;
    }
    event.stopPropagation();
  });
  root.addEventListener(
    "mousedown",
    (rawEvent) => {
      const event = rawEvent as MouseEvent;
      const target = event.target as HTMLElement | null;
      // Keep button clicks inside the drawer from stealing Space/Arrow focus from the player,
      // except shortcut recorder buttons which need focus while capturing a key combo.
      if (
        event.button === 0 &&
        target?.closest?.("button") &&
        !target.closest(".bs-shortcut-key") &&
        !isEditable(target)
      ) {
        event.preventDefault();
      }
      event.stopPropagation();
    },
    true,
  );
  for (const type of ["pointerdown", "click"]) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }
}

function createToggleButton(
  playerIcon: string,
  expanded: boolean,
  onToggle: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "biliskip-player-button";
  button.title = "BiliSkip 广告跳过 (')";
  button.setAttribute("aria-label", "BiliSkip 广告跳过");
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", String(expanded));
  // Native controls use a 22px row inside a taller bottom bar. Match that row,
  // not the bar height, so the icon shares the quality/volume controls' center.
  Object.assign(button.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "0 0 34px",
    width: "34px",
    height: "22px",
    boxSizing: "border-box",
    lineHeight: "0",
    padding: "0",
    margin: "0 6px 0 0",
    border: "0",
    borderRadius: "4px",
    background: "transparent",
    color: "#fff",
    cursor: "pointer",
    verticalAlign: "middle",
  });
  button.innerHTML = playerIcon;
  const iconChild = button.firstElementChild as HTMLElement | null;
  if (iconChild) {
    iconChild.style.cssText = "display:block;flex:none;width:22px;height:22px;pointer-events:none";
  }
  button.addEventListener("mousedown", (event) => {
    if (event.button === 0) {
      event.preventDefault();
    }
  });
  button.addEventListener("click", (event) => {
    if (event.isTrusted) {
      event.stopPropagation();
      onToggle();
    }
  });
  return button;
}

function resolveButtonRowHeight(controls: Element): string {
  // Fullscreen adds bottom hit-area padding to native buttons. Their text/icon
  // line box remains the alignment target (22px normally, 32px in fullscreen).
  const reference = controls.querySelector(
    ".bpx-player-ctrl-quality, .bpx-player-ctrl-setting, .bilibili-player-video-btn-quality",
  );
  const nativeLineHeight = reference
    ? Number.parseFloat(getComputedStyle(reference).lineHeight)
    : NaN;
  const rowHeight =
    Number.isFinite(nativeLineHeight) && nativeLineHeight >= 16 && nativeLineHeight <= 48
      ? nativeLineHeight
      : 22;
  return `${rowHeight}px`;
}

class PlayerPanel implements BiliSkipPlayerPanelHandle {
  private readonly options: Required<Pick<BiliSkipPlayerPanelOptions, "id" | "mount">> & {
    extraHtml: string;
    extraCss: string;
    enabled: () => boolean;
  };
  private readonly assets = getPlayerAssets();
  private readonly lifetime = new AbortController();
  private readonly timer: ReturnType<typeof setInterval>;
  private host: HTMLDivElement | null = null;
  private button: HTMLButtonElement | null = null;
  private cleanup: (() => void) | null = null;
  private settingsView: (() => void) | undefined;
  private destroyed = false;
  private opener: Element | null = null;

  constructor(options: BiliSkipPlayerPanelOptions) {
    this.options = {
      id: options.id,
      mount: options.mount,
      extraHtml: options.extraHtml ?? "",
      extraCss: options.extraCss ?? "",
      enabled: options.enabled ?? (() => true),
    };
    document.addEventListener("fullscreenchange", this.sync, { signal: this.lifetime.signal });
    document.addEventListener("keydown", this.onDocumentKeyDown, { signal: this.lifetime.signal });
    this.timer = setInterval(this.sync, 600);
    this.sync();
  }

  private parent(): Element {
    return document.fullscreenElement || document.body;
  }

  close = (): void => {
    if (!this.host) {
      return;
    }
    this.cleanup?.();
    this.cleanup = null;
    this.host.remove();
    this.host = null;
    this.button?.setAttribute("aria-expanded", "false");
    if (this.opener && (this.opener as HTMLElement).isConnected) {
      (this.opener as HTMLElement).focus?.({ preventScroll: true });
    }
  };

  open = async (showSettings = false): Promise<void> => {
    if (this.destroyed) {
      return;
    }
    if (this.host) {
      if (showSettings) {
        this.settingsView?.();
      }
      return;
    }
    this.opener = document.activeElement;
    const host = document.createElement("div");
    host.id = this.options.id;
    host.dataset.view = "video";
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000";
    const root = host.attachShadow({ mode: "closed" });
    // Static repository templates only. Model, subtitle and video data use textContent in views.
    root.innerHTML = `<style>${this.assets.css.replace(":root", ":host")}\n${this.options.extraCss}</style>
      <section class="biliskip-drawer" role="dialog" aria-label="BiliSkip 视频面板" style="pointer-events:auto">
        <button id="close-panel" type="button" aria-label="关闭面板"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg></button>
        <div class="drawer-scroll"><div id="app"></div>${this.options.extraHtml}</div>
      </section>`;
    this.host = host;
    this.parent().append(host);
    this.button?.setAttribute("aria-expanded", "true");
    bindShadowEvents(root, host, this.close);
    try {
      const mounted = this.options.mount(root);
      this.cleanup = mounted?.destroy ?? null;
      this.settingsView = mounted?.showSettings;
      if (showSettings) {
        this.settingsView?.();
      }
      await mounted?.ready;
    } catch (error) {
      this.close();
      throw error;
    }
  };

  private toggle = (): void => {
    if (this.host) {
      this.close();
    } else {
      this.open().catch(() => this.close());
    }
  };

  private onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (
      !event.isTrusted ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }
    if (this.host && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (
      event.key === "'" &&
      this.options.enabled() &&
      getPlayerCore().parse(location.href) &&
      !isEditable(event.target) &&
      !isEditable(document.activeElement)
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.toggle();
    }
  };

  sync = (): void => {
    if (this.destroyed) {
      return;
    }
    if (this.host && this.host.parentElement !== this.parent()) {
      this.parent().append(this.host);
    }
    const controls = findControls();
    const parsed = getPlayerCore().parse(location.href);
    if (!parsed || !controls || !this.options.enabled()) {
      this.button?.remove();
      this.button = null;
      if (!parsed) {
        this.close();
      }
      return;
    }
    this.button ??= createToggleButton(this.assets.playerIcon, Boolean(this.host), this.toggle);
    if (this.button.parentElement !== controls) {
      const markBtn = controls.querySelector?.(".biliskip-mark-button");
      if (markBtn && markBtn.parentElement === controls) {
        markBtn.after(this.button);
      } else {
        controls.prepend(this.button);
      }
    }
    const height = resolveButtonRowHeight(controls);
    if (this.button.style.height !== height) {
      this.button.style.height = height;
    }
  };

  destroy = (): void => {
    this.destroyed = true;
    this.close();
    this.button?.remove();
    clearInterval(this.timer);
    this.lifetime.abort();
  };
}

globalThis.BiliSkipPlayerPanel = (options: BiliSkipPlayerPanelOptions): BiliSkipPlayerPanelHandle =>
  new PlayerPanel(options);
