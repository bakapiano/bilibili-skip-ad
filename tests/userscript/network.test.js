import assert from "node:assert/strict";
import { test } from "node:test";
import { audioBytes } from "../../extension/lib/audio.js";
import { createGMFetch, allowedTarget } from "./src-modules.js";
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

test("GM adapter allows ASR API HTTP targets and forwards binary multipart Uint8Array as Blob", async () => {
  const asrApi = { base: "http://192.168.1.30:8000/v1", model: "Qwen/Qwen3-ASR-0.6B" };
  for (const suffix of ["/models", "/audio/transcriptions", "/chat/completions"]) {
    assert.equal(allowedTarget(asrApi.base + suffix, { asrApi }).asrApi, true);
  }
  assert.throws(() => allowedTarget(asrApi.base + "/messages", { asrApi }), { code: "HOST" });
  assert.throws(
    () =>
      allowedTarget(asrApi.base + "/audio/transcriptions", {
        asrApi: { base: asrApi.base, directoryOnly: true },
      }),
    { code: "HOST" },
  );
  assert.equal(
    allowedTarget(asrApi.base + "/audio/transcriptions", {
      asrApi: { base: asrApi.base, paths: ["/audio/transcriptions"] },
    }).asrApi,
    true,
  );
  assert.throws(
    () =>
      allowedTarget(asrApi.base + "/models", {
        asrApi: { base: asrApi.base, paths: ["/audio/transcriptions"] },
      }),
    { code: "HOST" },
  );
  assert.equal(
    allowedTarget("https://api.anthropic.com/v1/messages", {
      gateway: { base: "https://api.anthropic.com/v1", paths: ["/messages"] },
    }).model,
    true,
  );
  assert.throws(
    () =>
      allowedTarget("https://api.anthropic.com/v1/chat/completions", {
        gateway: { base: "https://api.anthropic.com/v1", paths: ["/messages"] },
      }),
    { code: "HOST" },
  );
  assert.throws(() => allowedTarget("http://api.bilibili.com/x/web-interface/view", { asrApi }), {
    code: "HOST",
  });

  const payloadBytes = new Uint8Array([82, 73, 70, 70, 0, 1, 2, 3]);
  const f = gmFixture({
    handler: async (details) => {
      if (details.url === asrApi.base + "/audio/transcriptions") {
        assert.ok(details.data instanceof Blob);
        assert.equal(details.headers["content-type"], "multipart/form-data; boundary=test-b");
        const received = new Uint8Array(await details.data.arrayBuffer());
        assert.deepEqual(received, payloadBytes);
        return {
          status: 200,
          responseHeaders: "content-type: application/json\r\n",
          response: new TextEncoder().encode(JSON.stringify({ text: "测试转写" })).buffer,
        };
      }
      return undefined;
    },
  });
  const fetcher = createGMFetch(f.gm, async () => ({ asrApi }));
  const res = await fetcher(asrApi.base + "/audio/transcriptions", {
    method: "POST",
    headers: {
      "Content-Type": "multipart/form-data; boundary=test-b",
      Accept: "application/json",
    },
    body: payloadBytes,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: "测试转写" });
});

test("GM adapter preserves HTTP 4xx error body from responseText when response ArrayBuffer is empty", async () => {
  const gateway = { base: "http://127.0.0.1:18080/v1", paths: ["/chat/completions", "/responses"] };
  const f = gmFixture({
    handler: async () => ({
      status: 400,
      responseHeaders: "content-type: application/json\r\n",
      response: null,
      responseText: '{"error":{"code":"unsupported_api_for_model","message":"Use /responses"}}',
    }),
  });
  const fetcher = createGMFetch(f.gm, async () => ({ gateway }));
  const res = await fetcher(`${gateway.base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "mock-responses-only", messages: [] }),
  });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /unsupported_api_for_model/);
});

test("GM adapter allows bounded Range on audio CDN, forwards Content-Range, and rejects invalid Range usage", async () => {
  const source = new Uint8Array([10, 20, 30, 40, 50, 60, 70]);
  const seenRanges = [];
  const f = gmFixture({
    handler: async (details) => {
      const range = details.headers?.range;
      assert.ok(range, "Expected Range header on audio CDN request");
      seenRanges.push(range);
      const [, s, e] = range.match(/^bytes=(\d+)-(\d+)$/);
      const start = Number(s);
      const end = Math.min(source.length - 1, Number(e));
      const slice = source.slice(start, end + 1);
      return {
        status: 206,
        responseHeaders: [
          "content-type: audio/mp4",
          `content-range: bytes ${start}-${end}/${source.length}`,
          `content-length: ${slice.byteLength}`,
        ].join("\r\n"),
        response: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
      };
    },
  });
  const fetcher = createGMFetch(f.gm);
  const downloaded = await audioBytes(
    { url: "https://upos-sz-mirrorcosov.bilivideo.com/track.m4s" },
    fetcher,
    undefined,
    { chunkBytes: 3 },
  );
  assert.deepEqual(seenRanges, ["bytes=0-2", "bytes=3-5", "bytes=6-6"]);
  assert.deepEqual(downloaded, source);

  // Bilibili MCDN nodes on *.bilivideo.cn:<port> are allowed for audio downloads only.
  const mcdnTarget = allowedTarget(
    "https://xy112x20x12x19xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/track.m4s",
  );
  assert.equal(mcdnTarget.audio, true);
  assert.throws(() => allowedTarget("https://api.bilibili.com:8082/x/player/playurl"), {
    code: "HOST",
  });
  assert.throws(() => allowedTarget("https://edge.mountaintoys.cn:4483/track.m4s"), {
    code: "HOST",
  });
  const mcdnDownloaded = await audioBytes(
    { url: "https://xy112x20x12x19xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/track.m4s" },
    fetcher,
    undefined,
    { chunkBytes: 4 },
  );
  assert.deepEqual(mcdnDownloaded, source);

  await assert.rejects(
    async () =>
      fetcher("https://upos-sz-mirrorcosov.bilivideo.com/track.m4s", {
        headers: { Range: "bytes=0-" },
      }),
    { code: "HEADERS" },
  );
  await assert.rejects(
    async () =>
      fetcher("https://api.bilibili.com/x/web-interface/view?bvid=BV17x411w7KC", {
        headers: { Range: "bytes=0-10" },
      }),
    { code: "HEADERS" },
  );
});

test("GM adapter allows BSB directory, prefix GET and direct POST with strict header isolation", async () => {
  const f = gmFixture({
    handler: async (details) => ({
      status: 200,
      responseHeaders: "content-type: application/json\r\n",
      response: new TextEncoder().encode(JSON.stringify(details.method === "POST" ? [] : {}))
        .buffer,
    }),
  });
  const fetcher = createGMFetch(f.gm, async () => ({ bsb: "https://mirror-bsb.example.com" }));
  assert.equal(allowedTarget("https://biliskipad.bakapiano.com/v2/bsb/servers").shared, true);
  assert.equal(allowedTarget("https://bsb.prts.cc/api/skipSegments/a3f9").bsb, true);
  assert.equal(
    allowedTarget("https://mirror-bsb.example.com/api/skipSegments", {
      bsb: "https://mirror-bsb.example.com",
    }).bsb,
    true,
  );
  assert.throws(() => allowedTarget("https://bsb.prts.cc/api/other"), { code: "HOST" });
  assert.throws(
    () =>
      allowedTarget("https://mirror-bsb.example.com/api/skipSegments", {
        bsb: "https://other.example.com",
      }),
    { code: "HOST" },
  );
  await assert.rejects(() => fetcher("https://bsb.prts.cc/api/skipSegments"), { code: "METHOD" });
  await assert.rejects(
    () =>
      fetcher("https://bsb.prts.cc/api/skipSegments/a3f9", {
        method: "POST",
        body: "{}",
      }),
    { code: "METHOD" },
  );
  await assert.rejects(
    () =>
      fetcher("https://bsb.prts.cc/api/skipSegments/a3f9", {
        headers: { Authorization: "Bearer secret" },
      }),
    { code: "HEADERS" },
  );

  await fetcher("https://biliskipad.bakapiano.com/v2/bsb/servers", { credentials: "include" });
  assert.equal(f.requests[0].details.anonymous, true);
  assert.equal(f.requests[0].details.redirect, "error");
  await fetcher(
    "https://mirror-bsb.example.com/api/skipSegments/a3f9?category=sponsor&actionType=skip",
  );
  assert.equal(f.requests[1].details.anonymous, true);
  assert.equal(f.requests[1].details.redirect, "follow");
  await fetcher("https://mirror-bsb.example.com/api/skipSegments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
  });
  assert.equal(f.requests[2].details.anonymous, true);
  assert.equal(f.requests[2].details.redirect, "error");

  const mirrored = gmFixture({
    handler: async () => ({
      status: 200,
      finalUrl: "https://mirror.yqu.moe/api/skipSegments/a3f9?category=sponsor&actionType=skip",
      responseHeaders: "content-type: application/json\r\n",
      response: new TextEncoder().encode("[]").buffer,
    }),
  });
  const mirroredRes = await createGMFetch(mirrored.gm)(
    "https://bsb.prts.cc/api/skipSegments/a3f9?category=sponsor&actionType=skip",
  );
  assert.equal(mirroredRes.status, 200);

  const downgraded = gmFixture({
    handler: async () => ({
      status: 200,
      finalUrl: "http://mirror.yqu.moe/api/skipSegments/a3f9?category=sponsor&actionType=skip",
      response: new TextEncoder().encode("[]").buffer,
    }),
  });
  await assert.rejects(
    createGMFetch(downgraded.gm)(
      "https://bsb.prts.cc/api/skipSegments/a3f9?category=sponsor&actionType=skip",
    ),
    { code: "REDIRECT" },
  );

  const badPath = gmFixture({
    handler: async () => ({
      status: 200,
      finalUrl: "https://mirror.yqu.moe/api/other?category=sponsor&actionType=skip",
      response: new TextEncoder().encode("[]").buffer,
    }),
  });
  await assert.rejects(
    createGMFetch(badPath.gm)(
      "https://bsb.prts.cc/api/skipSegments/a3f9?category=sponsor&actionType=skip",
    ),
    { code: "REDIRECT" },
  );

  const postRedirect = gmFixture({
    handler: async () => ({
      status: 200,
      finalUrl: "https://mirror.yqu.moe/api/skipSegments",
      response: new TextEncoder().encode("[]").buffer,
    }),
  });
  await assert.rejects(
    createGMFetch(postRedirect.gm)("https://bsb.prts.cc/api/skipSegments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    { code: "REDIRECT" },
  );
});
