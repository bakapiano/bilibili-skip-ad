import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { bundleUserscript, USERSCRIPT_VERSION } from "../../scripts/build-userscript.js";
import { BILIBILI_PAGE_MATCHES, DEFAULT_SETTINGS } from "../../extension/lib/constants.js";
import { ASR_ASSETS, asrAssetUrl } from "../../userscript/asr-assets.js";
import { SETTINGS_KEY } from "../../userscript/runtime.js";
import { gmFixture, lockFixture } from "./fixtures.js";
import { deferred, flush, ref } from "../extension/fixtures.js";
import { petAssetsSource } from "../../scripts/build-pet-assets.js";

const bundle = await bundleUserscript();
const license = (await readFile(new URL("../../LICENSE", import.meta.url), "utf8")).trim();

async function settle(predicate) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(predicate(), "Expected the simulated userscript task to settle");
}

function browserFixture(options = {}) {
  const f = gmFixture(options.network);
  f.values.set(SETTINGS_KEY, {
    ...DEFAULT_SETTINGS,
    consent: true,
    autoAnalyze: true,
    autoSkip: true,
    ...options.settings,
  });
  f.values.set("biliskip:v1:deepseekKey", options.key ?? "test-only-placeholder");
  Object.assign(f.gm.info, options.info);
  Object.assign(f.gm, options.gm);
  if (options.settingsGate) {
    // Test-only storage delay exposes the initial controller snapshot before GM responds.
    const getValue = f.gm.getValue.bind(f.gm);
    f.gm.getValue = async (key, ...args) => {
      if (key === SETTINGS_KEY) {
        await options.settingsGate;
      }
      return getValue(key, ...args);
    };
  }
  const dom = new JSDOM(
    `<!doctype html><body>
    <div class="bpx-player-container"><video></video>
      <div class="bpx-player-progress-schedule-wrap" style="position:static"></div>
      <div class="bpx-player-shadow-progress-schedule-wrap" style="position:static"></div>
      <div class="bpx-player-control-bottom-right"></div>
    </div>${options.extension ? '<div id="biliskip-extension-root" hidden></div>' : ""}</body>`,
    {
      url: `https://www.bilibili.com/video/${ref.bvid}/`,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  const window = dom.window;
  const document = window.document;
  const video = document.querySelector("video");
  const shadows = new Map();
  const intervals = new Map();
  const clicks = new Map();
  const changes = new Map();
  let now = 1000;
  let nextTimer = 1;
  let nextPrompt = null;
  const alerts = [];
  const addEvent = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (type, callback, options) {
    // Test-only trusted-click stand-in. Real UI entry points still check isTrusted.
    if (type === "click") {
      if (!clicks.has(this)) {
        clicks.set(this, []);
      }
      clicks.get(this).push(callback);
    }
    if (type === "change") {
      if (!changes.has(this)) {
        changes.set(this, []);
      }
      changes.get(this).push(callback);
    }
    return addEvent.call(this, type, callback, options);
  };
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    const root = attachShadow.call(this, options);
    shadows.set(this, root);
    return root;
  };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new window.Event("close"));
  };
  Object.assign(window, {
    GM: f.gm,
    TextEncoder,
    TextDecoder,
    Response,
    Headers,
    structuredClone,
    fetch: () => assert.fail("Bundle tests use GM fixtures and inline resource data"),
    alert: (value) => alerts.push(value),
    prompt: () => nextPrompt,
    confirm: () => true,
    setInterval(fn, ms) {
      const id = nextTimer++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  });
  Object.defineProperty(window, "crypto", { value: webcrypto });
  Object.defineProperty(window.navigator, "locks", { value: lockFixture() });
  window.Date.now = () => now;
  for (const [name, value] of Object.entries({
    duration: 100,
    currentSrc: "media-first",
    readyState: 4,
    paused: false,
    seeking: false,
    currentTime: 0,
  })) {
    Object.defineProperty(video, name, { configurable: true, writable: true, value });
  }
  video.getBoundingClientRect = () => ({ width: 640, height: 360 });
  vm.runInContext(options.code || bundle.code, dom.getInternalVMContext());
  return {
    ...f,
    dom,
    window,
    document,
    video,
    intervals,
    alerts,
    async menu(name) {
      await settle(() => f.menus.has(name));
      f.menus.get(name)();
      await flush();
    },
    setPrompt(value) {
      nextPrompt = value;
    },
    tick() {
      now += 1000;
      for (const timer of [...intervals.values()]) {
        timer.fn();
      }
    },
    panel() {
      return shadows.get(document.getElementById("biliskip-userscript-panel"));
    },
    click(element) {
      for (const callback of clicks.get(element) || []) {
        callback.call(element, {
          type: "click",
          target: element,
          currentTarget: element,
          isTrusted: true,
          preventDefault() {},
          stopPropagation() {},
        });
      }
    },
    async change(element, isTrusted = true) {
      for (const callback of changes.get(element) || []) {
        await callback.call(element, {
          type: "change",
          target: element,
          currentTarget: element,
          isTrusted,
          preventDefault() {},
          stopPropagation() {},
        });
      }
      await flush();
    },
    close() {
      window.dispatchEvent(new window.Event("pagehide"));
      window.close();
    },
  };
}

test("local pet preview userscript renders actual simulated usage and yields to an extension", async () => {
  const preview = await bundleUserscript({
    petPreviewSource: await petAssetsSource({ enabled: true }),
  });
  const f = browserFixture({ code: preview.code });
  try {
    await settle(() =>
      f.document.querySelector(".biliskip-pet-title")?.textContent.startsWith("大肥鱼吃了你"),
    );
    assert.match(
      f.document.querySelector(".biliskip-pet-title").textContent,
      /^大肥鱼吃了你 ¥[\d.]+$/,
    );
    assert.equal(f.document.querySelector(".biliskip-pet-detail"), null);
    assert.doesNotMatch(
      f.document.querySelector(".biliskip-pet").textContent,
      /test-only-placeholder/,
    );
    f.click(f.document.querySelector(".biliskip-pet-open"));
    await settle(() => Boolean(f.panel()));
    await settle(() => f.panel().getElementById("source").textContent === "DeepSeek");
    f.click(f.panel().getElementById("refresh"));
    await settle(() => f.document.querySelector(".biliskip-pet-title").textContent === "");
    assert.equal(f.document.querySelector(".biliskip-pet-bubble").hidden, true);
    assert.equal(f.document.querySelector(".biliskip-pet").hidden, false);
    f.video.currentTime = 12;
    f.tick();
    assert.equal(f.video.currentTime, 20.05);
    assert.equal(
      f.document.querySelector(".biliskip-pet-title").textContent,
      "跳过 8 秒恰饭片段~ 吃点白饭不过分吧！",
    );
    f.click(f.panel().getElementById("undo"));
    await flush();
    assert.equal(f.video.currentTime, 12);
    assert.doesNotMatch(
      f.document.querySelector(".biliskip-pet-title").textContent,
      /跳过 \d+ 秒恰饭片段/,
    );
    const extension = f.document.createElement("div");
    extension.id = "biliskip-extension-root";
    f.document.body.append(extension);
    f.tick();
    assert.equal(f.document.querySelector(".biliskip-pet"), null);
  } finally {
    f.close();
  }
});

test("preview userscript waits for GM settings before its first mirrored appearance", async (t) => {
  const preview = await bundleUserscript({
    petPreviewSource: await petAssetsSource({ enabled: true }),
  });
  const pending = deferred();
  const f = browserFixture({
    code: preview.code,
    settingsGate: pending.promise,
    settings: { petEnabled: true, petMirror: true, autoAnalyze: false },
    key: "",
  });
  t.after(() => f.close());
  await settle(() => Boolean(f.document.getElementById("biliskip-userscript-root")));
  f.tick();
  assert.equal(f.document.querySelector(".biliskip-pet"), null);
  pending.resolve();
  await settle(() => Boolean(f.document.querySelector(".biliskip-pet")));
  const host = f.document.querySelector(".biliskip-pet");
  assert.equal(host.hidden, false);
  assert.equal(host.dataset.mirrored, "true");
  assert.equal(host.style.left, "0px");
  assert.equal(host.style.bottom, "0px");
  assert.equal(
    host.querySelector(".biliskip-pet-panel-icon svg").getAttribute("viewBox"),
    "0 0 256 256",
  );
  assert.equal(
    f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
    0,
  );
});

test("single-file artifact declares scoped grants and bundles shared business/player/view sources", () => {
  assert.ok(bundle.code.startsWith("// ==UserScript==\n"));
  assert.ok(bundle.code.includes(`// @version      ${USERSCRIPT_VERSION}\n`));
  for (const matchPattern of BILIBILI_PAGE_MATCHES) {
    assert.ok(bundle.code.includes(`// @match        ${matchPattern}\n`), matchPattern);
  }
  assert.ok(Buffer.byteLength(bundle.code) < 2 * 1024 * 1024);
  for (const asset of ASR_ASSETS) {
    assert.ok(
      bundle.code.includes(
        `// @resource     ${asset.name} ${asrAssetUrl(asset)}#sha256=${asset.sha256}\n`,
      ),
    );
  }
  assert.match(bundle.code, /@grant\s+GM\.getResourceUrl/);
  assert.match(bundle.code, /^\/\/ @license\s+MIT$/m);
  assert.ok(bundle.code.includes(`/*\n${license}\n*/`));
  assert.ok(bundle.code.includes("宠物图片与音效来源"));
  assert.doesNotMatch(bundle.code, /@sandbox|sandboxMode|DOM 隔离/);
  for (const grant of ["GM.getValue", "GM.setValue", "GM.xmlHttpRequest"]) {
    assert.ok(bundle.code.includes(`// @grant        ${grant}`));
  }
  assert.match(bundle.code, /@noframes/);
  assert.doesNotMatch(bundle.code, /@require|@grant\s+unsafeWindow/);
  for (const domain of [
    "hf-mirror.com",
    "huggingface.co",
    "hf.co",
    "api.anthropic.com",
    "openrouter.ai",
    "cdn.biliskipad.bakapiano.com",
    "*",
  ]) {
    assert.ok(bundle.code.includes(`// @connect      ${domain}`), domain);
  }
  assert.doesNotMatch(bundle.code, /\bsk-[a-zA-Z0-9]{24,}\b|\bchrome\.(runtime|tabs|storage)/);
  assert.doesNotThrow(() => new vm.Script(bundle.code));
  for (const file of [
    "extension/content-controller.js",
    "extension/popup-view.js",
    "extension/timeline.js",
    "extension/lib/service.js",
    "extension/lib/providers.js",
    "extension/lib/bilibili.js",
    "extension/player-assets.js",
    "extension/player-panel.js",
  ]) {
    assert.ok(bundle.inputs.includes(file), file);
  }
  assert.equal(bundle.inputs.includes("extension/background.js"), false);
  assert.equal(
    bundle.inputs.some((name) =>
      /asr-poc|qwen|sherpa|sensevoice|web-llm|biliskip:asr-assets/i.test(name),
    ),
    false,
  );
});

test("bundled userscript: subtitles/model/upload -> markers -> manual seek & natural skip -> undo/preview -> SPA", async (t) => {
  const f = browserFixture();
  t.after(() => f.close());
  await settle(
    () => f.document.getElementById("biliskip-userscript-root")?.dataset.state === "ready",
  );
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
  assert.equal(f.document.getElementById("biliskip-userscript-panel"), null);
  assert.equal(
    f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
    1,
  );
  assert.equal(f.requests.filter(({ details }) => details.url.includes("/v2/segments")).length, 1);
  // Manual seek directly into an ad stays there instead of bouncing out.
  f.video.paused = true;
  f.video.currentTime = 12;
  f.video.seeking = true;
  f.video.dispatchEvent(new f.window.Event("seeking"));
  f.video.seeking = false;
  f.video.dispatchEvent(new f.window.Event("seeked"));
  assert.equal(f.video.currentTime, 12);
  assert.equal(f.video.paused, true);
  // Natural playback crossing from before the ad into it auto-skips cleanly.
  f.video.paused = false;
  f.video.currentTime = 8;
  f.video.dispatchEvent(new f.window.Event("seeked"));
  f.video.currentTime = 12;
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
  await f.menu("BiliSkip · 打开面板");
  await settle(() => f.panel()?.getElementById("source").textContent === "DeepSeek");
  const root = f.panel();
  assert.equal(f.document.getElementById("biliskip-userscript-panel").shadowRoot, null);
  assert.doesNotMatch(root.textContent, /test-only-placeholder/);
  assert.match(root.getElementById("meta").textContent, /参考费用/);
  assert.equal(root.getElementById("analyze").disabled, false);
  root.getElementById("analyze").click();
  await flush();
  assert.equal(
    f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
    1,
    "synthetic page click stays inert",
  );
  f.click(root.getElementById("undo"));
  await flush();
  assert.equal(f.video.currentTime, 12);
  f.tick();
  assert.equal(f.video.currentTime, 12);
  f.click(root.querySelector('[data-segment-action="preview"]'));
  await flush();
  assert.equal(f.video.currentTime, 8);
  f.click(root.getElementById("close-panel"));
  await flush();
  assert.equal(f.document.getElementById("biliskip-userscript-panel"), null);
  assert.equal(
    [...f.intervals.values()].some((timer) => timer.ms === 500),
    false,
  );
  f.window.history.pushState({}, "", "/video/BV1pFUDBKE8Y/");
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 0);
  await settle(
    () => f.document.getElementById("biliskip-userscript-root").dataset.state === "ready",
  );
  f.video.currentSrc = "media-second";
  f.video.dispatchEvent(new f.window.Event("loadedmetadata"));
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
  assert.equal(
    f.document.getElementById("biliskip-userscript-root").dataset.video,
    "BV1pFUDBKE8Y:p1",
  );
  assert.equal(f.alerts.length, 0);
});

test("bundle menus configure a GM-only key and cleanup listeners/controllers on page exit", async () => {
  const f = browserFixture();
  try {
    await f.menu("BiliSkip · 设置");
    await settle(() => f.panel()?.getElementById("key-state").textContent.includes("已配置"));
    assert.equal(f.panel().getElementById("settings-panel").hidden, false);
    assert.equal(
      f.panel().getElementById("short-minutes").closest("section").id,
      "general-section",
    );
    assert.equal(
      f.panel().getElementById("setting-shortVideoExempt").closest("section").id,
      "general-section",
    );
    assert.equal(
      f.panel().getElementById("asr-concurrency").closest("section").id,
      "assist-section",
    );
    f.setPrompt("different-synthetic-key");
    await f.menu("BiliSkip · 配置 DeepSeek Key");
    assert.equal(f.values.get("biliskip:v1:deepseekKey"), "different-synthetic-key");
    assert.equal(f.window.localStorage.length, 0);
    assert.doesNotMatch(f.panel().textContent, /different-synthetic-key/);
    await settle(() => f.changes.size === 2);
    f.window.dispatchEvent(new f.window.Event("pagehide"));
    assert.equal(f.intervals.size, 0);
    assert.equal(f.document.getElementById("biliskip-userscript-root"), null);
    assert.equal(f.document.getElementById("biliskip-userscript-panel"), null);
    assert.equal(f.changes.size, 0);
    assert.equal(f.menus.size, 0);
  } finally {
    f.dom.window.close();
  }
});

test("bundle starts in raw/default environments and yields playback ownership to an active Chrome extension", async (t) => {
  for (const sandboxMode of ["raw", undefined]) {
    const active = browserFixture({ info: { sandboxMode } });
    t.after(() => active.close());
    await settle(
      () => active.document.getElementById("biliskip-userscript-root")?.dataset.state === "ready",
    );
    await active.menu("BiliSkip · 打开面板");
    await settle(() => active.panel()?.getElementById("source").textContent === "DeepSeek");
    assert.equal(active.menus.has("BiliSkip · 查看启动提示"), false);
    assert.equal(active.alerts.length, 0);
    assert.equal(active.values.get("biliskip:v1:deepseekKey"), "test-only-placeholder");
    assert.equal(
      active.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
      1,
    );
  }
  const existing = browserFixture({ extension: true });
  t.after(() => existing.close());
  await existing.menu("BiliSkip · 打开面板");
  await settle(() => existing.panel()?.getElementById("status").textContent.includes("Chrome 版"));
  assert.equal(existing.document.getElementById("biliskip-userscript-root"), null);
  assert.equal(existing.requests.length, 0);
});

test("BFCache restore recreates the userscript controller and reuses its saved model result", async (t) => {
  const f = browserFixture();
  t.after(() => f.close());
  await settle(
    () => f.document.getElementById("biliskip-userscript-root")?.dataset.state === "ready",
  );
  f.window.dispatchEvent(new f.window.PageTransitionEvent("pagehide", { persisted: true }));
  assert.equal(f.intervals.size, 0);
  f.window.dispatchEvent(new f.window.PageTransitionEvent("pageshow", { persisted: true }));
  await settle(
    () => f.document.getElementById("biliskip-userscript-root")?.dataset.state === "ready",
  );
  f.tick();
  assert.equal(
    f.document.getElementById("biliskip-userscript-root").dataset.cacheSource,
    "local-cache",
  );
  assert.equal(
    f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
    1,
  );
  assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
});

test("missing ASR resources leave the full subtitle, upload, marker, skip and cache paths working", async (t) => {
  let resourceReads = 0;
  const f = browserFixture({
    settings: { asrEnabled: true },
    gm: {
      getResourceUrl: async () => {
        resourceReads++;
        return undefined;
      },
    },
  });
  t.after(() => f.close());
  await settle(
    () => f.document.getElementById("biliskip-userscript-root")?.dataset.state === "ready",
  );
  assert.equal(resourceReads, 0, "subtitle analysis keeps optional resource reads lazy");
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  f.click(root.getElementById("check-asr-resources"));
  await settle(() => root.getElementById("asr-resource-status").dataset.state === "unavailable");
  assert.equal(resourceReads, 2);
  assert.equal(root.getElementById("setting-asrEnabled").disabled, true);
  assert.equal(root.getElementById("asr-resource-controls").disabled, true);
  assert.equal(root.getElementById("download-model").matches(":disabled"), true);
  assert.equal(root.getElementById("setting-asrUpload").disabled, false);
  assert.equal(root.getElementById("setting-consent"), null);
  assert.equal(root.getElementById("setting-autoSkip").disabled, false);
  assert.equal(root.getElementById("setting-sharedRead").disabled, false);
  assert.equal(root.getElementById("check-asr-resources").disabled, false);
  assert.equal(f.values.get(SETTINGS_KEY).asrEnabled, true);
  assert.equal(f.menus.has("BiliSkip · 查看启动提示"), false);
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
  f.video.currentTime = 8;
  f.video.dispatchEvent(new f.window.Event("seeked"));
  f.video.currentTime = 12;
  f.tick();
  assert.equal(f.video.currentTime, 20.05);
  f.click(root.getElementById("undo"));
  await flush();
  assert.equal(f.video.currentTime, 12);
  f.click(root.getElementById("online"));
  await settle(() => {
    f.tick();
    return root.getElementById("source").textContent === "线上缓存";
  });
  assert.equal(
    f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
    1,
  );
  f.window.history.pushState({}, "", "/video/BV1pFUDBKE8Y/");
  f.tick();
  await settle(
    () => f.document.getElementById("biliskip-userscript-root").dataset.state === "ready",
  );
  assert.equal(resourceReads, 2, "SPA subtitle reads keep the failed ASR dependency dormant");
  assert.equal(f.alerts.length, 0);

  // Test-only manager recovery using the real pinned assets, without an HTTP fallback.
  const urls = new Map();
  for (const asset of ASR_ASSETS) {
    const bytes = await readFile(
      new URL(`../../extension/asr/vendor/${asset.file}`, import.meta.url),
    );
    urls.set(asset.name, `data:application/octet-stream;base64,${bytes.toString("base64")}`);
  }
  f.gm.getResourceUrl = async (name) => urls.get(name);
  f.click(root.getElementById("check-asr-resources"));
  await settle(() => root.getElementById("asr-resource-status").dataset.state === "ready");
  assert.equal(root.getElementById("setting-asrEnabled").disabled, false);
  assert.equal(root.getElementById("setting-asrEnabled").checked, true);
  assert.equal(root.getElementById("asr-resource-controls").disabled, false);
  assert.equal(root.getElementById("download-model").matches(":disabled"), false);
  assert.equal(f.requests.filter(({ details }) => details.url.includes("/audio.m4a")).length, 0);
});

test("no-subtitle startup reports ASR-only degradation before audio or paid model requests", async (t) => {
  const f = browserFixture({
    settings: { asrEnabled: true },
    network: {
      handler: (details) =>
        new URL(details.url).pathname === "/x/player/wbi/v2"
          ? {
              status: 200,
              response: new TextEncoder().encode(
                JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }),
              ).buffer,
            }
          : undefined,
    },
  });
  t.after(() => f.close());
  await settle(
    () =>
      f.document.getElementById("biliskip-userscript-root")?.dataset.errorCode ===
      "ASR_UNAVAILABLE",
  );
  await f.menu("BiliSkip · 设置");
  assert.match(f.panel().getElementById("asr-resource-status").textContent, /当前页面暂停/);
  assert.equal(f.menus.has("BiliSkip · 查看启动提示"), false);
  assert.equal(
    f.requests.filter(({ details }) => /playurl|chat\/completions|audio\.m4a/.test(details.url))
      .length,
    0,
  );
  assert.equal(f.values.get(SETTINGS_KEY).asrEnabled, true);
});

test("model pre-download checks optional resources first and keeps cached-model inspection available", async (t) => {
  const f = browserFixture();
  t.after(() => f.close());
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  f.click(root.getElementById("download-model"));
  await settle(
    () =>
      root.getElementById("asr-resource-status").dataset.state === "unavailable" &&
      root.getElementById("model-status").textContent.includes("当前页面暂停"),
  );
  assert.equal(root.getElementById("download-model").matches(":disabled"), true);
  assert.equal(root.getElementById("check-model-cache").disabled, false);
  assert.equal(root.getElementById("cancel-model-download").hidden, true);
  assert.equal(
    f.requests.some(({ details }) => /\.onnx|\.wasm|support\.bin/.test(details.url)),
    false,
  );
});

test("combined shared-service and ASR-resource outages preserve analysis, local skip and keyless playback", async (t) => {
  for (const key of ["test-only-placeholder", ""]) {
    const f = browserFixture({
      key,
      settings: { asrEnabled: true },
      network: {
        handler: (details) =>
          new URL(details.url).hostname.endsWith("biliskipad.bakapiano.com")
            ? { status: 503, response: new ArrayBuffer(0) }
            : undefined,
      },
    });
    t.after(() => f.close());
    await settle(
      () =>
        f.document.getElementById("biliskip-userscript-root")?.dataset.state ===
        (key ? "ready" : "idle"),
    );
    await f.menu("BiliSkip · 设置");
    const root = f.panel();
    f.click(root.getElementById("check-asr-resources"));
    await settle(() => root.getElementById("asr-resource-status").dataset.state === "unavailable");
    assert.match(root.getElementById("status").textContent, /503/);
    assert.equal(f.menus.has("BiliSkip · 查看启动提示"), false);
    assert.equal(f.video.paused, false);
    assert.equal(root.getElementById("toggle").disabled, false);
    assert.equal(root.getElementById("setting-sharedRead").disabled, false);
    assert.equal(
      f.requests.filter(({ details }) => details.url.includes("/chat/completions")).length,
      key ? 1 : 0,
    );
    f.tick();
    if (key) {
      assert.equal(root.getElementById("source").textContent, "DeepSeek");
      assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
      f.video.currentTime = 8;
      f.video.dispatchEvent(new f.window.Event("seeked"));
      f.video.currentTime = 12;
      f.tick();
      assert.equal(f.video.currentTime, 20.05);
      f.click(root.getElementById("online"));
      await settle(() => {
        f.tick();
        return root.getElementById("source").textContent === "本地缓存";
      });
      assert.match(root.getElementById("status").textContent, /503/);
      assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 2);
    } else {
      assert.equal(root.getElementById("source").textContent, "缓存模式");
      assert.equal(f.document.querySelectorAll(".biliskip-native-marker").length, 0);
      f.video.currentTime = 12;
      f.video.dispatchEvent(new f.window.Event("seeked"));
      assert.equal(f.video.currentTime, 12);
    }
    assert.equal(f.alerts.length, 0);
  }
});

for (const provider of ["deepseek", "compatible"]) {
  test(`userscript provider fields stay exclusive from ${provider} through switches and remount`, async (t) => {
    const fixture = browserFixture({
      key: "",
      settings: {
        modelProvider: provider,
        gatewayUrl: "http://127.0.0.1:7654/v1",
        autoAnalyze: false,
        sharedRead: false,
      },
    });
    t.after(() => fixture.close());
    await fixture.menu("BiliSkip · 设置");
    const root = fixture.panel();
    await settle(
      () =>
        root.getElementById("provider").value === provider &&
        root.getElementById("key-state").textContent,
    );
    const assertFields = (selected) => {
      assert.equal(root.getElementById("deepseek-fields").hidden, selected === "compatible");
      assert.equal(root.getElementById("gateway-fields").hidden, selected !== "compatible");
      assert.equal(
        root.getElementById("preset-deepseek").getAttribute("aria-pressed"),
        selected === "deepseek" ? "true" : "false",
      );
    };
    assert.equal(root.querySelectorAll("#model-section .bs-seg").length, 0);
    assert.equal(
      root.querySelectorAll("#gateway-fields .bs-row, #asr-api-fields .bs-row").length,
      0,
    );
    assert.doesNotMatch(root.getElementById("model-section").textContent, /DeepSeek 官方/);
    assertFields(provider);
    for (const selected of ["compatible", "deepseek", "compatible"]) {
      root.getElementById("provider").value = selected;
      await fixture.change(root.getElementById("provider"));
      assertFields(selected);
    }
    fixture.click(root.getElementById("preset-deepseek"));
    await settle(() => root.getElementById("provider").value === "deepseek");
    assertFields("deepseek");
    assert.equal(root.getElementById("preset-custom").getAttribute("aria-pressed"), "false");

    fixture.click(root.getElementById("preset-openai"));
    await settle(
      () =>
        root.getElementById("provider").value === "compatible" &&
        root.getElementById("preset-openai").getAttribute("aria-pressed") === "true",
    );
    assertFields("compatible");
    assert.equal(root.getElementById("preset-custom").getAttribute("aria-pressed"), "false");
    assert.equal(root.getElementById("gateway-endpoint-toggle").hidden, false);
    assert.equal(
      root.getElementById("gateway-endpoint-toggle").getAttribute("aria-expanded"),
      "false",
    );
    assert.equal(root.getElementById("gateway-endpoint-fields").hidden, true);

    fixture.click(root.getElementById("gateway-endpoint-toggle"));
    await settle(() => root.getElementById("gateway-endpoint-fields").hidden === false);
    assert.equal(
      root.getElementById("gateway-endpoint-toggle").getAttribute("aria-expanded"),
      "true",
    );

    fixture.click(root.getElementById("preset-custom"));
    await settle(
      () => root.getElementById("preset-custom").getAttribute("aria-pressed") === "true",
    );
    assertFields("compatible");
    assert.equal(root.getElementById("preset-openai").getAttribute("aria-pressed"), "false");
    assert.equal(root.getElementById("gateway-endpoint-toggle").hidden, true);
    assert.equal(root.getElementById("gateway-endpoint-fields").hidden, false);
    fixture.click(root.getElementById("close-panel"));
    await fixture.menu("BiliSkip · 设置");
    await settle(() => fixture.panel().getElementById("provider").value === "compatible");
    assert.equal(fixture.panel().getElementById("deepseek-fields").hidden, true);
    assert.equal(fixture.panel().getElementById("gateway-fields").hidden, false);
  });
}

test("userscript unified settings header, tabs and theme switch work cleanly", async (t) => {
  const fixture = browserFixture({ key: "", settings: { autoAnalyze: false, sharedRead: false } });
  t.after(() => fixture.close());
  await fixture.menu("BiliSkip · 设置");
  const root = fixture.panel();
  const header = root.querySelector(".bs-drawer-top");
  for (const id of ["back-to-video", "settings-status", "retry-save"]) {
    assert.ok(header.contains(root.getElementById(id)));
  }
  const tabs = [...root.querySelectorAll('.bs-drawer-tabs[aria-label="设置分区"] button')];
  assert.deepEqual(
    tabs.map((btn) => btn.textContent),
    ["常规与跳过", "AI 模型", "共享与转写", "桌宠挂件", "本地记录"],
  );
  const expectedSections = [
    "general-section",
    "model-section",
    "assist-section",
    "pet-section",
    "cache-section",
  ];
  for (const [index, tab] of tabs.entries()) {
    assert.ok(tab.querySelector("svg.bs-icon"));
    fixture.click(tab);
    await flush();
    assert.equal(tab.getAttribute("aria-current"), "page");
    assert.equal(root.getElementById(expectedSections[index]).hidden, false);
  }
  fixture.click(tabs[0]);
  await flush();
  fixture.click(root.getElementById("theme-light"));
  await flush();
  assert.equal(root.host.dataset.theme, "light");
  assert.equal(fixture.values.get(SETTINGS_KEY).theme, "light");
  fixture.click(root.getElementById("theme-dark"));
  await flush();
  assert.equal(root.host.dataset.theme, "dark");
  assert.equal(fixture.values.get(SETTINGS_KEY).theme, "dark");
  assert.equal(fixture.window.location.hash, "");
  fixture.click(root.getElementById("back-to-video"));
  assert.equal(root.getElementById("settings-panel").hidden, true);
  assert.equal(root.querySelector("main").hidden, false);
});

test("userscript switches and number controls auto-save and preserve an unrelated failed field", async (t) => {
  const f = browserFixture();
  t.after(() => f.close());
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  await settle(() => root.getElementById("key-state").textContent.includes("已配置"));
  const toggle = root.getElementById("setting-asrUpload");
  assert.equal(toggle.getAttribute("role"), "switch");
  const sections = root.querySelectorAll("#settings-panel section");
  assert.equal(sections.length, 5);
  for (const input of root.querySelectorAll(".bs-switch")) {
    assert.equal(input.getAttribute("role"), "switch");
  }
  toggle.checked = false;
  await f.change(toggle, false);
  assert.equal(f.values.get(SETTINGS_KEY).asrUpload, true);
  await f.change(toggle);
  assert.equal(f.values.get(SETTINGS_KEY).asrUpload, false);
  const number = root.getElementById("short-minutes");
  number.value = "-1";
  await f.change(number);
  assert.match(root.getElementById("settings-status").textContent, /有效范围/);
  assert.equal(f.values.get(SETTINGS_KEY).shortVideoMinutes, 3);
  toggle.checked = true;
  await f.change(toggle);
  assert.match(root.getElementById("settings-status").textContent, /有效范围/);
  number.value = "1.5";
  await f.change(number);
  assert.equal(f.values.get(SETTINGS_KEY).shortVideoMinutes, 1.5);
  assert.equal(root.getElementById("retry-save").hidden, true);
  f.click(root.getElementById("close-panel"));
  await f.menu("BiliSkip · 设置");
  await settle(() => f.panel()?.getElementById("short-minutes").value === "1.5");
});

test("native userscript button opens the drawer, remounts once and yields to an installed extension", async (t) => {
  const f = browserFixture();
  t.after(() => f.close());
  await settle(() => f.document.querySelector(".biliskip-player-button"));
  let button = f.document.querySelector(".biliskip-player-button");
  button.click();
  assert.equal(f.panel(), undefined, "synthetic click stays inert");
  f.click(button);
  await settle(() => f.panel());
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(f.panel().querySelectorAll(".project-links").length, 0);
  f.click(button);
  assert.equal(f.panel(), undefined);
  const controls = f.document.querySelector(".bpx-player-control-bottom-right");
  controls.replaceWith(controls.cloneNode(false));
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-player-button").length, 1);
  button = f.document.querySelector(".biliskip-player-button");
  f.click(button);
  await settle(() => f.panel());
  const extension = f.document.createElement("div");
  extension.id = "biliskip-extension-root";
  f.document.body.append(extension);
  f.tick();
  assert.equal(f.document.querySelectorAll(".biliskip-player-button").length, 0);
  assert.equal(f.document.getElementById("biliskip-userscript-panel"), null);
});

test("userscript pet preferences persist in GM and update the shared live pet", async (t) => {
  const f = browserFixture({ settings: { autoAnalyze: false } });
  t.after(() => f.close());
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  await settle(() => root.getElementById("pet-save-status").textContent.includes("自动保存"));
  const enabled = root.getElementById("pet-enabled");
  enabled.checked = true;
  await f.change(enabled);
  await settle(() => f.document.querySelector(".biliskip-pet"));
  const mirror = root.getElementById("pet-mirror");
  mirror.checked = true;
  await f.change(mirror);
  await settle(() => f.document.querySelector(".biliskip-pet")?.dataset.mirrored === "true");
  const scene = root.getElementById("pet-scene");
  scene.value = "skip";
  await f.change(scene);
  assert.equal(root.getElementById("pet-detail"), null);
  const title = root.getElementById("pet-title");
  title.value = "跳过 {seconds} 秒啦";
  await f.change(title);
  assert.equal(f.values.get(SETTINGS_KEY).petDialogues.skip.title, title.value);
  assert.equal(f.values.get(SETTINGS_KEY).petMirror, true);
  enabled.checked = false;
  await f.change(enabled);
  await settle(() => !f.document.querySelector(".biliskip-pet"));
  f.click(root.getElementById("close-panel"));
  await f.menu("BiliSkip · 设置");
  await settle(() => f.panel()?.getElementById("pet-mirror").checked === true);
  assert.equal(f.panel().getElementById("pet-enabled").checked, false);
});

test("userscript loads legacy GM captions as one title and writes the migrated version on save", async (t) => {
  const f = browserFixture({
    settings: {
      autoAnalyze: false,
      petDialogueVersion: 1,
      petDialogues: { idle: { title: "我在", detail: "陪你看视频" } },
    },
  });
  t.after(() => f.close());
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  await settle(() => root.getElementById("pet-title").value === "我在\n陪你看视频");
  const mirror = root.getElementById("pet-mirror");
  mirror.checked = true;
  await f.change(mirror);
  assert.equal(f.values.get(SETTINGS_KEY).petDialogueVersion, 4);
  assert.deepEqual(f.values.get(SETTINGS_KEY).petDialogues, {
    idle: { title: "我在\n陪你看视频" },
  });
});

test("userscript custom audio uses local files and GM storage, then restores default sounds", async (t) => {
  const f = browserFixture({ settings: { autoAnalyze: false } });
  t.after(() => f.close());
  // Test-only media metadata stand-in. Real decode is verified in Chromium.
  f.window.Audio = class extends f.window.EventTarget {
    duration = 0.24;
    set src(_value) {
      queueMicrotask(() => this.dispatchEvent(new f.window.Event("loadedmetadata")));
    }
    removeAttribute() {}
    load() {}
  };
  f.window.URL.createObjectURL = () => "blob:userscript-test";
  f.window.URL.revokeObjectURL = () => {};
  await f.menu("BiliSkip · 设置");
  const root = f.panel();
  await settle(() => root.getElementById("pet-save-status").textContent.includes("自动保存"));
  const bytes = await readFile(new URL("../../assets/pet/press.mp3", import.meta.url));
  const input = root.getElementById("pet-audio-file");
  Object.defineProperty(input, "files", {
    value: [
      {
        name: "click.mp3",
        type: "audio/mpeg",
        size: bytes.length,
        arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      },
    ],
  });
  await f.change(input);
  assert.equal(f.values.get(SETTINGS_KEY).petAudioName, "click.mp3");
  assert.equal(
    f.values.get(SETTINGS_KEY).petAudio,
    `data:audio/mpeg;base64,${bytes.toString("base64")}`,
  );
  assert.equal(
    f.requests.some(({ details }) => String(details.data || "").includes("data:audio/")),
    false,
  );
  f.click(root.getElementById("pet-audio-reset"));
  await settle(() => f.values.get(SETTINGS_KEY).petAudio === "");
  assert.equal(f.values.get(SETTINGS_KEY).petAudioName, "");
});

test("userscript bundle main entry routes both gateway and asrApi targets through createGMFetch", async () => {
  const source = await readFile(new URL("../../userscript/main.js", import.meta.url), "utf8");
  assert.match(source, /asrApi:\s*asrApiConfig\(saved\)/);
  assert.match(source, /gateway:\s*gatewayConfig\(saved\)/);
});

test("userscript player bar manual mark renders live timeline pin, keeps fine-tune open and passes playback keys through drawer", async (t) => {
  const f = browserFixture({ settings: { autoAnalyze: false, autoSkip: false } });
  t.after(() => f.close());
  await settle(
    () =>
      Boolean(f.document.querySelector(".biliskip-mark-button")) &&
      f.document.getElementById("biliskip-userscript-root")?.dataset.state !== "loading",
  );
  f.tick();
  const markBtn = f.document.querySelector(".biliskip-mark-button");
  const cancelBtn = f.document.querySelector(".biliskip-mark-cancel-button");
  assert.equal(cancelBtn.hidden, true);

  // Click start on player bar -> live pending pin appears and cancel button reveals
  f.video.currentTime = 20;
  f.click(markBtn);
  await flush();
  assert.equal(markBtn.dataset.capturing, "true");
  assert.equal(cancelBtn.hidden, false);
  const pin = f.document.querySelector(".biliskip-pending-marker");
  assert.ok(pin, "pending start pin rendered on native timeline");
  assert.equal(pin.style.left, "20%");

  // Click end on player bar -> golden native marker replaces pin
  f.video.currentTime = 35;
  f.click(markBtn);
  await settle(() => f.document.querySelectorAll(".biliskip-native-marker").length >= 1);
  assert.equal(f.document.querySelector(".biliskip-pending-marker"), null);
  assert.equal(cancelBtn.hidden, true);

  // Open drawer -> expand 微调 -> verify #edit-mode-pill replaces #auto-skip-wrap -> click -0.5s -> editor stays open
  f.click(f.document.querySelector(".biliskip-player-button"));
  await settle(() => Boolean(f.panel()?.querySelector('[aria-label="微调第 1 段起止边界"]')));
  const root = f.panel();
  assert.equal(root.getElementById("edit-mode-pill").hidden, true);
  assert.equal(root.getElementById("auto-skip-wrap").hidden, false);
  f.click(root.querySelector('[aria-label="微调第 1 段起止边界"]'));
  await flush();
  assert.ok(root.querySelector(".segment-edit"), "fine-tune editor opened");
  assert.equal(root.getElementById("edit-mode-pill").hidden, false);
  assert.equal(root.getElementById("auto-skip-wrap").hidden, true);
  assert.equal(root.querySelector('[data-edit-input="start"]').value, "00:20.0");

  f.click(root.querySelector('[data-edit-boundary="start:-0.5"]'));
  await settle(() => root.querySelector('[data-edit-input="start"]')?.value === "00:19.5");
  assert.ok(root.querySelector(".segment-edit"), "fine-tune editor stays open after edit");
  assert.equal(root.querySelector(".segment-time").textContent, "00:19.5–00:35.0");
  assert.equal(root.querySelector('[data-segment-action="delete"]')?.textContent, "删除");

  // Verify keyboard pass-through on closed Shadow DOM drawer: Space/ArrowRight pass when not in input, stop when in input
  let docReceivedSpace = 0;
  let docReceivedInInput = 0;
  f.document.addEventListener("keydown", (event) => {
    if (event.key === " ") {
      docReceivedSpace++;
    }
    if (event.key === "ArrowRight") {
      docReceivedInInput++;
    }
  });
  const drawerEl = root.querySelector(".biliskip-drawer");
  drawerEl.dispatchEvent(
    new f.window.KeyboardEvent("keydown", { key: " ", bubbles: true, composed: true }),
  );
  assert.equal(docReceivedSpace, 1, "Space passes out of drawer when not editing an input");
  const brandInput = root.querySelector('[data-edit-brand="true"]');
  brandInput.dispatchEvent(
    new f.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, composed: true }),
  );
  assert.equal(docReceivedInInput, 0, "Keys stay inside drawer when focused on an input");

  // Clicking #exit-edit-mode collapses 微调 and restores #auto-skip-wrap
  f.click(root.getElementById("exit-edit-mode"));
  await flush();
  assert.equal(root.querySelector(".segment-edit"), null);
  assert.equal(root.getElementById("edit-mode-pill").hidden, true);
  assert.equal(root.getElementById("auto-skip-wrap").hidden, false);
});
