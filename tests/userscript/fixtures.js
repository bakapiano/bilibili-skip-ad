// Deterministic GM/storage/network/Web Locks stand-ins. No live credentials or API calls.
import { createHash } from "node:crypto";
import { body, jsonZeroOutput, ref, usage, video } from "../extension/fixtures.js";

export const twoTierOutput = JSON.stringify({
  topic: "合成测试视频",
  blocks: [
    {
      start: 2,
      end: 3,
      type: "ad",
      subject: "测试品牌",
      reason: "赞助声明、优惠与购买引导",
    },
  ],
});

export function lockFixture() {
  const held = new Set();
  const queues = new Map();
  const wakeNext = (name) => {
    const queue = queues.get(name);
    if (queue?.length) {
      const next = queue.shift();
      if (!queue.length) {
        queues.delete(name);
      }
      next();
    }
  };
  return {
    held,
    async request(name, optionsOrCallback, maybeCallback) {
      const hasOptions = typeof optionsOrCallback !== "function";
      const options = hasOptions ? optionsOrCallback || {} : {};
      const callback = hasOptions ? maybeCallback : optionsOrCallback;
      if (options.ifAvailable) {
        if (held.has(name)) {
          return callback(null);
        }
      } else {
        const signal = options.signal || null;
        if (signal?.aborted) {
          throw new DOMException("The lock request is aborted.", "AbortError");
        }
        while (held.has(name)) {
          await new Promise((resolve, reject) => {
            let queue = queues.get(name);
            if (!queue) {
              queue = [];
              queues.set(name, queue);
            }
            const waiter = () => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            };
            const onAbort = () => {
              const idx = queue.indexOf(waiter);
              if (idx !== -1) {
                queue.splice(idx, 1);
                if (!queue.length) {
                  queues.delete(name);
                }
              }
              reject(new DOMException("The lock request is aborted.", "AbortError"));
            };
            if (signal) {
              signal.addEventListener("abort", onAbort, { once: true });
            }
            queue.push(waiter);
          });
          if (signal?.aborted) {
            if (!held.has(name)) {
              wakeNext(name);
            }
            throw new DOMException("The lock request is aborted.", "AbortError");
          }
        }
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
        wakeNext(name);
      }
    },
  };
}

export function gmFixture({
  values = new Map(),
  handler,
  language = "zh-CN",
  zeroAds = false,
} = {}) {
  const requests = [];
  const menus = new Map();
  const changes = new Map();
  let receipt;
  let nextId = 1;
  const gm = {
    info: { version: "5.4.0", scriptHandler: "Tampermonkey", sandboxMode: "raw" },
    getValue: async (key, fallback) =>
      structuredClone(values.has(key) ? values.get(key) : fallback),
    setValue: async (key, value) => {
      values.set(key, structuredClone(value));
    },
    deleteValue: async (key) => {
      values.delete(key);
    },
    listValues: async () => [...values.keys()],
    registerMenuCommand: async (name, fn) => {
      menus.set(name, fn);
      return name;
    },
    unregisterMenuCommand: async (id) => {
      menus.delete(id);
    },
    addValueChangeListener: async (key, fn) => {
      const id = nextId++;
      changes.set(id, { key, fn });
      return id;
    },
    removeValueChangeListener: async (id) => {
      changes.delete(id);
    },
    xmlHttpRequest(details) {
      const row = { details, aborted: false };
      requests.push(row);
      const pending = Promise.resolve().then(async () => {
        const supplied = await handler?.(details);
        if (supplied) {
          return { finalUrl: details.url, ...supplied };
        }
        const url = new URL(details.url);
        let data;
        let status = 200;
        switch (url.pathname) {
          case "/x/web-interface/view":
            data = {
              code: 0,
              data: {
                bvid: url.searchParams.get("bvid"),
                aid: 123,
                title: video.title,
                pages: [{ cid: video.cid, duration: video.duration, part: "P1" }],
              },
            };
            break;
          case "/x/player/wbi/v2":
            data = {
              code: 0,
              data: {
                subtitle: {
                  subtitles: [
                    { lan: language, subtitle_url: "https://aisubtitle.hdslb.com/bfs/test.json" },
                  ],
                },
              },
            };
            break;
          case "/x/v2/subtitle/web/view":
            return { status: 200, finalUrl: details.url, response: new ArrayBuffer(0) };
          case "/bfs/test.json":
            data = { body };
            break;
          case "/chat/completions": {
            data = {
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: zeroAds ? jsonZeroOutput : twoTierOutput },
                },
              ],
              usage,
            };
            break;
          }
          case "/v1/segments":
            data = receipt ? { ...receipt, status: "published" } : {};
            status = receipt ? 200 : 404;
            break;
          case "/v1/candidates":
            receipt = JSON.parse(details.data);
            data = { schema_version: 1, status: "accepted", submission_id: "synthetic-receipt" };
            break;
          case "/v2/segments": {
            const bodyData = JSON.parse(details.data);
            const prefix = createHash("sha256").update(bodyData.bvid).digest("hex").slice(0, 4);
            receipt = { ...bodyData, id: 101, prefix };
            data = {
              schema_version: 2,
              status: "accepted",
              id: 101,
              prefix,
              priority: bodyData.source === "custom" ? 20 : 30,
              created: true,
            };
            break;
          }
          case "/v2/feedback": {
            const fb = JSON.parse(details.data);
            data = {
              schema_version: 2,
              status: "recorded",
              skip_set_id: fb.skip_set_id,
              counted: true,
              downvotes: 1,
              active: true,
            };
            break;
          }
          case "/v1/transcripts":
            data = {
              schema_version: 1,
              status: "accepted",
              submission_id: "synthetic-transcript-receipt",
            };
            break;
          default:
            if (/^\/v2\/skip\/[a-f0-9]{4}$/.test(url.pathname)) {
              const prefix = url.pathname.slice("/v2/skip/".length);
              const videos =
                receipt && receipt.prefix === prefix
                  ? {
                      [receipt.bvid]: [
                        {
                          id: receipt.id,
                          cid: receipt.cid,
                          duration: receipt.duration,
                          source: receipt.source,
                          source_version: receipt.source_version,
                          model: receipt.model,
                          priority: receipt.source === "custom" ? 20 : 30,
                          tsha: receipt.transcript_sha256,
                          summary: receipt.summary,
                          s: receipt.segments,
                        },
                      ],
                    }
                  : {};
              data = { schema_version: 2, prefix, videos };
              break;
            }
            throw new Error(`Unmocked endpoint: ${url.pathname}`);
        }
        return {
          status,
          finalUrl: details.url,
          response: new TextEncoder().encode(JSON.stringify(data)).buffer,
        };
      });
      pending.abort = () => {
        row.aborted = true;
      };
      return pending;
    },
  };
  return { gm, values, requests, menus, changes, ref };
}
