import assert from "node:assert/strict";
import { test } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import { DEFAULT_SETTINGS } from "../extension/lib/constants.js";
import { TWO_TIER_PROMPT_VERSION } from "../extension/lib/two-tier.js";
import { UserscriptRuntime } from "./userscript/src-modules.js";
import { gmFixture, lockFixture, twoTierOutput } from "./userscript/fixtures.js";
import { deferred, flush, usage } from "./extension/fixtures.js";

test("dual-platform parity: Chrome background and UserscriptRuntime share two-tier pipeline, default settings and FIFO queuing", async () => {
  const original = {
    chrome: globalThis.chrome,
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
  };
  const subtitleJson = JSON.stringify({
    body: [
      { from: 0, to: 10, content: "正文开头" },
      { from: 10, to: 15, content: "感谢测试品牌赞助，欢迎购买" },
      { from: 15, to: 20, content: "点击链接领取测试优惠" },
      { from: 20, to: 30, content: "说回正题" },
    ],
  });
  const modelResponse = () =>
    new Response(
      JSON.stringify({
        usage,
        choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  // 1. Setup Chrome background
  const chromeData = {
    settings: { ...DEFAULT_SETTINGS, sharedRead: false, sharedUpload: false, autoUpload: false },
    settingsVersion: 2,
    deepseekKey: "sk-parity-test-key-1234",
  };
  const chromeListeners = [];
  const chromeTabUrls = new Map([
    [1, "https://www.bilibili.com/video/BV1pFUDBKE8X/"],
    [2, "https://www.bilibili.com/video/BV1eVaz6UENn/"],
  ]);
  const chromeStarted = deferred();
  const chromeGate = deferred();
  let chromeModelCalls = 0;

  globalThis.indexedDB = new IDBFactory();
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/x/web-interface/view")) {
      const bvid = new URL(href).searchParams.get("bvid");
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            bvid,
            aid: 123,
            title: "合成测试视频",
            pages: [{ page: 1, cid: 34253507696, part: "P1", duration: 100 }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (href.includes("/x/player/wbi/v2")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                { lan: "zh-CN", subtitle_url: "https://aisubtitle.hdslb.com/bfs/t.json" },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (href.includes("aisubtitle.hdslb.com")) {
      return new Response(subtitleJson, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.includes("api.deepseek.com")) {
      chromeModelCalls++;
      if (chromeModelCalls === 1) {
        chromeStarted.resolve();
        await chromeGate.promise;
      }
      return modelResponse();
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };
  globalThis.chrome = {
    runtime: {
      id: "parity-ext",
      getURL: (p) => `chrome-extension://parity-ext/${p}`,
      openOptionsPage: async () => {},
      onMessage: { addListener: (fn) => chromeListeners.push(fn) },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, chromeData[k]])),
        set: async (v) => Object.assign(chromeData, v),
      },
      session: { setAccessLevel: async () => {} },
    },
    tabs: {
      onRemoved: { addListener() {} },
      query: async () => [],
      get: async (id) => ({ id, url: chromeTabUrls.get(id) }),
      sendMessage: async () => ({}),
    },
    permissions: { contains: async () => true },
  };

  try {
    await import(`../extension/background.js?parity=${crypto.randomUUID()}`);
    const sendChrome = (tabId, message) =>
      new Promise((resolve) =>
        chromeListeners[0](
          message,
          { id: "parity-ext", frameId: 0, tab: { id: tabId }, url: chromeTabUrls.get(tabId) },
          resolve,
        ),
      );
    const uiSender = { id: "parity-ext", url: "chrome-extension://parity-ext/options.html" };

    // 2. Setup UserscriptRuntime (default settings parity)
    const freshGm = gmFixture();
    const freshUser = new UserscriptRuntime({
      gm: freshGm.gm,
      locks: lockFixture(),
      location: { href: "https://www.bilibili.com/video/BV1pFUDBKE8X/" },
      openOptions() {},
    });
    const chromeDefaultSettings = (
      await new Promise((resolve) => {
        chromeData.deepseekKey = "";
        chromeData.settings = { ...DEFAULT_SETTINGS };
        chromeListeners[0]({ type: "GET_SETTINGS" }, uiSender, resolve);
      })
    ).data;
    const userscriptDefaultSettings = (await freshUser.handle({ type: "GET_ACTIVE" })).settings;
    assert.match(chromeDefaultSettings.bsbUserId, /^[a-f0-9]{36}$/);
    assert.match(userscriptDefaultSettings.bsbUserId, /^[a-f0-9]{36}$/);
    assert.deepEqual(
      { ...userscriptDefaultSettings, bsbUserId: "" },
      { ...chromeDefaultSettings, bsbUserId: "" },
    );
    assert.equal(userscriptDefaultSettings.promptVersion, TWO_TIER_PROMPT_VERSION);
    assert.equal(freshUser.service.model.decisionMode, "two-tier");
    assert.equal(freshUser.service.model.stream, false);

    // 3. Re-enable key on Chrome and verify 2-tab concurrent FIFO queuing (no BUSY!)
    chromeData.deepseekKey = "sk-parity-test-key-1234";
    chromeData.settings = {
      ...DEFAULT_SETTINGS,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
    };
    const ep1 = { bvid: "BV1pFUDBKE8X", page: 1 };
    const ep2 = { bvid: "BV1eVaz6UENn", page: 1 };
    const chromeP1 = sendChrome(1, { type: "ANALYZE", video: ep1, force: false, automatic: false });
    await chromeStarted.promise;
    const chromeP2 = sendChrome(2, { type: "ANALYZE", video: ep2, force: false, automatic: false });
    await flush();
    assert.equal(chromeModelCalls, 1, "Chrome Tab 2 queues behind Tab 1");
    chromeGate.resolve();
    const [c1, c2] = await Promise.all([chromeP1, chromeP2]);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.equal(c1.data.record.decisionMode, "two-tier");
    assert.equal(c2.data.record.decisionMode, "two-tier");
    assert.equal(c1.data.record.promptVersion, TWO_TIER_PROMPT_VERSION);
    assert.equal(chromeModelCalls, 2);

    // 4. Verify Userscript 2-tab concurrent FIFO queuing (no BUSY!)
    const usStarted = deferred();
    const usGate = deferred();
    let usModelCalls = 0;
    const locks = lockFixture();
    const sharedValues = new Map();
    const makeTab = (bvid) => {
      const f = gmFixture({
        values: sharedValues,
        handler: (details) => {
          if (new URL(details.url).pathname === "/chat/completions") {
            usModelCalls++;
            if (usModelCalls === 1) {
              usStarted.resolve();
              return usGate.promise;
            }
            return {
              status: 200,
              response: new TextEncoder().encode(
                JSON.stringify({
                  usage,
                  choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
                }),
              ).buffer,
            };
          }
          return undefined;
        },
      });
      const runtime = new UserscriptRuntime({
        gm: f.gm,
        locks,
        location: { href: `https://www.bilibili.com/video/${bvid}/` },
        openOptions() {},
      });
      runtime.service.bili.pause = async () => {};
      return runtime;
    };
    const usTab1 = makeTab(ep1.bvid);
    const usTab2 = makeTab(ep2.bvid);
    await usTab1.saveKey("sk-parity-test-key-1234");
    await usTab1.saveSettings({
      consent: true,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
    });
    const usP1 = usTab1.handle({ type: "ANALYZE", video: ep1, force: false, automatic: false });
    await usStarted.promise;
    const usP2 = usTab2.handle({ type: "ANALYZE", video: ep2, force: false, automatic: false });
    await flush();
    assert.equal(usModelCalls, 1, "Userscript Tab 2 queues behind Tab 1");
    usGate.resolve({
      status: 200,
      response: new TextEncoder().encode(
        JSON.stringify({
          usage,
          choices: [{ finish_reason: "stop", message: { content: twoTierOutput } }],
        }),
      ).buffer,
    });
    const [u1, u2] = await Promise.all([usP1, usP2]);
    assert.equal(u1.record.decisionMode, "two-tier");
    assert.equal(u2.record.decisionMode, "two-tier");
    assert.equal(u1.record.promptVersion, TWO_TIER_PROMPT_VERSION);
    assert.equal(u2.record.promptVersion, TWO_TIER_PROMPT_VERSION);
    assert.equal(usModelCalls, 2);
  } finally {
    Object.assign(globalThis, original);
  }
});
