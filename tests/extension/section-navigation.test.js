import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { bindSectionNavigation } from "../../extension/lib/section-navigation.js";
import { validateSettings } from "../../extension/lib/core.js";
import { publicSettings } from "../../extension/lib/messaging.js";
import { mountSettingsApp } from "../../extension/settings-ui.js";

const legacyIds = [
  "general-section",
  "model-section",
  "assist-section",
  "pet-section",
  "cache-section",
];

function legacyScrollFixture(t) {
  // Deterministic scroll geometry for bindSectionNavigation unit coverage.
  const dom = new JSDOM(
    `<!doctype html><body>
      <div class="save-bar"></div>
      <nav id="settings-nav">${legacyIds.map((id) => `<a href="#${id}">${id}</a>`).join("")}</nav>
      ${legacyIds.map((id) => `<section id="${id}" tabindex="-1"></section>`).join("")}
    </body>`,
    {
      url: "https://example.test/options.html",
      pretendToBeVisual: true,
    },
  );
  const { window } = dom;
  const { document } = window;
  const nav = document.getElementById("settings-nav");
  let offset = 0;
  let observe;
  let disconnected = false;
  let nextFrame = 0;
  const frames = new Map();
  window.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => frames.delete(id);
  window.ResizeObserver = class {
    constructor(callback) {
      observe = callback;
    }
    observe() {}
    disconnect() {
      disconnected = true;
    }
  };
  Object.defineProperty(window, "scrollY", { get: () => offset });
  Object.defineProperty(window, "innerHeight", { value: 600 });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 3000 });
  document.querySelector(".save-bar").getBoundingClientRect = () => ({ bottom: 52 });
  legacyIds.forEach((id, index) => {
    const section = document.getElementById(id);
    section.style.scrollMarginTop = "84px";
    section.getBoundingClientRect = () => ({ top: 160 + index * 500 - offset });
  });
  const stop = bindSectionNavigation(nav);
  t.after(() => {
    stop();
    window.close();
  });
  const flush = () => {
    const tasks = [...frames.values()];
    frames.clear();
    for (const task of tasks) {
      task();
    }
  };
  const scroll = (value) => {
    offset = value;
    window.dispatchEvent(new window.Event("scroll"));
  };
  return {
    nav,
    window,
    frames,
    flush,
    scroll,
    stop,
    observe: () => observe(),
    disconnected: () => disconnected,
  };
}

test("unified settings navigation orders five sections by importance with logo and switches", (t) => {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => {
    globalThis.document = prevDoc;
    dom.window.close();
  });
  const app = mountSettingsApp(dom.window.document.getElementById("app"), {
    mode: "page",
    loadSettings: async () => publicSettings(validateSettings()),
    saveSettings: async () => publicSettings(validateSettings()),
  });
  t.after(() => app.destroy());

  const { document } = dom.window;
  const nav = document.getElementById("settings-nav");
  const buttons = [...nav.querySelectorAll("button")];
  assert.deepEqual(
    buttons.map((btn) => btn.id),
    ["nav-general", "nav-model", "nav-shared", "nav-asr", "nav-cache", "nav-pet"],
  );
  assert.deepEqual(
    buttons.map((btn) => btn.textContent.trim()),
    ["常规与跳过", "AI 模型", "共享缓存", "语音转写", "本地记录", "桌宠挂件"],
  );
  assert.equal(buttons[0].getAttribute("aria-current"), "page");
  assert.equal(document.getElementById("general-section").hidden, false);
  assert.equal(document.getElementById("model-section").hidden, true);
  assert.ok(document.querySelector(".bs-brand img.bs-brand-logo"));
  assert.equal(document.querySelector(".bs-pane-title").textContent, "常规与跳过");
  for (const input of document.querySelectorAll(".bs-switch")) {
    assert.equal(input.getAttribute("role"), "switch");
  }
});

test("section scroll helper follows scrolling, anchor landing positions and the final section", (t) => {
  const f = legacyScrollFixture(t);
  const selected = () => f.nav.querySelector('[aria-current="location"]').hash;
  assert.equal(selected(), "#general-section");
  f.scroll(160 + 500 - 84);
  f.flush();
  assert.equal(selected(), "#model-section");
  assert.equal(f.nav.querySelectorAll("[aria-current]").length, 1);
  f.scroll(1650);
  f.flush();
  assert.equal(selected(), "#pet-section");
  f.scroll(2400);
  f.flush();
  assert.equal(selected(), "#cache-section");
  f.scroll(0);
  f.flush();
  assert.equal(selected(), "#general-section");
});

test("scroll updates are frame-batched and listeners stop on settings-page cleanup", (t) => {
  const f = legacyScrollFixture(t);
  f.scroll(600);
  f.scroll(700);
  f.window.dispatchEvent(new f.window.Event("resize"));
  f.window.dispatchEvent(new f.window.Event("hashchange"));
  f.observe();
  assert.equal(f.frames.size, 1);
  f.stop();
  assert.equal(f.frames.size, 0);
  assert.equal(f.disconnected(), true);
  f.scroll(1200);
  assert.equal(f.frames.size, 0);
});
