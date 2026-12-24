import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { DEFAULT_SETTINGS } from "../../extension/lib/constants.js";
import { flush, ref } from "./fixtures.js";

const [playerCoreJs, timelineJs, controllerJs, skipNoticeJs] = await Promise.all(
  ["player-core.js", "timeline.js", "content-controller.js", "skip-notice.js"].map((name) =>
    readFile(new URL(`../../extension/${name}`, import.meta.url), "utf8"),
  ),
);

function createNoticeFixture(t, { controlImpl } = {}) {
  // Synthetic Bilibili player DOM for testing SkipNoticeController keyboard & drawer guards.
  const dom = new JSDOM(
    '<body><div class="bpx-player-container"><div class="bpx-player-video-area"><video></video></div></div></body>',
    {
      url: `https://www.bilibili.com/video/${ref.bvid}/`,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  const { window } = dom;
  const { document } = window;
  const video = document.querySelector("video");
  video.getBoundingClientRect = () => ({ width: 720, height: 405 });
  Object.defineProperty(video, "currentTime", { value: 25, writable: true, configurable: true });
  Object.defineProperty(video, "paused", { value: false, writable: true, configurable: true });
  Object.defineProperty(video, "playbackRate", { value: 1, writable: true, configurable: true });

  const shadows = new Map();
  const originalShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    const root = originalShadow.call(this, options);
    shadows.set(this, root);
    return root;
  };
  const keyListeners = [];
  const originalAdd = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (type, callback, options) {
    if (this === document && type === "keydown") {
      keyListeners.push(callback);
    }
    return originalAdd.call(this, type, callback, options);
  };

  window.eval(playerCoreJs);
  window.eval(skipNoticeJs);

  let listener = null;
  const calls = [];
  const notice = window.BiliSkipNotice({
    observe(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    control(payload) {
      calls.push(payload);
      if (controlImpl) {
        return controlImpl(payload);
      }
      return undefined;
    },
  });
  t.after(() => {
    notice.destroy();
    dom.window.close();
  });

  const emitSnapshot = (snap) => {
    listener?.(snap);
  };
  const noticeShadow = () => shadows.get(document.getElementById("biliskip-skip-notice"));
  const pressKey = (props = {}) => {
    let prevented = false;
    let stopped = false;
    const event = {
      isTrusted: true,
      defaultPrevented: false,
      key: "",
      code: "",
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: document.body,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      ...props,
    };
    for (const cb of [...keyListeners]) {
      cb(event);
    }
    return { prevented, stopped };
  };

  return { window, document, calls, emitSnapshot, noticeShadow, pressKey };
}

function baseSnapshot(overrides = {}) {
  return {
    video: { bvid: ref.bvid, page: 1, route: `${ref.bvid}:p1` },
    recordToken: "rec-key:1000",
    stage: "ready",
    editingMode: false,
    settings: { ...DEFAULT_SETTINGS, autoSkip: false, shortcutsEnabled: true },
    player: {
      ready: true,
      canSkip: true,
      canUndo: false,
      lastSkip: null,
      activeSegment: { index: 0, start: 20, end: 40, brand: "测试品牌", automatic: true },
      currentTime: 25,
      duration: 120,
      paused: false,
      editingMode: false,
    },
    ...overrides,
  };
}

test("shortcuts work while video drawer is open, while Escape stays yielded to drawer", (t) => {
  const f = createNoticeFixture(t);
  const drawer = f.document.createElement("div");
  drawer.id = "biliskip-extension-panel";
  drawer.dataset.view = "video";
  f.document.body.append(drawer);

  f.emitSnapshot(baseSnapshot());
  const card = f.noticeShadow()?.querySelector(".notice-card");
  assert.equal(card?.dataset.mode, "segment");

  // Enter skips active ad even while video drawer is open.
  const enterRes = f.pressKey({ key: "Enter", code: "Enter" });
  assert.equal(enterRes.prevented, true);
  assert.equal(enterRes.stopped, true);
  assert.equal(f.calls.at(-1)?.action, "skip");

  // Shift+S toggles autoSkip and renders flash notice even while video drawer is open.
  const toggleRes = f.pressKey({ key: "S", code: "KeyS", shiftKey: true });
  assert.equal(toggleRes.prevented, true);
  assert.equal(f.calls.at(-1)?.action, "toggle");
  assert.match(f.noticeShadow()?.querySelector(".notice-title")?.textContent || "", /自动跳过/);

  // Escape does NOT close the notice card when the drawer is open (drawer owns Escape).
  const escRes = f.pressKey({ key: "Escape", code: "Escape" });
  assert.equal(escRes.prevented, false);
  assert.ok(f.noticeShadow()?.querySelector(".notice-card"));
});

test("shortcuts are suppressed when drawer is in settings view, input focused, recording, or button Enter", (t) => {
  const f = createNoticeFixture(t);
  const drawer = f.document.createElement("div");
  drawer.id = "biliskip-userscript-panel";
  drawer.dataset.view = "settings";
  f.document.body.append(drawer);
  f.emitSnapshot(baseSnapshot());

  // Settings view blocks all player shortcuts.
  assert.equal(f.pressKey({ key: "Enter", code: "Enter" }).prevented, false);
  assert.equal(f.pressKey({ key: "Backspace", code: "Backspace" }).prevented, false);
  assert.equal(f.pressKey({ key: "S", code: "KeyS", shiftKey: true }).prevented, false);
  assert.equal(f.calls.length, 0);

  // Input focus inside closed drawer blocks shortcuts.
  drawer.dataset.view = "video";
  drawer.dataset.inputFocused = "true";
  assert.equal(f.pressKey({ key: "Enter", code: "Enter" }).prevented, false);
  assert.equal(f.calls.length, 0);

  // Shortcut recording inside drawer blocks shortcuts.
  drawer.dataset.inputFocused = "";
  drawer.dataset.shortcutRecording = "true";
  assert.equal(f.pressKey({ key: "S", code: "KeyS", shiftKey: true }).prevented, false);
  assert.equal(f.calls.length, 0);

  // Keyboard-focused drawer button keeps Enter for button activation.
  drawer.dataset.shortcutRecording = "";
  drawer.dataset.interactiveFocused = "true";
  assert.equal(f.pressKey({ key: "Enter", code: "Enter", target: drawer }).prevented, false);
  assert.equal(f.calls.length, 0);
  // Once target is back on the video/body, Enter works again.
  assert.equal(
    f.pressKey({ key: "Enter", code: "Enter", target: f.document.body }).prevented,
    true,
  );
  assert.equal(f.calls.at(-1)?.action, "skip");
});

test("dismiss and toggle shortcuts do not show false flash toast when control throws BUSY", (t) => {
  const f = createNoticeFixture(t, {
    controlImpl() {
      throw Object.assign(new Error("当前任务正在进行，请稍后操作。"), { code: "BUSY" });
    },
  });
  f.emitSnapshot(baseSnapshot());

  f.pressKey({ key: "Backspace", code: "Backspace" });
  assert.equal(f.calls.at(-1)?.action, "dismiss");
  assert.equal(f.noticeShadow()?.querySelector(".notice-card")?.dataset.mode, "segment");

  f.pressKey({ key: "S", code: "KeyS", shiftKey: true });
  assert.equal(f.calls.at(-1)?.action, "toggle");
  assert.equal(f.noticeShadow()?.querySelector(".notice-card")?.dataset.mode, "segment");
});

test("re-analyze exits lingering editingActive from preview and allows skip while analyzing", async (t) => {
  const dom = new JSDOM(
    '<body><div class="bpx-player-container"><video></video><div class="bpx-player-control-bottom-right"></div></div></body>',
    {
      url: `https://www.bilibili.com/video/${ref.bvid}/`,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  const { window } = dom;
  const { document } = window;
  let now = 1000;
  window.Date.now = () => now;
  window.setInterval = () => 1;
  window.clearInterval = () => {};

  const video = document.querySelector("video");
  video.getBoundingClientRect = () => ({ width: 720, height: 405 });
  for (const [key, val] of Object.entries({
    duration: 120,
    currentTime: 25,
    readyState: 4,
    seeking: false,
    paused: false,
    currentSrc: "synthetic",
  })) {
    Object.defineProperty(video, key, { value: val, writable: true, configurable: true });
  }
  video.play = () => Promise.resolve();

  window.eval(playerCoreJs);
  window.eval(timelineJs);
  window.eval(controllerJs);

  const cachedRecord = {
    key: "k-cached",
    source: "local-cache",
    decisionMode: "confirmed",
    createdAt: 1000,
    video: { bvid: ref.bvid, page: 1, cid: 1, duration: 120, title: "T" },
    segments: [{ start: 20, end: 40, brand: "旧广告", reason: "r" }],
  };
  let resolveAnalyze;
  const controller = window.BiliSkipContent({
    hostId: "biliskip-extension-root",
    request(payload) {
      if (payload.type === "GET_PAGE_STATE") {
        return Promise.resolve({
          ok: true,
          data: {
            video: cachedRecord.video,
            record: cachedRecord,
            cueCount: 10,
            settings: { ...DEFAULT_SETTINGS, autoSkip: false, hasKey: true, consent: true },
          },
        });
      }
      if (payload.type === "ANALYZE") {
        return new Promise((resolve) => {
          resolveAnalyze = resolve;
        });
      }
      return Promise.resolve({ ok: true, data: {} });
    },
    subscribe: () => () => {},
  });
  t.after(() => {
    controller.destroy();
    dom.window.close();
  });

  await flush();
  now += 1000;

  // Enter edit mode via preview, then trigger re-analyze.
  const afterPreview = controller.control({
    action: "preview",
    route: `${ref.bvid}:p1`,
    recordToken: "k-cached:1000",
    index: 0,
  });
  assert.equal(afterPreview.editingActive, true);
  const exitSeqBefore = afterPreview.editingExitSeq;

  controller.control({
    action: "analyze",
    route: `${ref.bvid}:p1`,
    recordToken: "k-cached:1000",
  });
  await flush();

  // While analyzing, manual skip shortcut is allowed rather than throwing BUSY.
  video.currentTime = 25;
  assert.doesNotThrow(() => {
    controller.control({
      action: "skip",
      route: `${ref.bvid}:p1`,
      recordToken: "k-cached:1000",
    });
  });
  assert.ok(video.currentTime >= 40);

  // When re-analyze finishes with a new record, lingering editingActive clears cleanly.
  resolveAnalyze({
    ok: true,
    data: {
      video: cachedRecord.video,
      record: {
        ...cachedRecord,
        key: "k-fresh",
        source: "deepseek",
        createdAt: 2000,
        segments: [{ start: 50, end: 70, brand: "新广告", reason: "r" }],
      },
      cueCount: 10,
      settings: { ...DEFAULT_SETTINGS, autoSkip: false, hasKey: true, consent: true },
    },
  });
  await flush();

  const settled = controller.control({ action: "state" });
  assert.equal(settled.editingActive, false);
  assert.equal(settled.editingMode, false);
  assert.equal(settled.editingExitSeq, exitSeqBefore + 1);
});
