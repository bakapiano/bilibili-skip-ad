import { ICONS } from "./panel-types";

const SVG_NS = "http://www.w3.org/2000/svg";

export function makeIcon(pathD: string | undefined): SVGSVGElement | null {
  const doc = globalThis.document;
  if (!pathD || typeof doc?.createElementNS !== "function") {
    return null;
  }
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "ui-icon");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.append(path);
  return svg;
}

export function makeText(text: string): Text {
  const doc = globalThis.document;
  if (typeof doc?.createTextNode === "function") {
    return doc.createTextNode(text);
  }
  // Minimal stand-in for hosts without text nodes (deterministic test DOMs).
  return { textContent: String(text) } as unknown as Text;
}

export function setButtonIconLabel(
  button: HTMLElement | null | undefined,
  iconKey: string,
  label: string,
): void {
  if (!button) {
    return;
  }
  const sig = `${iconKey}:${label}`;
  if (button.dataset.btnSig === sig) {
    return;
  }
  button.dataset.btnSig = sig;
  const icon = iconKey ? makeIcon(ICONS[iconKey]) : null;
  if (icon) {
    button.replaceChildren(icon, makeText(label));
  } else {
    button.textContent = label;
  }
}

export function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = globalThis.document.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

export function createButton(className: string, text?: string): HTMLButtonElement {
  const button = createEl("button", className, text);
  button.type = "button";
  return button;
}

/** Runs `handler` only for trusted (user-initiated) events and returns its result. */
export function onTrusted(
  target: EventTarget,
  type: string,
  handler: () => void | Promise<void>,
): void {
  target.addEventListener(type, (event) => (event.isTrusted ? handler() : undefined));
}

export function errorMessage(error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : "";
}
