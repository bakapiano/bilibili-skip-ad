import { test } from "node:test";
import assert from "node:assert/strict";
import { OffscreenAsr } from "../../extension/lib/offscreen-asr.js";
import { deferred, flush, video } from "./fixtures.js";

test("offscreen startup serializes callers, scopes media headers and authenticates progress", async (t) => {
  const original = globalThis.chrome;
  t.after(() => {
    globalThis.chrome = original;
  });
  const gate = deferred();
  let receive;
  const sent = [];
  const rules = [];
  const created = [];
  // Explicit Chrome adapter fixture; no browser/network/model execution here.
  globalThis.chrome = {
    runtime: {
      id: "test-asr",
      getURL: (file) => `chrome-extension://test-asr/${file}`,
      onMessage: {
        addListener: (listener) => {
          receive = listener;
        },
      },
      getContexts: () => gate.promise,
      sendMessage: async (message) => {
        sent.push(message);
        if (message.type === "ASR_PING") {
          return { ok: true };
        }
        return undefined;
      },
    },
    declarativeNetRequest: {
      updateSessionRules: async (rule) => {
        rules.push(rule);
      },
    },
    offscreen: {
      createDocument: async (options) => {
        created.push(options);
      },
    },
  };
  const client = new OffscreenAsr({ pingInitialDelayMs: 5, pingMaxDelayMs: 10 });
  const progress = [];
  const first = client.transcribe(
    video,
    { url: "https://cn-test.bilivideo.com/audio" },
    2,
    (value) => progress.push(value),
  );
  await assert.rejects(
    client.transcribe(video, {}, 2, () => {}),
    { code: "BUSY" },
  );
  gate.resolve([]);
  await flush();
  assert.equal(created.length, 1);
  assert.deepEqual(rules[0].addRules[0].condition.initiatorDomains, ["test-asr"]);
  assert.deepEqual(rules[0].addRules[0].condition.requestDomains, [
    "bilivideo.com",
    "bilivideo.cn",
    "hdslb.com",
  ]);
  const runMessage = sent.find((item) => item.type === "ASR_RUN");
  assert.ok(runMessage, "expected ASR_RUN after ASR_PING readiness");
  const id = runMessage.id;
  receive(
    { type: "ASR_EVENT", id, done: true, result: { bad: true } },
    { id: "other", url: "https://www.bilibili.com/" },
  );
  assert.equal(client.pending.size, 1);
  const sender = { id: "test-asr", url: "chrome-extension://test-asr/offscreen.html" };
  receive({ type: "ASR_EVENT", id, progress: "transcribing" }, sender);
  receive({ type: "ASR_EVENT", id, done: true, result: { cues: [] } }, sender);
  assert.deepEqual(await first, { cues: [] });
  assert.deepEqual(progress, ["transcribing"]);
  assert.equal(client.pending.size, 0);
});

test("offscreen cold-start retries ASR_PING across module boot before dispatching ASR_RUN", async (t) => {
  const original = globalThis.chrome;
  t.after(() => {
    globalThis.chrome = original;
  });
  let receive;
  let pingAttempts = 0;
  const runMessages = [];
  // Explicit Chrome adapter fixture simulating cold-start Receiving end does not exist race.
  globalThis.chrome = {
    runtime: {
      id: "test-cold-asr",
      getURL: (file) => `chrome-extension://test-cold-asr/${file}`,
      onMessage: {
        addListener: (listener) => {
          receive = listener;
        },
      },
      getContexts: async () => [],
      sendMessage: async (message) => {
        if (message.type === "ASR_PING") {
          pingAttempts += 1;
          if (pingAttempts <= 2) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          return { ok: true };
        }
        if (message.type === "ASR_RUN") {
          runMessages.push(message);
          queueMicrotask(() => {
            receive(
              {
                type: "ASR_EVENT",
                id: message.id,
                done: true,
                result: { cues: [{ from: 0, to: 1, content: "ok" }] },
              },
              { id: "test-cold-asr", url: "chrome-extension://test-cold-asr/offscreen.html" },
            );
          });
        }
        return undefined;
      },
    },
    declarativeNetRequest: {
      updateSessionRules: async () => {},
    },
    offscreen: {
      createDocument: async () => {},
    },
  };

  const client = new OffscreenAsr({
    pingTimeoutMs: 1000,
    pingInitialDelayMs: 5,
    pingMaxDelayMs: 10,
  });
  const result = await client.transcribe(
    video,
    { url: "https://xy-cdn.hdslb.com/audio.m4s" },
    2,
    () => {},
  );
  assert.equal(pingAttempts, 3);
  assert.equal(runMessages.length, 1);
  assert.deepEqual(result, { cues: [{ from: 0, to: 1, content: "ok" }] });
});
