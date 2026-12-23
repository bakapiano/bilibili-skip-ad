// Deterministic DOM/unit harness. Real Chrome E2E is tracked separately.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { flush, deferred, ref } from "./fixtures.js";

const playerSource = readFileSync(
  new URL("../../extension/player-core.js", import.meta.url),
  "utf8",
);
const contentSource = readFileSync(new URL("../../extension/content.js", import.meta.url), "utf8");
const controllerSource = readFileSync(
  new URL("../../extension/content-controller.js", import.meta.url),
  "utf8",
);
const timelineSource = readFileSync(
  new URL("../../extension/timeline.js", import.meta.url),
  "utf8",
);
const sample = () => ({
  key: "sample-key",
  createdAt: 1,
  source: "local-cache",
  cueCount: 4,
  model: "deepseek-flash",
  elapsedMs: 100,
  video: { ...ref, cid: 1, duration: 100 },
  segments: [{ start: 10, end: 20, confidence: 0.98, brand: "测试", reason: "测试赞助" }],
});

function fixture({
  record = sample(),
  settings: initialSettings = {},
  subtitleSource = "bilibili:ai-zh",
  handler,
} = {}) {
  const elements = [];
  const requests = [];
  const listeners = new Set();
  let tick;
  let now = 1000;
  let settings = {
    hasKey: true,
    consent: true,
    autoSkip: false,
    autoAnalyze: false,
    confidenceThreshold: 0.9,
    ...initialSettings,
  };
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.events = new Map();
      this.classList = { add() {}, toggle() {} };
      this.textContent = "";
      elements.push(this);
    }
    append(...nodes) {
      for (const node of nodes) {
        this.children.push(node);
        node.parent = this;
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    setAttribute(name, value) {
      this[name] = value;
    }
    attachShadow() {
      this.shadowRoot = new Element("shadow");
      return this.shadowRoot;
    }
    addEventListener(name, callback) {
      if (!this.events.has(name)) {
        this.events.set(name, new Set());
      }
      this.events.get(name).add(callback);
    }
    removeEventListener(name, callback) {
      this.events.get(name)?.delete(callback);
    }
    emit(name, event = {}) {
      for (const callback of this.events.get(name) || []) {
        callback(event);
      }
    }
    click(isTrusted = true) {
      if (!this.disabled) {
        this.emit("click", { isTrusted });
      }
    }
    getBoundingClientRect() {
      return { width: 640, height: 360 };
    }
    closest() {
      return null;
    }
    remove() {
      if (this.parent) {
        this.parent.children = this.parent.children.filter((node) => node !== this);
      }
    }
  }
  const video = new Element("video");
  Object.assign(video, {
    duration: 100,
    readyState: 4,
    currentSrc: "media-a",
    currentTime: 12,
    paused: false,
    seeking: false,
  });
  const body = new Element("body");
  const document = new Element("document");
  Object.assign(document, {
    body,
    visibilityState: "visible",
    createElement: (tag) => new Element(tag),
    querySelectorAll: () => [video],
  });
  const location = { href: `https://www.bilibili.com/video/${ref.bvid}/` };
  const chrome = {
    runtime: {
      id: "extension",
      getURL: (path) => `chrome-extension://extension/${path}`,
      onMessage: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
      async sendMessage(message) {
        requests.push(message);
        if (handler) {
          const result = await handler(message);
          if (result !== undefined) {
            return result;
          }
        }
        if (message.type === "SET_AUTO_SKIP") {
          settings = { ...settings, autoSkip: message.enabled };
          return { ok: true, data: settings };
        }
        return { ok: true, data: { record, cueCount: 4, subtitleSource, settings } };
      },
    },
  };
  const sandbox = {
    // Playback-only harness; full drawer mounting is exercised in player-panel.test.js.
    BiliSkipPlayerPanel: () => ({ destroy() {} }),
    window: { addEventListener() {} },
    document,
    location,
    chrome,
    URL,
    AbortController,
    Date: { now: () => now },
    setTimeout,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(playerSource, sandbox);
  vm.runInContext(timelineSource, sandbox);
  const markerCalls = [];
  // Observe the controller's selected subset; timeline DOM layout is tested separately.
  const nativeSync = sandbox.BiliSkipTimeline.prototype.sync;
  sandbox.BiliSkipTimeline.prototype.sync = function (...args) {
    markerCalls.push(args);
    return nativeSync.apply(this, args);
  };
  vm.runInContext(controllerSource, sandbox);
  vm.runInContext(contentSource, sandbox);
  const control = (
    data,
    sender = { id: chrome.runtime.id, url: chrome.runtime.getURL("popup.html") },
  ) => {
    let response;
    for (const listener of listeners) {
      listener({ type: "BILISKIP_CONTROL", ...data }, sender, (value) => {
        response = value;
      });
    }
    return response;
  };
  const snapshot = () => control({ action: "state" }).data;
  // Named command helpers keep the playback regressions readable. The actual popup
  // DOM and trusted-click handlers have their own UI integration tests.
  const commandButton = (label) => {
    const state = snapshot();
    const setup = !state.settings.hasKey || !state.settings.consent;
    const actions = {
      [setup
        ? state.settings.sharedRead
          ? state.asrRequired
            ? "转写并查询共享缓存"
            : "查询共享缓存"
          : "读取本地缓存"
        : state.record
          ? "重新分析（再次计费）"
          : "分析当前视频"]: ["analyze", state.busy],
      读取缓存: ["refresh", state.busy],
      读取线上缓存: ["online", state.busy || !state.settings.sharedRead],
      [state.settings.autoSkip ? "自动跳过：开" : "开启自动跳过"]: ["toggle", state.busy],
      跳过当前广告: ["skip", !state.player.canSkip],
      撤销跳过: ["undo", !state.player.canUndo],
      "试听第 1 段边界": ["preview", !state.player.ready],
      "跳至第 1 段结束": ["jump", !state.player.ready],
    };
    const command = actions[label];
    if (!command) {
      return undefined;
    }
    return {
      disabled: command[1],
      click(trusted = true) {
        if (!command[1]) {
          control(
            {
              action: command[0],
              route: state.video.route,
              recordToken: state.recordToken,
              index: 0,
            },
            trusted ? undefined : { id: "web-page" },
          );
        }
      },
    };
  };
  return {
    video,
    document,
    location,
    requests,
    sandbox,
    control,
    snapshot,
    markerCalls,
    host: elements.find((e) => e.id === "biliskip-extension-root"),
    button: commandButton,
    tick: (advance = 1000) => {
      now += advance;
      tick();
    },
    setRecord: (value) => {
      record = value;
    },
    externalSeek(time) {
      video.currentTime = time;
      video.seeking = true;
      video.emit("seeking");
      video.seeking = false;
      video.emit("seeked");
    },
    finishInternalSeek() {
      video.seeking = true;
      video.emit("seeking");
      video.seeking = false;
      video.emit("seeked");
    },
    broadcast(data) {
      for (const listener of listeners) {
        listener(data, { id: chrome.runtime.id }, () => {});
      }
    },
  };
}
async function ready(options) {
  const f = fixture(options);
  await flush();
  f.tick();
  return f;
}

test("settings readiness waits for a settings payload and survives video route changes", async () => {
  const pending = deferred();
  const f = fixture({ handler: () => pending.promise });
  assert.equal(f.snapshot().settingsReady, false);
  f.broadcast({ type: "BILISKIP_PROGRESS", route: f.snapshot().video.route, message: "测试进度" });
  assert.equal(f.snapshot().settingsReady, false);
  pending.resolve({ ok: true, data: { cueCount: 0 } });
  await flush();
  assert.equal(f.snapshot().settingsReady, false);
  f.broadcast({ type: "BILISKIP_SETTINGS", settings: { petEnabled: true, petMirror: true } });
  assert.equal(f.snapshot().settingsReady, true);
  assert.equal(f.snapshot().settings.petMirror, true);
  f.location.href += "?p=2";
  f.tick();
  assert.equal(f.snapshot().settingsReady, true);
  assert.equal(f.snapshot().settings.petMirror, true);
});

test("hidden controller exposes the selected subtitle language without adding a page panel", async () => {
  for (const record of [null, sample()]) {
    const f = await ready({ record, subtitleSource: "bilibili:en" });
    assert.equal(f.host.dataset.subtitleSource, "bilibili:en");
    assert.equal(f.host.hidden, true);
    assert.equal(f.host.children.length, 0);
    assert.equal(f.snapshot().subtitleSource, "bilibili:en");
    const labels = f.sandbox.BiliSkipPlayer;
    assert.equal(labels.subtitleLabel("bilibili:ai-zh"), "字幕：中文（AI）");
    assert.equal(labels.subtitleLabel("bilibili:ja"), "字幕：日文");
    assert.equal(labels.subtitleLabel("bilibili:fr"), "字幕：fr");
    assert.equal(labels.subtitleLabel(undefined), "");
    f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
    f.tick();
    assert.equal(f.host.dataset.subtitleSource, "", "route change clears the previous language");
  }
});

test("explicit online cache button passes refresh intent and honors the shared-read switch", async () => {
  const f = await ready({ settings: { sharedRead: true } });
  f.button("读取线上缓存").click();
  await flush();
  assert.equal(f.requests.at(-1).type, "GET_PAGE_STATE");
  assert.equal(f.requests.at(-1).preferShared, true);
  const g = await ready({ settings: { sharedRead: false } });
  assert.equal(g.button("读取线上缓存").disabled, true);
});

test("extension preview -> opt-in -> auto skip -> undo -> cache refresh preserves undo", async () => {
  const f = await ready();
  assert.equal(f.video.currentTime, 12);
  f.button("试听第 1 段边界").click();
  assert.equal(f.video.currentTime, 8);
  f.video.currentTime = 12;
  f.button("开启自动跳过").click();
  await flush();
  assert.equal(f.video.currentTime, 20.05);
  assert.equal(f.host.dataset.lastJump, "12.000:20.050");
  f.button("撤销跳过").click();
  assert.equal(f.video.currentTime, 12);
  f.tick();
  assert.equal(f.video.currentTime, 12);
  f.button("读取缓存").click();
  await flush();
  f.tick();
  assert.equal(f.video.currentTime, 12, "same record refresh keeps ignored segments");
  assert.equal(f.host.dataset.lastAction, "undo");
});
test("automatic player honors pause, seeking, confidence and extreme coverage", async () => {
  const f = await ready();
  f.video.paused = true;
  f.button("开启自动跳过").click();
  await flush();
  assert.equal(f.video.currentTime, 12);
  f.video.paused = false;
  f.video.seeking = true;
  f.tick();
  assert.equal(f.video.currentTime, 12);
  f.video.seeking = false;
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
  const low = sample();
  low.segments[0].confidence = 0.7;
  const l = await ready({ record: low, settings: { autoSkip: true } });
  assert.equal(l.video.currentTime, 12);
  const high = sample();
  high.segments[0].end = 90;
  const h = await ready({ record: high, settings: { autoSkip: true } });
  assert.equal(h.video.currentTime, 12);
});

test("timeline eligibility follows threshold, coverage, preview suppression and short exemption", async () => {
  const record = sample();
  record.segments.push({ start: 30, end: 40, confidence: 0.8, brand: "低评分" });
  const f = await ready({ record });
  assert.deepEqual(
    Array.from(f.markerCalls.at(-1)[2], (row) => row.start),
    [10],
  );
  assert.equal(f.snapshot().record.segments.length, 2);
  f.broadcast({
    type: "BILISKIP_SETTINGS",
    settings: { ...f.snapshot().settings, confidenceThreshold: 0.99 },
  });
  assert.equal(f.markerCalls.at(-1)[2].length, 0);
  f.broadcast({
    type: "BILISKIP_SETTINGS",
    settings: { ...f.snapshot().settings, confidenceThreshold: 0.9 },
  });
  assert.equal(f.markerCalls.at(-1)[2].length, 1);
  f.button("试听第 1 段边界").click();
  assert.equal(f.markerCalls.at(-1)[2].length, 0);
  const protectedRecord = sample();
  protectedRecord.segments[0].end = 60;
  const protectedPage = await ready({ record: protectedRecord });
  assert.equal(protectedPage.markerCalls.at(-1)[2].length, 0);
  const exempt = await ready({ settings: { shortVideoExempt: true, shortVideoMinutes: 2 } });
  assert.equal(exempt.markerCalls.at(-1)[2].length, 0);
});
test("untrusted popup commands cannot seek or send analysis", async () => {
  const f = await ready();
  const count = f.requests.length;
  f.button("跳过当前广告").click(false);
  f.button("重新分析（再次计费）").click(false);
  await flush();
  assert.equal(f.video.currentTime, 12);
  assert.equal(f.requests.length, count);
});
test("SPA route change clears prior record and stale async response is discarded", async () => {
  const gate = deferred();
  let calls = 0;
  const f = fixture({
    handler: async (m) => {
      if (m.type !== "GET_PAGE_STATE") {
        return;
      }
      calls++;
      if (calls === 1) {
        return gate.promise;
      }
      return { ok: true, data: { record: null, cueCount: 0, settings: { autoSkip: true } } };
    },
  });
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.tick();
  await flush();
  gate.resolve({
    ok: true,
    data: { record: sample(), settings: { autoSkip: true, confidenceThreshold: 0.9 } },
  });
  await flush();
  f.tick();
  assert.equal(f.video.currentTime, 12);
  assert.equal(f.host.dataset.cacheSource, "");
  assert.equal(f.host.dataset.video, "BV1pFUDBKE8Y:p1");
  f.location.href = "https://www.bilibili.com/";
  f.tick();
  assert.equal(f.host.hidden, true);
  assert.equal(f.snapshot().video, null);
});

test("popup bridge validates origin, route, record identity and segment index", async () => {
  const f = await ready();
  const state = f.snapshot();
  const valid = {
    action: "preview",
    route: state.video.route,
    recordToken: state.recordToken,
    index: 0,
  };
  assert.equal(
    f.control(valid, { id: "extension", url: "https://www.bilibili.com/" }).error.code,
    "SENDER",
  );
  assert.equal(f.control({ ...valid, route: "another-video" }).error.code, "SENDER");
  assert.equal(f.control({ ...valid, recordToken: "old-record" }).error.code, "CACHE");
  assert.equal(f.control({ ...valid, index: -1 }).error.code, "MESSAGE");
  assert.equal(f.video.currentTime, 12);
  assert.equal(f.control(valid).ok, true);
  assert.equal(f.video.currentTime, 8);
});

test("popup polling reuses page state and an accepted analysis outlives its popup", async () => {
  const gate = deferred();
  const f = await ready({
    handler: (message) => (message.type === "ANALYZE" ? gate.promise : undefined),
  });
  const before = f.requests.length;
  for (let index = 0; index < 10; index++) {
    f.snapshot();
  }
  assert.equal(f.requests.length, before);
  const state = f.snapshot();
  const accepted = f.control({
    action: "analyze",
    route: state.video.route,
    recordToken: state.recordToken,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.data.analyzing, true);
  // Stop sending popup messages; the content-script task still owns the model response.
  gate.resolve({
    ok: true,
    data: { record: sample(), settings: state.settings, notice: "已自动上传线上缓存。" },
  });
  await flush();
  assert.equal(f.host.dataset.state, "ready");
  assert.equal(f.snapshot().notice, "已自动上传线上缓存。");
});

test("manual upload retry replaces the previous automatic-upload warning", async () => {
  const f = await ready({
    handler: async (message) => {
      if (message.type === "GET_PAGE_STATE") {
        return {
          ok: true,
          data: {
            record: sample(),
            warning: "自动上传暂未完成",
            settings: { sharedUpload: true, autoSkip: false },
          },
        };
      }
      if (message.type === "UPLOAD") {
        return { ok: true, data: { status: "accepted" } };
      }
    },
  });
  const state = f.snapshot();
  assert.equal(state.warning, "自动上传暂未完成");
  assert.equal(
    f.control({ action: "upload", route: state.video.route, recordToken: state.recordToken }).ok,
    true,
  );
  await flush();
  assert.equal(f.snapshot().warning, "");
  assert.equal(f.snapshot().stage, "ready");
});
test("same media source during SPA transition holds auto seek until new media loads", async () => {
  const f = await ready();
  const next = sample();
  next.video.bvid = "BV1pFUDBKE8Y";
  next.key = "second";
  f.setRecord(next);
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.tick();
  await flush();
  f.button("开启自动跳过").click();
  await flush();
  f.tick();
  assert.equal(f.video.currentTime, 12);
  f.video.currentSrc = "media-b";
  f.video.emit("loadedmetadata");
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
});
test("metadata arriving before the SPA polling tick is associated with the new route", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  f.finishInternalSeek();
  const next = sample();
  next.video.bvid = "BV1WhE1zeEWH";
  next.key = "next";
  f.setRecord(next);
  f.location.href = "https://www.bilibili.com/video/BV1WhE1zeEWH/";
  f.video.currentSrc = "media-b";
  f.video.currentTime = 12;
  f.video.emit("loadedmetadata");
  f.tick();
  await flush();
  f.tick();
  assert.equal(f.host.dataset.video, "BV1WhE1zeEWH:p1");
  assert.equal(f.video.currentTime, 20.05);
});
test("duration mismatch and exclusive segment end prevent accidental seek", async () => {
  const record = sample();
  record.video.duration = 200;
  const f = await ready({ record, settings: { autoSkip: true } });
  assert.equal(f.video.currentTime, 12);
  const g = await ready();
  g.video.currentTime = 20;
  g.button("开启自动跳过").click();
  await flush();
  g.tick();
  assert.equal(g.video.currentTime, 20);
});
test("automatic analysis skips idle hidden tabs but runs when visible or actively playing in background", async () => {
  const f = fixture({ record: null, settings: { autoAnalyze: true } });
  f.document.visibilityState = "hidden";
  f.video.paused = true;
  await flush();
  f.tick();
  assert.equal(f.requests.filter((r) => r.type === "ANALYZE").length, 0);
  f.document.visibilityState = "visible";
  f.document.emit("visibilitychange");
  await flush();
  f.tick();
  assert.equal(f.requests.filter((r) => r.type === "ANALYZE").length, 1);
  assert.equal(f.requests.find((r) => r.type === "ANALYZE").automatic, true);

  // Actively playing background tab (collection auto-next while user is on another tab)
  const bg = fixture({ record: null, settings: { autoAnalyze: true } });
  bg.document.visibilityState = "hidden";
  bg.video.paused = false;
  bg.video.readyState = 4;
  await flush();
  bg.tick();
  assert.equal(bg.requests.filter((r) => r.type === "ANALYZE").length, 1);
  assert.equal(bg.requests.find((r) => r.type === "ANALYZE").automatic, true);
});

test("keyless primary action refreshes shared markers and cached markers still auto-skip", async () => {
  const f = await ready({
    settings: { hasKey: false, consent: false, sharedRead: true, autoSkip: true },
  });
  assert.equal(f.video.currentTime, 20.05);
  f.button("查询共享缓存").click();
  await flush();
  assert.equal(f.requests.at(-1).type, "GET_PAGE_STATE");
  assert.equal(f.requests.at(-1).preferShared, true);
  assert.equal(
    f.requests.some((request) => ["ANALYZE", "OPEN_OPTIONS"].includes(request.type)),
    false,
  );
});

test("keyless ASR is explicitly requested by the cache action and stays dormant during page polling", async () => {
  const settings = {
    hasKey: false,
    consent: false,
    sharedRead: true,
    asrEnabled: true,
    autoAnalyze: true,
  };
  const f = await ready({
    record: null,
    settings,
    handler: async (request) =>
      request.type === "GET_PAGE_STATE"
        ? { ok: true, data: { record: null, cueCount: 0, asrRequired: true, settings } }
        : undefined,
  });
  f.tick();
  assert.equal(f.requests.filter((request) => request.transcribeForCache).length, 0);
  f.button("转写并查询共享缓存").click();
  await flush();
  assert.equal(f.requests.at(-1).type, "GET_PAGE_STATE");
  assert.equal(f.requests.at(-1).transcribeForCache, true);
  assert.equal(
    f.requests.some((request) => ["ANALYZE", "OPEN_OPTIONS"].includes(request.type)),
    false,
  );
});
test("new result version resets suppression and permits applying the updated marker", async () => {
  const f = await ready();
  f.button("开启自动跳过").click();
  await flush();
  f.button("撤销跳过").click();
  const updated = sample();
  updated.createdAt = 2;
  f.setRecord(updated);
  f.button("读取缓存").click();
  await flush();
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
});
test("subtitle error preserves public key status and remains a visible error", async () => {
  const f = await ready({
    handler: async (message) =>
      message.type === "GET_PAGE_STATE"
        ? {
            ok: true,
            data: {
              record: null,
              cueCount: 0,
              error: { code: "BILI_NETWORK", message: "视频元数据接口连接失败" },
              settings: {
                hasKey: true,
                consent: true,
                autoSkip: false,
                autoAnalyze: true,
                confidenceThreshold: 0.9,
              },
            },
          }
        : undefined,
  });
  assert.equal(f.host.dataset.state, "error");
  assert.equal(f.host.dataset.errorCode, "BILI_NETWORK");
  assert.ok(f.button("分析当前视频"));
  assert.equal(f.button("设置 Key 与授权"), undefined);
  assert.equal(f.requests.filter((r) => r.type === "ANALYZE").length, 0);
  assert.equal(f.button("跳过当前广告").disabled, true);
});
test("seeking directly into an ad enters manual-visit mode; natural playback re-entry auto-skips", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  assert.equal(f.video.currentTime, 20.05);
  f.finishInternalSeek();
  // Manually seeking inside the ad stays there instead of bouncing out.
  f.externalSeek(13);
  assert.equal(f.video.currentTime, 13);
  assert.equal(f.snapshot().player.canSkip, true);
  assert.equal(f.snapshot().player.activeSegment?.index, 0);
  // Nudging inside the same ad keeps manual-visit mode.
  f.externalSeek(14);
  assert.equal(f.video.currentTime, 14);
  // Leaving the ad (seeking before start) resets manual-visit, so natural playback auto-skips again.
  f.externalSeek(9);
  assert.equal(f.video.currentTime, 9);
  f.video.currentTime = 11;
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
  f.finishInternalSeek();
  f.button("撤销跳过").click();
  f.finishInternalSeek();
  f.tick();
  assert.equal(f.video.currentTime, 11);
});

test("playback snapshots identify automatic skips, natural re-entries and manual actions", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  const first = f.snapshot().player.lastSkip;
  assert.equal(first.automatic, true);
  assert.equal(first.seconds, 8);
  assert.equal(first.route, f.snapshot().video.route);
  first.seconds = 999;
  assert.equal(f.snapshot().player.lastSkip.seconds, 8, "observers receive a copy");
  f.finishInternalSeek();
  f.externalSeek(8);
  f.video.currentTime = 14;
  f.tick();
  const second = f.snapshot().player.lastSkip;
  assert.ok(second.id > first.id);
  assert.equal(second.automatic, true);
  assert.equal(second.seconds, 6);
  f.finishInternalSeek();
  f.button("撤销跳过").click();
  f.finishInternalSeek();
  assert.equal(f.snapshot().player.lastSkip, null);
  f.button("跳至第 1 段结束").click();
  assert.equal(f.snapshot().player.lastSkip.automatic, false);
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.tick();
  assert.equal(f.snapshot().player.lastSkip, null);
});
test("explicit seek into an ad while paused stays in place and exposes manual skip", async () => {
  const f = fixture({ settings: { autoSkip: true } });
  f.video.paused = true;
  await flush();
  f.tick();
  assert.equal(f.video.currentTime, 12);
  f.externalSeek(14);
  assert.equal(f.video.currentTime, 14);
  assert.equal(f.video.paused, true);
  assert.equal(f.snapshot().player.canSkip, true);
  f.button("跳过当前广告").click();
  assert.equal(f.video.currentTime, 20.05);
  assert.equal(f.video.paused, true);
  f.finishInternalSeek();
  f.button("撤销跳过").click();
  f.finishInternalSeek();
  f.tick();
  assert.equal(f.video.currentTime, 14);
  assert.equal(f.video.paused, true);
});
test("external seeking respects disabled auto mode and low-confidence safeguards", async () => {
  const f = await ready();
  f.externalSeek(14);
  assert.equal(f.video.currentTime, 14);
  const low = sample();
  low.segments[0].confidence = 0.7;
  const g = await ready({ record: low, settings: { autoSkip: true } });
  g.externalSeek(14);
  assert.equal(g.video.currentTime, 14);
});
test("seeking through intermediate drag positions settles without bouncing out of the target ad", async () => {
  const f = fixture({ settings: { autoSkip: true } });
  f.video.paused = true;
  await flush();
  f.tick();
  f.video.currentTime = 11;
  f.video.seeking = true;
  f.video.emit("seeking");
  for (const time of [12, 15, 18]) {
    f.video.currentTime = time;
    f.tick();
    assert.equal(f.video.currentTime, time);
  }
  f.video.seeking = false;
  f.video.emit("seeked");
  assert.equal(f.video.currentTime, 18);
  assert.equal(f.snapshot().player.canSkip, true);
});
test("preview enters edit mode until exited; slow internal undo retains suppression until leaving and re-entering naturally", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  const route = `${ref.bvid}:p1`;
  f.finishInternalSeek();
  f.button("试听第 1 段边界").click();
  f.finishInternalSeek();
  assert.equal(f.snapshot().editingMode, true);
  f.video.currentTime = 12;
  f.tick();
  assert.equal(f.video.currentTime, 12);
  // Scrubbing back before start during edit mode stays suppressed until explicitly exited.
  f.externalSeek(8);
  f.video.currentTime = 14;
  f.tick();
  assert.equal(f.video.currentTime, 14, "scrubbing back during edit mode still suppresses skip");
  // Exiting edit mode clears suppression and resumes normal auto-skip immediately.
  f.control({ action: "SET_EDITING_STATE", route, active: false });
  assert.equal(f.snapshot().editingMode, false);
  assert.equal(f.video.currentTime, 20.05);
  f.finishInternalSeek();
  f.button("撤销跳过").click();
  f.video.seeking = true;
  f.tick(10000);
  f.video.emit("seeking");
  f.video.seeking = false;
  f.video.emit("seeked");
  f.tick();
  assert.equal(f.video.currentTime, 14);
});
test("SPA identity propagation retries are bounded and recover a transient sender mismatch", async () => {
  let calls = 0;
  const f = fixture({
    handler: async (message) => {
      if (message.type === "GET_PAGE_STATE" && ++calls <= 2) {
        return { ok: false, error: { code: "SENDER", message: "正在切换" } };
      }
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  f.tick();
  assert.equal(calls, 3);
  assert.equal(f.host.dataset.state, "ready");
  let failures = 0;
  const g = fixture({
    handler: async (message) => {
      if (message.type === "GET_PAGE_STATE") {
        failures++;
        return { ok: false, error: { code: "SENDER", message: "错误来源" } };
      }
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  g.tick();
  assert.equal(failures, 3);
  assert.equal(g.host.dataset.state, "error");
});
test("content controller resolves watchlater, playlist and av URLs to canonical BV routes", async () => {
  const f = fixture();
  await flush();
  const cases = [
    [
      "https://www.bilibili.com/list/watchlater?oid=882939610&bvid=BV1hK4y1b7TJ&spm_id_from=333",
      "BV1hK4y1b7TJ",
      1,
    ],
    ["https://www.bilibili.com/list/ml999/BV17x411w7KC?p=2", "BV17x411w7KC", 2],
    ["https://www.bilibili.com/video/av117720590910821/", "BV1pikzzgEGm", 1],
  ];
  for (const [href, bvid, page] of cases) {
    f.requests.length = 0;
    f.location.href = href;
    f.tick();
    await flush();
    const stateReq = f.requests.find((item) => item.type === "GET_PAGE_STATE");
    assert.ok(stateReq, `Expected GET_PAGE_STATE for ${href}`);
    assert.deepEqual({ ...stateReq.video }, { bvid, page, route: `${bvid}:p${page}` });
    assert.equal(f.host.dataset.video, `${bvid}:p${page}`);
  }
});

test("player-core formats 0.1s precision and parses flexible timestamp inputs", async () => {
  const f = await ready();
  const P = f.sandbox.BiliSkipPlayer;
  assert.equal(P.formatClockPrecise(0), "00:00.0");
  assert.equal(P.formatClockPrecise(63.54), "01:03.5");
  assert.equal(P.formatClockPrecise(3665.2), "1:01:05.2");
  assert.equal(P.parseClockInput("65"), 65);
  assert.equal(P.parseClockInput("63.54"), 63.5);
  assert.equal(P.parseClockInput("01:05"), 65);
  assert.equal(P.parseClockInput("01:05.5"), 65.5);
  assert.equal(P.parseClockInput("1：01：05。2"), 3665.2);
  assert.equal(P.parseClockInput(""), null);
  assert.equal(P.parseClockInput("01:75"), null);
  assert.equal(P.parseClockInput("-5"), null);
  assert.equal(P.parseClockInput("abc"), null);
});

test("controller owns live manual mark draft, swaps backward ranges, clears errors and handles delete", async () => {
  const storage = new Map();
  let storedRecord = null;
  const f = await ready({
    record: null,
    handler: async (message) => {
      if (message.type === "GET_PAGE_STATE") {
        return {
          ok: true,
          data: {
            record: null,
            cueCount: 0,
            error: { code: "TOO_LONG", message: "本版单次字幕上限为 12 万字符，请选择较短视频。" },
            settings: { autoSkip: true, shortVideoExempt: true, shortVideoMinutes: 5 },
          },
        };
      }
      if (message.type === "UPDATE_RECORD_SEGMENTS") {
        if (message.action === "add") {
          storedRecord = {
            key: `manual:${ref.bvid}:p1`,
            source: "manual",
            createdAt: 100,
            updatedAt: 101,
            localOnly: true,
            video: { ...ref, cid: 0, duration: 100, title: "手动测试" },
            segments: [
              {
                start: message.start,
                end: message.end,
                brand: message.brand || "",
                reason: "用户手动标记",
                manual: true,
                dismissed: false,
              },
            ],
          };
          return { ok: true, data: { record: storedRecord } };
        }
        if (message.action === "edit") {
          storedRecord = {
            ...storedRecord,
            updatedAt: 102,
            segments: [
              {
                ...storedRecord.segments[0],
                start: message.start,
                end: message.end,
                ...(typeof message.brand === "string" ? { brand: message.brand } : {}),
                edited: true,
              },
            ],
          };
          return { ok: true, data: { record: storedRecord } };
        }
        if (message.action === "delete") {
          storedRecord = null;
          return { ok: true, data: { record: null } };
        }
      }
    },
  });
  f.sandbox.sessionStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  assert.equal(f.host.dataset.errorCode, "TOO_LONG");

  // Live capture at t=40.3s, then reject <1s span at t=40.8s, then backward end at t=25.1s swaps cleanly
  f.video.currentTime = 40.3;
  const started = f.control({ action: "MARK_TOGGLE", route: `${ref.bvid}:p1` });
  assert.equal(started.ok, true);
  assert.equal(started.data.pendingMarkStart, 40.3);
  assert.equal(started.data.player.pendingMarkStart, 40.3);
  assert.equal(storage.get(`biliskip:pending-mark:${ref.bvid}:p1`), "40.3");
  assert.equal(f.markerCalls.at(-1)[4], 40.3, "timeline receives pending start pin");

  f.video.currentTime = 40.8;
  const tooShort = f.control({ action: "MARK_TOGGLE", route: `${ref.bvid}:p1` });
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.error.code, "SEGMENT");
  assert.equal(f.snapshot().pendingMarkStart, 40.3);

  f.video.currentTime = 25.1;
  const saved = f.control({ action: "MARK_TOGGLE", route: `${ref.bvid}:p1` });
  assert.equal(saved.ok, true);
  await flush();
  assert.equal(f.snapshot().pendingMarkStart, null);
  assert.equal(storage.has(`biliskip:pending-mark:${ref.bvid}:p1`), false);
  assert.equal(f.host.dataset.errorCode, "", "manual add clears stale TOO_LONG errorCode");
  assert.equal(f.host.dataset.state, "ready");
  assert.deepEqual(
    [f.snapshot().record.segments[0].start, f.snapshot().record.segments[0].end],
    [25.1, 40.3],
  );
  // Manual record bypasses shortVideoExempt (duration=100 < 5min) and exposes markers/skip
  assert.equal(f.markerCalls.at(-1)[2].length, 1);

  // captureEdge reads live video.currentTime
  f.video.currentTime = 27.6;
  const captured = f.control({
    action: "captureEdge",
    route: `${ref.bvid}:p1`,
    recordToken: f.snapshot().recordToken,
    index: 0,
    edge: "start",
    brand: "测试品牌",
  });
  assert.equal(captured.ok, true);
  await flush();
  assert.equal(f.snapshot().record.segments[0].start, 27.6);
  assert.equal(f.snapshot().record.segments[0].brand, "测试品牌");

  // delete last manual segment clears record and timeline cleanly
  const deleted = f.control({
    action: "delete",
    route: `${ref.bvid}:p1`,
    recordToken: f.snapshot().recordToken,
    index: 0,
  });
  assert.equal(deleted.ok, true);
  await flush();
  assert.equal(f.snapshot().record, null);
  assert.equal(f.markerCalls.at(-1)[2].length, 0);
});

test("PREVIEW_SKIP unpauses and executes a real skip even with autoSkip off; INSPECT_EDGE pauses at edge", async () => {
  const f = await ready({ settings: { autoSkip: false } });
  let played = 0;
  let paused = 0;
  f.video.paused = true;
  f.video.play = () => {
    played++;
    f.video.paused = false;
    return Promise.resolve();
  };
  f.video.pause = () => {
    paused++;
    f.video.paused = true;
  };
  const state = f.snapshot();
  const res = f.control({
    action: "PREVIEW_SKIP",
    route: state.video.route,
    recordToken: state.recordToken,
    index: 0,
  });
  assert.equal(res.ok, true);
  assert.equal(f.video.currentTime, 8);
  assert.equal(played, 1);
  assert.equal(f.video.paused, false);
  // Crossing segment start executes skip even though settings.autoSkip is false
  f.video.currentTime = 10.2;
  f.tick();
  assert.equal(f.video.currentTime, 20.05);

  // INSPECT_EDGE pauses and lands on end without bouncing
  const inspectRes = f.control({
    action: "INSPECT_EDGE",
    route: state.video.route,
    recordToken: f.snapshot().recordToken,
    index: 0,
    edge: "end",
  });
  assert.equal(inspectRes.ok, true);
  assert.equal(paused, 1);
  assert.equal(f.video.paused, true);
  assert.equal(f.video.currentTime, 20);
});

test("rapid edit commands serialize & coalesce IPC writes without stale token or response clobbering", async () => {
  const firstGate = deferred();
  const writes = [];
  const f = await ready({
    handler: async (message) => {
      if (message.type === "UPDATE_RECORD_SEGMENTS") {
        writes.push({ start: message.start, end: message.end });
        const call = writes.length;
        if (call === 1) {
          await firstGate.promise;
        }
        return {
          ok: true,
          data: {
            record: {
              ...sample(),
              updatedAt: 5000 + call,
              localOnly: true,
              segments: [
                {
                  start: message.start,
                  end: message.end,
                  confidence: 0.98,
                  brand: "测试",
                  reason: "测试赞助",
                  edited: true,
                },
              ],
            },
          },
        };
      }
    },
  });
  const initialToken = f.snapshot().recordToken;
  for (const nextStart of [8, 6, 4, 2, 0]) {
    const res = f.control({
      action: "edit",
      route: `${ref.bvid}:p1`,
      recordToken: initialToken,
      index: 0,
      start: nextStart,
      end: 20,
    });
    assert.equal(res.ok, true, `rapid edit start=${nextStart} must succeed without CACHE error`);
    assert.equal(res.data.record.segments[0].start, nextStart);
  }
  assert.equal(writes.length, 1, "only one IPC in flight while rapid edits coalesce");
  assert.equal(writes[0].start, 8);
  firstGate.resolve();
  await flush();
  await flush();
  assert.equal(writes.length, 2, "remaining rapid edits coalesced into a single trailing write");
  assert.equal(writes[1].start, 0);
  assert.equal(f.snapshot().record.segments[0].start, 0);
});

test("preview audition plays through ad boundary without auto-skipping even with autoSkip on and keyframe drift", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  f.finishInternalSeek();
  let playCalls = 0;
  f.video.paused = true;
  f.video.play = () => {
    playCalls++;
    f.video.paused = false;
    return Promise.resolve();
  };
  f.video.pause = () => {
    f.video.paused = true;
  };
  const state = f.snapshot();
  const res = f.control({
    action: "preview",
    route: state.video.route,
    recordToken: state.recordToken,
    index: 0,
  });
  assert.equal(res.ok, true);
  assert.equal(f.video.currentTime, 8);
  assert.equal(playCalls, 1);
  assert.equal(f.video.paused, false);
  // Simulate Bilibili DASH keyframe snap drift (1.1s off 8.0 -> 6.9s) during seeking/seeked
  f.video.currentTime = 6.9;
  f.video.seeking = true;
  f.video.emit("seeking");
  f.video.seeking = false;
  f.video.emit("seeked");
  // Advance past segment start (10s) into the ad (12s) — MUST NOT auto-skip!
  assert.equal(f.snapshot().editingMode, true, "preview enters explicit edit mode");
  f.video.currentTime = 12;
  f.tick();
  assert.equal(f.video.currentTime, 12, "auditioning plays straight through segment start");
  assert.equal(f.host.dataset.lastAction, "preview");

  // Manual scrub back before start (8s) and re-entering (12s) STILL stays suppressed while in edit mode
  f.externalSeek(8);
  f.video.currentTime = 12;
  f.tick();
  assert.equal(f.video.currentTime, 12, "edit mode survives manual scrub back before start");

  // Explicit exit clears edit mode and restores auto-skip immediately
  f.control({ action: "SET_EDITING_STATE", route: state.video.route, active: false });
  assert.equal(f.snapshot().editingMode, false);
  assert.equal(f.video.currentTime, 20.05);
  f.finishInternalSeek();

  // Also verify inspectEdge enters edit mode & adds ignored so unpausing right on start does not auto-skip
  f.externalSeek(4);
  const inspectRes = f.control({
    action: "INSPECT_EDGE",
    route: state.video.route,
    recordToken: f.snapshot().recordToken,
    index: 0,
    edge: "start",
  });
  assert.equal(inspectRes.ok, true);
  assert.equal(f.snapshot().editingMode, true);
  assert.equal(f.video.paused, true);
  assert.equal(f.video.currentTime, 10);
  f.finishInternalSeek();
  f.video.paused = false;
  f.video.currentTime = 11.5;
  f.tick();
  assert.equal(f.video.currentTime, 11.5, "unpausing after inspectEdge does not bounce out");
});

test("edit mode and active pending mark suppress auto-skip, then restore cleanly on close or heartbeat expiry", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  f.finishInternalSeek();
  const route = `${ref.bvid}:p1`;

  // 1. Entering edit mode suppresses auto-skip while playing into [10, 20]
  const enterEdit = f.control({ action: "SET_EDITING_STATE", route, active: true });
  assert.equal(enterEdit.ok, true);
  assert.equal(enterEdit.data.editingActive, true);
  f.externalSeek(8);
  f.video.currentTime = 12;
  f.tick(1000);
  assert.equal(f.video.currentTime, 12, "auto-skip suppressed while editingActive is true");

  // Polling state with editing:true refreshes heartbeat past 2500ms TTL
  f.control({ action: "state", editing: true });
  f.tick(2000);
  assert.equal(f.video.currentTime, 12, "heartbeat keeps edit-mode suppression active");

  // 2. Exiting edit mode immediately restores auto-skip
  const exitEdit = f.control({ action: "SET_EDITING_STATE", route, active: false });
  assert.equal(exitEdit.ok, true);
  assert.equal(exitEdit.data.editingActive, false);
  assert.equal(f.video.currentTime, 20.05, "auto-skip resumes as soon as edit mode closes");
  f.finishInternalSeek();

  // 3. Abrupt toolbar popup close (no poll for > 2500ms) automatically expires editingActive
  f.externalSeek(8);
  f.control({ action: "SET_EDITING_STATE", route, active: true });
  f.video.currentTime = 12;
  f.tick(1000);
  assert.equal(f.video.currentTime, 12);
  f.tick(2000);
  assert.equal(
    f.snapshot().editingActive,
    false,
    "editingActive expires after >2500ms without poll",
  );
  assert.equal(f.video.currentTime, 20.05, "auto-skip resumes after popup disconnect expiry");
  f.finishInternalSeek();

  // 4. Active pendingMarkStart suppresses auto-skip until cancelled
  f.externalSeek(7);
  f.control({ action: "MARK_START", route });
  assert.equal(f.snapshot().pendingMarkStart, 7);
  f.video.currentTime = 12;
  f.tick(1000);
  assert.equal(f.video.currentTime, 12, "auto-skip suppressed while capturing pendingMarkStart");
  f.control({ action: "MARK_CANCEL", route });
  assert.equal(f.video.currentTime, 20.05, "auto-skip resumes once pending mark is cancelled");
});

test("player bottom-left .biliskip-edit-pill highlights inside ad, jumps to end and exits without stale poll re-enabling", async () => {
  const f = await ready({ settings: { autoSkip: true } });
  const route = `${ref.bvid}:p1`;
  // Attach a synthetic player video area container so the controller mounts .biliskip-edit-pill.
  const videoArea = f.document.createElement("div");
  videoArea.className = "bpx-player-video-area";
  f.video.closest = (selector) => (selector === ".bpx-player-video-area" ? videoArea : null);
  f.finishInternalSeek();

  // 1. Outside ad (t=5) in edit mode -> pill shows 编辑中 + 已暂停自动跳过, no is-in-ad, jump hidden
  f.externalSeek(5);
  f.control({ action: "SET_EDITING_STATE", route, active: true });
  const findByClass = (node, cls) => {
    const out = [];
    const walk = (el) => {
      if (!el) {
        return;
      }
      if (typeof el.className === "string" && el.className.split(/\s+/).includes(cls)) {
        out.push(el);
      }
      for (const child of el.children || []) {
        walk(child);
      }
    };
    walk(node);
    return out;
  };
  const pill = findByClass(videoArea, "biliskip-edit-pill")[0];
  assert.ok(pill, ".biliskip-edit-pill mounted in video area");
  assert.equal(pill.className, "biliskip-edit-pill");
  const textOf = (el) =>
    (el.textContent || "") + (el.children || []).map((c) => textOf(c)).join("");
  assert.match(textOf(pill), /编辑中/);
  assert.match(textOf(pill), /已暂停自动跳过/);
  assert.doesNotMatch(textOf(pill), /·/);
  const jumpBtn = findByClass(pill, "biliskip-edit-pill-jump")[0];
  const exitBtn = findByClass(pill, "biliskip-edit-pill-exit")[0];
  assert.equal(jumpBtn.hidden, true);
  assert.ok(exitBtn);

  // 2. Enter ad [10, 20] at t=12 -> pill switches to .is-in-ad, shows 正在核对广告区间 + 跳至结束
  f.video.currentTime = 12;
  f.tick(500);
  assert.equal(f.video.currentTime, 12, "edit mode keeps auto-skip paused inside ad");
  assert.equal(pill.className, "biliskip-edit-pill is-in-ad");
  assert.match(textOf(pill), /正在核对广告区间/);
  assert.equal(jumpBtn.hidden, false);

  // Clicking 跳至结束 seeks to segment.end (20) and stays in edit mode
  jumpBtn.emit("click", { isTrusted: true, stopPropagation() {}, preventDefault() {} });
  assert.equal(f.video.currentTime, 20);
  assert.equal(f.snapshot().editingMode, true);
  f.finishInternalSeek();

  // 3. Re-enter ad at t=12 and click 退出 directly on player pill -> hides pill, increments editingExitSeq, resumes auto-skip
  const seqBeforeExit = f.snapshot().editingExitSeq;
  f.video.currentTime = 12;
  f.tick(500);
  assert.equal(f.video.currentTime, 12);
  exitBtn.emit("click", { isTrusted: true, stopPropagation() {}, preventDefault() {} });
  assert.equal(findByClass(videoArea, "biliskip-edit-pill").length, 0);
  assert.equal(f.snapshot().editingMode, false);
  assert.equal(f.snapshot().editingExitSeq, seqBeforeExit + 1);
  assert.equal(f.video.currentTime, 20.05, "auto-skip resumes immediately after player-pill exit");

  // Stale popup poll with old editingExitSeq must NOT re-enable edit mode
  const afterStalePoll = f.control({
    action: "state",
    editing: true,
    editingExitSeq: seqBeforeExit,
  });
  assert.equal(afterStalePoll.data.editingMode, false);
  assert.equal(afterStalePoll.data.editingActive, false);
});

test("collection autoplay and multi-P switch recover when media switches before pushState and slow AI finishes later", async () => {
  const ep2Gate = deferred();
  const p2Gate = deferred();
  const ep2Record = {
    ...sample(),
    key: "ep2-key",
    source: "compatible",
    video: { bvid: "BV1xZWw6yEix", page: 1, cid: 2, duration: 1369 },
    segments: [{ start: 200, end: 300, confidence: 0.96, brand: "合集品牌", reason: "赞助" }],
  };
  const p2Record = {
    ...sample(),
    key: "p2-key",
    source: "compatible",
    video: { bvid: "BV1xZWw6yEix", page: 2, cid: 3, duration: 197 },
    segments: [{ start: 40, end: 70, confidence: 0.96, brand: "分P品牌", reason: "赞助" }],
  };
  const f = await ready({
    settings: { autoSkip: true, autoAnalyze: true },
    handler(message) {
      if (message.type === "GET_PAGE_STATE" && message.video.bvid === "BV1xZWw6yEix") {
        return {
          ok: true,
          data: {
            record: null,
            cueCount: 10,
            subtitleSource: "bilibili:ai-zh",
            settings: {
              hasKey: true,
              consent: true,
              autoSkip: true,
              autoAnalyze: true,
              confidenceThreshold: 0.9,
            },
          },
        };
      }
      if (message.type === "ANALYZE" && message.video.bvid === "BV1xZWw6yEix") {
        const gate = message.video.page === 2 ? p2Gate : ep2Gate;
        return gate.promise.then((record) => ({
          ok: true,
          data: {
            record,
            cueCount: 10,
            subtitleSource: "bilibili:ai-zh",
            settings: {
              hasKey: true,
              consent: true,
              autoSkip: true,
              autoAnalyze: true,
              confidenceThreshold: 0.9,
            },
          },
        }));
      }
      return undefined;
    },
  });
  f.finishInternalSeek();

  // 1. Collection autoplay (BV1 -> BV2): reused <video> swaps blob src ~4.2s before pushState
  // and fires loadedmetadata before pushState, then slow local AI finishes 25s later.
  f.video.currentSrc = "blob:https://www.bilibili.com/ep2";
  f.video.readyState = 0;
  f.video.currentTime = 0;
  f.tick(400);
  f.tick(3800);
  f.video.duration = 1369;
  f.video.readyState = 1;
  f.video.emit("loadedmetadata");
  f.location.href = "https://www.bilibili.com/video/BV1xZWw6yEix/";
  f.tick(400);
  await flush();
  assert.equal(f.snapshot().awaitMedia, false);

  f.video.readyState = 4;
  f.tick(25000);
  ep2Gate.resolve(ep2Record);
  await flush();
  f.video.currentTime = 240;
  f.video.emit("timeupdate");
  f.tick(400);
  assert.equal(f.snapshot().player.ready, true);
  assert.equal(f.video.currentTime, 300.05);
  f.finishInternalSeek();

  // 2. Multi-P switch (BV2?p=1 -> BV2?p=2): same reused <video> with pre-pushState src + metadata
  f.video.currentSrc = "blob:https://www.bilibili.com/p2";
  f.video.readyState = 0;
  f.video.currentTime = 0;
  f.tick(400);
  f.video.duration = 197;
  f.video.readyState = 1;
  f.video.emit("loadedmetadata");
  f.location.href = "https://www.bilibili.com/video/BV1xZWw6yEix/?p=2";
  f.tick(400);
  await flush();
  assert.equal(f.snapshot().awaitMedia, false);

  f.video.readyState = 4;
  f.tick(20000);
  p2Gate.resolve(p2Record);
  await flush();
  f.video.currentTime = 50;
  f.video.emit("timeupdate");
  f.tick(400);
  assert.equal(f.snapshot().player.ready, true);
  assert.equal(f.video.currentTime, 70.05);
});

test("unchanged currentSrc MSE transitions self-heal on duration or emptied change while stale media stays blocked", async () => {
  const next = {
    ...sample(),
    key: "mse-ep2",
    video: { bvid: "BV1pFUDBKE8Y", page: 1, cid: 2, duration: 240 },
    segments: [{ start: 120, end: 180, confidence: 0.97, brand: "MSE品牌", reason: "赞助" }],
  };
  const f = await ready({ settings: { autoSkip: true } });
  f.finishInternalSeek();
  f.video.currentSrc = "";
  f.tick(400);
  // Advance past the pre-pushState media-switch window so Ep1 is in steady MSE playback.
  f.tick(11000);
  f.setRecord(next);

  // Route changes while stale Ep1 media (duration 100) is still loaded -> must stay blocked.
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.video.currentTime = 130;
  f.tick(400);
  await flush();
  f.tick(1000);
  assert.equal(f.snapshot().awaitMedia, true);
  assert.equal(f.snapshot().player.ready, false);
  assert.equal(f.video.currentTime, 130);

  // MSE switches in-place to Ep2's duration (240) without changing currentSrc or firing loadedmetadata.
  f.video.duration = 240;
  f.video.readyState = 4;
  f.video.emit("durationchange");
  f.tick(400);
  assert.equal(f.snapshot().awaitMedia, false);
  assert.equal(f.snapshot().player.ready, true);
  assert.equal(f.video.currentTime, 180.05);
});

test("awaitMedia escape hatch recovers reused MSE video with near-identical duration once playback advances", async () => {
  const ep1 = {
    ...sample(),
    key: "mse-same-1",
    video: { bvid: ref.bvid, page: 1, cid: 1, duration: 600 },
    segments: [{ start: 100, end: 150, confidence: 0.97, brand: "Ep1品牌", reason: "赞助" }],
  };
  const ep2 = {
    ...sample(),
    key: "mse-same-2",
    video: { bvid: "BV1pFUDBKE8Y", page: 1, cid: 2, duration: 601 },
    segments: [{ start: 100, end: 150, confidence: 0.97, brand: "Ep2品牌", reason: "赞助" }],
  };
  const f = await ready({ record: ep1, settings: { autoSkip: true } });
  f.video.duration = 600;
  f.video.currentSrc = "blob:https://www.bilibili.com/shared-mse";
  f.video.currentTime = 598;
  f.video.emit("timeupdate");
  f.tick(11000);

  // Collection auto-next reuses same MSE blob with near-identical duration (600 -> 601)
  // and resets currentTime before the 400ms tick.
  f.setRecord(ep2);
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.video.duration = 601;
  f.video.currentTime = 0.2;
  f.tick(400);
  await flush();
  // Rewind check or timeupdate progress recovers awaitMedia immediately once playback moves.
  f.video.currentTime = 0.8;
  f.video.emit("timeupdate");
  f.tick(700);
  assert.equal(f.snapshot().awaitMedia, false);
  assert.equal(f.snapshot().player.ready, true);

  // Playback entering Ep2 ad auto-skips cleanly.
  f.video.currentTime = 110;
  f.video.emit("timeupdate");
  assert.equal(f.video.currentTime, 150.05);
});

test("autoAttempted clears on retryable BUSY/SUBTITLE errors and retries after switching away and back", async () => {
  let ep1AnalyzeCalls = 0;
  const ep1Record = {
    ...sample(),
    key: "ep1-recovered",
    video: { bvid: ref.bvid, page: 1, cid: 1, duration: 100 },
  };
  const f = fixture({
    record: null,
    settings: { autoAnalyze: true, autoSkip: true },
    handler: async (message) => {
      if (message.type === "GET_PAGE_STATE") {
        return {
          ok: true,
          data: {
            record: null,
            cueCount: 10,
            subtitleSource: "bilibili:ai-zh",
            settings: {
              hasKey: true,
              consent: true,
              autoSkip: true,
              autoAnalyze: true,
              confidenceThreshold: 0.9,
            },
          },
        };
      }
      if (message.type === "ANALYZE" && message.video.bvid === ref.bvid) {
        ep1AnalyzeCalls++;
        if (ep1AnalyzeCalls === 1) {
          return { ok: false, error: { code: "BUSY", message: "另一个任务正在执行" } };
        }
        return {
          ok: true,
          data: {
            record: ep1Record,
            cueCount: 10,
            subtitleSource: "bilibili:ai-zh",
            settings: {
              hasKey: true,
              consent: true,
              autoSkip: true,
              autoAnalyze: true,
              confidenceThreshold: 0.9,
            },
          },
        };
      }
      if (message.type === "ANALYZE") {
        return {
          ok: true,
          data: {
            record: {
              ...sample(),
              key: "ep2",
              video: { bvid: message.video.bvid, page: 1, cid: 2, duration: 100 },
              segments: [],
            },
            cueCount: 10,
          },
        };
      }
      return undefined;
    },
  });
  await flush();
  assert.equal(ep1AnalyzeCalls, 1);
  assert.equal(f.host.dataset.errorCode, "BUSY");

  // Switch away to Ep2 then come back to Ep1 -> autoAttempted was cleared so Ep1 auto-analyzes and succeeds.
  f.location.href = "https://www.bilibili.com/video/BV1pFUDBKE8Y/";
  f.tick(400);
  await flush();
  f.location.href = `https://www.bilibili.com/video/${ref.bvid}/`;
  f.tick(400);
  await flush();
  assert.equal(ep1AnalyzeCalls, 2);
  assert.equal(f.host.dataset.state, "ready");
});

test("duration tolerance accepts minor DASH drift while blocking large mismatches and exposes sanitized diagnostics", async () => {
  const driftRecord = {
    ...sample(),
    key: "drift-key",
    video: { bvid: ref.bvid, page: 1, cid: 1, duration: 300 },
    segments: [{ start: 60, end: 90, confidence: 0.97, brand: "漂移品牌", reason: "赞助" }],
  };
  const f = await ready({ record: driftRecord, settings: { autoSkip: true } });
  f.video.duration = 302.8;
  f.video.currentTime = 65;
  f.video.emit("timeupdate");
  assert.equal(f.snapshot().player.ready, true);
  assert.equal(f.video.currentTime, 90.05);

  const diag = f.control({ action: "GET_DIAGNOSTICS" });
  assert.equal(diag.ok, true);
  assert.ok(Array.isArray(diag.data.diagnostics));
  assert.ok(diag.data.diagnostics.some((entry) => entry.type === "auto-skip"));
  assert.doesNotMatch(JSON.stringify(diag.data), /sk-|cookie|SESSDATA/i);
});

test("chained back-to-back auto-skips merge lastSkip and dismiss+seekBack survives DASH keyframe drift", async () => {
  const chainedRecord = {
    ...sample(),
    key: "chained-ads",
    video: { bvid: ref.bvid, page: 1, cid: 1, duration: 806 },
    segments: [
      { start: 156.04, end: 252.48, confidence: 0.97, brand: "有望除螨仪", reason: "赞助" },
      { start: 252.48, end: 368.94, confidence: 0.97, brand: "肯肯有味鸭货", reason: "赞助" },
    ],
  };
  let savedRecord = structuredClone(chainedRecord);
  const f = await ready({
    record: chainedRecord,
    settings: { autoSkip: true },
    handler: async (message) => {
      if (message.type === "UPDATE_RECORD_SEGMENTS" && message.action === "dismiss") {
        savedRecord = structuredClone(savedRecord);
        savedRecord.segments[message.index].dismissed = true;
        return { ok: true, data: { record: savedRecord } };
      }
      return undefined;
    },
  });
  f.video.duration = 806;
  // Enter segment 0 -> jumps to 252.53 (inside segment 1) -> immediately chains to 368.99.
  f.video.currentTime = 156.1;
  f.video.emit("timeupdate");
  assert.equal(f.video.currentTime, 368.99);
  f.finishInternalSeek();

  const snap = f.snapshot();
  assert.equal(snap.player.lastSkip.from, 156.1);
  assert.deepEqual([...snap.player.lastSkip.indices], [0, 1]);
  assert.equal(snap.player.lastSkip.brand, "2 段广告");

  // Trigger single "不是广告" dismiss with chained indices -> seeks back to 156.1 and dismisses both.
  f.control({
    action: "dismiss",
    route: snap.video.route,
    recordToken: snap.recordToken,
    index: snap.player.lastSkip.index,
    indices: snap.player.lastSkip.indices,
    seekBack: true,
  });
  assert.equal(f.video.currentTime, 156.1);
  // Simulate Bilibili DASH keyframe snap drift (1.3s before 156.1 -> 154.8s) during seeking/seeked.
  f.video.currentTime = 154.8;
  f.video.seeking = true;
  f.video.emit("seeking");
  f.video.seeking = false;
  f.video.emit("seeked");
  await flush();

  // Playing straight through both former ad segments MUST NOT skip again.
  f.video.currentTime = 160;
  f.video.emit("timeupdate");
  assert.equal(f.video.currentTime, 160);
  f.video.currentTime = 260;
  f.video.emit("timeupdate");
  assert.equal(f.video.currentTime, 260);
  assert.equal(f.snapshot().record.segments[0].dismissed, true);
  assert.equal(f.snapshot().record.segments[1].dismissed, true);
});
