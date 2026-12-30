import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createCacheServer } from "../server/app.js";
import { CacheStore } from "../server/store.js";
import { createBsbClient, parseServerList } from "../server/bsb.js";

test("parseServerList filters invalid hosts and prioritizes writable primary nodes", () => {
  const servers = parseServerList([
    { url: "https://ro.example.com", role: "mirror", mode: "read-only", region: "JP" },
    { url: "http://insecure.example.com", role: "primary", mode: "read-write" },
    { url: "https://mirror.example.com", role: "mirror", mode: "read-write", region: "CN" },
    { url: "https://bsb.prts.cc/", role: "primary", mode: "read-write", region: "SG" },
    { url: "https://bsb.prts.cc", role: "primary", mode: "read-write", region: "SG" },
  ]);
  assert.deepEqual(
    servers.map((item) => item.url),
    ["https://bsb.prts.cc", "https://mirror.example.com", "https://ro.example.com"],
  );
  assert.ok(servers.every((item) => !item.label.includes("·")));
});

test("cache server exposes /v2/bsb/servers with caching and fallback, keeping /v2/skip SQLite-only", async () => {
  const bvid = "BV1pFUDBKE8X";
  const prefix = createHash("sha256").update(bvid).digest("hex").slice(0, 4);
  const store = new CacheStore(":memory:");
  store.saveV2(
    {
      hash_prefix: prefix,
      bvid,
      cid: 12345,
      duration: 200,
      transcript_sha256: "a".repeat(64),
      source: "official",
      source_version: "v1",
      model: "deepseek-flash",
      priority: 80,
      segments: [[10, 20, "旧品牌", "official"]],
      summary: "official",
    },
    "127.0.0.1",
    Date.now(),
  );

  let fetchCount = 0;
  let clock = 100000;
  const bsb = createBsbClient({
    now: () => clock,
    listTtlMs: 60000,
    fetcher: async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify([{ url: "https://bsb.prts.cc", role: "primary", mode: "read-write" }]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  const server = createCacheServer({ store, bsb });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    const serversRes = await fetch(`http://127.0.0.1:${port}/v2/bsb/servers`);
    assert.equal(serversRes.status, 200);
    const serversBody = await serversRes.json();
    assert.equal(serversBody.source, "remote");
    assert.equal(serversBody.servers[0].url, "https://bsb.prts.cc");

    const cachedRes = await fetch(`http://127.0.0.1:${port}/v2/bsb/servers`);
    assert.equal(cachedRes.status, 200);
    assert.equal(fetchCount, 1);

    clock += 61000;
    await fetch(`http://127.0.0.1:${port}/v2/bsb/servers`);
    assert.equal(fetchCount, 2);

    const skipRes = await fetch(`http://127.0.0.1:${port}/v2/skip/${prefix}`);
    assert.equal(skipRes.status, 200);
    assert.doesNotMatch(skipRes.headers.get("etag") || "", /-bsb-/);
    const skipBody = await skipRes.json();
    assert.equal(skipBody.videos[bvid].length, 1);
    assert.equal(skipBody.videos[bvid][0].source, "official");

    const otherStore = new CacheStore(":memory:");
    const fallbackServer = createCacheServer({
      store: otherStore,
      bsb: createBsbClient({
        fetcher: async () => {
          throw new Error("down");
        },
      }),
    });
    await new Promise((resolve) => fallbackServer.listen(0, "127.0.0.1", resolve));
    try {
      const fbPort = fallbackServer.address().port;
      const fbServers = await (await fetch(`http://127.0.0.1:${fbPort}/v2/bsb/servers`)).json();
      assert.equal(fbServers.source, "fallback");
      assert.ok(fbServers.servers.length >= 2);
      const fbSkip = await fetch(`http://127.0.0.1:${fbPort}/v2/skip/${prefix}`);
      assert.equal(fbSkip.status, 200);
    } finally {
      fallbackServer.close();
      otherStore.close();
    }
  } finally {
    server.close();
    store.close();
  }
});
