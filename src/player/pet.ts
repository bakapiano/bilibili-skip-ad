// Shared, optional UI. It subscribes to public state and never initiates model requests.
import {
  createPetStateProjector,
  getPetAssets,
  type ControllerSettings,
  type PetStateCard,
  type PetStateInput,
} from "./types.js";
import { createPetAudio, type PetAudioController } from "./pet-audio.js";
import { alignPetBubble, availableWidth, buildPetDom, type PetDom } from "./pet-dom.js";

interface PetOptions {
  observe: (listener: (state: PetStateInput) => void) => () => void;
  openPanel: () => void | Promise<void>;
  id?: string;
}

interface PetDragState {
  pointer: number;
  x: number;
  y: number;
  left: number;
  top: number;
}

interface PetPlacement {
  left: number;
  top: number;
  bottom: boolean;
  right: boolean;
}

class PetView {
  private readonly assets = getPetAssets();
  private readonly lifetime = new AbortController();
  private readonly project = createPetStateProjector();
  private readonly dom: PetDom;
  private readonly audio: PetAudioController;
  private readonly openPanel: () => void | Promise<void>;
  private readonly viewportObserver: ResizeObserver | null;
  private readonly unsubscribe: () => void;

  private last: PetStateCard | undefined;
  private displayed: { title: string; persistent: boolean } | undefined;
  private manualIdle = false;
  private dismissed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private drag: PetDragState | null = null;
  private dragged = false;
  private placement: PetPlacement | undefined;
  private preferences: Partial<ControllerSettings> = {};
  private currentImage: string | undefined;
  private mirrored: boolean | undefined;
  private patTimer: ReturnType<typeof setTimeout> | undefined;
  private viewportSignature = "";

  constructor({ observe, openPanel, id }: Required<PetOptions>) {
    this.openPanel = openPanel;
    this.dom = buildPetDom(id);
    this.audio = createPetAudio(this.assets, this.lifetime, () => this.dom.host.hidden);
    this.bindPointerAndKeyEvents();
    this.bindGlobalEvents();
    this.viewportObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (
              !this.lifetime.signal.aborted &&
              `${availableWidth()}:${innerHeight}` !== this.viewportSignature
            ) {
              this.updateViewport();
            }
          })
        : null;
    this.viewportObserver?.observe(document.documentElement);
    this.unsubscribe = observe(this.render);
  }

  private on<E extends Event>(
    target: EventTarget,
    type: string,
    callback: (event: E) => void,
  ): void {
    target.addEventListener(type, callback as EventListener, { signal: this.lifetime.signal });
  }

  private pat(): void {
    clearTimeout(this.patTimer);
    this.dom.host.dataset.pressed = "true";
    this.patTimer = setTimeout(() => {
      this.dom.host.dataset.pressed = "false";
    }, 110);
  }

  private position(x: number, y: number): void {
    const size = this.dom.host.getBoundingClientRect();
    const maxTop = Math.max(0, innerHeight - size.height);
    const maxLeft = Math.max(0, availableWidth() - size.width);
    const left = Math.max(0, Math.min(x, maxLeft));
    const top = Math.max(Math.min(150, maxTop), Math.min(y, maxTop));
    const bottom = top === maxTop;
    Object.assign(this.dom.host.style, {
      left: `${left}px`,
      top: bottom ? "auto" : `${top}px`,
      right: "auto",
      bottom: bottom ? "0px" : "auto",
    });
    this.dom.host.dataset.left = String(left < 280);
    // Keep an edge-docked pet attached when the viewport grows as well as when it shrinks.
    this.placement = { left, top, bottom, right: left === maxLeft };
    alignPetBubble(this.dom);
  }

  private updateViewport = (): void => {
    this.viewportSignature = `${availableWidth()}:${innerHeight}`;
    if (this.dom.host.hidden) {
      return;
    }
    if (this.placement) {
      this.position(
        this.placement.right ? availableWidth() : this.placement.left,
        this.placement.bottom ? innerHeight : this.placement.top,
      );
    }
    alignPetBubble(this.dom);
  };

  private visibility(): void {
    const wasHidden = this.dom.host.hidden;
    this.dom.host.hidden =
      this.dismissed || !this.last?.visible || Boolean(document.fullscreenElement);
    this.dom.host.dataset.paused = String(document.visibilityState !== "visible");
    if (this.dom.host.hidden || document.visibilityState !== "visible") {
      this.audio.stop();
    }
    if (wasHidden && !this.dom.host.hidden) {
      this.updateViewport();
    }
  }

  private show(): void {
    clearTimeout(this.timer);
    if (!this.displayed?.title?.trim()) {
      this.dom.bubble.hidden = true;
      this.manualIdle = false;
      return;
    }
    this.dom.bubble.hidden = false;
    alignPetBubble(this.dom);
    // A completed job can arrive mid-drag; give it a full display window after release.
    if (!this.displayed?.persistent && !this.drag) {
      this.timer = setTimeout(() => {
        this.dom.bubble.hidden = true;
        this.manualIdle = false;
      }, 6000);
    }
  }

  private idleTitle(): string {
    return this.preferences.petDialogues?.idle?.title ?? this.assets.dialogues.idle.title;
  }

  private showIdle(): void {
    this.manualIdle = true;
    this.displayed = { title: this.idleTitle(), persistent: false };
    this.dom.title.textContent = this.displayed.title;
    this.show();
  }

  private applyPreferences(next: Partial<ControllerSettings>): boolean {
    const layoutChanged =
      this.mirrored !== Boolean(next.petMirror) ||
      this.preferences.petPanelLabel !== next.petPanelLabel;
    if (this.preferences.petAudio !== next.petAudio) {
      this.audio.invalidateBuffers();
    }
    if (
      this.preferences.petVolume !== next.petVolume ||
      this.preferences.petSound !== next.petSound
    ) {
      this.audio.stop();
    }
    this.preferences = next;
    const nextImage = this.preferences.petImage || this.assets.image;
    if (nextImage !== this.currentImage) {
      this.currentImage = nextImage;
      this.dom.image.src = nextImage;
    }
    if (this.mirrored !== Boolean(this.preferences.petMirror)) {
      this.mirrored = Boolean(this.preferences.petMirror);
      this.dom.host.dataset.mirrored = String(this.mirrored);
      this.dom.host.dataset.left = String(this.mirrored);
      this.placement = undefined;
      Object.assign(this.dom.host.style, {
        left: this.mirrored ? "0px" : "auto",
        right: this.mirrored ? "auto" : "24px",
        top: "auto",
        bottom: "0px",
      });
    }
    this.dom.panelLabel.textContent = this.preferences.petPanelLabel ?? "打开面板";
    this.dom.open.setAttribute("aria-label", this.preferences.petPanelLabel ?? "打开面板");
    return layoutChanged;
  }

  private render = (state: PetStateInput): void => {
    const next: Partial<ControllerSettings> = state.settings || {};
    const layoutChanged = this.applyPreferences(next);
    const card = this.project(state);
    if (card.key !== this.last?.key || card.title !== this.last?.title) {
      this.dom.title.textContent = card.title;
      this.dom.host.dataset.mood = card.mood;
      this.last = card;
      this.displayed = card;
      this.manualIdle = false;
      this.show();
    } else if (this.manualIdle && this.displayed && this.displayed.title !== this.idleTitle()) {
      this.showIdle();
    }
    if (!this.dismissed && !this.dom.host.isConnected) {
      document.body.append(this.dom.host);
    }
    this.visibility();
    if (layoutChanged) {
      alignPetBubble(this.dom);
    }
  };

  private release = (): void => {
    const wasDragging = Boolean(this.drag);
    this.dom.host.dataset.pressed = "false";
    this.drag = null;
    if (wasDragging) {
      this.show();
    }
  };

  private cancel = (): void => {
    if (this.drag) {
      this.dragged = true;
    }
    clearTimeout(this.patTimer);
    this.release();
    this.audio.stop();
  };

  private bindPointerAndKeyEvents(): void {
    const { body, image, open, hide, host } = this.dom;
    this.on(image, "error", () => {
      if (image.src !== this.assets.image) {
        image.src = this.assets.image;
      }
    });
    this.on<PointerEvent>(body, "pointerdown", (event) => {
      if (!event.isTrusted || event.button !== 0) {
        return;
      }
      event.stopPropagation();
      const rect = host.getBoundingClientRect();
      this.drag = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: rect.left,
        top: rect.top,
      };
      this.dragged = false;
      clearTimeout(this.timer);
      clearTimeout(this.patTimer);
      host.dataset.pressed = "false";
      this.audio.stop();
      body.setPointerCapture?.(event.pointerId);
    });
    this.on<PointerEvent>(body, "pointermove", (event) => {
      if (!event.isTrusted || !this.drag || event.pointerId !== this.drag.pointer) {
        return;
      }
      const dx = event.clientX - this.drag.x;
      const dy = event.clientY - this.drag.y;
      if (Math.hypot(dx, dy) > 6) {
        this.dragged = true;
      }
      if (this.dragged) {
        this.position(this.drag.left + dx, this.drag.top + dy);
      }
    });
    this.on(body, "pointerup", this.release);
    for (const type of ["pointercancel", "lostpointercapture"]) {
      this.on(body, type, () => {
        if (this.drag) {
          this.cancel();
        }
      });
    }
    this.on<MouseEvent>(body, "click", (event) => {
      event.stopPropagation();
      if (event.isTrusted && !this.dragged) {
        this.showIdle();
        this.pat();
        this.audio.play(this.preferences);
      }
    });
    this.on<KeyboardEvent>(body, "keydown", (event) => {
      event.stopPropagation();
      if (event.isTrusted && [" ", "Enter"].includes(event.key)) {
        this.dragged = false;
      }
    });
    this.on(body, "keyup", (event) => {
      event.stopPropagation();
      this.release();
    });
    this.on(body, "blur", this.cancel);
    this.on<MouseEvent>(open, "click", (event) => {
      if (event.isTrusted) {
        event.stopPropagation();
        Promise.resolve(this.openPanel()).catch(() => {});
      }
    });
    this.on<MouseEvent>(hide, "click", (event) => {
      if (event.isTrusted) {
        event.stopPropagation();
        this.dismissed = true;
        clearTimeout(this.timer);
        this.cancel();
        this.visibility();
      }
    });
    this.on(host, "keydown", (event) => event.stopPropagation());
    this.on(host, "keyup", (event) => event.stopPropagation());
  }

  private bindGlobalEvents(): void {
    this.on(window, "blur", this.cancel);
    this.on(document, "fullscreenchange", () => {
      this.cancel();
      this.visibility();
    });
    this.on(document, "visibilitychange", () => {
      this.cancel();
      this.visibility();
    });
    this.on(window, "resize", this.updateViewport);
  }

  destroy(): void {
    this.unsubscribe();
    this.viewportObserver?.disconnect();
    clearTimeout(this.timer);
    clearTimeout(this.patTimer);
    this.audio.close();
    this.lifetime.abort();
    this.dom.host.remove();
  }
}

function createPet({ observe, openPanel, id = "biliskip-pet" }: PetOptions): {
  destroy: () => void;
} {
  let pet: PetView | undefined;
  let render: ((state: PetStateInput) => void) | undefined;
  const unsubscribe = observe((state) => {
    // The controller's startup snapshot contains placeholder settings until storage responds.
    const enabled =
      state.settingsReady !== false && (state.settings?.petEnabled ?? getPetAssets()?.enabled);
    if (enabled) {
      if (!pet) {
        pet = new PetView({
          openPanel,
          id,
          observe(listener) {
            render = listener;
            return () => {
              render = undefined;
            };
          },
        });
      }
      render?.(state);
    } else {
      pet?.destroy();
      pet = undefined;
    }
  });
  return {
    destroy() {
      unsubscribe();
      pet?.destroy();
      pet = undefined;
    },
  };
}

globalThis.BiliSkipPet = createPet as unknown as typeof globalThis.BiliSkipPet;
