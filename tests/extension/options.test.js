import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { flush, deferred } from "./fixtures.js";
import { BUILD_VERSION } from "../../extension/lib/constants.js";
import { validateSettings } from "../../extension/lib/core.js";
import { gatewayHostPattern } from "../../extension/lib/gateway.js";
import { modelSource } from "../../extension/lib/asr-config.js";
import { publicSettings } from "../../extension/lib/messaging.js";
import "../../extension/pet-assets.js";
import { mountSettingsApp } from "../../extension/settings-ui.js";

function optionsFixture(chromeOverrides = {}, extra = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', {
    url: "https://example.test/options.html",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;
  const listeners = new WeakMap();
  const addEvent = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (type, callback, options) {
    // Test-only trusted-event stand-in; production handlers still check event.isTrusted.
    if (!listeners.has(this)) {
      listeners.set(this, new Map());
    }
    const byType = listeners.get(this);
    if (!byType.has(type)) {
      byType.set(type, []);
    }
    byType.get(type).push(callback);
    return addEvent.call(this, type, callback, options);
  };

  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  globalThis.document = document;
  globalThis.confirm = () => true;

  const chrome = {
    runtime: {
      sendMessage: async () => ({ ok: true, data: publicSettings(validateSettings()) }),
      ...chromeOverrides.runtime,
    },
    permissions: {
      contains: async () => true,
      request: async () => true,
      ...chromeOverrides.permissions,
    },
  };

  const modelCache = extra.AsrModelCache
    ? new extra.AsrModelCache()
    : {
        async status() {
          return { cached: false };
        },
        async download() {},
      };

  async function call(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) {
      throw new Error(result?.error?.message || "扩展请求未完成。");
    }
    return result.data;
  }

  async function ensureModelPermission(sourceId) {
    const source = modelSource(sourceId);
    if (!source) {
      throw new Error("请选择内置模型下载源");
    }
    if (!source.origins.length || (await modelCache.status()).cached) {
      return;
    }
    const permission = { origins: source.origins };
    if (
      !(await chrome.permissions.contains(permission)) &&
      !(await chrome.permissions.request(permission))
    ) {
      throw new Error("请授权所选下载源的域名后重试，或选择 BiliSkip 本站");
    }
  }

  async function ensureOriginPermission(origin) {
    const permission = { origins: [`${origin}/*`] };
    if (await chrome.permissions.contains(permission)) {
      return true;
    }
    return Boolean(await chrome.permissions.request(permission));
  }

  const app = mountSettingsApp(document.getElementById("app"), {
    mode: "page",
    version: BUILD_VERSION,
    brandIconSrc: "icons/icon.svg",
    loadSettings: () => call({ type: "GET_SETTINGS" }),
    saveSettings: (payload) => call({ type: "SAVE_SETTINGS", ...payload }),
    authorizeGateway: (base) => chrome.permissions.request({ origins: [gatewayHostPattern(base)] }),
    authorizeAsrGateway: (base) =>
      chrome.permissions.request({ origins: [gatewayHostPattern(base)] }),
    authorizeShared: ensureOriginPermission,
    listGatewayModels: (draft) => call({ type: "LIST_GATEWAY_MODELS", draft }),
    listAsrModels: (draft) => call({ type: "LIST_ASR_MODELS", draft }),
    testGateway: (draft) => call({ type: "TEST_GATEWAY", draft }),
    testAsrApi: (draft) => call({ type: "TEST_ASR_API", draft }),
    modelCache,
    beforeModelDownload: ensureModelPermission,
    loadCache: () => call({ type: "GET_CACHE" }),
    deleteCacheRecord: (key) => call({ type: "DELETE_RECORD", key }),
    clearCache: () => call({ type: "CLEAR_CACHE" }),
    ...(extra.toastDurations ? { toastDurations: extra.toastDurations } : {}),
  });

  const emit = async (element, type, isTrusted = true) => {
    const callbacks = listeners.get(element)?.get(type) || [];
    const results = [];
    for (const callback of [...callbacks]) {
      results.push(
        callback.call(element, {
          type,
          target: element,
          currentTarget: element,
          isTrusted,
          preventDefault() {},
          stopPropagation() {},
        }),
      );
    }
    await Promise.all(results);
    await flush();
  };

  let closed = false;
  return {
    document,
    window,
    app,
    get(id) {
      const element = document.getElementById(id);
      if (element && !element.emit) {
        element.emit = (type, isTrusted = true) => emit(element, type, isTrusted);
      }
      return element;
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      window.dispatchEvent(new window.Event("pagehide"));
      app.destroy();
      globalThis.document = prevDoc;
      globalThis.confirm = prevConfirm;
      window.close();
    },
  };
}

for (const provider of ["deepseek", "compatible"]) {
  test(`provider fields are exclusive on ${provider} load and every switch`, async (t) => {
    const settings = { ...publicSettings(validateSettings()), modelProvider: provider };
    const fixture = optionsFixture({
      runtime: {
        sendMessage: async (message) => {
          if (message.type === "GET_CACHE") {
            return { ok: true, data: { records: [], stats: {} } };
          }
          Object.assign(settings, message.settings);
          return { ok: true, data: { ...settings } };
        },
      },
    });
    t.after(() => fixture.close());
    await flush();
    const assertFields = (selected) => {
      assert.equal(fixture.get("deepseek-fields").hidden, selected === "compatible");
      assert.equal(fixture.get("gateway-fields").hidden, selected !== "compatible");
      assert.equal(
        fixture.get("preset-deepseek").getAttribute("aria-pressed"),
        selected === "deepseek" ? "true" : "false",
      );
      assert.equal(fixture.get("key-status").hidden, false);
      assert.ok(fixture.get("key-status").textContent);
    };
    assert.equal(fixture.document.querySelectorAll("#model-section .bs-seg").length, 0);
    assert.equal(
      fixture.document.querySelectorAll("#gateway-fields .bs-row, #asr-api-fields .bs-row").length,
      0,
    );
    assert.doesNotMatch(fixture.get("model-section").textContent, /DeepSeek 官方/);
    assertFields(provider);
    fixture.get("gateway-url").value = "http://127.0.0.1:7654/v1";
    for (const selected of ["compatible", "deepseek", "compatible"]) {
      fixture.get("provider").value = selected;
      await fixture.get("provider").emit("change");
      assertFields(selected);
    }
    // Switching directly via unified provider chips maintains strict aria-pressed exclusivity.
    await fixture.get("preset-deepseek").emit("click");
    assertFields("deepseek");
    assert.equal(fixture.get("preset-openai").getAttribute("aria-pressed"), "false");
    assert.equal(fixture.get("preset-custom").getAttribute("aria-pressed"), "false");

    await fixture.get("preset-openai").emit("click");
    assertFields("compatible");
    assert.equal(fixture.get("preset-openai").getAttribute("aria-pressed"), "true");
    assert.equal(fixture.get("preset-custom").getAttribute("aria-pressed"), "false");
    assert.equal(fixture.get("gateway-endpoint-toggle").hidden, false);
    assert.equal(fixture.get("gateway-endpoint-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(fixture.get("gateway-endpoint-fields").hidden, true);

    await fixture.get("gateway-endpoint-toggle").emit("click");
    assert.equal(fixture.get("gateway-endpoint-toggle").getAttribute("aria-expanded"), "true");
    assert.equal(fixture.get("gateway-endpoint-fields").hidden, false);

    // Switching to another cloud preset resets endpoint collapse.
    await fixture.get("preset-volcengine").emit("click");
    assert.equal(fixture.get("gateway-endpoint-toggle").hidden, false);
    assert.equal(fixture.get("gateway-endpoint-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(fixture.get("gateway-endpoint-fields").hidden, true);

    await fixture.get("preset-custom").emit("click");
    assertFields("compatible");
    assert.equal(fixture.get("preset-openai").getAttribute("aria-pressed"), "false");
    assert.equal(fixture.get("preset-custom").getAttribute("aria-pressed"), "true");
    assert.equal(fixture.get("gateway-endpoint-toggle").hidden, true);
    assert.equal(fixture.get("gateway-endpoint-fields").hidden, false);

    await fixture.get("preset-deepseek").emit("click");
    assertFields("deepseek");
    assert.equal(fixture.get("preset-custom").getAttribute("aria-pressed"), "false");
    fixture.get("short-exempt").checked = false;
    await fixture.get("short-exempt").emit("change");
    assert.equal(fixture.get("short-minutes-row").dataset.muted, "true");
    assert.equal(fixture.get("short-minutes").disabled, false);
    fixture.get("short-exempt").checked = true;
    await fixture.get("short-exempt").emit("change");
    assert.equal(fixture.get("short-minutes-row").dataset.muted, "false");
  });
}

test("DeepSeek key and clear action belong to the model section and provider group", async (t) => {
  const f = optionsFixture();
  t.after(() => f.close());
  await flush();
  const clear = f.get("clear-key");
  assert.equal(clear.closest("section").id, "model-section");
  assert.equal(clear.closest("#deepseek-fields").id, "deepseek-fields");
  assert.equal(clear.parentElement, f.get("api-key").parentElement);
  assert.equal(f.document.querySelectorAll("#clear-key").length, 1);
});

test("gateway key and selected model auto-save; clear is scoped and enabled only for a saved key", async (t) => {
  const messages = [];
  const saved = publicSettings(validateSettings());
  const f = optionsFixture({
    permissions: { request: async ({ origins }) => origins[0] === "http://127.0.0.1/*" },
    runtime: {
      sendMessage: async (msg) => {
        messages.push(msg);
        if (msg.type === "LIST_GATEWAY_MODELS") {
          return { ok: true, data: { models: ["one", "two"] } };
        }
        if (msg.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (msg.type === "SAVE_SETTINGS") {
          Object.assign(saved, msg.settings);
          if (msg.gatewayKey) {
            saved.hasGatewayKey = true;
          }
          if (msg.clearGatewayKey) {
            saved.hasGatewayKey = false;
          }
          saved.hasKey = !!(saved.hasGatewayKey && saved.gatewayModel);
        }
        return { ok: true, data: { ...saved } };
      },
    },
  });
  t.after(() => f.close());
  await flush();
  f.get("provider").value = "compatible";
  await f.get("provider").emit("change");
  f.get("gateway-url").value = "127.0.0.1:7654/v1";
  await f.get("gateway-url").emit("input");
  f.get("gateway-key").value = "test-only-fixture";
  await f.get("gateway-key").emit("input");
  assert.equal(f.get("clear-gateway-key").disabled, true);
  await f.get("gateway-key").emit("change");
  assert.equal(f.get("gateway-key").value, "");
  assert.equal(f.get("clear-gateway-key").disabled, false);
  await f.get("list-gateway").emit("click");
  const draft = messages.find((m) => m.type === "LIST_GATEWAY_MODELS").draft;
  assert.equal(draft.base, "http://127.0.0.1:7654/v1");
  assert.equal(draft.key, "");
  assert.equal(f.get("gateway-model").value, "");
  f.get("gateway-choices").value = "two";
  await f.get("gateway-choices").emit("change");
  assert.equal(
    messages.filter((m) => m.type === "SAVE_SETTINGS").at(-1).settings.gatewayModel,
    "two",
  );
  await f.get("clear-gateway-key").emit("click");
  assert.equal(f.get("clear-gateway-key").disabled, true);
  assert.equal(messages.filter((m) => m.clearGatewayKey).length, 1);
});

test("trial settings disable sharing and scoring controls without saving over preferences", async (t) => {
  const writes = [];
  const settings = publicSettings({ ...validateSettings(), localOnly: true });
  const f = optionsFixture({
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (message.type === "SAVE_SETTINGS") {
          writes.push(message);
        }
        return { ok: true, data: settings };
      },
    },
  });
  t.after(() => f.close());
  await flush();
  for (const id of ["shared-read", "shared-upload", "auto-upload", "asr-upload", "threshold"]) {
    assert.equal(f.get(id).disabled, true);
  }
  assert.equal(f.get("trial-status").hidden, false);
  assert.equal(writes.length, 0);
});

test("cache list paginates all rows locally and clamps its page after deletion or refresh", async (t) => {
  const rows = Array.from({ length: 105 }, (_, index) => ({
    key: `synthetic-${index}`,
    video: { bvid: "BV1pFUDBKE8X", page: 1, cid: index + 1, title: `缓存 ${index}` },
    segments: [],
    model: "synthetic",
    summary: "测试缓存",
    createdAt: index,
    cueCount: 4,
    transcript_sha256: "a".repeat(64),
  }));
  let records = rows;
  let reads = 0;
  const f = optionsFixture({
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "GET_CACHE") {
          reads++;
          return { ok: true, data: { records, stats: { records: records.length } } };
        }
        return { ok: true, data: publicSettings(validateSettings()) };
      },
    },
  });
  t.after(() => f.close());
  await flush();
  assert.equal(f.get("cache-list").children.length, 10);
  assert.match(f.get("cache-page-status").textContent, /1 \/ 11.*105/);
  for (let page = 0; page < 10; page++) {
    await f.get("cache-page-next").emit("click");
  }
  assert.equal(f.get("cache-list").children.length, 5);
  assert.equal(reads, 1);
  assert.equal(f.get("cache-page-next").disabled, true);
  f.get("cache-page-size").value = "50";
  await f.get("cache-page-size").emit("change");
  assert.equal(f.get("cache-list").children.length, 50);
  assert.match(f.get("cache-page-status").textContent, /1 \/ 3/);
  await f.get("cache-page-next").emit("click");
  records = rows.slice(0, 3);
  await f.get("refresh-cache").emit("click");
  await flush();
  assert.equal(f.get("cache-list").children.length, 3);
  assert.match(f.get("cache-page-status").textContent, /1 \/ 1.*3/);
  records = [];
  await f.get("refresh-cache").emit("click");
  await flush();
  assert.match(f.get("cache-page-status").textContent, /0 \/ 0.*0/);
  assert.equal(f.get("cache-page-prev").disabled, true);
  assert.equal(f.get("cache-page-next").disabled, true);
});

test("options load, save and retain the automatic-upload opt-out", async (t) => {
  let settings = validateSettings();
  const messages = [];
  const chrome = {
    runtime: {
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (message.type === "SAVE_SETTINGS") {
          settings = validateSettings({ ...settings, ...message.settings });
        }
        return { ok: true, data: publicSettings(settings) };
      },
    },
    permissions: { contains: async () => true },
  };
  const f = optionsFixture(chrome);
  await flush();
  assert.equal(f.get("auto-upload").checked, true);
  assert.equal(f.get("asr-upload").checked, true);
  f.get("asr-upload").checked = false;
  await f.get("asr-upload").emit("change");
  f.get("auto-upload").checked = false;
  await f.get("auto-upload").emit("change");
  assert.equal(messages.at(-1).settings.autoUpload, false);
  assert.equal(settings.sharedUpload, true);
  assert.equal(settings.asrUpload, false);
  f.close();

  const reopened = optionsFixture(chrome);
  t.after(() => reopened.close());
  await flush();
  assert.equal(reopened.get("auto-upload").checked, false);
  assert.equal(reopened.get("asr-upload").checked, false);
  reopened.get("shared-upload").checked = false;
  await reopened.get("shared-upload").emit("change");
  assert.equal(reopened.get("auto-upload").disabled, true);
});

test("model settings predownload is explicitly clicked and independent of ASR/DeepSeek settings", async (t) => {
  let downloads = 0;
  let cached = false;
  const messages = [];
  const chrome = {
    runtime: {
      sendMessage: async (message) => {
        messages.push(message);
        return {
          ok: true,
          data:
            message.type === "GET_CACHE"
              ? { records: [], stats: {} }
              : publicSettings(validateSettings()),
        };
      },
    },
  };
  const model = class {
    async status() {
      return { cached };
    }
    async download(progress) {
      downloads++;
      progress({ loaded: 50, total: 100, message: "测试下载50%" });
      cached = true;
      progress({ loaded: 100, total: 100, message: "模型已缓存并通过校验" });
    }
  };
  const f = optionsFixture(chrome, { AsrModelCache: model });
  t.after(() => f.close());
  await flush();
  assert.equal(downloads, 0);
  assert.equal(f.get("asr-enabled").checked, false);
  await f.get("download-model").emit("click", false);
  assert.equal(downloads, 0);
  await f.get("download-model").emit("click");
  assert.equal(downloads, 1);
  assert.match(f.get("model-status").textContent, /通过校验/);
  assert.equal(f.get("model-download-progress").value, 100);
  assert.equal(f.get("asr-enabled").checked, false);
  assert.equal(
    messages.some((row) => row.type === "SAVE_SETTINGS" || row.type === "ANALYZE"),
    false,
  );
  await f.get("check-model-cache").emit("click");
  await flush();
  assert.match(f.get("model-status").textContent, /已缓存/);
});

test("settings download cancels when the settings page closes", async () => {
  const gate = deferred();
  let signal;
  const f = optionsFixture(
    {
      runtime: {
        sendMessage: async (message) => ({
          ok: true,
          data:
            message.type === "GET_CACHE"
              ? { records: [], stats: {} }
              : publicSettings(validateSettings()),
        }),
      },
    },
    {
      AsrModelCache: class {
        async status() {
          return { cached: false };
        }
        download(_progress, value) {
          signal = value;
          value.addEventListener("abort", () => gate.reject(new Error("cancelled")));
          return gate.promise;
        }
      },
    },
  );
  await flush();
  const pending = f.get("download-model").emit("click");
  await flush();
  assert.equal(signal.aborted, false);
  f.close();
  assert.equal(signal.aborted, true);
  await pending;
});

test("third-party source asks for only its optional origins and passes selection to download", async (t) => {
  const permissions = [];
  const downloads = [];
  const f = optionsFixture(
    {
      runtime: {
        sendMessage: async (message) => ({
          ok: true,
          data:
            message.type === "GET_CACHE"
              ? { records: [], stats: {} }
              : publicSettings(validateSettings()),
        }),
      },
      permissions: {
        contains: async () => false,
        request: async (value) => {
          permissions.push(value);
          return true;
        },
      },
    },
    {
      AsrModelCache: class {
        async status() {
          return { cached: false };
        }
        async download(_progress, _signal, source) {
          downloads.push(source);
        }
      },
    },
  );
  t.after(() => f.close());
  await flush();
  f.get("model-source").value = "hf-mirror";
  await f.get("download-model").emit("click");
  assert.deepEqual(structuredClone(permissions), [
    { origins: ["https://hf-mirror.com/*", "https://*.hf.co/*", "https://*.huggingface.co/*"] },
  ]);
  assert.deepEqual(downloads, ["hf-mirror"]);
  assert.equal(f.get("asr-enabled").checked, false);
});

function autoSaveFixture(handler = () => {}) {
  let settings = validateSettings();
  const messages = [];
  const f = optionsFixture({
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (message.type === "SAVE_SETTINGS") {
          messages.push(structuredClone(message));
          const response = await handler(message);
          if (response) {
            return response;
          }
          settings = validateSettings({ ...settings, ...message.settings });
        }
        return { ok: true, data: publicSettings(settings) };
      },
    },
    permissions: { contains: async () => true },
  });
  return { ...f, messages, settings: () => settings };
}

test("auto-save patches are field-scoped, ordered and synthetic changes stay inert", async (t) => {
  const gate = deferred();
  let writes = 0;
  const f = autoSaveFixture(async () => {
    if (++writes === 1) {
      await gate.promise;
    }
  });
  t.after(() => f.close());
  await flush();
  f.get("auto-skip").checked = true;
  await f.get("auto-skip").emit("change", false);
  assert.equal(writes, 0);
  const first = f.get("auto-skip").emit("change");
  await flush();
  f.get("auto-skip").checked = false;
  const second = f.get("auto-skip").emit("change");
  assert.equal(writes, 1);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(
    f.messages.map((row) => row.settings),
    [{ autoSkip: true }, { autoSkip: false }],
  );
  assert.equal(f.get("auto-skip").checked, false);
  assert.equal(f.settings().autoSkip, false);
  assert.equal(f.get("save-status").textContent, "已自动保存");
});

test("an invalid numeric change stays unsaved until corrected and unrelated saves retain its warning", async (t) => {
  const f = autoSaveFixture();
  t.after(() => f.close());
  await flush();
  f.get("threshold").value = "0.1";
  await f.get("threshold").emit("change");
  assert.equal(f.messages.length, 0);
  f.get("auto-skip").checked = true;
  await f.get("auto-skip").emit("change");
  assert.match(f.get("save-status").textContent, /有效范围/);
  assert.equal(f.get("retry-save").hidden, false);
  f.get("threshold").value = "0.93";
  await f.get("retry-save").emit("click");
  assert.equal(f.settings().confidenceThreshold, 0.93);
  assert.equal(f.get("retry-save").hidden, true);
});

test("failed storage retry saves the latest setting without enabling automatic analysis", async (t) => {
  let fail = true;
  const f = autoSaveFixture(() =>
    fail ? { ok: false, error: { message: "synthetic save error" } } : undefined,
  );
  t.after(() => f.close());
  await flush();
  f.get("auto-skip").checked = true;
  await f.get("auto-skip").emit("change");
  assert.match(f.get("save-status").textContent, /synthetic save error/);
  fail = false;
  await f.get("retry-save").emit("click");
  assert.equal(f.settings().autoSkip, true);
  assert.equal(f.settings().autoAnalyze, false);
  assert.equal(f.get("auto-analyze").disabled, true);
});

test("theme selector switches day/night attributes live and persists preference", async (t) => {
  const f = autoSaveFixture();
  t.after(() => f.close());
  await flush();
  await f.get("theme-light").emit("click");
  assert.equal(f.settings().theme, "light");
  assert.equal(f.document.documentElement.dataset.theme, "light");
  assert.equal(f.get("settings-panel").dataset.theme, "light");
  assert.equal(f.get("theme-light").getAttribute("aria-pressed"), "true");

  await f.get("theme-dark").emit("click");
  assert.equal(f.settings().theme, "dark");
  assert.equal(f.document.documentElement.dataset.theme, "dark");
  assert.equal(f.get("settings-panel").dataset.theme, "dark");
  assert.equal(f.get("theme-dark").getAttribute("aria-pressed"), "true");
});

test("gateway preset chips, protocol switch, no-key switch and responses endpoint detection persist cleanly", async (t) => {
  const messages = [];
  const saved = publicSettings(validateSettings());
  const f = optionsFixture({
    permissions: { request: async () => true },
    runtime: {
      sendMessage: async (msg) => {
        messages.push(msg);
        if (msg.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (msg.type === "LIST_GATEWAY_MODELS") {
          return {
            ok: true,
            data: {
              models: ["gpt-5-codex", "gpt-4.1-mini"],
              endpoints: { "gpt-5-codex": "responses", "gpt-4.1-mini": "chat" },
            },
          };
        }
        if (msg.type === "SAVE_SETTINGS") {
          Object.assign(saved, msg.settings);
          saved.hasKey = Boolean(
            saved.modelProvider === "compatible" &&
            saved.gatewayUrl &&
            saved.gatewayModel &&
            (saved.gatewayNoKey || saved.hasGatewayKey),
          );
          saved.modelReady = saved.hasKey;
        }
        return { ok: true, data: { ...saved } };
      },
    },
  });
  t.after(() => f.close());
  await flush();

  f.get("provider").value = "compatible";
  await f.get("provider").emit("change");

  // Click Ollama preset -> sets URL, openai, noKey=true, hides key input row, shows hint, expands endpoint fields directly.
  await f.get("preset-ollama").emit("click");
  assert.equal(f.get("gateway-endpoint-toggle").hidden, true);
  assert.equal(f.get("gateway-endpoint-fields").hidden, false);
  assert.equal(f.get("gateway-url").value, "http://127.0.0.1:11434/v1");
  assert.equal(f.get("gateway-no-key").checked, true);
  assert.equal(f.get("gateway-key").parentElement.hidden, true);
  assert.equal(f.get("gateway-no-key-hint").hidden, false);
  assert.equal(f.get("preset-ollama").getAttribute("aria-pressed"), "true");
  assert.equal(
    messages.filter((m) => m.type === "SAVE_SETTINGS").at(-1).settings.gatewayNoKey,
    true,
  );

  // List models under noKey mode and select a /responses model -> persists gatewayEndpoint="responses".
  await f.get("list-gateway").emit("click");
  const listMsg = messages.find((m) => m.type === "LIST_GATEWAY_MODELS");
  assert.equal(listMsg.draft.noKey, true);
  assert.equal(listMsg.draft.protocol, "openai");
  f.get("gateway-choices").value = "gpt-5-codex";
  await f.get("gateway-choices").emit("change");
  const lastSave = messages.filter((m) => m.type === "SAVE_SETTINGS").at(-1);
  assert.equal(lastSave.settings.gatewayModel, "gpt-5-codex");
  assert.equal(lastSave.settings.gatewayEndpoint, "responses");
  assert.equal(f.get("auto-analyze").disabled, false);

  // Click Claude preset -> switches to anthropic protocol & noKey=false, collapses endpoint details by default.
  await f.get("preset-claude").emit("click");
  assert.equal(f.get("gateway-endpoint-toggle").hidden, false);
  assert.equal(f.get("gateway-endpoint-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(f.get("gateway-endpoint-fields").hidden, true);
  assert.equal(f.get("gateway-url").value, "https://api.anthropic.com/v1");
  assert.equal(f.get("gateway-protocol-anthropic").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("gateway-no-key").checked, false);
  assert.equal(f.get("gateway-key").parentElement.hidden, false);

  // Click Custom preset -> clears preset highlight and clears preset URL so it does not snap back.
  await f.get("preset-custom").emit("click");
  assert.equal(f.get("preset-claude").getAttribute("aria-pressed"), "false");
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("gateway-url").value, "");
  assert.equal(saved.gatewayUrl, "");
});

test("preset switch flow OpenAI -> Ollama -> Custom -> custom URL -> Ollama persists cleanly without snap-back", async (t) => {
  const f = autoSaveFixture();
  t.after(() => f.close());
  await flush();

  f.get("provider").value = "compatible";
  await f.get("provider").emit("change");

  await f.get("preset-openai").emit("click");
  assert.equal(f.get("gateway-url").value, "https://api.openai.com/v1");
  assert.equal(f.settings().gatewayUrl, "https://api.openai.com/v1");
  assert.equal(f.get("preset-openai").getAttribute("aria-pressed"), "true");

  await f.get("preset-ollama").emit("click");
  assert.equal(f.get("gateway-url").value, "http://127.0.0.1:11434/v1");
  assert.equal(f.get("gateway-no-key").checked, true);
  assert.equal(f.settings().gatewayUrl, "http://127.0.0.1:11434/v1");
  assert.equal(f.settings().gatewayNoKey, true);
  assert.equal(f.get("preset-ollama").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("save-status").dataset.state, "saved");

  // Click Custom from Ollama: clears preset URL, persists gatewayUrl="", stays on Custom.
  await f.get("preset-custom").emit("click");
  assert.equal(f.get("gateway-url").value, "");
  assert.equal(f.settings().gatewayUrl, "");
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("preset-ollama").getAttribute("aria-pressed"), "false");
  assert.equal(f.get("save-status").dataset.state, "saved");

  // Toggling noKey while in Custom with empty URL must not snap back to Ollama.
  f.get("gateway-no-key").checked = false;
  await f.get("gateway-no-key").emit("change");
  assert.equal(f.settings().gatewayUrl, "");
  assert.equal(f.settings().gatewayNoKey, false);
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "true");

  // Enter custom local reverse-proxy URL -> auto-saves and stays on Custom.
  f.get("gateway-url").value = "http://127.0.0.1:4141/v1";
  await f.get("gateway-url").emit("input");
  await f.get("gateway-url").emit("change");
  assert.equal(f.settings().gatewayUrl, "http://127.0.0.1:4141/v1");
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("save-status").dataset.state, "saved");

  // Clicking Custom while already on a custom URL keeps that custom URL intact.
  await f.get("preset-custom").emit("click");
  assert.equal(f.get("gateway-url").value, "http://127.0.0.1:4141/v1");
  assert.equal(f.settings().gatewayUrl, "http://127.0.0.1:4141/v1");

  // HTTP plaintext hint appears for HTTP/LAN URLs and reflects no-key vs key mode; hides on HTTPS.
  assert.equal(f.get("gateway-http-hint").hidden, false);
  assert.match(f.get("gateway-http-hint").textContent, /API Key 会明文传输/);
  f.get("gateway-url").value = "192.168.1.10:3000/v1";
  await f.get("gateway-url").emit("input");
  await f.get("gateway-url").emit("change");
  assert.equal(f.settings().gatewayUrl, "http://192.168.1.10:3000/v1");
  assert.equal(f.get("gateway-http-hint").hidden, false);
  assert.match(f.get("gateway-http-hint").textContent, /API Key 会明文传输/);

  f.get("gateway-no-key").checked = true;
  await f.get("gateway-no-key").emit("change");
  assert.equal(f.get("gateway-http-hint").hidden, false);
  assert.doesNotMatch(f.get("gateway-http-hint").textContent, /API Key 会明文传输/);
  assert.match(f.get("gateway-http-hint").textContent, /HTTP 明文连接/);

  await f.get("preset-openai").emit("click");
  assert.equal(f.get("gateway-http-hint").hidden, true);

  // Switch back to DeepSeek then return to Custom with a saved custom URL:
  // persists modelProvider="compatible" and keeps custom URL intact.
  await f.get("preset-custom").emit("click");
  f.get("gateway-url").value = "http://127.0.0.1:4141/v1";
  await f.get("gateway-url").emit("input");
  await f.get("gateway-url").emit("change");
  await f.get("preset-deepseek").emit("click");
  assert.equal(f.settings().modelProvider, "deepseek");
  assert.equal(f.get("preset-deepseek").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "false");
  assert.equal(f.get("deepseek-fields").hidden, false);
  assert.equal(f.get("gateway-fields").hidden, true);

  await f.get("preset-custom").emit("click");
  assert.equal(f.settings().modelProvider, "compatible");
  assert.equal(f.settings().gatewayUrl, "http://127.0.0.1:4141/v1");
  assert.equal(f.get("preset-deepseek").getAttribute("aria-pressed"), "false");
  assert.equal(f.get("preset-custom").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("deepseek-fields").hidden, true);
  assert.equal(f.get("gateway-fields").hidden, false);
});

test("ASR API settings switch mode, apply presets, list models, support manual model and HTTP hint", async (t) => {
  const messages = [];
  const saved = publicSettings(validateSettings());
  const f = optionsFixture({
    permissions: { request: async () => true },
    runtime: {
      sendMessage: async (msg) => {
        messages.push(msg);
        if (msg.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (msg.type === "LIST_ASR_MODELS") {
          return {
            ok: true,
            data: {
              models: ["Qwen/Qwen3-ASR-0.6B", "whisper-large-v3-turbo", "llama-3.3-70b"],
            },
          };
        }
        if (msg.type === "SAVE_SETTINGS") {
          Object.assign(saved, msg.settings);
          if (msg.asrApiKey) {
            saved.hasAsrApiKey = true;
          }
          if (msg.clearAsrApiKey) {
            saved.hasAsrApiKey = false;
          }
          saved.asrReady =
            saved.asrProvider === "local" ||
            Boolean(
              saved.asrApiUrl && saved.asrApiModel && (saved.asrApiNoKey || saved.hasAsrApiKey),
            );
        }
        return { ok: true, data: { ...saved } };
      },
    },
  });
  t.after(() => f.close());
  await flush();

  // Default is local CPU mode
  assert.equal(f.get("asr-provider-local").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("asr-local-fields").hidden, false);
  assert.equal(f.get("asr-api-fields").hidden, true);

  // Switch to API mode
  await f.get("asr-provider-api").emit("click");
  assert.equal(f.get("asr-provider-api").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("asr-local-fields").hidden, true);
  assert.equal(f.get("asr-api-fields").hidden, false);
  assert.equal(saved.asrProvider, "api");

  // Click local vLLM preset -> fills HTTP loopback URL, openai_audio, Qwen3-ASR default model, noKey=true
  await f.get("asr-preset-vllm").emit("click");
  assert.equal(f.get("asr-api-url").value, "http://127.0.0.1:8000/v1");
  assert.equal(f.get("asr-protocol-openai-audio").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("asr-api-no-key").checked, true);
  assert.equal(f.get("asr-api-key").parentElement.hidden, true);
  assert.equal(f.get("asr-api-no-key-hint").hidden, false);
  assert.equal(f.get("asr-http-hint").hidden, false);
  assert.doesNotMatch(f.get("asr-http-hint").textContent, /API Key 会明文传输/);
  assert.equal(f.get("asr-api-choices").value, "Qwen/Qwen3-ASR-0.6B");
  assert.equal(f.get("asr-preset-vllm").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("asr-preset-speaches").getAttribute("aria-pressed"), "false");

  // Fetch ASR model list and pick another returned model
  await f.get("list-asr-models").emit("click");
  const listMsg = messages.find((m) => m.type === "LIST_ASR_MODELS");
  assert.equal(listMsg.draft.base, "http://127.0.0.1:8000/v1");
  assert.equal(listMsg.draft.noKey, true);
  assert.equal(f.get("asr-api-choices").value, "Qwen/Qwen3-ASR-0.6B");

  // Click DashScope preset -> switches to chat_audio, HTTPS (hides HTTP hint), requires API key
  await f.get("asr-preset-dashscope").emit("click");
  assert.equal(f.get("asr-api-url").value, "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(f.get("asr-protocol-chat-audio").getAttribute("aria-pressed"), "true");
  assert.equal(f.get("asr-api-no-key").checked, false);
  assert.equal(f.get("asr-api-key").parentElement.hidden, false);
  assert.equal(f.get("asr-http-hint").hidden, true);
  assert.equal(f.get("asr-api-choices").value, "qwen3-asr-flash");

  // Click Custom -> clears built-in preset URL and supports manual model ID input
  await f.get("asr-preset-custom").emit("click");
  assert.equal(f.get("asr-api-url").value, "");
  assert.equal(f.get("asr-preset-custom").getAttribute("aria-pressed"), "true");

  f.get("asr-api-url").value = "http://192.168.1.25:8000/v1";
  await f.get("asr-api-url").emit("input");
  await f.get("asr-api-url").emit("change");
  assert.equal(f.get("asr-http-hint").hidden, false);
  assert.match(f.get("asr-http-hint").textContent, /API Key 会明文传输/);

  f.get("asr-api-choices").value = "__manual__";
  await f.get("asr-api-choices").emit("change");
  assert.equal(f.get("asr-api-model").hidden, false);
  f.get("asr-api-model").value = "custom-asr-v2";
  await f.get("asr-api-model").emit("input");
  await f.get("asr-api-model").emit("change");
  assert.equal(saved.asrApiModel, "custom-asr-v2");
});

test("clicking #list-asr-models keeps draft URL across concurrent reload and handles permission denial", async (t) => {
  const saved = publicSettings(validateSettings());
  const listDeferred = deferred();
  let allowPermission = true;
  let listCalls = 0;
  const f = optionsFixture({
    permissions: {
      request: async () => allowPermission,
    },
    runtime: {
      sendMessage: async (msg) => {
        if (msg.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (msg.type === "LIST_ASR_MODELS") {
          listCalls += 1;
          return listDeferred.promise;
        }
        if (msg.type === "SAVE_SETTINGS") {
          Object.assign(saved, msg.settings);
        }
        return { ok: true, data: { ...saved } };
      },
    },
  });
  t.after(() => f.close());
  await flush();

  await f.get("asr-provider-api").emit("click");
  await f.get("asr-preset-vllm").emit("click");
  f.get("asr-api-url").value = "http://127.0.0.1:8001/v1";
  await f.get("asr-api-url").emit("input");

  const clickPromise = f.get("list-asr-models").emit("click");
  await flush();
  assert.equal(listCalls, 1);
  // Concurrent settings broadcast reload while listing must not clobber the in-flight draft URL.
  await f.app.reload();
  assert.equal(f.get("asr-api-url").value, "http://127.0.0.1:8001/v1");

  listDeferred.resolve({ ok: true, data: { models: ["Qwen/Qwen3-ASR-0.6B"] } });
  await clickPromise;
  assert.equal(f.get("notice").textContent, "已获取 1 个可用模型（转写模型已置顶）");
  assert.equal(f.get("notice").classList.contains("error"), false);
  assert.equal(f.get("asr-api-choices").value, "Qwen/Qwen3-ASR-0.6B");

  // Denied permission surfaces clean Chinese notice without throwing.
  allowPermission = false;
  await f.get("list-asr-models").emit("click");
  assert.equal(f.get("notice").textContent, "未获得该转写接口地址的访问权限");
  assert.equal(f.get("notice").classList.contains("error"), true);
});

test("connection test buttons verify DeepSeek, compatible gateway and ASR API with loading, permission and error states", async (t) => {
  const saved = publicSettings(validateSettings());
  const messages = [];
  const requestedOrigins = [];
  let allowPermission = true;
  let deepseekDeferred = null;
  let asrDeferred = null;
  let failGateway = false;
  let failAsr = false;

  const f = optionsFixture({
    permissions: {
      request: async (perm) => {
        requestedOrigins.push(...(perm.origins || []));
        return allowPermission;
      },
    },
    runtime: {
      sendMessage: async (msg) => {
        messages.push(msg);
        if (msg.type === "GET_CACHE") {
          return { ok: true, data: { records: [], stats: {} } };
        }
        if (msg.type === "TEST_GATEWAY") {
          if (msg.draft?.provider === "deepseek") {
            if (deepseekDeferred) {
              return deepseekDeferred.promise;
            }
            return {
              ok: false,
              error: { code: "AUTH", message: "DeepSeek API Key 无效或已过期。" },
            };
          }
          if (failGateway) {
            return {
              ok: false,
              error: { code: "OUTPUT", message: "模型未按要求返回有效 JSON，暂不兼容广告识别。" },
            };
          }
          return {
            ok: true,
            data: {
              ok: true,
              elapsedMs: 850,
              model: msg.draft.model,
              endpoint: "responses",
              segmentCount: 1,
              brand: "星云快充",
              detail: "识别出 1 段示例广告（星云快充）",
            },
          };
        }
        if (msg.type === "TEST_ASR_API") {
          if (asrDeferred) {
            return asrDeferred.promise;
          }
          if (failAsr) {
            return {
              ok: false,
              error: { code: "NETWORK", message: "无法连接转写接口，请检查本地服务是否启动。" },
            };
          }
          return {
            ok: true,
            data: {
              ok: true,
              elapsedMs: 380,
              model: msg.draft.model,
              protocol: msg.draft.protocol,
              text: "搓了一个小插件",
              detail: "转写结果：搓了一个小插件",
            },
          };
        }
        if (msg.type === "SAVE_SETTINGS") {
          Object.assign(saved, msg.settings);
        }
        return { ok: true, data: { ...saved } };
      },
    },
  });
  t.after(() => f.close());
  await flush();

  // 1. DeepSeek test button: loading state, concurrent reload protection, success & error
  deepseekDeferred = deferred();
  f.get("api-key").value = "sk-deepseek-draft";
  await f.get("api-key").emit("input");
  const dsClick = f.get("test-deepseek").emit("click");
  await flush();

  assert.equal(f.get("test-deepseek").disabled, true);
  assert.equal(f.get("test-deepseek").textContent, "测试中…");
  assert.equal(f.get("deepseek-test-result").hidden, false);
  assert.equal(f.get("deepseek-test-result").dataset.state, "testing");
  await f.app.reload();
  assert.equal(f.get("api-key").value, "sk-deepseek-draft");

  deepseekDeferred.resolve({
    ok: true,
    data: {
      ok: true,
      elapsedMs: 1240,
      model: "deepseek-chat",
      endpoint: "chat",
      segmentCount: 1,
      brand: "星云快充",
      detail: "识别出 1 段示例广告（星云快充）",
    },
  });
  await dsClick;

  assert.equal(f.get("test-deepseek").disabled, false);
  assert.equal(f.get("test-deepseek").textContent, "测试识别");
  assert.equal(f.get("deepseek-test-result").dataset.state, "ok");
  assert.equal(
    f.get("deepseek-test-result").textContent,
    "测试通过，耗时 1.2s，识别出 1 段示例广告（星云快充）",
  );
  assert.equal(f.get("api-key").value, "sk-deepseek-draft");
  const dsMsg = messages.find((m) => m.type === "TEST_GATEWAY" && m.draft?.provider === "deepseek");
  assert.deepEqual(dsMsg.draft, { provider: "deepseek", key: "sk-deepseek-draft" });

  // DeepSeek error state
  deepseekDeferred = null;
  await f.get("test-deepseek").emit("click");
  assert.equal(f.get("deepseek-test-result").dataset.state, "error");
  assert.match(f.get("deepseek-test-result").textContent, /DeepSeek API Key 无效/);

  // 2. Compatible gateway test button: permission check, endpoint sync, draft retention, error
  f.get("provider").value = "compatible";
  await f.get("provider").emit("change");
  await f.get("preset-openai").emit("click");
  f.get("gateway-key").value = "sk-openai-draft";
  await f.get("gateway-key").emit("input");
  f.get("gateway-choices").value = "__manual__";
  await f.get("gateway-choices").emit("change");
  f.get("gateway-model").value = "gpt-5.4";
  await f.get("gateway-model").emit("input");

  allowPermission = false;
  await f.get("test-gateway").emit("click");
  assert.equal(f.get("gateway-test-result").dataset.state, "error");
  assert.equal(f.get("gateway-test-result").textContent, "未获得该接口地址的访问权限");
  assert.ok(requestedOrigins.includes("https://api.openai.com/*"));

  allowPermission = true;
  await f.get("test-gateway").emit("click");
  assert.equal(f.get("gateway-test-result").dataset.state, "ok");
  assert.equal(
    f.get("gateway-test-result").textContent,
    "测试通过，耗时 850ms，识别出 1 段示例广告（星云快充）",
  );
  // Draft key & model remain untouched after test
  assert.equal(f.get("gateway-key").value, "sk-openai-draft");
  assert.equal(f.get("gateway-model").value, "gpt-5.4");
  // Detected responses endpoint is synced and saved on next model commit
  await f.get("gateway-model").emit("change");
  assert.equal(saved.gatewayEndpoint, "responses");

  failGateway = true;
  await f.get("test-gateway").emit("click");
  assert.equal(f.get("gateway-test-result").dataset.state, "error");
  assert.match(f.get("gateway-test-result").textContent, /有效 JSON/);

  // 3. ASR API test button: loading state, permission check, transcript display, error
  await f.get("asr-provider-api").emit("click");
  await f.get("asr-preset-vllm").emit("click");
  f.get("asr-api-url").value = "http://127.0.0.1:8001/v1";
  await f.get("asr-api-url").emit("input");

  allowPermission = false;
  await f.get("test-asr-api").emit("click");
  assert.equal(f.get("asr-test-result").dataset.state, "error");
  assert.equal(f.get("asr-test-result").textContent, "未获得该转写接口地址的访问权限");
  assert.ok(requestedOrigins.includes("http://127.0.0.1/*"));

  allowPermission = true;
  asrDeferred = deferred();
  const asrClick = f.get("test-asr-api").emit("click");
  await flush();
  assert.equal(f.get("test-asr-api").disabled, true);
  assert.equal(f.get("test-asr-api").textContent, "测试中…");
  assert.equal(f.get("asr-test-result").dataset.state, "testing");
  await f.app.reload();
  assert.equal(f.get("asr-api-url").value, "http://127.0.0.1:8001/v1");

  asrDeferred.resolve({
    ok: true,
    data: {
      ok: true,
      elapsedMs: 380,
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "openai_audio",
      text: "搓了一个小插件",
      detail: "转写结果：搓了一个小插件",
    },
  });
  await asrClick;
  asrDeferred = null;

  assert.equal(f.get("test-asr-api").disabled, false);
  assert.equal(f.get("test-asr-api").textContent, "测试转写");
  assert.equal(f.get("asr-test-result").dataset.state, "ok");
  assert.equal(
    f.get("asr-test-result").textContent,
    "测试通过，耗时 380ms，转写结果：搓了一个小插件",
  );
  assert.equal(f.get("asr-api-url").value, "http://127.0.0.1:8001/v1");
  const asrMsg = messages.find((m) => m.type === "TEST_ASR_API");
  assert.deepEqual(asrMsg.draft, {
    base: "http://127.0.0.1:8001/v1",
    protocol: "openai_audio",
    model: "Qwen/Qwen3-ASR-0.6B",
    noKey: true,
  });

  failAsr = true;
  await f.get("test-asr-api").emit("click");
  assert.equal(f.get("asr-test-result").dataset.state, "error");
  assert.match(f.get("asr-test-result").textContent, /无法连接转写接口/);

  // Zero middle-dot concatenation in any test result message
  assert.doesNotMatch(f.get("deepseek-test-result").textContent, /·/);
  assert.doesNotMatch(f.get("gateway-test-result").textContent, /·/);
  assert.doesNotMatch(f.get("asr-test-result").textContent, /·/);
});

test("floating bottom toast stacks multiple notices, supports manual close and auto-dismisses", async (t) => {
  const saved = publicSettings(validateSettings());
  let failRefresh = false;
  const f = optionsFixture(
    {
      runtime: {
        sendMessage: async (message) => {
          if (message.type === "GET_SETTINGS") {
            return { ok: true, data: saved };
          }
          if (message.type === "SAVE_SETTINGS") {
            return { ok: true, data: { ...saved, hasKey: true } };
          }
          if (message.type === "GET_CACHE") {
            if (failRefresh) {
              return { ok: false, error: { message: "读取本地缓存失败" } };
            }
            return { ok: true, data: { records: [], stats: {} } };
          }
          if (message.type === "CLEAR_CACHE") {
            return { ok: true, data: {} };
          }
          return { ok: true, data: {} };
        },
      },
    },
    { toastDurations: { info: 70, error: 120 } },
  );
  t.after(() => f.close());
  await flush();

  const notice = f.get("notice");
  assert.equal(notice.hidden, true);
  assert.equal(notice.querySelectorAll(".bs-toast").length, 0);

  // Trigger 3 distinct notices without clearing: info + error + info
  f.get("api-key").value = "sk-toast-test";
  await f.get("api-key").emit("input");
  await f.get("api-key").emit("change");

  failRefresh = true;
  await f.get("refresh-cache").emit("click");
  failRefresh = false;

  await f.get("clear-cache").emit("click");

  const toasts = [...notice.querySelectorAll(".bs-toast")];
  assert.equal(notice.hidden, false);
  assert.equal(notice.classList.contains("error"), true);
  assert.deepEqual(
    toasts.map((node) => node.querySelector(".bs-toast-text").textContent),
    ["DeepSeek API Key 已保存", "读取本地缓存失败", "本地缓存已清空"],
  );
  assert.equal(toasts[0].classList.contains("error"), false);
  assert.equal(toasts[1].classList.contains("error"), true);
  assert.equal(toasts[2].classList.contains("error"), false);

  // Repeating an identical visible notice bumps/refreshes instead of creating duplicates
  f.get("api-key").value = "sk-toast-test-2";
  await f.get("api-key").emit("input");
  await f.get("api-key").emit("change");
  assert.deepEqual(
    [...notice.querySelectorAll(".bs-toast-text")].map((node) => node.textContent),
    ["读取本地缓存失败", "本地缓存已清空", "DeepSeek API Key 已保存"],
  );

  // Manual close button removes only the clicked error toast
  const closeBtn = notice.querySelector('.bs-toast.error button[aria-label="关闭提示"]');
  assert.ok(closeBtn);
  closeBtn.click();
  await flush();
  assert.equal(notice.classList.contains("error"), false);
  assert.deepEqual(
    [...notice.querySelectorAll(".bs-toast-text")].map((node) => node.textContent),
    ["本地缓存已清空", "DeepSeek API Key 已保存"],
  );

  // Remaining toasts auto-dismiss and hide #notice cleanly
  await new Promise((resolve) => setTimeout(resolve, 160));
  await flush();
  assert.equal(notice.querySelectorAll(".bs-toast").length, 0);
  assert.equal(notice.hidden, true);
});

test("export diagnostics downloads strictly sanitized JSON without keys, custom URLs, or personal data", async (t) => {
  const saved = {
    ...publicSettings(
      validateSettings({
        modelProvider: "compatible",
        gatewayUrl: "https://private-proxy.example.com/v1",
        gatewayModel: "gpt-4.1-mini",
        sharedBaseUrl: "https://private-shared.example.com",
        consent: true,
        autoSkip: true,
        autoAnalyze: true,
      }),
    ),
    hasKey: true,
    hasGatewayKey: true,
    apiKey: "sk-SECRET-KEY-SHOULD-NEVER-EXPORT",
    sharedToken: "tok-SECRET-TOKEN-SHOULD-NEVER-EXPORT",
  };
  let capturedBlob = null;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    capturedBlob = blob;
    return "blob:biliskip-diag-test";
  };
  URL.revokeObjectURL = () => {};
  t.after(() => {
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  });

  const f = optionsFixture({
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "GET_SETTINGS") {
          return { ok: true, data: saved };
        }
        if (message.type === "GET_CACHE") {
          return {
            ok: true,
            data: {
              records: [],
              stats: { records: 3, cacheHits: 2, apiCalls: 1, pendingUploads: 0 },
              events: [
                {
                  time: 1700000000000,
                  type: "analysis-error",
                  route: "BV1TEST00001:p1",
                  code: "BUSY",
                  secretLeak: "sk-SHOULD-STRIP",
                },
              ],
            },
          };
        }
        return { ok: true, data: saved };
      },
    },
  });
  t.after(() => f.close());
  await flush();

  const btn = f.get("export-diagnostics");
  assert.ok(btn, "Expected #export-diagnostics button in cache section");
  assert.equal(btn.closest("section").id, "cache-section");
  assert.doesNotMatch(f.get("cache-section").textContent, /·/);

  await btn.emit("click");
  await flush();
  assert.ok(capturedBlob, "Expected diagnostic JSON blob download");
  const raw = await capturedBlob.text();
  assert.doesNotMatch(raw, /sk-SECRET-KEY-SHOULD-NEVER-EXPORT/);
  assert.doesNotMatch(raw, /tok-SECRET-TOKEN-SHOULD-NEVER-EXPORT/);
  assert.doesNotMatch(raw, /sk-SHOULD-STRIP/);
  assert.doesNotMatch(raw, /private-proxy\.example\.com/);
  assert.doesNotMatch(raw, /private-shared\.example\.com/);

  const parsed = JSON.parse(raw);
  assert.equal(parsed.settings.modelProvider, "compatible");
  assert.equal(parsed.settings.autoSkip, true);
  assert.equal(parsed.settings.hasKey, true);
  assert.equal(parsed.stats.records, 3);
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].code, "BUSY");
  assert.equal(parsed.events[0].secretLeak, undefined);
});
