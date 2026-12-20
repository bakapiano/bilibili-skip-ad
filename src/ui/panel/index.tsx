import { render } from "preact";
import type { PlayerCoreApi } from "../../player/types";
import { bindPanelControls } from "./panel-bind";
import { PanelController } from "./panel-controller";
import type { PanelMountAdapter } from "./panel-types";
import { PanelApp } from "./PanelApp";

export { PanelApp, PanelController };
export type { PanelMountAdapter };

/** Renders the static panel skeleton into `container` (used by both platforms and tests). */
export function renderPanelSkeleton(container: HTMLElement, brandIconHtml = ""): () => void {
  render(<PanelApp brandIconHtml={brandIconHtml} />, container);
  return () => render(null, container);
}

function ensureSkeleton(adapter: PanelMountAdapter): () => void {
  const { root } = adapter;
  if (root.getElementById("status")) {
    return () => {};
  }
  const container = adapter.mountNode || (root.getElementById("app") as HTMLElement | null);
  if (!container) {
    return () => {};
  }
  const brandIconHtml = adapter.brandIconHtml ?? globalThis.BiliSkipPlayerAssets?.brandIcon ?? "";
  return renderPanelSkeleton(container, brandIconHtml);
}

/**
 * Mounts the BiliSkip video panel: renders the Preact `<PanelApp />` skeleton when the host has
 * no panel markup yet, then starts the controller. Returns an unmount callback.
 */
export function mountPopup(adapter: PanelMountAdapter): () => void {
  const unrender = ensureSkeleton(adapter);
  const controller = new PanelController(
    adapter,
    globalThis.BiliSkipPlayer as unknown as PlayerCoreApi,
  );
  bindPanelControls(controller);
  controller.start();
  // Both platforms stop UI polling when the panel closes; the page controller stays alive.
  const interval = setInterval(() => controller.poll(), 500);
  return () => {
    controller.dispose();
    clearInterval(interval);
    unrender();
  };
}

globalThis.BiliSkipPopup = mountPopup;
(
  globalThis as unknown as {
    BiliSkipPanelUi?: { mount: typeof mountPopup; renderSkeleton: typeof renderPanelSkeleton };
  }
).BiliSkipPanelUi = { mount: mountPopup, renderSkeleton: renderPanelSkeleton };
