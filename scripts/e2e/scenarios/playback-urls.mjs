import assert from "node:assert/strict";
import { fromUrl } from "../../../extension/lib/core.js";

const BENCHMARK_BVID = "BV1pikzzgEGm";
const BENCHMARK_AID = "117720590910821";
const BENCHMARK_MID = "478691043";

async function waitForPlayerUi(page, rootId, timeout = 15000) {
  await page
    .waitForFunction(
      (id) =>
        document.getElementById(id)?.dataset.state === "ready" &&
        Boolean(document.querySelector(".biliskip-player-button")) &&
        document.querySelectorAll(".biliskip-native-marker").length > 0,
      rootId,
      { timeout },
    )
    .catch(() => {});
}

async function inspectPlayerDom(page) {
  return page.evaluate(() => {
    const container = document.querySelector(".bpx-player-container");
    const video = container?.querySelector("video") || null;
    const controls = container?.querySelector(
      ".bpx-player-control-bottom-right, .bilibili-player-video-btn-right",
    );
    const schedule = container?.querySelector(
      ".bpx-player-progress-schedule-wrap, .bpx-player-shadow-progress-schedule-wrap",
    );
    return {
      url: location.href,
      hasContainer: Boolean(container),
      hasVideo: Boolean(video),
      hasControls: Boolean(controls),
      hasScheduleWrap: Boolean(schedule),
      hasPlayerButton: Boolean(document.querySelector(".biliskip-player-button")),
      markerCount: document.querySelectorAll(".biliskip-native-marker").length,
    };
  });
}

export const playbackUrlsScenario = {
  id: "playback-urls",
  title: "播单页（/list/*）、稍后再看页与 AV 号视频页（/video/av*）双端注入与标记验证",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const { target, page, rootId, waitForBiliSkipReady, report, options } = ctx;
    const assertions = [];

    // 1. Playlist / medialist page: /list/<mid>?bvid=<BV>
    const listUrl = `https://www.bilibili.com/list/${BENCHMARK_MID}?bvid=${BENCHMARK_BVID}`;
    console.log(`[${target}][playback-urls] Opening ${listUrl} ...`);
    await page.goto(listUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await waitForBiliSkipReady(page, rootId);
    await waitForPlayerUi(page, rootId);
    const listDiag = await waitForBiliSkipReady(page, rootId);
    const listDom = await inspectPlayerDom(page);
    assert.equal(
      listDiag.dataset?.state,
      "ready",
      `[${target}] /list/ expected ready state, got ${JSON.stringify(listDiag.dataset)}`,
    );
    assert.equal(listDiag.dataset?.video, `${BENCHMARK_BVID}:p1`);
    assert.equal(listDom.hasContainer, true, `[${target}] /list/ missing .bpx-player-container`);
    assert.equal(listDom.hasControls, true, `[${target}] /list/ missing player control bar`);
    assert.equal(
      listDom.hasScheduleWrap,
      true,
      `[${target}] /list/ missing .bpx-player-progress-schedule-wrap`,
    );
    assert.equal(listDom.hasPlayerButton, true, `[${target}] /list/ missing BiliSkip button`);
    assert.ok(listDom.markerCount > 0, `[${target}] /list/ expected gold timeline markers`);
    assertions.push("list-page-player-and-markers");

    // 2. AV-number URL: /video/av117720590910821/ (modern 15-digit aid, no redirect to BV)
    const avUrl = `https://www.bilibili.com/video/av${BENCHMARK_AID}/`;
    console.log(`[${target}][playback-urls] Opening ${avUrl} ...`);
    await page.goto(avUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await waitForBiliSkipReady(page, rootId);
    await waitForPlayerUi(page, rootId);
    const avDiag = await waitForBiliSkipReady(page, rootId);
    const avDom = await inspectPlayerDom(page);
    assert.equal(
      avDiag.dataset?.state,
      "ready",
      `[${target}] /video/av expected ready state, got ${JSON.stringify(avDiag.dataset)}`,
    );
    assert.equal(avDiag.dataset?.video, `${BENCHMARK_BVID}:p1`);
    assert.equal(avDom.hasPlayerButton, true, `[${target}] /video/av missing BiliSkip button`);
    assert.ok(avDom.markerCount > 0, `[${target}] /video/av expected gold timeline markers`);
    assertions.push("av-url-player-and-markers");

    // 3. Watchlater URL: /list/watchlater?oid=<aid>&bvid=<BV>
    // Logged-in sessions with items render the watchlater player (Bilibili may rewrite the query
    // to the first item actually in the account's watchlater list); guest sessions show a login gate.
    const watchlaterUrl = `https://www.bilibili.com/list/watchlater?oid=${BENCHMARK_AID}&bvid=${BENCHMARK_BVID}`;
    console.log(`[${target}][playback-urls] Checking ${watchlaterUrl} ...`);
    await page.goto(watchlaterUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(3500);
    const wlSnapshot = await page
      .evaluate((id) => {
        const video = document.querySelector(".bpx-player-container video");
        const root = document.getElementById(id);
        return {
          url: location.href,
          hasContainer: Boolean(document.querySelector(".bpx-player-container")),
          hasVideo: Boolean(video),
          duration: Number.isFinite(video?.duration) ? video.duration : 0,
          dataset: root ? { ...root.dataset } : null,
        };
      }, rootId)
      .catch(() => ({ url: page.url(), hasVideo: false, duration: 0 }));
    if (
      wlSnapshot.url.includes("/list/watchlater") &&
      wlSnapshot.hasVideo &&
      wlSnapshot.duration > 0
    ) {
      const expectedWatchlater = fromUrl(wlSnapshot.url);
      assert.ok(
        expectedWatchlater,
        `[${target}] Expected parseable /list/watchlater URL, got ${wlSnapshot.url}`,
      );
      if (expectedWatchlater.bvid === BENCHMARK_BVID) {
        await waitForPlayerUi(page, rootId);
      } else {
        await page
          .waitForFunction(
            (id) =>
              ["ready", "idle"].includes(document.getElementById(id)?.dataset.state) &&
              Boolean(document.querySelector(".biliskip-player-button")) &&
              Boolean(
                document.querySelector(
                  ".bpx-player-progress-schedule-wrap, .bpx-player-progress-schedule",
                ),
              ),
            rootId,
            { timeout: 15000 },
          )
          .catch(() => {});
      }
      const wlDiag = await waitForBiliSkipReady(page, rootId);
      const wlDom = await inspectPlayerDom(page);
      assert.equal(
        wlDiag.dataset?.video,
        `${expectedWatchlater.bvid}:p${expectedWatchlater.page}`,
        `[${target}] /list/watchlater video mismatch`,
      );
      assert.equal(wlDom.hasContainer, true, `[${target}] /list/watchlater missing container`);
      assert.equal(wlDom.hasControls, true, `[${target}] /list/watchlater missing controls`);
      assert.equal(
        wlDom.hasScheduleWrap,
        true,
        `[${target}] /list/watchlater missing schedule wrap`,
      );
      assert.equal(
        wlDom.hasPlayerButton,
        true,
        `[${target}] /list/watchlater missing BiliSkip button`,
      );
      if (expectedWatchlater.bvid === BENCHMARK_BVID) {
        assert.equal(wlDiag.dataset?.state, "ready");
        assert.ok(wlDom.markerCount > 0);
        assertions.push("watchlater-benchmark-ready-and-markers");
      } else {
        const wlState = wlDiag.dataset?.state || "";
        const wlError = wlDiag.dataset?.errorCode || "";
        assert.ok(
          wlState === "ready" ||
            wlState === "idle" ||
            (wlState === "error" && wlError === "NO_SUBTITLE"),
          `[${target}] /list/watchlater unexpected state: ${JSON.stringify(wlDiag.dataset)}`,
        );
        assertions.push("watchlater-player-mounted-and-routed");
      }
    } else {
      console.log(
        `[${target}][playback-urls] Watchlater unavailable in this session (url=${wlSnapshot.url}, duration=${wlSnapshot.duration}); player verified via /list/${BENCHMARK_MID}.`,
      );
      assertions.push("watchlater-login-gate-observed");
    }

    if (!options.allowModel) {
      assert.equal(report.modelRequests, 0, `[${target}] Unexpected paid DeepSeek API call.`);
    }
    assert.equal(report.biliskipErrors.length, 0, `[${target}] BiliSkip pageerror detected.`);
    return { assertions };
  },
};
