import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const EP1_BVID = "BV1Spa1Test1";
const EP2_BVID = "BV1Spa2Test2";
const ABORT_BVID = "BV1Spa3Test3";

const MOCK_VIDEOS = Object.freeze({
  [EP1_BVID]: {
    bvid: EP1_BVID,
    aid: 900001,
    title: "合集连播 E2E 第1集",
    pages: [
      {
        page: 1,
        cid: 910001,
        part: "P1",
        duration: 30,
        cues: [
          { from: 0, to: 6, content: "大家好欢迎收看合集第一集" },
          { from: 6, to: 10, content: "本期视频由星云快充赞助播出" },
          { from: 10, to: 14, content: "点击评论区置顶链接领专属优惠券" },
          { from: 14, to: 30, content: "下面回到本期评测正文内容" },
        ],
      },
    ],
  },
  [EP2_BVID]: {
    bvid: EP2_BVID,
    aid: 900002,
    title: "合集连播与分P E2E 第2集",
    pages: [
      {
        page: 1,
        cid: 920001,
        part: "P1 主线",
        duration: 45,
        cues: [
          { from: 0, to: 10, content: "欢迎来到合集第二集第一P" },
          { from: 10, to: 16, content: "本集同样由星云快充氮化镓赞助" },
          { from: 16, to: 22, content: "现在下单立减五十元不要错过" },
          { from: 22, to: 45, content: "接下来继续分析核心性能表现" },
        ],
      },
      {
        page: 2,
        cid: 920002,
        part: "P2 进阶",
        duration: 36,
        cues: [
          { from: 0, to: 8, content: "这里是第二P进阶拆解内容" },
          { from: 8, to: 13, content: "感谢星云快充对本分P的大力支持" },
          { from: 13, to: 18, content: "评论区领券即可享受粉丝专属价" },
          { from: 18, to: 36, content: "现在进入分P拆解总结环节" },
        ],
      },
    ],
  },
  [ABORT_BVID]: {
    bvid: ABORT_BVID,
    aid: 900003,
    title: "慢速本地AI切P中止 E2E",
    pages: [
      {
        page: 1,
        cid: 930001,
        part: "P1 慢速任务",
        duration: 40,
        cues: [
          { from: 0, to: 10, content: "第一P开始慢速本地识别" },
          { from: 10, to: 15, content: "这里是第一P口播赞助片段" },
          { from: 15, to: 20, content: "支持多口快充欢迎点击链接" },
          { from: 20, to: 40, content: "第一P正文收尾" },
        ],
      },
      {
        page: 2,
        cid: 930002,
        part: "P2 切换目标",
        duration: 50,
        cues: [
          { from: 0, to: 12, content: "欢迎切换到第二P继续观看" },
          { from: 12, to: 18, content: "第二P由星云快充赞助播出" },
          { from: 18, to: 24, content: "置顶评论领券下单立享优惠" },
          { from: 24, to: 50, content: "回到第二P完整实战演示" },
        ],
      },
    ],
  },
});

const SUBTITLE_BY_CID = new Map();
for (const video of Object.values(MOCK_VIDEOS)) {
  for (const page of video.pages) {
    SUBTITLE_BY_CID.set(String(page.cid), page.cues);
  }
}

function buildMockPlayerHtml(initialDurationSec) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>BiliSkip SPA E2E Fixture</title>
    <style>
      body { margin: 0; background: #111; color: #fff; font-family: sans-serif; }
      .bpx-player-container {
        position: relative;
        width: 854px;
        height: 480px;
        margin: 16px auto;
        background: #000;
      }
      .bpx-player-video-area { position: relative; width: 854px; height: 420px; }
      .bpx-player-video-area video { width: 854px; height: 420px; display: block; background: #000; }
      .bpx-player-progress-wrap { position: relative; width: 854px; height: 28px; }
      .bpx-player-progress-schedule-wrap,
      .bpx-player-shadow-progress-schedule-wrap {
        position: relative;
        width: 820px;
        height: 8px;
        margin: 4px auto;
        background: rgba(255, 255, 255, 0.25);
      }
      .bpx-player-control-bottom { display: flex; justify-content: flex-end; height: 32px; padding: 0 12px; }
      .bpx-player-control-bottom-right { display: flex; align-items: center; gap: 8px; }
      .bpx-player-ctrl-quality { line-height: 22px; height: 22px; font-size: 12px; }
    </style>
  </head>
  <body>
    <div class="bpx-player-container">
      <div class="bpx-player-video-area">
        <video id="e2e-video" muted playsinline preload="metadata"></video>
      </div>
      <div class="bpx-player-progress-wrap">
        <div class="bpx-player-progress-schedule-wrap"></div>
        <div class="bpx-player-shadow-progress-schedule-wrap"></div>
      </div>
      <div class="bpx-player-control-bottom">
        <div class="bpx-player-control-bottom-right">
          <div class="bpx-player-ctrl-quality">1080P</div>
        </div>
      </div>
    </div>
    <script>
      (function () {
        const video = document.getElementById("e2e-video");
        const blobs = [];
        function makeSilentWavBlobUrl(durationSec) {
          const sampleRate = 8000;
          const samples = Math.max(8000, Math.round(durationSec * sampleRate));
          const buffer = new ArrayBuffer(44 + samples);
          const view = new DataView(buffer);
          const writeAscii = (offset, str) => {
            for (let i = 0; i < str.length; i++) {
              view.setUint8(offset + i, str.charCodeAt(i));
            }
          };
          writeAscii(0, "RIFF");
          view.setUint32(4, 36 + samples, true);
          writeAscii(8, "WAVE");
          writeAscii(12, "fmt ");
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, sampleRate, true);
          view.setUint32(28, sampleRate, true);
          view.setUint16(32, 1, true);
          view.setUint16(34, 8, true);
          writeAscii(36, "data");
          view.setUint32(40, samples, true);
          new Uint8Array(buffer, 44).fill(128);
          const url = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
          blobs.push(url);
          return url;
        }
        function loadDuration(durationSec) {
          return new Promise((resolve, reject) => {
            const onLoaded = () => {
              video.removeEventListener("error", onError);
              resolve({ duration: video.duration, src: video.currentSrc, readyState: video.readyState });
            };
            const onError = () => {
              video.removeEventListener("loadedmetadata", onLoaded);
              reject(new Error("Failed to load synthetic WAV video blob"));
            };
            video.addEventListener("loadedmetadata", onLoaded, { once: true });
            video.addEventListener("error", onError, { once: true });
            video.pause();
            video.src = makeSilentWavBlobUrl(durationSec);
            video.load();
          });
        }
        window.__BILISKIP_SPA_HARNESS__ = {
          video,
          initialVideo: video,
          readyPromise: loadDuration(${initialDurationSec}),
          async switchPrePushState(nextPath, nextDurationSec, prePushWaitMs = 550) {
            const loaded = await loadDuration(nextDurationSec);
            // Wait > 400ms so BiliSkip's polling tick observes the new blob currentSrc
            // and loadedmetadata under the OLD route before history.pushState runs.
            await new Promise((r) => setTimeout(r, prePushWaitMs));
            history.pushState(null, "", nextPath);
            return {
              reusedSameVideo: video === this.initialVideo,
              url: location.href,
              ...loaded,
            };
          },
          async playIntoAd(startBeforeAdSec) {
            video.muted = true;
            video.currentTime = startBeforeAdSec;
            await video.play();
            return { currentTime: video.currentTime, paused: video.paused };
          },
        };
      })();
    </script>
  </body>
</html>`;
}

function resolveMockBiliApi(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.hostname === "api.bilibili.com" && parsed.pathname === "/x/web-interface/view") {
    const bvid = parsed.searchParams.get("bvid") || "";
    const meta = MOCK_VIDEOS[bvid];
    if (!meta) {
      return null;
    }
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        code: 0,
        data: {
          bvid: meta.bvid,
          aid: meta.aid,
          cid: meta.pages[0].cid,
          title: meta.title,
          duration: meta.pages.reduce((sum, item) => sum + item.duration, 0),
          pages: meta.pages.map(({ page, cid, part, duration }) => ({
            page,
            cid,
            part,
            duration,
          })),
        },
      }),
    };
  }
  if (parsed.hostname === "api.bilibili.com" && parsed.pathname === "/x/player/wbi/v2") {
    const bvid = parsed.searchParams.get("bvid") || "";
    const cid = parsed.searchParams.get("cid") || "";
    if (!MOCK_VIDEOS[bvid] || !SUBTITLE_BY_CID.has(cid)) {
      return null;
    }
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        code: 0,
        data: {
          subtitle: {
            subtitles: [
              {
                lan: "ai-zh",
                subtitle_url: `//aisubtitle.hdslb.com/bfs/ai_subtitle/mock-spa-${cid}.json`,
              },
            ],
          },
        },
      }),
    };
  }
  if (
    parsed.hostname === "aisubtitle.hdslb.com" &&
    parsed.pathname.startsWith("/bfs/ai_subtitle/mock-spa-") &&
    parsed.pathname.endsWith(".json")
  ) {
    const cid = parsed.pathname.slice("/bfs/ai_subtitle/mock-spa-".length, -".json".length);
    const cues = SUBTITLE_BY_CID.get(cid);
    if (!cues) {
      return null;
    }
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ body: cues }),
    };
  }
  return null;
}

async function installBiliApiInterceptors(context, playerPage) {
  const cdpSessions = [];

  const apiRouteHandler = async (route) => {
    const mock = resolveMockBiliApi(route.request().url());
    if (!mock) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: mock.status,
      contentType: mock.contentType,
      body: mock.body,
    });
  };

  await context.route("https://api.bilibili.com/**", apiRouteHandler);
  await context.route("https://aisubtitle.hdslb.com/**", apiRouteHandler);

  // Chrome MV3 service workers and Tampermonkey's background worker bypass page/context.route;
  // attach CDP Fetch interception directly to active extension service workers.
  for (const worker of context.serviceWorkers()) {
    let cdp = null;
    try {
      cdp = await context.newCDPSession(worker);
      await cdp.send("Fetch.enable", {
        patterns: [
          { urlPattern: "https://api.bilibili.com/*" },
          { urlPattern: "https://aisubtitle.hdslb.com/bfs/ai_subtitle/mock-spa-*" },
        ],
      });
      cdp.on("Fetch.requestPaused", async (event) => {
        const mock = resolveMockBiliApi(event.request?.url || "");
        try {
          if (mock) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId: event.requestId,
              responseCode: mock.status,
              responseHeaders: [
                { name: "Content-Type", value: mock.contentType },
                { name: "Cache-Control", value: "no-store" },
              ],
              body: Buffer.from(mock.body, "utf8").toString("base64"),
            });
          } else {
            await cdp.send("Fetch.continueRequest", { requestId: event.requestId });
          }
        } catch {
          // Ignore teardown races if the worker closed while unwinding.
        }
      });
      cdpSessions.push(cdp);
    } catch {
      if (cdp) {
        await cdp.detach().catch(() => {});
      }
    }
  }

  const pageRouteHandler = async (route) => {
    const reqUrl = route.request().url();
    if (
      reqUrl.includes(`/video/${EP1_BVID}`) ||
      reqUrl.includes(`/video/${EP2_BVID}`) ||
      reqUrl.includes(`/video/${ABORT_BVID}`)
    ) {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: buildMockPlayerHtml(30),
      });
      return;
    }
    await route.continue();
  };
  await playerPage.route("https://www.bilibili.com/video/**", pageRouteHandler);

  return async function cleanup() {
    await playerPage.unroute("https://www.bilibili.com/video/**", pageRouteHandler).catch(() => {});
    await context.unroute("https://api.bilibili.com/**", apiRouteHandler).catch(() => {});
    await context.unroute("https://aisubtitle.hdslb.com/**", apiRouteHandler).catch(() => {});
    for (const cdp of cdpSessions) {
      await cdp.send("Fetch.disable").catch(() => {});
      await cdp.detach().catch(() => {});
    }
  };
}

async function waitForRouteReadyWithMarkers(
  page,
  rootId,
  expectedRoute,
  mockServer,
  timeout = 20000,
) {
  try {
    await page.waitForFunction(
      ({ id, route }) => {
        const root = document.getElementById(id);
        if (!root || root.dataset.video !== route) {
          return false;
        }
        if (root.dataset.state === "error") {
          return true;
        }
        const mainMarkers = document.querySelectorAll(
          ".bpx-player-progress-schedule-wrap .biliskip-native-marker",
        ).length;
        const shadowMarkers = document.querySelectorAll(
          ".bpx-player-shadow-progress-schedule-wrap .biliskip-native-marker",
        ).length;
        return root.dataset.state === "ready" && mainMarkers > 0 && shadowMarkers > 0;
      },
      { id: rootId, route: expectedRoute },
      { timeout },
    );
  } catch (error) {
    const diag = await page
      .evaluate((id) => {
        const root = document.getElementById(id);
        const video = document.querySelector(".bpx-player-container video");
        return {
          url: location.href,
          visibilityState: document.visibilityState,
          dataset: root ? { ...root.dataset } : null,
          mainMarkers: document.querySelectorAll(
            ".bpx-player-progress-schedule-wrap .biliskip-native-marker",
          ).length,
          shadowMarkers: document.querySelectorAll(
            ".bpx-player-shadow-progress-schedule-wrap .biliskip-native-marker",
          ).length,
          duration: Number.isFinite(video?.duration) ? video.duration : 0,
          readyState: video?.readyState ?? 0,
          src: video?.currentSrc || "",
        };
      }, rootId)
      .catch(() => null);
    throw new Error(
      `Timed out waiting for ${expectedRoute}: ${JSON.stringify(diag)}; mockReqs=${JSON.stringify(
        mockServer.requests.map((r) => ({ path: r.path, status: r.status, model: r.model })),
      )}`,
      { cause: error },
    );
  }
  return page.evaluate((id) => {
    const root = document.getElementById(id);
    const video = document.querySelector(".bpx-player-container video");
    return {
      dataset: root ? { ...root.dataset } : null,
      mainMarkers: document.querySelectorAll(
        ".bpx-player-progress-schedule-wrap .biliskip-native-marker",
      ).length,
      shadowMarkers: document.querySelectorAll(
        ".bpx-player-shadow-progress-schedule-wrap .biliskip-native-marker",
      ).length,
      duration: Number.isFinite(video?.duration) ? video.duration : 0,
      readyState: video?.readyState ?? 0,
    };
  }, rootId);
}

async function verifyNaturalAutoSkip(page, startBeforeAdSec, expectedMinEndSec, label) {
  await page.evaluate(
    (start) => window.__BILISKIP_SPA_HARNESS__.playIntoAd(start),
    startBeforeAdSec,
  );
  await page.waitForFunction(
    (minEnd) => {
      const video = document.querySelector(".bpx-player-container video");
      return Boolean(video && video.currentTime >= minEnd);
    },
    expectedMinEndSec,
    { timeout: 10000 },
  );
  const currentTime = await page.evaluate(() => {
    const video = document.querySelector(".bpx-player-container video");
    if (video) {
      video.pause();
    }
    return video?.currentTime ?? 0;
  });
  assert.ok(
    currentTime >= expectedMinEndSec,
    `${label}: expected auto-skip >= ${expectedMinEndSec}s, got ${currentTime}`,
  );
  return currentTime;
}

export const spaAutoplayScenario = {
  id: "spa-autoplay",
  title: "合集连播与分P切换慢速本地AI：无需刷新渲染原生进度条与自动跳过，切P正常中止旧任务",
  suite: "local",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const {
      target,
      context,
      page: settingsPage,
      rootId,
      mockServer,
      ui,
      applySettings,
      clearVideoCache,
      resetSettings,
    } = ctx;
    const assertions = [];

    if (target === "chrome" && settingsPage && ui) {
      const hasLocalPerm = await settingsPage
        .evaluate(() => chrome.permissions.contains({ origins: ["http://127.0.0.1/*"] }))
        .catch(() => false);
      if (!hasLocalPerm) {
        await ui.openTab("model");
        await ui.click("#preset-custom");
        await ui.setToggle("#gateway-no-key", true);
        await ui.fillInput("#gateway-url", mockServer.baseUrl);
        await ui.click("#list-gateway");
        await ui.waitFor(
          async () => {
            const values = (await ui.query("#gateway-choices")).optionValues;
            return values.includes("mock-chat-model");
          },
          { label: "grant local mock gateway host permission" },
        );
      }
    }

    const runSettings = {
      ...DEFAULT_SETTINGS,
      modelProvider: "compatible",
      gatewayProtocol: "openai",
      gatewayUrl: mockServer.baseUrl,
      gatewayModel: "mock-chat-model",
      gatewayNoKey: true,
      consent: true,
      autoAnalyze: true,
      autoSkip: true,
      sharedRead: false,
      sharedUpload: false,
      autoUpload: false,
      asrUpload: false,
      shortVideoExempt: false,
      confidenceThreshold: 0.9,
      petDialogueVersion: PET_DIALOGUE_VERSION,
    };

    mockServer.reset();
    await clearVideoCache(EP1_BVID);
    await clearVideoCache(EP2_BVID);
    await clearVideoCache(ABORT_BVID);
    await applySettings(runSettings);

    const playerPage = await context.newPage();
    const cleanup = await installBiliApiInterceptors(context, playerPage);

    try {
      // 1. Initial load: Collection Episode 1 (BV1Spa1Test1, 30s)
      await playerPage.goto(`https://www.bilibili.com/video/${EP1_BVID}/`, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      await playerPage.evaluate(() => window.__BILISKIP_SPA_HARNESS__.readyPromise);
      const ep1State = await waitForRouteReadyWithMarkers(
        playerPage,
        rootId,
        `${EP1_BVID}:p1`,
        mockServer,
      );
      assert.equal(
        ep1State.dataset?.state,
        "ready",
        `[${target}][spa-autoplay] Ep1 failed: ${JSON.stringify(ep1State)}`,
      );
      assert.equal(ep1State.mainMarkers, 1);
      assert.equal(ep1State.shadowMarkers, 1);
      assertions.push("ep1-initial-markers");

      // 2. Collection autoplay (BV1 -> BV2, 45s) with slow local AI (1200ms) and pre-pushState media switch
      mockServer.reset();
      mockServer.setBehavior({
        handler: async (record) => {
          if (record.path === "/v1/chat/completions") {
            await new Promise((resolve) => setTimeout(resolve, 1200));
          }
          return null;
        },
      });
      const ep2Switch = await playerPage.evaluate(
        ({ bvid }) => window.__BILISKIP_SPA_HARNESS__.switchPrePushState(`/video/${bvid}/`, 45),
        { bvid: EP2_BVID },
      );
      assert.equal(ep2Switch.reusedSameVideo, true, "Must reuse exact same <video> element");

      const ep2State = await waitForRouteReadyWithMarkers(
        playerPage,
        rootId,
        `${EP2_BVID}:p1`,
        mockServer,
      );
      assert.equal(
        ep2State.dataset?.state,
        "ready",
        `[${target}][spa-autoplay] Ep2 collection autoplay failed: ${JSON.stringify(ep2State)}`,
      );
      assert.equal(ep2State.mainMarkers, 1, `[${target}] Ep2 missing native main yellow marker`);
      assert.equal(
        ep2State.shadowMarkers,
        1,
        `[${target}] Ep2 missing native shadow yellow marker`,
      );
      await verifyNaturalAutoSkip(playerPage, 8.5, 21.5, `[${target}] Collection autoplay Ep2`);
      assertions.push("collection-autoplay-slow-ai-markers-and-skip");

      // 3. Multi-P switch (BV2?p=1 -> BV2?p=2, 36s) with slow local AI (1200ms) and pre-pushState media switch
      const p2Switch = await playerPage.evaluate(
        ({ bvid }) => window.__BILISKIP_SPA_HARNESS__.switchPrePushState(`/video/${bvid}/?p=2`, 36),
        { bvid: EP2_BVID },
      );
      assert.equal(p2Switch.reusedSameVideo, true);

      const p2State = await waitForRouteReadyWithMarkers(
        playerPage,
        rootId,
        `${EP2_BVID}:p2`,
        mockServer,
      );
      assert.equal(
        p2State.dataset?.state,
        "ready",
        `[${target}][spa-autoplay] Multi-P switch failed: ${JSON.stringify(p2State)}`,
      );
      assert.equal(p2State.mainMarkers, 1, `[${target}] Multi-P P2 missing native main marker`);
      assert.equal(p2State.shadowMarkers, 1, `[${target}] Multi-P P2 missing native shadow marker`);
      await verifyNaturalAutoSkip(playerPage, 6.5, 17.5, `[${target}] Multi-P switch P2`);
      assertions.push("multi-p-slow-ai-markers-and-skip");

      // 4. Mid-flight slow local AI ABORT_ANALYZE on SPA switch (BV3?p=1 -> BV3?p=2)
      let firstModelCall = 0;
      let firstAborted = false;
      let resolveFirstStarted;
      const firstStarted = new Promise((resolve) => {
        resolveFirstStarted = resolve;
      });
      mockServer.reset();
      mockServer.setBehavior({
        handler: async (record, { response }) => {
          if (record.path !== "/v1/chat/completions") {
            return null;
          }
          firstModelCall++;
          if (firstModelCall === 1) {
            resolveFirstStarted();
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, 10000);
              const onClose = () => {
                if (!response.writableEnded) {
                  firstAborted = true;
                }
                clearTimeout(timer);
                resolve();
              };
              if (response.destroyed) {
                onClose();
                return;
              }
              response.once("close", onClose);
            });
            return null;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
          return null;
        },
      });

      await playerPage.evaluate(
        ({ bvid }) =>
          window.__BILISKIP_SPA_HARNESS__.switchPrePushState(`/video/${bvid}/`, 40, 200),
        { bvid: ABORT_BVID },
      );
      await Promise.race([
        firstStarted,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error(`[${target}] Timed out waiting for BV3:p1 slow AI request`)),
            15000,
          ),
        ),
      ]);

      // Immediately SPA-switch to P2 while P1's slow local AI is still in flight on the wire!
      await playerPage.evaluate(
        ({ bvid }) => window.__BILISKIP_SPA_HARNESS__.switchPrePushState(`/video/${bvid}/?p=2`, 50),
        { bvid: ABORT_BVID },
      );
      const abortP2State = await waitForRouteReadyWithMarkers(
        playerPage,
        rootId,
        `${ABORT_BVID}:p2`,
        mockServer,
      );
      assert.equal(
        abortP2State.dataset?.state,
        "ready",
        `[${target}][spa-autoplay] BV3:p2 after mid-flight abort failed (possible BUSY leak): ${JSON.stringify(abortP2State)}`,
      );
      assert.equal(
        abortP2State.dataset?.errorCode || "",
        "",
        `[${target}] Unexpected errorCode after mid-flight abort: ${abortP2State.dataset?.errorCode}`,
      );
      assert.equal(firstAborted, true, `[${target}] Expected BV3:p1 in-flight AI request to abort`);
      assert.equal(abortP2State.mainMarkers, 1);
      assert.equal(abortP2State.shadowMarkers, 1);
      await verifyNaturalAutoSkip(playerPage, 10.5, 23.5, `[${target}] Mid-flight abort BV3:p2`);
      assertions.push("spa-abort-analyze-releases-model-lock");

      return { assertions };
    } finally {
      mockServer.reset();
      await cleanup();
      await playerPage.close().catch(() => {});
      await clearVideoCache(EP1_BVID).catch(() => {});
      await clearVideoCache(EP2_BVID).catch(() => {});
      await clearVideoCache(ABORT_BVID).catch(() => {});
      await resetSettings().catch(() => {});
    }
  },
};
