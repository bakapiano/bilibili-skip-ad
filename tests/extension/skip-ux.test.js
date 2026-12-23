import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { AnalysisService } from "../../extension/lib/service.js";
import { flush, ref } from "./fixtures.js";

function memoryDb() {
  const stores = { records: new Map(), outbox: new Map(), events: new Map() };
  return {
    async get(store, key) {
      return stores[store]?.get(key) ?? null;
    },
    async put(store, value) {
      const idKey = store === "records" ? "key" : "id";
      stores[store].set(value[idKey], structuredClone(value));
    },
    async remove(store, key) {
      stores[store]?.delete(key);
    },
    async all(store) {
      return [...(stores[store]?.values() || [])];
    },
    async log() {},
  };
}

const playerSource = readFileSync(
  new URL("../../extension/player-core.js", import.meta.url),
  "utf8",
);
const timelineSource = readFileSync(
  new URL("../../extension/timeline.js", import.meta.url),
  "utf8",
);
const noticeSource = readFileSync(
  new URL("../../extension/skip-notice.js", import.meta.url),
  "utf8",
);

function loadPlayerApi() {
  const sandbox = { URL };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(playerSource, sandbox);
  return sandbox.BiliSkipPlayer;
}

test("player-core excludes dismissed segments from playback, automatic skip and net duration", () => {
  const P = loadPlayerApi();
  const record = {
    video: { ...ref, cid: 1, duration: 200 },
    segments: [
      { start: 20, end: 50, confidence: 0.96, brand: "品牌A", reason: "恰饭", dismissed: true },
      { start: 100, end: 130, confidence: 0.95, brand: "品牌B", reason: "恰饭", edited: true },
    ],
  };
  assert.equal(P.at(record.segments, 30), undefined);
  assert.equal(P.at(record.segments, 110)?.brand, "品牌B");
  assert.equal(P.automatic(record, record.segments[0], 0.9), false);
  assert.equal(P.automatic(record, record.segments[1], 0.9), true);
  assert.equal(P.decisionLabel(record.segments[0]), "已取消");
  assert.match(P.decisionLabel(record.segments[1]), /已微调/);

  const net = P.netDuration(record, 0.9);
  assert.deepEqual({ ...net }, { total: 200, skipped: 30, net: 170 });
  assert.equal(P.formatClock(net.net), "02:50");
  assert.equal(P.formatClock(3665), "1:01:05");
});

test("AnalysisService.updateSegments persists dismiss, restore, edit and manual add locally", async () => {
  const db = memoryDb();
  const initialRecord = {
    key: "k1",
    video_key: `${ref.bvid}:p1:1`,
    transcript_sha256: "abc",
    video: { ...ref, cid: 1, duration: 180, title: "测试视频", part: "" },
    source: "shared",
    model: "deepseek-flash",
    promptVersion: "ad-cues-v6-json",
    cueCount: 10,
    elapsedMs: 120,
    createdAt: 1000,
    segments: [{ start: 20, end: 40, brand: "误标品牌", reason: "误判", confidence: 0.95 }],
  };
  await db.put("records", initialRecord);

  const service = new AnalysisService({
    db,
    bili: {},
    model: {},
    shared: {},
    settings: async () => ({}),
  });

  // 1. Dismiss false positive
  const dismissed = await service.updateSegments(ref, { key: "k1", action: "dismiss", index: 0 });
  assert.equal(dismissed.record.segments[0].dismissed, true);
  assert.equal(dismissed.record.localOnly, true);
  assert.equal((await db.get("records", "k1")).segments[0].dismissed, true);

  // 2. Restore segment
  const restored = await service.updateSegments(ref, { key: "k1", action: "restore", index: 0 });
  assert.equal(restored.record.segments[0].dismissed, false);

  // 3. Edit boundaries and optional brand
  const edited = await service.updateSegments(ref, {
    key: "k1",
    action: "edit",
    index: 0,
    start: 22.5,
    end: 44.2,
    brand: "  更正品牌  ",
  });
  assert.equal(edited.record.segments[0].start, 22.5);
  assert.equal(edited.record.segments[0].end, 44.2);
  assert.equal(edited.record.segments[0].brand, "更正品牌");
  assert.equal(edited.record.segments[0].edited, true);
  assert.equal((await db.get("records", "k1")).userModified, true);

  // 4. Add manual segment on an existing record
  const added = await service.updateSegments(ref, {
    key: "k1",
    action: "add",
    start: 90,
    end: 120,
    brand: "漏标恰饭",
  });
  assert.equal(added.record.segments.length, 2);
  assert.equal(added.record.segments[1].manual, true);
  assert.equal(added.record.segments[1].brand, "漏标恰饭");

  // 5. Add manual segment on a fresh video without any prior record
  const freshRef = { bvid: "BV1pFUDBKE8Y", page: 1 };
  const created = await service.updateSegments(freshRef, {
    action: "add",
    start: 10,
    end: 25,
    duration: 120,
    title: "新视频",
  });
  assert.equal(created.record.source, "manual");
  assert.equal(created.record.localOnly, true);
  assert.equal(created.record.segments.length, 1);
  assert.equal(created.record.segments[0].brand, "");
  assert.equal(created.record.segments[0].reason, "用户手动标记");

  // 6. Second add with omitted key appends to existing manual record rather than clobbering
  const longBrand = "A".repeat(60);
  const appended = await service.updateSegments(freshRef, {
    key: "",
    action: "add",
    start: 40.3,
    end: 55.7,
    brand: `  ${longBrand}  `,
    duration: 120,
  });
  assert.equal(appended.record.segments.length, 2);
  assert.equal(appended.record.segments[1].brand.length, 40);

  // 7. Delete single segment then delete last manual segment (removes record from storage)
  const afterOneDelete = await service.updateSegments(freshRef, {
    key: appended.record.key,
    action: "delete",
    index: 0,
  });
  assert.equal(afterOneDelete.record.segments.length, 1);
  assert.equal(afterOneDelete.record.segments[0].start, 40.3);

  const afterLastDelete = await service.updateSegments(freshRef, {
    key: appended.record.key,
    action: "delete",
    index: 0,
  });
  assert.equal(afterLastDelete.record, null);
  assert.equal(await db.get("records", appended.record.key), null);
});

test("Timeline renders hover tooltip and net duration alongside native Bilibili controls", () => {
  const dom = new JSDOM(`
    <div class="bpx-player-container">
      <div class="bpx-player-video-area"><video></video></div>
      <div class="bpx-player-progress-wrap">
        <div class="bpx-player-progress-schedule-wrap"></div>
      </div>
      <div class="bpx-player-ctrl-time">
        <span class="bpx-player-ctrl-time-duration">03:20</span>
      </div>
    </div>
  `);
  const { window } = dom;
  const sandbox = {
    window,
    document: window.document,
    getComputedStyle: window.getComputedStyle.bind(window),
    URL,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(playerSource, sandbox);
  vm.runInNewContext(timelineSource, sandbox);

  const video = window.document.querySelector("video");
  const seekBar = window.document.querySelector(".bpx-player-progress-wrap");
  seekBar.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 10 });

  const timeline = new sandbox.BiliSkipTimeline(window.document);
  const record = {
    key: "k-tip",
    createdAt: 1,
    video: { duration: 200 },
    segments: [{ start: 50, end: 100, brand: "测试品牌", confidence: 0.97 }],
  };
  timeline.sync(record, video, record.segments, { total: 200, skipped: 50, net: 150 });

  const netEl = window.document.querySelector(".biliskip-net-duration");
  assert.ok(netEl);
  assert.equal(netEl.textContent, "(02:30)");

  const tip = window.document.querySelector(".biliskip-timeline-tooltip");
  assert.ok(tip);
  seekBar.dispatchEvent(new window.MouseEvent("mousemove", { clientX: 75, bubbles: true }));
  assert.equal(tip.style.display, "block");
  assert.match(tip.textContent, /测试品牌/);

  seekBar.dispatchEvent(new window.MouseEvent("mouseleave", { bubbles: true }));
  assert.equal(tip.style.display, "none");

  timeline.clear();
  assert.equal(window.document.querySelector(".biliskip-net-duration"), null);
  dom.window.close();
});

test("BiliSkipNotice renders skipped toast with dismiss/undo and responds to player hotkeys", async () => {
  const dom = new JSDOM(`
    <div class="bpx-player-container">
      <div class="bpx-player-video-area"><video></video></div>
    </div>
  `);
  const { window } = dom;
  const video = window.document.querySelector("video");
  video.getBoundingClientRect = () => ({ width: 800, height: 450 });

  let capturedShadow = null;
  const origAttachShadow = window.HTMLElement.prototype.attachShadow;
  window.HTMLElement.prototype.attachShadow = function (init) {
    capturedShadow = origAttachShadow.call(this, init);
    return capturedShadow;
  };
  const keyListeners = [];
  const origDocAdd = window.document.addEventListener.bind(window.document);
  window.document.addEventListener = (type, fn, opts) => {
    if (type === "keydown") {
      keyListeners.push(fn);
    }
    return origDocAdd(type, fn, opts);
  };
  const clickMap = new WeakMap();
  const origElAdd = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (type === "click") {
      if (!clickMap.has(this)) {
        clickMap.set(this, []);
      }
      clickMap.get(this).push(fn);
    }
    return origElAdd.call(this, type, fn, opts);
  };
  const trustedClick = (el) => {
    for (const fn of clickMap.get(el) || []) {
      fn({ isTrusted: true, stopPropagation() {}, preventDefault() {} });
    }
  };

  const sandbox = {
    window,
    document: window.document,
    getComputedStyle: window.getComputedStyle.bind(window),
    AbortController: window.AbortController,
    URL,
    setInterval,
    clearInterval,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(playerSource, sandbox);
  vm.runInNewContext(noticeSource, sandbox);

  let listener = null;
  const actions = [];
  let optionsOpened = 0;
  const notice = sandbox.BiliSkipNotice({
    observe(fn) {
      listener = fn;
      return () => {};
    },
    control(payload) {
      actions.push(payload);
    },
    openOptions() {
      optionsOpened += 1;
    },
  });

  const fireKey = (init) => {
    for (const fn of keyListeners) {
      fn({
        isTrusted: true,
        defaultPrevented: false,
        key: "",
        code: "",
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: window.document.body,
        preventDefault() {},
        stopPropagation() {},
        ...init,
      });
    }
  };

  // 1. Trigger skipped state -> verify single "不是广告" button, countdown pill, pin toggle & Backspace dismiss
  listener({
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "rec:1",
    stage: "ready",
    settings: { autoSkip: true, shortcutsEnabled: true },
    player: {
      ready: true,
      canUndo: true,
      lastSkip: {
        id: 1,
        index: 1,
        indices: [0, 1],
        brand: "2 段广告",
        start: 156,
        end: 368,
        seconds: 212,
      },
    },
  });
  await flush();
  assert.ok(capturedShadow);
  assert.equal(capturedShadow.querySelector(".notice-primary-btn"), null);
  const secondaryBtn = capturedShadow.querySelector(".notice-secondary-btn");
  const timerBtn = capturedShadow.querySelector(".notice-timer");
  assert.equal(secondaryBtn.textContent, "不是广告⌫");
  assert.equal(timerBtn.textContent, "4s");

  // Click countdown pill to pin/stop, click again to resume
  trustedClick(timerBtn);
  assert.equal(timerBtn.dataset.state, "stopped");
  trustedClick(timerBtn);
  assert.equal(timerBtn.dataset.state, "running");

  // Close toast first (simulating 4s expiration), then Backspace still triggers chained dismiss & flash pill
  trustedClick(capturedShadow.querySelector(".notice-close"));
  assert.equal(capturedShadow.querySelector(".notice-card"), null);
  fireKey({ key: "Backspace", code: "Backspace" });
  assert.equal(actions.at(-1)?.action, "dismiss");
  assert.equal(actions.at(-1)?.seekBack, true);
  assert.deepEqual(actions.at(-1)?.indices, [0, 1]);
  assert.equal(capturedShadow.querySelector(".notice-card")?.dataset.mode, "flash");
  assert.match(
    capturedShadow.querySelector(".notice-title")?.textContent || "",
    /已标记不是广告并跳回/,
  );

  // Shift+S toggles autoSkip even without any active ad card
  fireKey({ key: "S", code: "KeyS", shiftKey: true });
  assert.equal(actions.at(-1)?.action, "toggle");
  assert.match(capturedShadow.querySelector(".notice-title")?.textContent || "", /已暂停自动跳过/);

  // 2. Trigger new skip with custom dismiss shortcut -> verify keycap and keyboard dismiss
  listener({
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "rec:1",
    stage: "ready",
    settings: {
      autoSkip: true,
      shortcutsEnabled: true,
      shortcuts: {
        skip: "Enter",
        dismiss: "Alt+D",
        toggleAutoSkip: "Shift+S",
        markToggle: ";",
      },
    },
    player: {
      ready: true,
      canUndo: true,
      lastSkip: {
        id: 2,
        index: 0,
        indices: [0],
        brand: "误标品牌",
        start: 20,
        end: 50,
        seconds: 30,
      },
    },
  });
  assert.equal(capturedShadow.querySelector(".notice-primary-btn"), null);
  assert.equal(capturedShadow.querySelector(".notice-secondary-btn").textContent, "不是广告⌥D");
  fireKey({ key: "d", code: "KeyD", altKey: true });
  assert.equal(actions.at(-1)?.action, "dismiss");
  assert.equal(actions.at(-1)?.seekBack, true);

  // 3. Trigger manual-visit segment state -> verify remaining media seconds & shortcutsEnabled=false
  Object.defineProperty(video, "currentTime", { value: 25, configurable: true });
  Object.defineProperty(video, "playbackRate", { value: 1, configurable: true });
  Object.defineProperty(video, "paused", { value: false, configurable: true });
  listener({
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "rec:1",
    stage: "ready",
    settings: { autoSkip: false, shortcutsEnabled: true },
    player: {
      ready: true,
      canUndo: false,
      lastSkip: null,
      activeSegment: { index: 0, brand: "某品牌", start: 20, end: 50 },
    },
  });
  // Clear flash from previous dismiss so segment card renders immediately
  fireKey({ key: "Escape", code: "Escape" });
  assert.equal(capturedShadow.querySelector(".notice-title").textContent, "某品牌");
  assert.equal(capturedShadow.querySelector(".notice-primary-btn").textContent, "跳过广告↵");
  assert.equal(capturedShadow.querySelector(".notice-timer").textContent, "25s");

  // Dismiss segment card, then Enter still skips active segment
  trustedClick(capturedShadow.querySelector(".notice-close"));
  fireKey({ key: "Enter", code: "Enter" });
  assert.equal(actions.at(-1)?.action, "skip");

  // When shortcutsEnabled is false, hotkeys are ignored and keycaps hidden
  const countBefore = actions.length;
  listener({
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "rec:2",
    stage: "ready",
    settings: { autoSkip: false, shortcutsEnabled: false },
    player: {
      ready: true,
      canUndo: false,
      lastSkip: null,
      activeSegment: { index: 0, brand: "某品牌", start: 20, end: 50 },
    },
  });
  assert.equal(capturedShadow.querySelector(".notice-primary-btn").textContent, "跳过广告");
  fireKey({ key: "Enter", code: "Enter" });
  assert.equal(actions.length, countBefore);

  // 4. Trigger GATEWAY_PERMISSION error -> verify openOptions action
  listener({
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "",
    stage: "error",
    errorCode: "GATEWAY_PERMISSION",
    player: { ready: false, canUndo: false, lastSkip: null },
  });
  const authBtn = capturedShadow.querySelector(".notice-primary-btn");
  assert.equal(authBtn.textContent, "打开设置授权");
  assert.equal(capturedShadow.querySelector(".notice-timer"), null);
  trustedClick(authBtn);
  assert.equal(optionsOpened, 1);

  notice.destroy();
  dom.window.close();
});
