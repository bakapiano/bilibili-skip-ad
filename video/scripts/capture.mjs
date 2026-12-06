import assert from "node:assert/strict";
import { chromium } from "playwright";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PROJECT_ROOT, PUBLIC_ROOT, TEMP_ROOT, chromeExecutable } from "./paths.mjs";

// Capture real public pages with a fresh, signed-out profile and the original unpacked extension.
// No model credentials, cookies, interception, hidden data or synthetic ad results are used.
await mkdir(TEMP_ROOT, { recursive: true });
const temporary = await mkdtemp(path.join(TEMP_ROOT, "capture-"));
const images = path.join(PUBLIC_ROOT, "images");
const clips = path.join(PUBLIC_ROOT, "clips");
await mkdir(images, { recursive: true });
await mkdir(clips, { recursive: true });
const context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
  executablePath: chromeExecutable(),
  headless: true,
  viewport: { width: 1440, height: 960 },
  reducedMotion: "reduce",
  recordVideo: { dir: path.join(temporary, "raw"), size: { width: 1440, height: 960 } },
  args: [
    `--disable-extensions-except=${path.join(PROJECT_ROOT, "extension")}`,
    `--load-extension=${path.join(PROJECT_ROOT, "extension")}`,
  ],
});
const report = {
  capturedAt: new Date().toISOString(),
  extensionVersion: "",
  apiKeyConfigured: false,
  modelRequests: 0,
  screenshots: [],
  events: [],
  video: null,
};
let playerPage;
context.on("request", (request) => {
  if (new URL(request.url()).origin === "https://api.deepseek.com") {
    report.modelRequests++;
  }
});
try {
  console.log("Capture: website and extension options");
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;
  report.extensionVersion = JSON.parse(
    await readFile(path.join(PROJECT_ROOT, "extension/manifest.json")),
  ).version;
  const site = await context.newPage();
  await site.goto("https://biliskipad.bakapiano.com/", { waitUntil: "networkidle" });
  await site.locator(".intro-icon").evaluate((node) => node.decode());
  await site.screenshot({ path: path.join(images, "website.png") });
  report.screenshots.push({ file: "images/website.png", url: site.url() });
  await site.locator('#home-navigation a[href="#install"]').click();
  await site.locator("#install").screenshot({ path: path.join(images, "install.png") });
  report.screenshots.push({ file: "images/install.png", url: site.url() });
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.waitForFunction(() =>
    document.getElementById("key-status")?.textContent.includes("缓存模式"),
  );
  await options.locator("#auto-skip").check();
  await options.waitForFunction(
    () => document.getElementById("save-status").textContent === "已自动保存",
  );
  await options.locator("#asr-upload").uncheck();
  await options.waitForFunction(
    () => document.getElementById("save-status").textContent === "已自动保存",
  );
  await options.locator('#settings-nav a[href="#model-section"]').click();
  await options.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await options.screenshot({ path: path.join(images, "settings.png") });
  await options.locator('#settings-nav a[href="#asr-section"]').click();
  await options.locator("#asr-section").screenshot({ path: path.join(images, "asr.png") });
  report.screenshots.push(
    { file: "images/settings.png", source: "original extension options, empty API key" },
    { file: "images/asr.png", source: "original extension options, ASR remains disabled" },
  );

  const page = await context.newPage();
  playerPage = page;
  console.log("Capture: real Bilibili player");
  const recordedAt = Date.now();
  const recording = page.video();
  await page.goto("https://www.bilibili.com/video/BV1Lmd2BAEad/", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.waitForFunction(
    () =>
      ["ready", "idle", "error"].includes(
        document.getElementById("biliskip-extension-root")?.dataset.state,
      ),
    null,
    { timeout: 45000 },
  );
  const controllerState = await page
    .locator("#biliskip-extension-root")
    .evaluate((node) => ({ ...node.dataset }));
  console.log(JSON.stringify(controllerState));
  assert.equal(controllerState.cacheSource, "shared", "Expected real shared cache");
  await page.waitForFunction(
    () => document.querySelector(".bpx-player-control-bottom-right")?.children.length > 4,
  );
  const media = page.locator("video").first();
  await media.evaluate((video) => {
    video.pause();
    video.muted = true;
  });
  await page.locator(".bpx-player-container").hover();
  await page.locator(".biliskip-player-button").click();
  await page.locator("#biliskip-extension-panel").waitFor();
  const cdp = await context.newCDPSession(page);
  async function inspect(id, fn) {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const visit = (node) => {
      const attrs = node.attributes || [];
      for (let i = 0; i < attrs.length; i += 2) {
        if (attrs[i] === "id" && attrs[i + 1] === id) {
          return node;
        }
      }
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        const found = visit(child);
        if (found) {
          return found;
        }
      }
    };
    const node = visit(root);
    assert.ok(node, id);
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendNodeId });
    try {
      return (
        await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: fn,
          returnByValue: true,
        })
      ).result.value;
    } finally {
      await cdp.send("Runtime.releaseObject", { objectId: object.objectId });
    }
  }
  async function click(id) {
    const box = await inspect(
      id,
      "function(){this.scrollIntoView({block:'center',behavior:'instant'});const r=this.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}}",
    );
    await page.mouse.click(box.x, box.y);
  }
  await page.waitForTimeout(600);
  const panelText = await inspect("source", "function(){return this.textContent}");
  assert.equal(panelText, "线上缓存");
  const state = await options.evaluate(async () => {
    const { LocalDB } = await import(chrome.runtime.getURL("lib/db.js"));
    const records = await new LocalDB().all("records");
    return records.find((record) => record.video.bvid === "BV1Lmd2BAEad");
  });
  assert.equal(state.segments.length, 2);
  const ad = state.segments[1];
  report.video = {
    bvid: state.video.bvid,
    title: state.video.title,
    duration: state.video.duration,
    source: "shared",
    segments: state.segments.map(({ start, end, brand }) => ({ start, end, brand })),
  };
  await media.evaluate((video, time) => {
    video.pause();
    video.currentTime = time;
  }, ad.start - 3);
  await page.waitForFunction(
    (time) =>
      Math.abs(document.querySelector("video").currentTime - time) < 0.3 &&
      !document.querySelector("video").seeking,
    ad.start - 3,
  );
  await media.evaluate((video) => video.pause());
  await page.locator(".bpx-player-container").hover();
  const playerBox = await page.locator(".bpx-player-container").boundingBox();
  // Crop public title/player/panel only, excluding site account/navigation and recommendations.
  const crop = {
    x: Math.floor(playerBox.x),
    y: Math.max(55, Math.floor(playerBox.y) - 55),
    width: 1440 - Math.floor(playerBox.x) - 12,
    height: Math.ceil(playerBox.height) + 65,
  };
  await page.screenshot({ path: path.join(images, "player-panel.png"), clip: crop });
  report.screenshots.push({ file: "images/player-panel.png", url: page.url(), crop });
  const start = (Date.now() - recordedAt) / 1000;
  await media.evaluate((video) => video.play());
  await page.waitForFunction(
    (time) => document.querySelector("video").currentTime >= time,
    ad.end,
    { timeout: 15000 },
  );
  report.events.push({
    kind: "automatic-skip",
    clipTime: (Date.now() - recordedAt) / 1000 - start,
    from: ad.start,
    to: ad.end + 0.05,
  });
  await media.evaluate((video) => video.pause());
  await page.waitForTimeout(1300);
  await click("undo");
  await page.waitForTimeout(650);
  await media.evaluate((video) => {
    video.pause();
    video.currentTime = 180;
  });
  await page.waitForFunction(() => !document.querySelector("video").seeking);
  await page.locator(".bpx-player-container").hover();
  const progress = await page.locator(".bpx-player-progress-schedule-wrap").first().boundingBox();
  await page.mouse.move(
    progress.x + (progress.width * 140) / state.video.duration,
    progress.y + progress.height / 2,
  );
  await page.waitForTimeout(400);
  await page.mouse.click(
    progress.x + (progress.width * 140) / state.video.duration,
    progress.y + progress.height / 2,
  );
  await page.waitForFunction(
    (time) => Math.abs(document.querySelector("video").currentTime - time) < 1.5,
    ad.end + 0.05,
  );
  await media.evaluate((video) => video.pause());
  report.events.push({
    kind: "manual-seek-skip",
    clipTime: (Date.now() - recordedAt) / 1000 - start,
    from: 140,
    to: ad.end + 0.05,
  });
  await page.waitForTimeout(1700);
  const duration = (Date.now() - recordedAt) / 1000 - start;
  await page.close();
  const raw = await recording.path();
  const width = Math.floor(crop.width / 2) * 2;
  const height = Math.floor(crop.height / 2) * 2;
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
    `crop=${width}:${height}:${crop.x}:${crop.y},fps=30`,
    "-an",
    "-c:v",
    "libvpx-vp9",
    "-crf",
    "30",
    "-b:v",
    "0",
    "-threads",
    "4",
    path.join(clips, "player-demo.webm"),
  ]);
  report.clip = {
    file: "clips/player-demo.webm",
    duration,
    crop: { ...crop, width, height },
    continuous: true,
    muted: true,
  };
  await copyFile(
    path.join(PROJECT_ROOT, "store/icons/biliskip-tv-coin.svg"),
    path.join(images, "logo.svg"),
  );
  report.apiKeyConfigured = await worker.evaluate(async () =>
    Boolean((await chrome.storage.local.get("deepseekKey")).deepseekKey),
  );
  assert.equal(report.apiKeyConfigured, false);
  assert.equal(report.modelRequests, 0);
  report.status = "passed";
  await writeFile(path.join(PUBLIC_ROOT, "capture.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ status: report.status, clip: report.clip, events: report.events }));
} catch (error) {
  console.error(`Capture stopped: ${error.message}`);
  if (playerPage && !playerPage.isClosed()) {
    report.diagnostic = await playerPage
      .locator("#biliskip-extension-root")
      .evaluate((node) => ({ ...node.dataset }))
      .catch(() => null);
    await playerPage.screenshot({ path: path.join(temporary, "failure.png") }).catch(() => {});
  }
  await writeFile(
    path.join(temporary, "failure.json"),
    JSON.stringify({ error: error.message, report }, null, 2),
  );
  throw error;
} finally {
  await context.close();
}
