/* global chrome, document, window, NodeFilter, MutationObserver */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { PROJECT_ROOT, PUBLIC_ROOT, TEMP_ROOT, VIDEO_ROOT, chromeExecutable } from "./paths.mjs";

const OUTPUT_PUBLIC = path.join(PUBLIC_ROOT, "v1.0");
const OUTPUT_META = path.join(VIDEO_ROOT, "v1.0");
const CLIPS_DIR = path.join(OUTPUT_PUBLIC, "clips");
const IMAGES_DIR = path.join(OUTPUT_PUBLIC, "images");
const EXTENSION_DIR = path.join(PROJECT_ROOT, "extension");
const BENCHMARK_VIDEOS = ["BV1pikzzgEGm", "BV14pkxzrErG", "BV1Lmd2BAEad", "BV1rukezpEMW"];

await mkdir(CLIPS_DIR, { recursive: true });
await mkdir(IMAGES_DIR, { recursive: true });
await mkdir(OUTPUT_META, { recursive: true });
await mkdir(TEMP_ROOT, { recursive: true });

const temporary = await mkdtemp(path.join(TEMP_ROOT, "v1-capture-"));
const manifestVersion = JSON.parse(
  await readFile(path.join(EXTENSION_DIR, "manifest.json"), "utf8"),
).version;

function probeMedia(file) {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,r_frame_rate,codec_name:format=duration",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(out);
  const stream = parsed.streams?.[0] || {};
  return {
    width: Number(stream.width || 0),
    height: Number(stream.height || 0),
    codec: stream.codec_name || "",
    fps: stream.r_frame_rate || "",
    duration: Number(Number(parsed.format?.duration || 0).toFixed(3)),
  };
}

function commonArgs() {
  return [
    `--disable-extensions-except=${EXTENSION_DIR}`,
    `--load-extension=${EXTENSION_DIR}`,
    "--mute-audio",
    "--lang=zh-CN",
    "--no-proxy-server",
    "--no-first-run",
    "--no-default-browser-check",
  ];
}

// Temporary capture-only text sanitization inside the rendered DOM (keeps original blue extension logo).
const DESENSITIZE_FN = () => {
  const scrub = (value) =>
    String(value)
      .replace(/BiliSkip/gi, "NicoSkip")
      .replace(/biliskipad\.bakapiano\.com/gi, "nicoskip.example.com")
      .replace(/bilibili/gi, "niconico")
      .replace(/B\s*站/g, "N站");

  const walk = (root) => {
    if (!root) {
      return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const next = scrub(node.nodeValue);
      if (next !== node.nodeValue) {
        node.nodeValue = next;
      }
    }
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll("*")) {
        for (const attr of ["title", "aria-label", "placeholder"]) {
          const val = el.getAttribute(attr);
          if (val) {
            const next = scrub(val);
            if (next !== val) {
              el.setAttribute(attr, next);
            }
          }
        }
      }
    }
  };

  walk(document.body);
  document.title = scrub(document.title);
  if (!window.__v1DesensitizeObserver) {
    const observer = new MutationObserver(() => walk(document.body));
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    window.__v1DesensitizeObserver = observer;
  }
};

const report = {
  capturedAt: new Date().toISOString(),
  extensionVersion: manifestVersion,
  apiKeyConfigured: false,
  modelRequests: 0,
  video: null,
  playerEvents: [],
  settingsEvents: [],
  clips: {},
  images: {},
  sanitization: {
    brandAlias: "NicoSkip",
    siteAlias: "N站",
    originalLogoPreserved: true,
    sourceFilesModified: false,
  },
};

async function capturePlayerDemo() {
  console.log("[v1-capture] 1/2 Launching isolated Chromium for real player demo...");
  const profileDir = path.join(temporary, "player-profile");
  const rawDir = path.join(temporary, "player-raw");
  await mkdir(rawDir, { recursive: true });
  const viewport = { width: 1600, height: 720 };
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromeExecutable(),
    headless: true,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    extraHTTPHeaders: { "Accept-Language": "zh-CN,zh;q=0.9" },
    viewport,
    recordVideo: { dir: rawDir, size: viewport },
    args: commonArgs(),
  });
  await context.route("https://www.bilibili.com/zh-Hans/**", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  context.on("request", (request) => {
    try {
      const host = new URL(request.url()).hostname;
      if (host === "api.deepseek.com") {
        report.modelRequests++;
      }
    } catch {
      /* ignore non-URL requests */
    }
  });

  try {
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(worker.url()).host;

    // Enable autoSkip and Dark theme via real options page (keep zero API keys).
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extId}/options.html`, {
      waitUntil: "domcontentloaded",
    });
    await options.waitForFunction(
      () => (document.getElementById("key-status")?.textContent || "").trim().length > 0,
      null,
      { timeout: 15000 },
    );
    await options.locator("#auto-skip").check();
    await options.waitForFunction(
      () => document.getElementById("save-status")?.textContent === "已自动保存",
      null,
      { timeout: 10000 },
    );
    await options.click("#theme-dark");
    await options.waitForTimeout(300);

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    // Warm up Bilibili's anonymous buvid cookie on homepage so BV1pikzzgEGm hits fresh online shared cache.
    const warmup = await context.newPage();
    await warmup
      .goto("https://www.bilibili.com/", {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      })
      .catch(() => {});
    await warmup.waitForTimeout(2500);
    await warmup.close().catch(() => {});

    const page = await context.newPage();
    const recording = page.video();
    const recordedAt = Date.now();
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        console.log(`[v1-capture] Main frame navigated -> ${frame.url()}`);
      }
    });

    let tabId = null;
    const command = async (action, extra = {}) => {
      const response = await popup.evaluate(
        async ({ tabId: id, action: act, extra: rest }) => {
          const state = await chrome.tabs.sendMessage(id, {
            type: "BILISKIP_CONTROL",
            action: "state",
          });
          if (!state.ok || act === "state") {
            return state;
          }
          return chrome.tabs.sendMessage(id, {
            type: "BILISKIP_CONTROL",
            action: act,
            route: state.data.video.route,
            recordToken: state.data.recordToken,
            ...rest,
          });
        },
        { tabId, action, extra },
      );
      assert.equal(response.ok, true, response.error?.message || `Command ${action} failed`);
      return response.data;
    };

    let state = null;
    for (const bvid of BENCHMARK_VIDEOS) {
      let matched = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          console.log(
            `[v1-capture] Loading benchmark video ${bvid} (attempt ${attempt + 1}, keyless shared cache)...`,
          );
          await page.goto(`https://www.bilibili.com/video/${bvid}/`, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
          await page.bringToFront();
          await page
            .waitForFunction(
              () => {
                const el = document.getElementById("biliskip-extension-root");
                return (
                  el &&
                  (el.dataset.state === "ready" ||
                    el.dataset.state === "error" ||
                    el.dataset.cacheSource === "shared" ||
                    el.dataset.cacheSource === "local-cache")
                );
              },
              null,
              { timeout: 25000 },
            )
            .catch(() => {});
          const tabs = await popup.evaluate(() =>
            chrome.tabs.query({ url: "https://www.bilibili.com/video/*" }),
          );
          tabId = tabs.find((tab) => tab.url.includes(bvid))?.id;
          if (!tabId) {
            continue;
          }
          state = await command("state");
          const hasNativeVideo = await page.evaluate(() =>
            Boolean(document.querySelector(".bpx-player-container video")),
          );
          console.log(
            `[v1-capture] ${bvid} attempt=${attempt + 1} stage=${state.stage} source=${state.record?.source || "none"} segs=${state.record?.segments?.length || 0} nativeVideo=${hasNativeVideo}`,
          );
          if (
            state.record?.segments?.length &&
            ["shared", "local-cache"].includes(state.record.source) &&
            hasNativeVideo
          ) {
            matched = true;
            break;
          }
          if (state.stage !== "error") {
            break;
          }
        } catch (err) {
          console.log(
            `[v1-capture] ${bvid} attempt=${attempt + 1} transient error: ${err.message}`,
          );
          await page.waitForTimeout(1000);
        }
      }
      if (matched) {
        break;
      }
    }
    assert.ok(state?.record?.segments?.length, "Expected real online shared cache record");
    assert.equal(state.settings.hasKey, false, "Must remain keyless");

    const media = page
      .locator(".bpx-player-container video, .bpx-player-container bwp-video")
      .first();
    await media.waitFor({ timeout: 20000 });
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          ".bpx-player-container video, .bpx-player-container bwp-video",
        );
        return v && v.getBoundingClientRect().width > 100 && v.readyState >= 2;
      },
      null,
      { timeout: 25000 },
    );
    await page.locator(".bpx-player-container").hover({ force: true });
    await page.waitForFunction(
      () => Boolean(document.querySelector(".biliskip-player-button")),
      null,
      { timeout: 20000 },
    );

    // Dismiss any guest login modal and pause/mute cleanly (danmaku is hidden by capture-only CSS).
    await page.evaluate(() => {
      for (const el of document.querySelectorAll(".bili-mini-mask, .bili-mini-login-wrapper")) {
        el.remove();
      }
    });
    await media.evaluate((video) => {
      video.pause();
      video.muted = true;
    });

    // Open the real right-side panel immediately while native button is attached.
    await page.locator(".bpx-player-container").hover({ force: true });
    const btnBox = await page.locator(".biliskip-player-button").first().boundingBox();
    if (btnBox && btnBox.width > 0 && btnBox.height > 0) {
      await page.mouse.click(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    } else {
      await page.locator(".biliskip-player-button").first().click({ force: true });
    }
    await page.locator("#biliskip-extension-panel").waitFor({ timeout: 10000 });
    await page.waitForTimeout(450);

    // Keep the original player button SVG intact; only sanitize tooltip/aria-label text.
    await page.evaluate(() => {
      const btn = document.querySelector(".biliskip-player-button");
      if (btn) {
        btn.title = "NicoSkip";
        btn.setAttribute("aria-label", "NicoSkip");
      }
    });

    await page.addStyleTag({
      content: `
        html, body {
          background: #0f1115 !important;
          overflow: hidden !important;
        }
        body * {
          visibility: hidden !important;
        }
        .bpx-player-container,
        .bpx-player-container *,
        #biliskip-extension-panel,
        #biliskip-extension-panel *,
        #biliskip-extension-notice,
        #biliskip-extension-notice * {
          visibility: visible !important;
        }
        .bpx-player-sending-bar,
        .bpx-player-top-wrap,
        .bpx-player-row-dm-wrap,
        .bpx-player-dm-wrap,
        .bpx-player-state-wrap,
        .bpx-player-toast-wrap,
        .bpx-player-ending-wrap,
        .bpx-player-dialog-wrap,
        .bpx-player-popup-wrap,
        .bpx-player-video-info-wrap,
        .bpx-player-adv-danmaku,
        .bpx-player-mode-danmaku,
        .bpx-player-ctrl-pip,
        .bpx-player-ctrl-wide,
        .bpx-player-ctrl-web,
        .bpx-player-ctrl-full,
        .bpx-player-ctrl-quality,
        .bpx-player-ctrl-subtitle,
        .bpx-player-ctrl-setting,
        .bpx-player-ctrl-playbackrate,
        .bpx-player-progress-thumb .bpx-player-progress-thumb-icon,
        .bpx-player-progress-point {
          display: none !important;
          opacity: 0 !important;
          visibility: hidden !important;
        }
        .bpx-player-container {
          position: fixed !important;
          left: 16px !important;
          top: 29px !important;
          width: 1176px !important;
          height: 662px !important;
          z-index: 2147482000 !important;
          border-radius: 10px !important;
          overflow: hidden !important;
          box-shadow: 0 18px 48px rgba(0, 0, 0, 0.52) !important;
          --bpx-primary-color: #38bdf8 !important;
        }
        .bpx-player-control-entity,
        .bpx-player-control-bottom,
        .bpx-player-progress-wrap {
          opacity: 1 !important;
          visibility: visible !important;
        }
        .bpx-player-primary-area,
        .bpx-player-video-area,
        .bpx-player-video-perch,
        .bpx-player-video-wrap {
          width: 100% !important;
          height: 100% !important;
        }
        .bpx-player-progress-schedule-current {
          background-color: #38bdf8 !important;
        }
      `,
    });
    await page.waitForTimeout(300);

    // Sanitize closed Shadow DOM text & icon inside #biliskip-extension-panel via CDP (never edits source).
    const cdp = await context.newCDPSession(page);
    const sanitizeShadowPanel = async () => {
      const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
      const findById = (node, targetId) => {
        const attrs = node.attributes || [];
        for (let i = 0; i < attrs.length; i += 2) {
          if (attrs[i] === "id" && attrs[i + 1] === targetId) {
            return node;
          }
        }
        for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
          const found = findById(child, targetId);
          if (found) {
            return found;
          }
        }
        return null;
      };
      const panelHost = findById(root, "biliskip-extension-panel");
      assert.ok(panelHost?.shadowRoots?.[0], "Expected closed shadow root on player panel");
      const { object } = await cdp.send("DOM.resolveNode", {
        backendNodeId: panelHost.shadowRoots[0].backendNodeId,
      });
      try {
        await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: `function() {
            const scrub = (s) => String(s)
              .replace(/BiliSkip/gi, "NicoSkip")
              .replace(/bilibili/gi, "niconico")
              .replace(/B\\s*站/g, "N站");
            const apply = () => {
              const drawer = this.querySelector(".biliskip-drawer");
              if (drawer) {
                drawer.style.setProperty("position", "fixed", "important");
                drawer.style.setProperty("top", "29px", "important");
                drawer.style.setProperty("right", "16px", "important");
                drawer.style.setProperty("left", "auto", "important");
                drawer.style.setProperty("width", "376px", "important");
                drawer.style.setProperty("max-height", "662px", "important");
                drawer.style.setProperty("border-radius", "10px", "important");
                drawer.style.setProperty("box-shadow", "0 18px 48px rgba(0, 0, 0, 0.55)", "important");
              }
              const walker = document.createTreeWalker(this, NodeFilter.SHOW_TEXT);
              let n;
              while ((n = walker.nextNode())) {
                const next = scrub(n.nodeValue);
                if (next !== n.nodeValue) n.nodeValue = next;
              }
            };
            apply();
            if (!this.__v1PanelObs) {
              const obs = new MutationObserver(apply);
              obs.observe(this, { subtree: true, childList: true, characterData: true });
              this.__v1PanelObs = obs;
            }
          }`,
          returnByValue: true,
        });
      } finally {
        await cdp.send("Runtime.releaseObject", { objectId: object.objectId });
      }
    };
    await sanitizeShadowPanel();

    // Pick a clean, prominent ad segment (>15s, starts >5s into video).
    const ad =
      state.record.segments.find((s) => s.end - s.start >= 15 && s.start >= 10) ||
      state.record.segments[0];
    assert.ok(ad, "Expected at least one ad segment");

    report.video = {
      bvid: state.video.bvid,
      duration: state.record.video.duration,
      source: state.record.source,
      segmentCount: state.record.segments.length,
      featuredSegment: {
        start: ad.start,
        end: ad.end,
        duration: Number((ad.end - ad.start).toFixed(2)),
      },
    };

    // Position 2.6s before the golden ad segment.
    const preSkipTime = Math.max(0.5, ad.start - 2.6);
    await media.evaluate((video, time) => {
      video.pause();
      video.currentTime = time;
    }, preSkipTime);
    await page.waitForFunction(
      (time) => {
        const v = document.querySelector(
          ".bpx-player-container video, .bpx-player-container bwp-video",
        );
        return v && !v.seeking && Math.abs(v.currentTime - time) < 0.5;
      },
      preSkipTime,
      { timeout: 15000 },
    );

    // Keep controls & golden ad marker bar visible during recording.
    const playerBox = await page.locator(".bpx-player-container").boundingBox();
    const keepControlsVisible = () =>
      page.mouse.move(playerBox.x + playerBox.width * 0.45, playerBox.y + playerBox.height - 26);
    await keepControlsVisible();
    await page.waitForTimeout(500);

    await page.screenshot({ path: path.join(IMAGES_DIR, "player-before-skip.png") });
    report.images.playerBeforeSkip = "v1.0/images/player-before-skip.png";

    // Start clip segment: play naturally into ad -> automatic skip -> compact bottom notice.
    const clipStart = (Date.now() - recordedAt) / 1000;
    await page.waitForTimeout(450);
    await media.evaluate(async (video) => {
      video.muted = true;
      await video.play().catch(() => {});
    });
    await page.waitForTimeout(300);
    const playState = await media.evaluate((v) => ({
      paused: v.paused,
      currentTime: v.currentTime,
      readyState: v.readyState,
    }));
    console.log("[v1-capture] Playback state after play():", JSON.stringify(playState));
    if (playState.paused) {
      await page
        .locator(".bpx-player-ctrl-play")
        .click({ force: true })
        .catch(() => {});
    }

    // Wait for automatic skip to jump past the contiguous ad block (including back-to-back segments).
    let expectedEnd = ad.end;
    for (const seg of state.record.segments) {
      if (seg.start >= expectedEnd - 1 && seg.start <= expectedEnd + 2 && seg.end > expectedEnd) {
        expectedEnd = seg.end;
      }
    }
    const autoSkipStarted = Date.now();
    await page.waitForFunction(
      (end) => {
        const v = document.querySelector(
          ".bpx-player-container video, .bpx-player-container bwp-video",
        );
        return v && v.currentTime >= end - 0.1;
      },
      expectedEnd,
      { timeout: 25000 },
    );
    const autoSkipClipTime = Number(((Date.now() - recordedAt) / 1000 - clipStart).toFixed(3));
    const afterSkipState = await command("state");
    assert.equal(afterSkipState.player?.lastSkip?.automatic, true, "Expected automatic skip");
    report.playerEvents.push({
      kind: "automatic-skip",
      clipTime: autoSkipClipTime,
      from: ad.start,
      to: expectedEnd,
      triggerMs: Date.now() - autoSkipStarted,
    });

    await keepControlsVisible();
    // Let the post-skip frame settle and display the compact skip toast cleanly for ~2.8s.
    await page.waitForTimeout(2800);

    // Demonstrate manual seek-back into the golden ad segment -> stays inside without bouncing out!
    const progressBox = await page
      .locator(".bpx-player-progress-schedule-wrap")
      .first()
      .boundingBox();
    assert.ok(progressBox && progressBox.width > 100, "Expected visible progress bar");
    const targetInsideAd = ad.start + Math.min(8, Math.max(3, (ad.end - ad.start) * 0.25));
    const clickX =
      progressBox.x + (progressBox.width * targetInsideAd) / state.record.video.duration;
    const clickY = progressBox.y + progressBox.height / 2;

    await page.mouse.move(clickX, clickY, { steps: 14 });
    await page.waitForTimeout(350);
    const manualSeekClipTime = Number(((Date.now() - recordedAt) / 1000 - clipStart).toFixed(3));
    await page.mouse.click(clickX, clickY);
    await page.waitForFunction(
      ({ start, end }) => {
        const v = document.querySelector(
          ".bpx-player-container video, .bpx-player-container bwp-video",
        );
        return v && !v.seeking && v.currentTime >= start - 0.5 && v.currentTime < end - 1;
      },
      { start: ad.start, end: ad.end },
      { timeout: 10000 },
    );
    await media.evaluate((video) => video.play()).catch(() => {});
    await keepControlsVisible();
    await page.waitForTimeout(1400);

    // Assert video stayed inside the ad segment (did NOT bounce out!).
    const stayedTime = await media.evaluate((video) => video.currentTime);
    assert.ok(
      stayedTime >= ad.start - 0.5 && stayedTime < ad.end,
      `Expected manual seek-back to stay inside [${ad.start}, ${ad.end}], got ${stayedTime}`,
    );
    report.playerEvents.push({
      kind: "manual-seek-stay",
      clipTime: manualSeekClipTime,
      targetTime: Number(targetInsideAd.toFixed(2)),
      verifiedTimeAfterStay: Number(stayedTime.toFixed(2)),
    });

    await page.waitForTimeout(1600);
    const clipDuration = Number(((Date.now() - recordedAt) / 1000 - clipStart).toFixed(3));

    report.apiKeyConfigured = await worker.evaluate(async () =>
      Boolean((await chrome.storage.local.get("deepseekKey")).deepseekKey),
    );
    assert.equal(report.apiKeyConfigured, false);
    assert.equal(report.modelRequests, 0);

    await page.close();
    const rawPath = await recording.path();

    const mp4Target = path.join(CLIPS_DIR, "player-demo.mp4");
    const webmTarget = path.join(CLIPS_DIR, "player-demo.webm");
    // Remove any baked-in corner video watermark inside the player's top-right area (x=895..1184, y=40..104).
    const playerFilter = "delogo=x=895:y=40:w=289:h=64:show=0,fps=30";

    // Trim cleanly and encode H.264 MP4 (frame-accurate for Remotion) + VP9 WebM.
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(clipStart),
      "-i",
      rawPath,
      "-t",
      String(clipDuration),
      "-vf",
      playerFilter,
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "16",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4Target,
    ]);
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(clipStart),
      "-i",
      rawPath,
      "-t",
      String(clipDuration),
      "-vf",
      playerFilter,
      "-an",
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "24",
      "-b:v",
      "0",
      "-deadline",
      "good",
      "-cpu-used",
      "4",
      webmTarget,
    ]);

    // Extract clean, watermark-free keyframes directly from the encoded player-demo.mp4.
    const extractFrame = (seconds, filename) => {
      const target = path.join(IMAGES_DIR, filename);
      execFileSync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        String(Math.max(0, Math.min(seconds, clipDuration - 0.1)).toFixed(3)),
        "-i",
        mp4Target,
        "-frames:v",
        "1",
        target,
      ]);
      return `v1.0/images/${filename}`;
    };
    report.images.playerBeforeSkip = extractFrame(0.3, "player-before-skip.png");
    report.images.playerAfterSkip = extractFrame(autoSkipClipTime + 1.5, "player-after-skip.png");
    report.images.playerManualStay = extractFrame(
      manualSeekClipTime + 1.6,
      "player-manual-stay.png",
    );

    report.clips.playerMp4 = {
      file: "v1.0/clips/player-demo.mp4",
      ...probeMedia(mp4Target),
    };
    report.clips.playerWebm = {
      file: "v1.0/clips/player-demo.webm",
      ...probeMedia(webmTarget),
    };
    console.log("[v1-capture] Player demo captured:", JSON.stringify(report.clips.playerMp4));
  } finally {
    await context.close();
  }
}

async function captureSettingsDemo() {
  console.log("[v1-capture] 2/2 Launching isolated Chromium for 1.0.0 Settings page demo...");
  const profileDir = path.join(temporary, "settings-profile");
  const rawDir = path.join(temporary, "settings-raw");
  await mkdir(rawDir, { recursive: true });
  const viewport = { width: 1280, height: 720 };

  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromeExecutable(),
    headless: true,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    extraHTTPHeaders: { "Accept-Language": "zh-CN,zh;q=0.9" },
    viewport,
    recordVideo: { dir: rawDir, size: viewport },
    args: commonArgs(),
  });
  await context.route("https://www.bilibili.com/zh-Hans/**", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );

  try {
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(worker.url()).host;

    const page = await context.newPage();
    const recording = page.video();
    const recordedAt = Date.now();

    await page.goto(`chrome-extension://${extId}/options.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => (document.getElementById("key-status")?.textContent || "").trim().length > 0,
      null,
      { timeout: 15000 },
    );

    // Apply temporary capture-only text desensitization (BiliSkip -> NicoSkip, B站 -> N站; preserve original blue logo).
    await page.evaluate(DESENSITIZE_FN);
    // Ensure Light theme explicitly first for consistent light screenshot and demo start.
    await page.click("#theme-light");
    await page.waitForTimeout(300);
    await page.click("#nav-model");
    await page.waitForTimeout(250);
    await page.click("button:has-text('兼容接口')");
    await page.waitForTimeout(250);
    await page.click("#preset-openai");
    await page.waitForTimeout(450);

    // Verify 0 occurrences of BiliSkip / B站 / bilibili in visible settings DOM.
    const leakLight = await page.evaluate(() => {
      const txt = document.body.innerText || "";
      return txt.match(/BiliSkip|bilibili|B\s*站/gi) || [];
    });
    assert.deepEqual(leakLight, [], `Found unsanitized text in settings page: ${leakLight}`);

    // Capture crisp Light theme static screenshot.
    await page.screenshot({ path: path.join(IMAGES_DIR, "settings-light.png") });
    report.images.settingsLight = "v1.0/images/settings-light.png";

    // Start settings motion demo recording window.
    const clipStart = (Date.now() - recordedAt) / 1000;
    const mark = (action) =>
      report.settingsEvents.push({
        action,
        clipTime: Number(((Date.now() - recordedAt) / 1000 - clipStart).toFixed(3)),
      });

    mark("start-light-openai");
    await page.waitForTimeout(950);

    const smoothClick = async (selector, label, dwellMs) => {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box, `Missing selector ${selector}`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
      await page.waitForTimeout(160);
      mark(label);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(dwellMs);
    };

    await smoothClick("#preset-claude", "preset-claude", 1250);
    await smoothClick("#preset-zhipu", "preset-zhipu", 1050);
    await smoothClick("#preset-kimi", "preset-kimi", 1050);
    await smoothClick("#preset-ollama", "preset-ollama-nokey", 1500);
    await smoothClick("#preset-custom", "preset-custom", 1200);

    // Switch to Dark theme via General tab, then return to Model tab to showcase Dark preset logos.
    await smoothClick("#nav-general", "tab-general", 550);
    await smoothClick("#theme-dark", "theme-dark", 650);
    await smoothClick("#nav-model", "tab-model-dark", 1000);
    await smoothClick("#preset-ollama", "dark-preset-ollama", 1300);

    const leakDark = await page.evaluate(() => {
      const txt = document.body.innerText || "";
      return txt.match(/BiliSkip|bilibili|B\s*站/gi) || [];
    });
    assert.deepEqual(leakDark, [], `Found unsanitized text in dark settings: ${leakDark}`);

    // Capture crisp Dark theme static screenshot.
    await page.screenshot({ path: path.join(IMAGES_DIR, "settings-dark.png") });
    report.images.settingsDark = "v1.0/images/settings-dark.png";

    await page.waitForTimeout(450);
    const clipDuration = Number(((Date.now() - recordedAt) / 1000 - clipStart).toFixed(3));

    await page.close();
    const rawPath = await recording.path();
    const mp4Target = path.join(CLIPS_DIR, "settings-demo.mp4");

    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(clipStart),
      "-i",
      rawPath,
      "-t",
      String(clipDuration),
      "-vf",
      "fps=30",
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "16",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4Target,
    ]);

    report.clips.settingsMp4 = {
      file: "v1.0/clips/settings-demo.mp4",
      ...probeMedia(mp4Target),
    };
    console.log("[v1-capture] Settings demo captured:", JSON.stringify(report.clips.settingsMp4));
  } finally {
    await context.close();
  }
}

try {
  await captureSettingsDemo();
  await capturePlayerDemo();
  report.status = "passed";
  await writeFile(
    path.join(OUTPUT_META, "capture.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log("[v1-capture] Completed successfully. Report written to video/v1.0/capture.json");
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
