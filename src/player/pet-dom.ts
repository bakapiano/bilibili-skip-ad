import { getPetAssets } from "./types.js";

export interface PetDom {
  host: HTMLDivElement;
  body: HTMLButtonElement;
  image: HTMLImageElement;
  bubble: HTMLDivElement;
  content: HTMLDivElement;
  title: HTMLElement;
  open: HTMLButtonElement;
  panelLabel: HTMLSpanElement;
  hide: HTMLButtonElement;
}

export function availableWidth(): number {
  const root = document.documentElement;
  const width = Math.min(innerWidth, root.clientWidth || innerWidth);
  const scroller = document.scrollingElement || root;
  const scrollable = scroller.scrollHeight > (root.clientHeight || innerHeight);
  // clientWidth excludes classic scrollbars. Overlay scrollbars need an explicit reserved strip.
  // The extra 12px also contains the pet's horizontal press animation and shadow.
  const inset = width < innerWidth ? 12 : scrollable ? 24 : 0;
  return Math.max(0, width - inset);
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent: Element,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) {
    node.textContent = text;
  }
  parent.append(node);
  return node;
}

export function buildPetDom(id: string): PetDom {
  const assets = getPetAssets();
  const host = document.createElement("div");
  host.id = id;
  host.className = "biliskip-pet";
  host.hidden = true;
  host.dataset.pressed = "false";
  const style = document.createElement("style");
  style.textContent = assets.css;
  const body = createElement("button", "biliskip-pet-body", host);
  body.type = "button";
  body.setAttribute("aria-label", "BiliSkip 小宠物：点击摸头、拖动或查看状态");
  const portrait = createElement("span", "biliskip-pet-portrait", body);
  const image = createElement("img", "biliskip-pet-image", portrait);
  image.src = assets.image;
  image.alt = "";
  image.draggable = false;
  const bubble = createElement("div", "biliskip-pet-bubble", host);
  bubble.hidden = true;
  bubble.setAttribute("role", "status");
  bubble.setAttribute("aria-live", "polite");
  // The bubble is a repository-owned SVG; dynamic status strings use textContent below.
  bubble.innerHTML = assets.bubble;
  const content = createElement("div", "biliskip-pet-bubble-content", bubble);
  const title = createElement("strong", "biliskip-pet-title", content);
  const open = createElement("button", "biliskip-pet-open", content);
  open.type = "button";
  const panelIcon = createElement("span", "biliskip-pet-panel-icon", open);
  panelIcon.setAttribute("aria-hidden", "true");
  panelIcon.innerHTML = assets.panelIcon;
  const panelLabel = createElement("span", "biliskip-pet-panel-label", open, "打开面板");
  const hide = createElement("button", "biliskip-pet-hide", host, "×");
  hide.type = "button";
  hide.setAttribute("aria-label", "本页隐藏小宠物，刷新恢复");
  host.prepend(style);
  document.body.append(host);
  return { host, body, image, bubble, content, title, open, panelLabel, hide };
}

export function alignPetBubble(dom: PetDom): void {
  if (dom.host.hidden) {
    return;
  }
  const rect = dom.host.getBoundingClientRect();
  const viewportWidth = availableWidth();
  const width = Math.min(260, Math.max(0, viewportWidth - 24));
  dom.bubble.style.width = `${width}px`;
  // Measure natural text height before constraining very long multiline captions to the viewport.
  dom.content.style.height = "auto";
  const naturalHeight = dom.content.scrollHeight + 4;
  const height = Math.min(
    420,
    Math.max(0, innerHeight - 24),
    Math.max((width * 220) / 300, naturalHeight / 0.43),
  );
  dom.content.style.height = "";
  const scrollable = naturalHeight > height * 0.43;
  dom.content.style.overflowY = scrollable ? "auto" : "";
  dom.content.style.justifyContent = scrollable ? "flex-start" : "";
  dom.bubble.style.height = `${height}px`;
  // Caption direction follows available space, independently of the portrait's mirror setting.
  const rightFits = rect.left + 24 + width <= viewportWidth - 12;
  dom.host.dataset.bubbleSide = rightFits ? "right" : "left";
  const preferred = rightFits ? 24 : rect.width - width - 24;
  const left = Math.max(
    12 - rect.left,
    Math.min(preferred, viewportWidth - 12 - rect.left - width),
  );
  const top = Math.max(
    12 - rect.top,
    Math.min(rect.height - 120 - height, innerHeight - 12 - rect.top - height),
  );
  dom.bubble.style.left = `${left}px`;
  dom.bubble.style.top = `${top}px`;
}
