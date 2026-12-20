// Minimal deterministic DOM for the real options/popup scripts; no live Chrome APIs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { sharedOrigin } from "../../extension/lib/core.js";
import { gatewayConfig, gatewayHostPattern } from "../../extension/lib/gateway.js";
import { bindGatewayPicker } from "../../extension/lib/gateway-picker.js";
import { bindGatewayAutosave } from "../../extension/lib/gateway-autosave.js";
import { bindModelSettings } from "../../extension/lib/model-settings.js";
import { modelSource } from "../../extension/lib/asr-config.js";
import { createAutoSave } from "../../extension/lib/auto-save.js";

const panelUiSource = () =>
  readFileSync(new URL("../../extension/panel-ui.js", import.meta.url), "utf8");

// The popup page only ships <div id="app">; the Preact <PanelApp /> skeleton supplies its ids.
export function panelSkeletonHtml() {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', {
    runScripts: "outside-only",
  });
  try {
    dom.window.eval(panelUiSource());
    const app = dom.window.document.getElementById("app");
    dom.window.BiliSkipPanelUi.renderSkeleton(app);
    return app.innerHTML;
  } finally {
    dom.window.close();
  }
}

export function uiFixture(name, chrome, extras = {}) {
  const html =
    name === "popup"
      ? panelSkeletonHtml()
      : readFileSync(new URL(`../../extension/${name}.html`, import.meta.url), "utf8");
  class Element {
    constructor(tag = "div") {
      this.tag = tag;
      this.ownerDocument = { createElement: (tag) => new Element(tag) };
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.events = new Map();
      this.disabled = false;
      this.hidden = false;
      this.checked = false;
      this.value = "";
      this.textContent = "";
      this.classList = { toggle() {} };
    }
    get textContent() {
      return this._text || this.children.map((child) => child.textContent).join("");
    }
    set textContent(value) {
      this._text = value === null || value === undefined ? "" : String(value);
      this.children = [];
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this._text = "";
      this.children = children;
    }
    addEventListener(type, fn) {
      this.events.set(type, [...(this.events.get(type) || []), fn]);
    }
    setAttribute(name, value) {
      this[name] = String(value);
    }
    checkValidity() {
      if (this.type !== "number") {
        return true;
      }
      const number = Number(this.value);
      return (
        String(this.value).trim() !== "" &&
        Number.isFinite(number) &&
        number >= this.min &&
        number <= this.max
      );
    }
    async emit(type, isTrusted = true) {
      if (type === "click" && (this.disabled || this.hidden)) {
        return;
      }
      for (const fn of this.events.get(type) || []) {
        await fn({ isTrusted, preventDefault() {} });
      }
    }
  }
  const elements = new Map();
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const element = new Element(match[1]);
    element.disabled = /\bdisabled\b/.test(match[0]);
    element.hidden = /\bhidden\b/.test(match[0]);
    element.type = match[0].match(/\btype="([^"]+)"/)?.[1];
    element.min = Number(match[0].match(/\bmin="([^"]+)"/)?.[1] ?? -Infinity);
    element.max = Number(match[0].match(/\bmax="([^"]+)"/)?.[1] ?? Infinity);
    elements.set(match[2], element);
  }
  const get = (id) => {
    assert.ok(elements.has(id), `Unknown HTML id: ${id}`);
    return elements.get(id);
  };
  const walk = (element) => [element, ...(element.children || []).flatMap(walk)];
  const all = () => [...elements.values()].flatMap(walk);
  const events = new Map();
  let interval;
  const sandbox = {
    chrome,
    sharedOrigin,
    gatewayConfig,
    bindGatewayPicker,
    bindGatewayAutosave,
    gatewayHostPattern,
    bindModelSettings,
    modelSource,
    createAutoSave,
    // Navigation owns real DOM geometry; section-navigation.test.js covers that binding.
    bindSectionNavigation: () => () => {},
    // Pet DOM/crop behavior has a full JSDOM suite in pet-settings.test.js.
    bindPetSettings: () => ({ load() {}, destroy() {} }),
    // Deterministic cache stand-in: ordinary options tests perform no model downloads.
    AsrModelCache: class {
      async status() {
        return { cached: false, bytes: 239233841 };
      }
    },
    URL,
    Blob,
    confirm: () => true,
    setTimeout,
    setInterval: (fn) => {
      interval = fn;
      return 1;
    },
    clearInterval: () => {
      interval = null;
    },
    window: {
      addEventListener(type, fn) {
        if (!events.has(type)) {
          events.set(type, []);
        }
        events.get(type).push(fn);
      },
    },
    document: {
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createElementNS: (_ns, tag) => new Element(tag),
      createTextNode: (text) => ({ textContent: String(text), children: [], dataset: {} }),
      querySelectorAll: (selector) => {
        assert.equal(selector, "[data-segment-action]");
        return all().filter((element) => element.dataset.segmentAction);
      },
    },
  };
  Object.assign(sandbox, extras);
  vm.createContext(sandbox);
  vm.runInContext(
    readFileSync(new URL("../../extension/player-core.js", import.meta.url), "utf8"),
    sandbox,
  );
  const source = readFileSync(new URL(`../../extension/${name}.js`, import.meta.url), "utf8");
  if (name === "popup") {
    vm.runInContext(panelUiSource(), sandbox);
  }
  vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), sandbox);
  return {
    get,
    all,
    poll: () => interval?.(),
    close: () => events.get("pagehide")?.forEach((fn) => fn()),
    sandbox,
  };
}
