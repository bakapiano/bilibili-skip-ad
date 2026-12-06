import assert from "node:assert/strict";
import { chromium } from "playwright";
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PROJECT_ROOT, PUBLIC_ROOT, TEMP_ROOT, chromeExecutable } from "./paths.mjs";

// Real website and extension capture. A fresh profile uses actual shared records and an empty key.
const output = path.join(PUBLIC_ROOT, "pet-0.2");
await mkdir(path.join(output, "clips"), { recursive: true });
await mkdir(path.join(output, "images"), { recursive: true });
await mkdir(TEMP_ROOT, { recursive: true });
const temporary = await mkdtemp(path.join(TEMP_ROOT, "pet-capture-"));
const context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
  executablePath: chromeExecutable(),
  headless: true,
  viewport: { width: 1440, height: 760 },
  recordVideo: { dir: path.join(temporary, "raw"), size: { width: 1440, height: 760 } },
  args: [
    `--disable-extensions-except=${path.join(PROJECT_ROOT, "extension")}`,
    `--load-extension=${path.join(PROJECT_ROOT, "extension")}`,
  ],
});
const report = {
  capturedAt: new Date().toISOString(),
  modelRequests: 0,
  apiKeyConfigured: false,
  events: [],
  clips: {},
  attempts: [],
};
context.on("request", (request) => {
  if (new URL(request.url()).hostname === "api.deepseek.com") {
    report.modelRequests++;
  }
});
let page;
try {
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const options = await context.newPage();
  await options.goto(new URL("options.html#pet-section", worker.url()).href);
  await options.locator("#pet-save-status").filter({ hasText: "自动保存" }).waitFor();
  report.version = await options.evaluate(() => chrome.runtime.getManifest().version);
  await options.locator("#pet-mirror").check();
  await options.locator("#pet-enabled").check();
  await options.waitForFunction(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    return settings?.petEnabled && settings.petMirror;
  });
  await options
    .locator("#pet-section")
    .screenshot({ path: path.join(output, "images/settings.png") });
  const popup = await context.newPage();
  await popup.goto(new URL("popup.html", worker.url()).href);
  const createdAt = Date.now();
  page = await context.newPage();
  const recording = page.video();
  let tabId;
  const command = async (action) => {
    const response = await popup.evaluate(
      async ({ tabId, action }) => {
        const state = await chrome.tabs.sendMessage(tabId, {
          type: "BILISKIP_CONTROL",
          action: "state",
        });
        if (!state.ok || action === "state") {
          return state;
        }
        return chrome.tabs.sendMessage(tabId, {
          type: "BILISKIP_CONTROL",
          action,
          route: state.data.video.route,
          recordToken: state.data.recordToken,
        });
      },
      { tabId, action },
    );
    assert.equal(response.ok, true, response.error?.message);
    return response.data;
  };
  let state;
  for (const bvid of ["BV1Lmd2BAEad", "BV1pFUDBKE8X"]) {
    console.log(`Capture real page: ${bvid}`);
    await page.goto(`https://www.bilibili.com/video/${bvid}/`, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    await page.bringToFront();
    await page.waitForFunction(
      () =>
        ["ready", "idle", "error"].includes(
          document.getElementById("biliskip-extension-root")?.dataset.state,
        ),
      null,
      { timeout: 45000 },
    );
    const tabs = await popup.evaluate(() =>
      chrome.tabs.query({ url: "https://www.bilibili.com/video/*" }),
    );
    tabId = tabs.find((tab) => tab.url.includes(bvid)).id;
    state = await command("state");
    report.attempts.push({
      bvid,
      stage: state.stage,
      source: state.record?.source,
      segments: state.record?.segments?.length || 0,
    });
    if (state.record?.segments?.length && ["shared", "local-cache"].includes(state.record.source)) {
      break;
    }
  }
  assert.ok(state.record?.segments?.length, "A real cache record is required for this capture");
  assert.equal(state.settings.hasKey, false);
  report.video = {
    bvid: state.video.bvid,
    title: state.videoTitle,
    source: state.record.source,
    duration: state.record.video.duration,
    segments: state.record.segments.map(({ start, end, brand }) => ({ start, end, brand })),
  };
  const media = page.locator(".bpx-player-container video").first();
  await media.waitFor();
  const danmaku = page.locator('.bpx-player-dm-switch input[type="checkbox"]');
  if ((await danmaku.count()) && (await danmaku.isChecked())) {
    await page.locator(".bpx-player-dm-switch").click();
  }
  await page.locator(".biliskip-pet-image").evaluate((node) => node.decode());
  const ad = state.record.segments.find((item) => item.end - item.start > 15 && item.start > 5);
  assert.ok(ad);
  await media.evaluate((video, time) => {
    video.pause();
    video.muted = true;
    video.currentTime = time;
  }, ad.start - 2.8);
  await page.waitForFunction((time) => {
    const video = document.querySelector(".bpx-player-container video");
    return !video.seeking && Math.abs(video.currentTime - time) < 0.4;
  }, ad.start - 2.8);
  if (!state.settings.autoSkip) {
    await command("toggle");
  }
  await page.bringToFront();
  const playerBox = await page.locator(".bpx-player-container").boundingBox();
  await page.mouse.move(playerBox.x + playerBox.width * 0.6, playerBox.y + playerBox.height - 18);
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(output, "images/before-skip.png") });
  const workStart = (Date.now() - createdAt) / 1000;
  await media.evaluate((video) => video.play());
  await page.waitForFunction(
    (end) => document.querySelector(".bpx-player-container video").currentTime >= end,
    ad.end,
    { timeout: 18000 },
  );
  const skipped = await command("state");
  report.events.push({
    kind: "automatic-skip",
    seconds: (Date.now() - createdAt) / 1000 - workStart,
    from: skipped.player.lastSkip.from,
    to: skipped.player.lastSkip.to,
    caption: await page.locator(".biliskip-pet-title").textContent(),
  });
  assert.equal(skipped.player.lastSkip.automatic, true);
  await page.waitForTimeout(1100);
  await media.evaluate((video) => video.pause());
  await page.screenshot({ path: path.join(output, "images/after-skip.png") });
  await page.waitForTimeout(Math.max(100, 9000 - (Date.now() - createdAt - workStart * 1000)));
  const workDuration = (Date.now() - createdAt) / 1000 - workStart;
  await page.locator(".biliskip-pet-bubble").waitFor({ state: "hidden", timeout: 10000 });
  await page.mouse.move(700, 400);
  await page.waitForTimeout(500);
  const patStart = (Date.now() - createdAt) / 1000;
  const clicks = [];
  for (const delay of [650, 2300]) {
    await page.waitForTimeout(delay);
    const body = await page.locator(".biliskip-pet-body").boundingBox();
    clicks.push((Date.now() - createdAt) / 1000 - patStart);
    await page.mouse.click(body.x + body.width / 2, body.y + body.height * 0.4);
  }
  await page.waitForTimeout(Math.max(2200, 6100 - (Date.now() - createdAt - patStart * 1000)));
  await page.screenshot({ path: path.join(output, "images/pat.png") });
  const patDuration = (Date.now() - createdAt) / 1000 - patStart;
  report.events.push({
    kind: "pet-clicks",
    times: clicks,
    caption: await page.locator(".biliskip-pet-title").textContent(),
  });
  assert.equal(await page.locator(".biliskip-pet-title").textContent(), "好模型...");
  report.apiKeyConfigured = await worker.evaluate(async () =>
    Boolean((await chrome.storage.local.get("deepseekKey")).deepseekKey),
  );
  assert.equal(report.apiKeyConfigured, false);
  assert.equal(report.modelRequests, 0);
  await page.close();
  const raw = await recording.path();
  for (const [id, start, duration, crop] of [
    ["work", workStart, workDuration, "crop=1040:696:0:64"],
    ["work-detail", workStart, workDuration, "crop=360:430:0:330"],
    ["pat", patStart, patDuration, "crop=360:430:0:330"],
  ]) {
    const target = path.join(output, "clips", `${id}.mp4`);
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(start),
      "-i",
      raw,
      "-t",
      String(duration),
      "-vf",
      `${crop},fps=30`,
      "-an",
      "-c:v",
      "libx264",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      target,
    ]);
    report.clips[id] = {
      file: `pet-0.2/clips/${id}.mp4`,
      seconds: duration,
      continuous: true,
      muted: true,
      crop,
    };
  }
  await copyFile(
    path.join(PROJECT_ROOT, "assets/pet/character.png"),
    path.join(output, "images/character.png"),
  );
  await copyFile(
    path.join(PROJECT_ROOT, "extension/icons/icon.svg"),
    path.join(output, "images/logo.svg"),
  );
  await copyFile(
    path.join(PROJECT_ROOT, "assets/pet/press.mp3"),
    path.join(output, "audio/press.mp3"),
  );
  await copyFile(
    path.join(PROJECT_ROOT, "assets/pet/release.mp3"),
    path.join(output, "audio/release.mp3"),
  );
  report.status = "passed";
  await writeFile(path.join(output, "capture.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(temporary, "failure.png") }).catch(() => {});
  }
  await writeFile(
    path.join(temporary, "failure.json"),
    JSON.stringify({ error: error.message, report }, null, 2),
  );
  throw error;
} finally {
  await context.close();
}
