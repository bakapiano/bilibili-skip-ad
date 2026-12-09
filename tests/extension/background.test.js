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
