import assert from "node:assert/strict";
import { test } from "node:test";
import { createGMFetch, allowedTarget } from "../../userscript/network.js";
import { MAX_BYTES } from "../../extension/lib/constants.js";
import { gmFixture } from "./fixtures.js";
import { deferred, flush } from "../extension/fixtures.js";

const api = "https://api.bilibili.com/x/web-interface/view?bvid=BV1pFUDBKE8X";
const model = "https://api.deepseek.com/chat/completions";

test("GM adapter restricts destinations, methods and credential headers", async () => {
  const f = gmFixture();
  const fetcher = createGMFetch(f.gm);
  for (const url of [
    "http://api.bilibili.com/x/web-interface/view",
    "https://api.deepseek.com.evil.test/chat/completions",
    "https://api.bilibili.com/other",
    "https://api.deepseek.com/chat/completions#extra",
    "https://user:secret@api.deepseek.com/chat/completions",
    "https://evil.test/bfs/test.json",
    "https://aisubtitle.hdslb.com/other",
    "https://biliskipad.bakapiano.com/admin",
    "https://cdn.biliskipad.bakapiano.com/v2/segments",
    "https://cdn.biliskipad.bakapiano.com/v2/feedback",
    "https://cdn.biliskipad.bakapiano.com/v2/skip/ZZZZ",
    "https://cdn.biliskipad.bakapiano.com/v2/skip/a3f9?foo=1",
  ]) {
    assert.throws(() => allowedTarget(url), { code: "HOST" });
  }
  assert.throws(() => fetcher(api, { headers: { Authorization: "synthetic-secret" } }), {
    code: "HEADERS",
  });
  assert.throws(
    () =>
      fetcher("https://cdn.biliskipad.bakapiano.com/v2/skip/a3f9", {
        headers: { Authorization: "Bearer secret" },
      }),
    { code: "HEADERS" },
  );
  assert.throws(() => fetcher(api, { headers: { Cookie: "synthetic-session" } }), {
    code: "HEADERS",
  });
  assert.throws(() => fetcher(model), { code: "METHOD" });
  assert.throws(() => fetcher("https://biliskipad.bakapiano.com/v2/segments"), { code: "METHOD" });
  assert.throws(() => fetcher("https://biliskipad.bakapiano.com/v2/feedback"), { code: "METHOD" });
  assert.equal(f.requests.length, 0);
  const response = await fetcher(api, { credentials: "include" });
  assert.equal((await response.json()).code, 0);
  assert.equal(f.requests[0].details.anonymous, false);
  assert.equal(f.requests[0].details.redirect, "error");
  await fetcher("https://aisubtitle.hdslb.com/bfs/test.json", { credentials: "include" });
  assert.equal(f.requests[1].details.anonymous, true);
  await fetcher("https://cdn.biliskipad.bakapiano.com/v2/skip/a3f9", { credentials: "include" });
  assert.equal(f.requests[2].details.anonymous, true);
  await fetcher("https://biliskipad.bakapiano.com/v2/skip/a3f9", { credentials: "include" });
  assert.equal(f.requests[3].details.anonymous, true);
});

test("GM adapter refuses changed final URLs and oversized response bodies", async () => {
  const redirected = gmFixture({
    handler: async () => ({
      status: 200,
      finalUrl: "https://evil.test/",
      response: new ArrayBuffer(0),
    }),
  });
  await assert.rejects(createGMFetch(redirected.gm)(api), { code: "REDIRECT" });
  const large = gmFixture({
    handler: async () => ({ status: 200, response: new ArrayBuffer(MAX_BYTES + 1) }),
  });
  await assert.rejects(createGMFetch(large.gm)(api), { code: "TOO_LARGE" });
});

test("GM adapter honors already-aborted signals, in-flight timeouts and teardown", async () => {
  const gate = deferred();
  const f = gmFixture({ handler: () => gate.promise });
  const fetcher = createGMFetch(f.gm);
  await assert.rejects(fetcher(api, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(f.requests.length, 0);
  const signal = new AbortController();
  const pending = fetcher(api, { signal: signal.signal });
  signal.abort(new DOMException("test timeout", "TimeoutError"));
  await assert.rejects(pending, { name: "TimeoutError" });
  assert.equal(f.requests[0].aborted, true);
  const other = fetcher(api);
  fetcher.dispose();
  await assert.rejects(other, { name: "AbortError" });
  assert.equal(f.requests[1].aborted, true);
  assert.throws(() => fetcher(api), { name: "AbortError" });
  gate.resolve({ status: 200, response: new ArrayBuffer(0) });
  await flush();
});

test("GM network failures expose a fixed message instead of raw credentials or URLs", async () => {
  const f = gmFixture({
    handler: async () => {
      throw new Error("synthetic-secret https://private.test/");
    },
  });
  await assert.rejects(createGMFetch(f.gm)(api), (error) => {
    assert.equal(error.code, "NETWORK");
    assert.doesNotMatch(error.message, /synthetic-secret|private\.test/);
    return true;
  });
});

test("GM adapter allows arbitrary HTTPS custom gateways across OpenAI/Responses/Anthropic paths with strict header isolation", async () => {
  const anthropic = { base: "https://api.anthropic.com/v1", model: "claude-sonnet-4-20250514" };
  const relay = { base: "https://relay.example.com/v1", model: "gpt-5-codex" };
  for (const suffix of ["/models", "/chat/completions", "/responses", "/messages"]) {
    assert.equal(allowedTarget(relay.base + suffix, relay).model, true);
  }
  assert.throws(() => allowedTarget(relay.base + "/admin", relay), { code: "HOST" });
  assert.throws(() => allowedTarget("http://relay.example.com/v1/messages", relay), {
    code: "HOST",
  });
  assert.throws(() => allowedTarget(relay.base + "/messages"), { code: "HOST" });

  const f = gmFixture({
    handler: async (details) => {
      const url = new URL(details.url);
      if (url.href === anthropic.base + "/messages") {
        return {
          status: 200,
          responseHeaders: "content-type: text/event-stream; charset=utf-8\r\n",
          response: new TextEncoder().encode(
            JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] }),
          ).buffer,
        };
      }
      return undefined;
    },
  });
  const fetcher = createGMFetch(f.gm, async () => anthropic);
  assert.throws(
    () =>
      fetcher(api, {
        headers: { "x-api-key": "secret", "anthropic-version": "2023-06-01" },
      }),
    { code: "HEADERS" },
  );
  const response = await fetcher(anthropic.base + "/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": "ant-secret",
      "anthropic-version": "2023-06-01",
    },
    body: "{}",
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(f.requests[0].details.anonymous, true);
  assert.equal(f.requests[0].details.headers["x-api-key"], "ant-secret");
  assert.equal(f.requests[0].details.headers["anthropic-version"], "2023-06-01");
});

test("GM adapter allows LAN and explicit HTTP custom gateways while rejecting non-gateway HTTP", () => {
  const lan = { base: "http://192.168.1.10:3000/v1", model: "gpt-4.1-mini" };
  for (const suffix of ["/models", "/chat/completions", "/responses", "/messages"]) {
    assert.equal(allowedTarget(lan.base + suffix, lan).model, true);
  }
  assert.throws(() => allowedTarget(lan.base + "/admin", lan), { code: "HOST" });
  assert.throws(() => allowedTarget(lan.base + "/chat/completions"), { code: "HOST" });
  assert.throws(() => allowedTarget("http://api.deepseek.com/chat/completions", lan), {
    code: "HOST",
  });
  assert.throws(() => allowedTarget("http://biliskipad.bakapiano.com/v2/skip/a3f9", lan), {
    code: "HOST",
  });
});
