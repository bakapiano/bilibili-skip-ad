import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { fromUrl } from "../../../extension/lib/core.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const COL1_START = "BV1Lmd2BAEad";
const COL2_START = "BV1pFUDBKE8X";

function buildMockAdPayload(rawBody) {
  let payload;
  try {
    payload = JSON.parse(rawBody || "{}");
  } catch {
    payload = null;
  }
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const userMsg = messages.find((m) => m?.role === "user")?.content || "";
  const sysMsg = messages.find((m) => m?.role === "system")?.content || "";
  const wantsConfidence = sysMsg.includes('"confidence"');

  const cueIds = [];
  for (const line of String(userMsg).split("\n")) {
    const match = line.match(/^(\d+)\|/);
    if (match) {
      cueIds.push(Number(match[1]));
    }
  }
  let startId = 2;
  let endId = 3;
  if (cueIds.length >= 15) {
    const idx = Math.floor(cueIds.length * 0.28);
    startId = cueIds[idx];
    endId = cueIds[Math.min(cueIds.length - 2, idx + 8)];
  } else if (cueIds.length >= 4) {
    startId = cueIds[1];
    endId = cueIds[Math.min(cueIds.length - 1, 2)];
  }

  const block = {
    start: startId,
    end: endId,
    type: "ad",
    subject: "合集压测模拟赞助",
    reason: "模拟赞助商口播推广并引导评论区领券",
    ...(wantsConfidence ? { confidence: 0.96 } : {}),
  };

  return {
    stream: Boolean(payload?.stream),
    model: payload?.model || "deepseek-chat",
    content: JSON.stringify({ topic: "合集连播压测", blocks: [block] }),
  };
}

async function startDelayedMockLlmServer() {
  let delayMs = 2000;
  let totalCalls = 0;
  let activeCalls = 0;
  let maxConcurrent = 0;
  let abortedCalls = 0;

  const server = createServer((req, res) => {
    const url = req.url || "";
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.endsWith("/models")) {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(
        JSON.stringify({
          object: "list",
          data: [{ id: "deepseek-chat", object: "model" }],
        }),
      );
      return;
    }

    if (req.method === "POST" && url.endsWith("/chat/completions")) {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        totalCalls += 1;
        activeCalls += 1;
        if (activeCalls > maxConcurrent) {
          maxConcurrent = activeCalls;
        }
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const parsed = buildMockAdPayload(rawBody);
        let finished = false;
        let timer = null;

        const cleanup = (wasAborted) => {
          if (finished) {
            return;
          }
          finished = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          activeCalls = Math.max(0, activeCalls - 1);
          if (wasAborted) {
            abortedCalls += 1;
          }
        };

        res.on("close", () => {
          if (!res.writableEnded) {
            cleanup(true);
          }
        });

        timer = setTimeout(() => {
          if (finished || res.destroyed) {
            return;
          }
          if (parsed.stream) {
            res.writeHead(200, {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
              "Access-Control-Allow-Origin": "*",
            });
            const id = `chatcmpl-stress-${Date.now()}`;
            const chunk1 = {
              id,
              object: "chat.completion.chunk",
              model: parsed.model,
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: parsed.content },
                  finish_reason: null,
                },
              ],
            };
            const chunk2 = {
              id,
              object: "chat.completion.chunk",
              model: parsed.model,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 400, completion_tokens: 60, total_tokens: 460 },
            };
            res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
            res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            res.writeHead(200, {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
            });
            res.end(
              JSON.stringify({
                id: `chatcmpl-stress-${Date.now()}`,
                object: "chat.completion",
                model: parsed.model,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: parsed.content },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 400, completion_tokens: 60, total_tokens: 460 },
              }),
            );
          }
          cleanup(false);
        }, delayMs);
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Not found" } }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    setDelay(ms) {
      delayMs = ms;
    },
    stats() {
      return { totalCalls, activeCalls, maxConcurrent, abortedCalls };
    },
    resetConcurrentStats() {
      maxConcurrent = activeCalls;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function inspectPage(page, rootId) {
  return page.evaluate((id) => {
    const root = document.getElementById(id);
    const video = document.querySelector(".bpx-player-container video");
    const nativeMarkers = Array.from(document.querySelectorAll(".biliskip-native-marker"))
      .map((el) => ({
        start: Number(el.dataset.start),
        end: Number(el.dataset.end),
        brand: el.dataset.brand || "",
      }))
      .filter((m) => Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start)
      .sort((a, b) => a.start - b.start);
    return {
      url: location.href,
      duration: video && Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : 0,
      currentTime:
        video && Number.isFinite(video.currentTime) ? Number(video.currentTime.toFixed(2)) : 0,
      readyState: video?.readyState ?? -1,
      paused: video?.paused ?? true,
      dataset: root ? { ...root.dataset } : null,
      nativeMarkers,
      hasPlayerButton: Boolean(document.querySelector(".biliskip-player-button")),
    };
  }, rootId);
}

async function waitForSettledReady(
  page,
  rootId,
  { expectedRoute = "", timeout = 35000, label = "" } = {},
) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await inspectPage(page, rootId).catch(() => null);
    const st = last?.dataset?.state || "";
    const route = last?.dataset?.video || "";
    const routeOk = !expectedRoute || route === expectedRoute;
    if (
      routeOk &&
      st === "ready" &&
      !last?.dataset?.errorCode &&
      Array.isArray(last?.nativeMarkers) &&
      last.nativeMarkers.length > 0
    ) {
      return last;
    }
    await page.waitForTimeout(250);
  }
  if (label) {
    console.log(
      `[collection-stress][timeout:${label}] state=${last?.dataset?.state} err=${last?.dataset?.errorCode || "-"} video=${last?.dataset?.video || "-"} markers=${last?.nativeMarkers?.length || 0} url=${last?.url}`,
    );
  }
  return last;
}

async function verifyAutoSkip(page, marker, timeout = 9000) {
  // Seek just before the ad segment and let natural playback enter it (manual seek inside does not bounce).
  const leadIn = Math.max(0, marker.start - 0.8);
  await page.evaluate(async (seekTo) => {
    const video = document.querySelector(".bpx-player-container video");
    if (!video) {
      return;
    }
    video.muted = true;
    video.currentTime = seekTo;
    try {
      await video.play();
    } catch {
      // Ignore autoplay promise rejection if already playing.
    }
  }, leadIn);

  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const now = await page.evaluate(() => {
      const video = document.querySelector(".bpx-player-container video");
      return video ? video.currentTime : 0;
    });
    if (now >= marker.end - 1.5) {
      return { passed: true, currentTime: Number(now.toFixed(2)), targetEnd: marker.end };
    }
    await page.waitForTimeout(200);
  }
  const finalTime = await page.evaluate(() => {
    const video = document.querySelector(".bpx-player-container video");
    return video ? Number(video.currentTime.toFixed(2)) : 0;
  });
  return { passed: false, currentTime: finalTime, targetEnd: marker.end };
}

async function clickCollectionEpisodeByOffset(page, skipCount = 1) {
  return page.evaluate((offset) => {
    const items = Array.from(
      document.querySelectorAll(
        ".video-pod__item, .pod-item, .video-episode-card, .section-pod .video-pod__item",
      ),
    );
    if (items.length === 0) {
      return { clicked: false, reason: "no-pod-items" };
    }
    const currentBvidMatch = location.pathname.match(/BV[0-9A-Za-z]+/);
    const currentBvid = currentBvidMatch ? currentBvidMatch[0] : "";
    let activeIndex = items.findIndex((el) =>
      /\bactive\b|is-active|on/i.test(
        `${el.className || ""} ${el.getAttribute("data-active") || ""}`,
      ),
    );
    if (activeIndex < 0 && currentBvid) {
      activeIndex = items.findIndex(
        (el) => el.getAttribute("data-key") === currentBvid || el.innerHTML.includes(currentBvid),
      );
    }
    const base = activeIndex >= 0 ? activeIndex : 0;
    let targetIndex = (base + offset) % items.length;
    if (currentBvid && items[targetIndex]?.getAttribute("data-key") === currentBvid) {
      targetIndex = (targetIndex + 1) % items.length;
    }
    const targetEl = items[targetIndex];
    const clickTarget =
      targetEl.querySelector(".title, .title-txt, .video-episode-card__info-title, a") || targetEl;
    clickTarget.scrollIntoView({ block: "center" });
    clickTarget.click();
    return {
      clicked: true,
      fromIndex: base,
      toIndex: targetIndex,
      total: items.length,
      title: (targetEl.textContent || "").trim().slice(0, 40),
    };
  }, skipCount);
}

async function waitForRouteChange(page, rootId, previousRoute, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const state = await inspectPage(page, rootId).catch(() => null);
    const nextRoute = state?.dataset?.video || "";
    if (nextRoute && nextRoute !== previousRoute) {
      return nextRoute;
    }
    await page.waitForTimeout(200);
  }
  return "";
}

export const collectionStressScenario = {
  id: "collection-stress",
  title: "真实 B 站合集连播、快速切集防 BUSY 与双标签并发 FIFO 队列压测",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const { target, context, page, rootId, applySettings, clearVideoCache, resetSettings } = ctx;

    const assertions = [];
    const visitedBvids = new Set([COL1_START, COL2_START]);
    const llmServer = await startDelayedMockLlmServer();
    let tab2 = null;

    const blockSharedCache = async (route) => {
      await route.abort("blockedbyclient");
    };
    const blockPaidDeepSeek = async (route) => {
      await route.abort("blockedbyclient");
    };

    await context.route("**://*.bakapiano.com/**", blockSharedCache);
    await context.route("**://api.deepseek.com/**", blockPaidDeepSeek);

    const runSettings = {
      ...DEFAULT_SETTINGS,
      autoAnalyze: true,
      autoSkip: true,
      consent: true,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
      asrEnabled: false,
      modelProvider: "compatible",
      gatewayProtocol: "openai",
      gatewayUrl: llmServer.baseUrl,
      gatewayModel: "deepseek-chat",
      gatewayNoKey: true,
      gatewayEndpoint: "",
      petDialogueVersion: PET_DIALOGUE_VERSION,
    };

    try {
      await clearVideoCache(COL1_START);
      await clearVideoCache(COL2_START);
      await applySettings(runSettings);

      // 1. Baseline load & Pattern A: Natural collection auto-next (awaitMedia recovery + autoSkip).
      llmServer.setDelay(2200);
      console.log(`[${target}][collection-stress] Opening collection 1: ${COL1_START} ...`);
      await page.goto(`https://www.bilibili.com/video/${COL1_START}/`, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      const baseState = await waitForSettledReady(page, rootId, {
        timeout: 35000,
        label: `${target}-baseline`,
      });
      console.log(
        `[${target}][collection-stress] Baseline settled: state=${baseState?.dataset?.state} err=${baseState?.dataset?.errorCode || "-"} markers=${baseState?.nativeMarkers?.length || 0} llmStats=${JSON.stringify(llmServer.stats())}`,
      );
      assert.equal(
        baseState?.dataset?.state,
        "ready",
        `[${target}][collection-stress] Baseline ${COL1_START} failed to settle ready: ${JSON.stringify(baseState?.dataset)}`,
      );
      assert.ok(
        baseState.nativeMarkers.length > 0,
        `[${target}][collection-stress] Baseline ${COL1_START} rendered 0 native markers`,
      );
      const baseSkip = await verifyAutoSkip(page, baseState.nativeMarkers[0]);
      assert.equal(
        baseSkip.passed,
        true,
        `[${target}][collection-stress] Baseline auto-skip failed: ${JSON.stringify(baseSkip)}`,
      );
      assertions.push("baseline-ready-and-skip");

      // Seek near end to trigger Bilibili's natural collection auto-next.
      const prevRoute = baseState.dataset.video;
      await page.evaluate(async () => {
        const video = document.querySelector(".bpx-player-container video");
        if (!video || !Number.isFinite(video.duration)) {
          return;
        }
        video.muted = true;
        video.currentTime = Math.max(0, video.duration - 1.4);
        try {
          await video.play();
        } catch {
          // Ignore autoplay promise rejection.
        }
      });
      let autoNextRoute = await waitForRouteChange(page, rootId, prevRoute, 14000);
      if (!autoNextRoute) {
        // Fallback if Bilibili's auto-next toggle is off in the profile: click the next episode directly.
        await clickCollectionEpisodeByOffset(page, 1);
        autoNextRoute = await waitForRouteChange(page, rootId, prevRoute, 12000);
      }
      assert.ok(autoNextRoute, `[${target}][collection-stress] Failed to advance to next episode.`);
      const autoNextId = fromUrl(page.url());
      if (autoNextId?.bvid) {
        visitedBvids.add(autoNextId.bvid);
      }

      const autoNextState = await waitForSettledReady(page, rootId, {
        expectedRoute: autoNextRoute,
        timeout: 35000,
      });
      assert.equal(
        autoNextState?.dataset?.state,
        "ready",
        `[${target}][collection-stress] Auto-next ${autoNextRoute} did not settle ready: ${JSON.stringify(autoNextState?.dataset)}`,
      );
      assert.equal(
        autoNextState?.dataset?.errorCode || "",
        "",
        `[${target}][collection-stress] Auto-next ${autoNextRoute} had errorCode=${autoNextState?.dataset?.errorCode}`,
      );
      assert.ok(
        autoNextState.nativeMarkers.length > 0,
        `[${target}][collection-stress] Auto-next ${autoNextRoute} rendered 0 native markers`,
      );
      const autoNextSkip = await verifyAutoSkip(page, autoNextState.nativeMarkers[0]);
      assert.equal(
        autoNextSkip.passed,
        true,
        `[${target}][collection-stress] Auto-next auto-skip failed: ${JSON.stringify(autoNextSkip)}`,
      );
      assertions.push("natural-auto-next-ready-and-skip");

      // 2. Pattern B: Rapid mid-analysis collection switching (4 rapid hops with 3.5s LLM delay).
      llmServer.setDelay(3500);
      let currentRoute = autoNextRoute;
      for (let hop = 1; hop <= 4; hop += 1) {
        const clickRes = await clickCollectionEpisodeByOffset(page, 1);
        assert.equal(
          clickRes.clicked,
          true,
          `[${target}][collection-stress] Rapid hop ${hop} could not click collection item`,
        );
        const switchedRoute = await waitForRouteChange(page, rootId, currentRoute, 10000);
        if (switchedRoute) {
          currentRoute = switchedRoute;
          const id = fromUrl(page.url());
          if (id?.bvid) {
            visitedBvids.add(id.bvid);
          }
        }
        // Stay mid-analysis for hops 1..3 (1.1s < 3.5s delay) so abort + lock handoff is exercised.
        if (hop < 4) {
          await page.waitForTimeout(1100);
        }
      }

      const rapidSettled = await waitForSettledReady(page, rootId, {
        expectedRoute: currentRoute,
        timeout: 40000,
      });
      assert.equal(
        rapidSettled?.dataset?.state,
        "ready",
        `[${target}][collection-stress] Rapid-switch final episode ${currentRoute} failed to settle ready: ${JSON.stringify(rapidSettled?.dataset)}`,
      );
      assert.equal(
        rapidSettled?.dataset?.errorCode || "",
        "",
        `[${target}][collection-stress] Rapid-switch final episode hit errorCode=${rapidSettled?.dataset?.errorCode}`,
      );
      assert.ok(
        rapidSettled.nativeMarkers.length > 0,
        `[${target}][collection-stress] Rapid-switch final episode rendered 0 native markers`,
      );
      const rapidSkip = await verifyAutoSkip(page, rapidSettled.nativeMarkers[0]);
      assert.equal(
        rapidSkip.passed,
        true,
        `[${target}][collection-stress] Rapid-switch final episode auto-skip failed: ${JSON.stringify(rapidSkip)}`,
      );
      assertions.push("rapid-mid-analysis-switch-zero-busy");

      // Pause Tab 1 while setting up Tab 2 so Tab 1 doesn't drift mid-setup.
      await page
        .evaluate(() => {
          document.querySelector(".bpx-player-container video")?.pause();
        })
        .catch(() => {});

      // 3. Pattern D1: 2-Tab simultaneous collection switch (FIFO queue, zero BUSY on both tabs).
      llmServer.setDelay(2000);
      tab2 = await context.newPage();
      console.log(`[${target}][collection-stress] Opening Tab 2 collection: ${COL2_START} ...`);
      await tab2.goto(`https://www.bilibili.com/video/${COL2_START}/`, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      const tab2Init = await waitForSettledReady(tab2, rootId, {
        timeout: 35000,
        label: `${target}-tab2-init`,
      });
      assert.equal(
        tab2Init?.dataset?.state,
        "ready",
        `[${target}][collection-stress] Tab 2 baseline ${COL2_START} failed to settle ready`,
      );
      const tab2PrevRoute = tab2Init.dataset.video;

      // Switch BOTH tabs concurrently with 3.0s mock LLM delay so Tab 2 must wait in the FIFO queue.
      llmServer.setDelay(3000);
      llmServer.resetConcurrentStats();
      const tab1Now = await inspectPage(page, rootId);
      const tab1PrevRoute = tab1Now?.dataset?.video || currentRoute;

      const [tab1NextRoute, tab2NextRoute] = await Promise.all([
        (async () => {
          await page.bringToFront().catch(() => {});
          const c1 = await clickCollectionEpisodeByOffset(page, 2);
          let next =
            c1.clicked && c1.total > 1
              ? await waitForRouteChange(page, rootId, tab1PrevRoute, 6000)
              : "";
          if (!next) {
            // Some collection sub-sections contain only 1 episode; jump directly to another episode.
            const fallbackBvid = tab1PrevRoute.startsWith("BV1riREYYEpH")
              ? "BV1RwXsYAEzE"
              : "BV1riREYYEpH";
            await page.goto(`https://www.bilibili.com/video/${fallbackBvid}/`, {
              waitUntil: "domcontentloaded",
              timeout: 45000,
            });
            next = await waitForRouteChange(page, rootId, tab1PrevRoute, 12000);
          }
          return next;
        })(),
        (async () => {
          await tab2.waitForTimeout(250);
          const c2 = await clickCollectionEpisodeByOffset(tab2, 1);
          let next =
            c2.clicked && c2.total > 1
              ? await waitForRouteChange(tab2, rootId, tab2PrevRoute, 6000)
              : "";
          if (!next) {
            const fallbackBvid = tab2PrevRoute.startsWith("BV1ubhU6iEy1")
              ? "BV1Wpz4YnEAZ"
              : "BV1ubhU6iEy1";
            await tab2.goto(`https://www.bilibili.com/video/${fallbackBvid}/`, {
              waitUntil: "domcontentloaded",
              timeout: 45000,
            });
            next = await waitForRouteChange(tab2, rootId, tab2PrevRoute, 12000);
          }
          return next;
        })(),
      ]);

      assert.ok(tab1NextRoute, `[${target}][collection-stress] Tab 1 failed to switch episode`);
      assert.ok(tab2NextRoute, `[${target}][collection-stress] Tab 2 failed to switch episode`);
      const id1 = fromUrl(page.url());
      const id2 = fromUrl(tab2.url());
      if (id1?.bvid) {
        visitedBvids.add(id1.bvid);
      }
      if (id2?.bvid) {
        visitedBvids.add(id2.bvid);
      }

      const [tab1Settled, tab2Settled] = await Promise.all([
        waitForSettledReady(page, rootId, { expectedRoute: tab1NextRoute, timeout: 45000 }),
        waitForSettledReady(tab2, rootId, { expectedRoute: tab2NextRoute, timeout: 45000 }),
      ]);

      assert.equal(
        tab1Settled?.dataset?.state,
        "ready",
        `[${target}][collection-stress] 2-Tab Tab 1 (${tab1NextRoute}) failed: ${JSON.stringify(tab1Settled?.dataset)}`,
      );
      assert.equal(
        tab1Settled?.dataset?.errorCode || "",
        "",
        `[${target}][collection-stress] 2-Tab Tab 1 hit errorCode=${tab1Settled?.dataset?.errorCode}`,
      );
      assert.ok(
        tab1Settled.nativeMarkers.length > 0,
        `[${target}][collection-stress] 2-Tab Tab 1 rendered 0 native markers`,
      );

      assert.equal(
        tab2Settled?.dataset?.state,
        "ready",
        `[${target}][collection-stress] 2-Tab Tab 2 (${tab2NextRoute}) failed: ${JSON.stringify(tab2Settled?.dataset)}`,
      );
      assert.equal(
        tab2Settled?.dataset?.errorCode || "",
        "",
        `[${target}][collection-stress] 2-Tab Tab 2 hit errorCode=${tab2Settled?.dataset?.errorCode}`,
      );
      assert.ok(
        tab2Settled.nativeMarkers.length > 0,
        `[${target}][collection-stress] 2-Tab Tab 2 rendered 0 native markers`,
      );

      const [tab1Skip, tab2Skip] = await Promise.all([
        verifyAutoSkip(page, tab1Settled.nativeMarkers[0]),
        verifyAutoSkip(tab2, tab2Settled.nativeMarkers[0]),
      ]);
      assert.equal(
        tab1Skip.passed,
        true,
        `[${target}][collection-stress] 2-Tab Tab 1 auto-skip failed: ${JSON.stringify(tab1Skip)}`,
      );
      assert.equal(
        tab2Skip.passed,
        true,
        `[${target}][collection-stress] 2-Tab Tab 2 auto-skip failed: ${JSON.stringify(tab2Skip)}`,
      );

      const serverStats = llmServer.stats();
      assert.equal(
        serverStats.maxConcurrent,
        1,
        `[${target}][collection-stress] Expected FIFO model serialization (maxConcurrent=1), got ${serverStats.maxConcurrent}`,
      );
      assertions.push("two-tab-concurrent-fifo-zero-busy");

      return {
        assertions,
        metrics: {
          ...serverStats,
          visitedCount: visitedBvids.size,
        },
      };
    } finally {
      if (tab2) {
        await tab2.close().catch(() => {});
      }
      await context.unroute("**://*.bakapiano.com/**", blockSharedCache).catch(() => {});
      await context.unroute("**://api.deepseek.com/**", blockPaidDeepSeek).catch(() => {});
      await llmServer.close().catch(() => {});
      for (const bvid of visitedBvids) {
        await clearVideoCache(bvid).catch(() => {});
      }
      await resetSettings().catch(() => {});
    }
  },
};
