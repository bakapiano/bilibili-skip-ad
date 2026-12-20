import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { BILIBILI_PAGE_MATCHES, DEFAULT_SETTINGS } from "../../extension/lib/constants.js";
import { ref } from "./fixtures.js";

test("background startup, sender checks and network-error response preserve secret isolation", async () => {
  const original = {
    chrome: globalThis.chrome,
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
  };
  const data = {
    settings: {
      ...DEFAULT_SETTINGS,
      consent: true,
      petDialogueVersion: 1,
      petDialogues: { idle: { title: "陪伴", detail: "迁移旧说明" } },
    },
    deepseekKey: "private-test-key",
    sharedToken: "private-test-token",
  };
  const access = [];
  const listeners = [];
  const queriedTabFilters = [];
  let openedOptionsCount = 0;
  let fetchCalls = 0;
  let currentUrl = `https://www.bilibili.com/video/${ref.bvid}`;
  globalThis.indexedDB = new IDBFactory();
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new TypeError("private-internal-exception");
  };
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (p) => `chrome-extension://test-extension/${p}`,
      openOptionsPage: async () => {
        openedOptionsCount++;
      },
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        setAccessLevel: async (v) => access.push(v),
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, data[k]])),
        set: async (v) => Object.assign(data, v),
      },
      session: { setAccessLevel: async (v) => access.push(v) },
    },
    tabs: {
      onRemoved: { addListener() {} },
      query: async (filter) => {
        queriedTabFilters.push(filter);
        return [];
      },
      get: async (id) => ({ id, url: currentUrl }),
      sendMessage: async () => ({}),
    },
    permissions: { contains: async () => false },
  };
  try {
    await import(`../../extension/background.js?test=${crypto.randomUUID()}`);
    const sender = {
      id: "test-extension",
      frameId: 0,
      tab: { id: 7 },
      url: `https://www.bilibili.com/video/${ref.bvid}`,
    };
    const request = (message, source = sender) =>
      new Promise((resolve) => listeners[0](message, source, resolve));
    const result = await request({ type: "GET_PAGE_STATE", video: ref });
    assert.equal(result.ok, true);
    assert.equal(result.data.error.code, "BILI_NETWORK");
    assert.match(result.data.error.message, /读取 B 站字幕失败/);
    assert.equal(result.data.settings.hasKey, true);
    assert.equal(result.data.settings.consent, true);
    assert.equal(result.data.settings.localOnly, undefined);
    assert.equal(result.data.settings.promptVersion, "topic-quotation-v1-local-retry1");
    assert.equal(result.data.settings.sharedUpload, true);
    assert.equal(result.data.settings.sharedRead, true);
    assert.equal(result.data.settings.autoUpload, true);
    assert.equal(result.data.settings.asrUpload, true);
    assert.equal(data.settings.sharedUpload, true, "stored preferences are preserved");
    assert.equal(JSON.stringify(result).includes("private-"), false);
    assert.deepEqual(access, [
      { accessLevel: "TRUSTED_CONTEXTS" },
      { accessLevel: "TRUSTED_CONTEXTS" },
    ]);
    assert.equal(
      (await request({ type: "SAVE_SETTINGS", settings: { consent: false } })).error.code,
      "SENDER",
    );
    assert.equal((await request({ type: "GET_SETTINGS" })).error.code, "SENDER");
    assert.equal(
      (await request({ type: "GET_PAGE_STATE", video: ref }, { ...sender, frameId: 1 })).error.code,
      "SENDER",
    );
    assert.equal(fetchCalls, 1);
    const ui = { id: "test-extension", url: "chrome-extension://test-extension/options.html" };
    assert.equal(data.settingsVersion, 2);
    assert.equal(data.settings.petDialogueVersion, 4);
    assert.deepEqual(data.settings.petDialogues, { idle: { title: "陪伴\n迁移旧说明" } });
    assert.equal((await request({ type: "GET_SETTINGS" }, ui)).data.hasSharedToken, true);
    const changedOrigin = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {
          sharedBaseUrl: "https://another.example.com",
          sharedRead: false,
          sharedUpload: false,
          asrUpload: false,
        },
      },
      ui,
    );
    assert.equal(changedOrigin.ok, true);
    assert.equal(changedOrigin.data.hasSharedToken, false);
    assert.equal(data.sharedToken, "private-test-token");
    const restoredOrigin = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {
          sharedBaseUrl: DEFAULT_SETTINGS.sharedBaseUrl,
        },
      },
      ui,
    );
    assert.equal(restoredOrigin.data.hasSharedToken, true);
    const cache = await request({ type: "GET_CACHE" }, ui);
    assert.equal(cache.data.stats.apiCalls, 0);
    assert.equal(cache.data.stats.records, 0);
    currentUrl = "https://www.bilibili.com/video/BV1WhE1zeEWH";
    const switched = await request({
      type: "GET_PAGE_STATE",
      video: { bvid: "BV1WhE1zeEWH", page: 1 },
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.data.error.code, "BILI_NETWORK");
    assert.equal((await request({ type: "GET_PAGE_STATE", video: ref })).error.code, "SENDER");
    const concurrent = await Promise.all([
      request({ type: "SAVE_SETTINGS", settings: { autoSkip: true } }, ui),
      request({ type: "SAVE_SETTINGS", settings: { confidenceThreshold: 0.94 } }, ui),
    ]);
    assert.ok(concurrent.every((response) => response.ok));
    assert.equal(data.settings.autoSkip, true);
    assert.equal(data.settings.confidenceThreshold, 0.94);
    const petSettings = {
      petEnabled: true,
      petMirror: true,
      petVolume: 35,
      petDialogues: { skip: { title: "已跳过 {seconds} 秒" } },
    };
    const petSaved = await request({ type: "SAVE_SETTINGS", settings: petSettings }, ui);
    assert.equal(petSaved.ok, true);
    assert.equal(petSaved.data.petMirror, true);
    assert.deepEqual(petSaved.data.petDialogues, petSettings.petDialogues);
    assert.equal(JSON.stringify(petSaved).includes("private-"), false);
    const invalidPet = await request(
      { type: "SAVE_SETTINGS", settings: { petImage: "https://example.com/pet.png" } },
      ui,
    );
    assert.equal(invalidPet.error.code, "SETTINGS");
    assert.equal(data.settings.petImage, "");
    const invalidGateway = await request(
      {
        type: "SAVE_SETTINGS",
        settings: { modelProvider: "compatible", gatewayUrl: "not a url" },
      },
      ui,
    );
    assert.equal(invalidGateway.ok, false);
    assert.equal(invalidGateway.error.code, "SETTINGS");
    assert.doesNotMatch(invalidGateway.error.message, /操作暂未完成/);
    const ollamaSaved = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {
          modelProvider: "compatible",
          gatewayUrl: "http://127.0.0.1:11434/v1",
          gatewayProtocol: "openai",
          gatewayNoKey: true,
          gatewayEndpoint: "",
          gatewayModel: "",
        },
      },
      ui,
    );
    assert.equal(ollamaSaved.ok, true);
    assert.equal(ollamaSaved.data.gatewayUrl, "http://127.0.0.1:11434/v1");
    assert.equal(ollamaSaved.data.gatewayNoKey, true);
    const customCleared = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {
          modelProvider: "compatible",
          gatewayUrl: "",
          gatewayModel: "",
          gatewayEndpoint: "",
        },
      },
      ui,
    );
    assert.equal(customCleared.ok, true);
    assert.equal(customCleared.data.gatewayUrl, "");

    // ASR API secret isolation + LIST_ASR_MODELS sender check
    const asrSaved = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {
          asrEnabled: true,
          asrProvider: "api",
          asrApiUrl: "http://127.0.0.1:8000/v1",
          asrApiProtocol: "openai_audio",
          asrApiModel: "Qwen/Qwen3-ASR-0.6B",
          asrApiNoKey: false,
        },
        asrApiKey: "private-asr-secret",
      },
      ui,
    );
    assert.equal(asrSaved.ok, true);
    assert.equal(asrSaved.data.hasAsrApiKey, true);
    assert.equal(asrSaved.data.asrReady, true);
    assert.equal(JSON.stringify(asrSaved).includes("private-asr-secret"), false);
    assert.equal(data.asrApiSecret.key, "private-asr-secret");
    assert.equal(
      (await request({ type: "LIST_ASR_MODELS", draft: { base: "http://127.0.0.1:8000/v1" } }))
        .error.code,
      "SENDER",
    );
    assert.equal(
      (await request({ type: "TEST_GATEWAY", draft: { provider: "deepseek" } })).error.code,
      "SENDER",
    );
    assert.equal(
      (
        await request({
          type: "TEST_ASR_API",
          draft: { base: "http://127.0.0.1:8000/v1", model: "Qwen/Qwen3-ASR-0.6B" },
        })
      ).error.code,
      "SENDER",
    );
    const asrCleared = await request(
      {
        type: "SAVE_SETTINGS",
        settings: {},
        clearAsrApiKey: true,
        asrApiBase: "http://127.0.0.1:8000/v1",
      },
      ui,
    );
    assert.equal(asrCleared.ok, true);
    assert.equal(asrCleared.data.hasAsrApiKey, false);
    assert.equal(asrCleared.data.asrReady, false);

    // broadcastSettings queries all BILIBILI_PAGE_MATCHES; OPEN_OPTIONS & GET_PAGE_STATE accept /list/watchlater.
    const broadcastQuery = queriedTabFilters.find((item) => Array.isArray(item?.url));
    assert.deepEqual(broadcastQuery?.url, [...BILIBILI_PAGE_MATCHES]);
    const watchlaterSender = {
      id: "test-extension",
      frameId: 0,
      tab: { id: 9 },
      url: "https://www.bilibili.com/list/watchlater",
    };
    const openedWl = await request({ type: "OPEN_OPTIONS" }, watchlaterSender);
    assert.equal(openedWl.ok, true);
    assert.equal(openedOptionsCount, 1);
    assert.equal(
      (
        await request(
          { type: "OPEN_OPTIONS" },
          { ...watchlaterSender, url: "https://www.bilibili.com/" },
        )
      ).error.code,
      "SENDER",
    );
    currentUrl = "https://www.bilibili.com/list/watchlater?oid=882939610&bvid=BV1hK4y1b7TJ";
    const wlState = await request(
      { type: "GET_PAGE_STATE", video: { bvid: "BV1hK4y1b7TJ", page: 1 } },
      watchlaterSender,
    );
    assert.equal(wlState.ok, true);
  } finally {
    Object.assign(globalThis, original);
  }
});

test("background ABORT_ANALYZE cancels previous SPA route (collection and multi-P) without SENDER or BUSY while rejecting foreign tabs", async () => {
  const original = {
    chrome: globalThis.chrome,
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
  };
  const subtitleJson = JSON.stringify({
    body: [
      { from: 0, to: 10, content: "大家好欢迎收看" },
      { from: 10, to: 20, content: "本期视频由测试品牌赞助" },
      { from: 20, to: 30, content: "点击下方链接领取优惠" },
      { from: 30, to: 60, content: "回到正文内容" },
    ],
  });
  const modelOkPayload = JSON.stringify({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            topic: "合集分P测试",
            blocks: [{ start: 2, end: 3, type: "ad", subject: "测试品牌", reason: "赞助广告" }],
          }),
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
  const data = {
    settings: {
      ...DEFAULT_SETTINGS,
      consent: true,
      autoAnalyze: true,
      autoSkip: true,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
      asrUpload: false,
      modelProvider: "compatible",
      gatewayUrl: "http://127.0.0.1:11434/v1",
      gatewayModel: "qwen2.5:14b",
      gatewayNoKey: true,
    },
    settingsVersion: 2,
  };
  const tabUrls = new Map([
    [11, "https://www.bilibili.com/video/BV13py9zAEUq/"],
    [22, "https://www.bilibili.com/video/BV1hK4y1b7TJ/"],
  ]);
  const listeners = [];
  let holdNextModel = false;
  let releaseHeldModel = null;
  let notifyModelStarted = null;
  const abortedCalls = [];

  globalThis.indexedDB = new IDBFactory();
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes("/x/web-interface/view")) {
      const bvid = new URL(href).searchParams.get("bvid");
      if (bvid === "BV1g9kZz6Ejm") {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              bvid,
              aid: 3001,
              cid: 4001,
              title: "分P测试视频",
              duration: 400,
              pages: [
                { page: 1, cid: 4001, part: "P1", duration: 203 },
                { page: 2, cid: 4002, part: "P2", duration: 197 },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const isEp1 = bvid === "BV13py9zAEUq";
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            bvid,
            aid: isEp1 ? 1001 : 1002,
            cid: isEp1 ? 2001 : 2002,
            title: isEp1 ? "Ep1" : "Ep2",
            duration: isEp1 ? 728 : 1369,
            pages: [
              { page: 1, cid: isEp1 ? 2001 : 2002, part: "P1", duration: isEp1 ? 728 : 1369 },
            ],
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
              subtitles: [{ lan: "ai-zh", subtitle_url: "//aisubtitle.hdslb.com/test.json" }],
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
    if (href.includes("127.0.0.1:11434")) {
      if (holdNextModel) {
        holdNextModel = false;
        notifyModelStarted?.();
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            abortedCalls.push(href);
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (init.signal?.aborted) {
            onAbort();
            return;
          }
          init.signal?.addEventListener("abort", onAbort, { once: true });
          releaseHeldModel = () =>
            resolve(
              new Response(modelOkPayload, {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
        });
      }
      return new Response(modelOkPayload, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (p) => `chrome-extension://test-extension/${p}`,
      openOptionsPage: async () => {},
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, data[k]])),
        set: async (v) => Object.assign(data, v),
      },
      session: { setAccessLevel: async () => {} },
    },
    tabs: {
      onRemoved: { addListener() {} },
      query: async () => [],
      get: async (id) => ({ id, url: tabUrls.get(id) }),
      sendMessage: async () => ({}),
    },
    permissions: { contains: async () => true },
  };
  try {
    await import(`../../extension/background.js?abort-test=${crypto.randomUUID()}`);
    const sendFromTab = (tabId, message) =>
      new Promise((resolve) =>
        listeners[0](
          message,
          { id: "test-extension", frameId: 0, tab: { id: tabId }, url: tabUrls.get(tabId) },
          resolve,
        ),
      );

    // 1. Collection autoplay BV1 -> BV2: foreign tab is rejected with SENDER; owning tab aborts cleanly.
    const ep1 = { bvid: "BV13py9zAEUq", page: 1 };
    const ep2 = { bvid: "BV1xZWw6yEix", page: 1 };
    assert.equal((await sendFromTab(11, { type: "GET_PAGE_STATE", video: ep1 })).ok, true);
    holdNextModel = true;
    const ep1ModelStarted = new Promise((resolve) => {
      notifyModelStarted = resolve;
    });
    const ep1Analyze = sendFromTab(11, {
      type: "ANALYZE",
      video: ep1,
      force: false,
      automatic: true,
    });
    await ep1ModelStarted;

    // Foreign tab 22 must NOT be allowed to abort tab 11's route.
    const foreignAbort = await sendFromTab(22, { type: "ABORT_ANALYZE", video: ep1 });
    assert.equal(foreignAbort.ok, false);
    assert.equal(foreignAbort.error.code, "SENDER");

    // Tab 11 SPA-switches to BV2 (even if GET_PAGE_STATE(ep2) races ahead of ABORT_ANALYZE(ep1)).
    tabUrls.set(11, "https://www.bilibili.com/video/BV1xZWw6yEix/");
    assert.equal((await sendFromTab(11, { type: "GET_PAGE_STATE", video: ep2 })).ok, true);
    const ep1Abort = await sendFromTab(11, { type: "ABORT_ANALYZE", video: ep1 });
    assert.equal(ep1Abort.ok, true);
    assert.equal(ep1Abort.data.aborted, true);
    const ep2Analyze = await sendFromTab(11, {
      type: "ANALYZE",
      video: ep2,
      force: false,
      automatic: true,
    });
    assert.equal(ep2Analyze.ok, true);
    assert.equal(ep2Analyze.data.record.segments.length, 1);
    assert.equal((await ep1Analyze).error.code, "CANCELLED");

    // 2. Multi-P switch BV1?p=1 -> BV1?p=2: owning tab aborts P1 and immediately analyzes P2 without BUSY.
    const p1 = { bvid: "BV1g9kZz6Ejm", page: 1 };
    const p2 = { bvid: "BV1g9kZz6Ejm", page: 2 };
    tabUrls.set(11, "https://www.bilibili.com/video/BV1g9kZz6Ejm/");
    assert.equal((await sendFromTab(11, { type: "GET_PAGE_STATE", video: p1 })).ok, true);
    holdNextModel = true;
    const p1ModelStarted = new Promise((resolve) => {
      notifyModelStarted = resolve;
    });
    const p1Analyze = sendFromTab(11, {
      type: "ANALYZE",
      video: p1,
      force: false,
      automatic: true,
    });
    await p1ModelStarted;

    tabUrls.set(11, "https://www.bilibili.com/video/BV1g9kZz6Ejm/?p=2");
    const p1Abort = await sendFromTab(11, { type: "ABORT_ANALYZE", video: p1 });
    assert.equal(p1Abort.ok, true);
    assert.equal(p1Abort.data.aborted, true);
    assert.equal((await sendFromTab(11, { type: "GET_PAGE_STATE", video: p2 })).ok, true);
    const p2Analyze = await sendFromTab(11, {
      type: "ANALYZE",
      video: p2,
      force: false,
      automatic: true,
    });
    assert.equal(p2Analyze.ok, true);
    assert.equal(p2Analyze.data.record.segments.length, 1);
    assert.equal((await p1Analyze).error.code, "CANCELLED");
    assert.equal(abortedCalls.length, 2);
    releaseHeldModel?.();
  } finally {
    Object.assign(globalThis, original);
  }
});

test("background ABORT_ANALYZE from Tab 2 does not cancel Tab 1 on the same route, and 2 tabs queue in FIFO order", async () => {
  const original = {
    chrome: globalThis.chrome,
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
  };
  const subtitleJson = JSON.stringify({
    body: [
      { from: 0, to: 10, content: "大家好欢迎收看" },
      { from: 10, to: 20, content: "本期视频由测试品牌赞助" },
      { from: 20, to: 30, content: "点击下方链接领取优惠" },
      { from: 30, to: 60, content: "回到正文内容" },
    ],
  });
  const modelOkPayload = JSON.stringify({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            topic: "多标签测试",
            blocks: [{ start: 2, end: 3, type: "ad", subject: "测试品牌", reason: "赞助广告" }],
          }),
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
  const data = {
    settings: {
      ...DEFAULT_SETTINGS,
      consent: true,
      autoAnalyze: true,
      autoSkip: true,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
      asrUpload: false,
      modelProvider: "compatible",
      gatewayUrl: "http://127.0.0.1:11434/v1",
      gatewayModel: "qwen2.5:14b",
      gatewayNoKey: true,
    },
    settingsVersion: 2,
  };
  const tabUrls = new Map([
    [11, "https://www.bilibili.com/video/BV13py9zAEUq/"],
    [22, "https://www.bilibili.com/video/BV13py9zAEUq/"],
  ]);
  const listeners = [];
  let holdNextModel = false;
  let releaseHeldModel = null;
  let notifyModelStarted = null;
  let modelCalls = 0;

  globalThis.indexedDB = new IDBFactory();
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/x/web-interface/view")) {
      const bvid = new URL(href).searchParams.get("bvid");
      const isEp1 = bvid === "BV13py9zAEUq";
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            bvid,
            aid: isEp1 ? 1001 : 1002,
            cid: isEp1 ? 2001 : 2002,
            title: isEp1 ? "Ep1" : "Ep2",
            duration: 728,
            pages: [{ page: 1, cid: isEp1 ? 2001 : 2002, part: "P1", duration: 728 }],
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
              subtitles: [{ lan: "ai-zh", subtitle_url: "//aisubtitle.hdslb.com/test.json" }],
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
    if (href.includes("127.0.0.1:11434")) {
      modelCalls++;
      if (holdNextModel) {
        holdNextModel = false;
        notifyModelStarted?.();
        return new Promise((resolve) => {
          releaseHeldModel = () =>
            resolve(
              new Response(modelOkPayload, {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
        });
      }
      return new Response(modelOkPayload, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (p) => `chrome-extension://test-extension/${p}`,
      openOptionsPage: async () => {},
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, data[k]])),
        set: async (v) => Object.assign(data, v),
      },
      session: { setAccessLevel: async () => {} },
    },
    tabs: {
      onRemoved: { addListener() {} },
      query: async () => [],
      get: async (id) => ({ id, url: tabUrls.get(id) }),
      sendMessage: async () => ({}),
    },
    permissions: { contains: async () => true },
  };
  try {
    await import(`../../extension/background.js?multitab-test=${crypto.randomUUID()}`);
    const sendFromTab = (tabId, message) =>
      new Promise((resolve) =>
        listeners[0](
          message,
          { id: "test-extension", frameId: 0, tab: { id: tabId }, url: tabUrls.get(tabId) },
          resolve,
        ),
      );

    const ep1 = { bvid: "BV13py9zAEUq", page: 1 };
    const ep2 = { bvid: "BV1xZWw6yEix", page: 1 };
    assert.equal((await sendFromTab(11, { type: "GET_PAGE_STATE", video: ep1 })).ok, true);
    assert.equal((await sendFromTab(22, { type: "GET_PAGE_STATE", video: ep1 })).ok, true);

    holdNextModel = true;
    const ep1Started = new Promise((resolve) => {
      notifyModelStarted = resolve;
    });
    const tab1Analyze = sendFromTab(11, {
      type: "ANALYZE",
      video: ep1,
      force: false,
      automatic: true,
    });
    await ep1Started;

    // Tab 22 switches away from ep1 to ep2 and sends ABORT_ANALYZE(ep1): must NOT cancel Tab 11.
    tabUrls.set(22, "https://www.bilibili.com/video/BV1xZWw6yEix/");
    const tab2Abort = await sendFromTab(22, { type: "ABORT_ANALYZE", video: ep1 });
    assert.equal(tab2Abort.ok, true);
    assert.equal(tab2Abort.data.aborted, false);

    // Tab 22 starts analyzing ep2 concurrently: queues via FIFO instead of failing BUSY.
    const tab2Analyze = sendFromTab(22, {
      type: "ANALYZE",
      video: ep2,
      force: false,
      automatic: true,
    });
    releaseHeldModel?.();
    const [res1, res2] = await Promise.all([tab1Analyze, tab2Analyze]);
    assert.equal(res1.ok, true);
    assert.equal(res1.data.record.segments.length, 1);
    assert.equal(res2.ok, true);
    assert.equal(res2.data.record.segments.length, 1);
    assert.equal(modelCalls, 2);
  } finally {
    Object.assign(globalThis, original);
  }
});
