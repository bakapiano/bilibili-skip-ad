import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const TARGET_BVID = "BV1ZKWg6HEVv";
const TARGET_ROUTE = `${TARGET_BVID}:p1`;
const TARGET_URL = `https://www.bilibili.com/video/${TARGET_BVID}/`;
const TEST_DEEPSEEK_KEY = "sk-test-e2e-issue8-local-only-000000000000";

function getAttr(node, name) {
  if (!Array.isArray(node?.attributes)) {
    return null;
  }
  for (let i = 0; i < node.attributes.length; i += 2) {
    if (node.attributes[i] === name) {
      return node.attributes[i + 1];
    }
  }
  return null;
}

function hasClass(node, className) {
  const raw = getAttr(node, "class") || "";
  return raw.split(/\s+/).includes(className);
}

function collectText(node) {
  if (!node) {
    return "";
  }
  if (node.nodeType === 3) {
    return node.nodeValue || "";
  }
  const parts = [];
  for (const child of node.children || []) {
    parts.push(collectText(child));
  }
  return parts.join("").trim();
}

function findNode(node, predicate) {
  if (!node) {
    return null;
  }
  if (node.nodeType === 1 && predicate(node)) {
    return node;
  }
  for (const child of node.children || []) {
    const found = findNode(child, predicate);
    if (found) {
      return found;
    }
  }
  for (const sr of node.shadowRoots || []) {
    const found = findNode(sr, predicate);
    if (found) {
      return found;
    }
  }
  return null;
}

function findAllNodes(node, predicate, out = []) {
  if (!node) {
    return out;
  }
  if (node.nodeType === 1 && predicate(node)) {
    out.push(node);
  }
  for (const child of node.children || []) {
    findAllNodes(child, predicate, out);
  }
  for (const sr of node.shadowRoots || []) {
    findAllNodes(sr, predicate, out);
  }
  return out;
}

async function getDrawerShadow(cdp, panelId) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = findNode(root, (el) => getAttr(el, "id") === panelId);
  return host?.shadowRoots?.[0] || null;
}

async function waitForDrawerNode(cdp, panelId, predicate, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const shadow = await getDrawerShadow(cdp, panelId);
      const found = findNode(shadow, predicate);
      if (found) {
        return found;
      }
    } catch {
      // Retry while DOM is mutating.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function clickCdpNode(page, cdp, node) {
  const { backendNodeId } = node;
  await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId });
  const quad = model.content;
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  await page.mouse.click(x, y);
}

async function getInputValue(cdp, node) {
  const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendNodeId });
  if (!object?.objectId) {
    return "";
  }
  try {
    const res = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration:
        "function() { return typeof this.value === 'string' ? this.value : ''; }",
      returnByValue: true,
    });
    return String(res?.result?.value || "");
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
  }
}

async function getNodeLayout(cdp, node) {
  const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendNodeId });
  if (!object?.objectId) {
    return null;
  }
  try {
    const res = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: `function() {
        const rect = this.getBoundingClientRect();
        const style = window.getComputedStyle(this);
        return {
          connected: Boolean(this.isConnected),
          top: Math.round(rect.top * 100) / 100,
          left: Math.round(rect.left * 100) / 100,
          width: Math.round(rect.width * 100) / 100,
          height: Math.round(rect.height * 100) / 100,
          position: style.position,
          hidden: Boolean(this.hidden),
          text: (this.textContent || "").trim(),
        };
      }`,
      returnByValue: true,
    });
    return res?.result?.value || null;
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
  }
}

async function queryDrawerNodeLayout(cdp, panelId, predicate, attempts = 5) {
  for (let i = 0; i < attempts; i++) {
    try {
      const shadow = await getDrawerShadow(cdp, panelId);
      const node = findNode(shadow, predicate);
      if (!node) {
        return null;
      }
      const layout = await getNodeLayout(cdp, node);
      if (layout?.connected) {
        return layout;
      }
    } catch {
      // Retry if node was replaced during a poll re-render.
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return null;
}

async function waitForVideoReady(page, minDuration = 160, timeout = 25000) {
  await page.waitForFunction(
    (min) => {
      const video = document.querySelector(".bpx-player-container video");
      return Boolean(
        video && Number.isFinite(video.duration) && video.duration >= min && video.readyState >= 1,
      );
    },
    minDuration,
    { timeout },
  );
}

async function setVideoTime(page, seconds, { pause = true, play = false } = {}) {
  await page.evaluate(
    ({ t, shouldPause, shouldPlay }) => {
      const video = document.querySelector(".bpx-player-container video");
      if (!video) {
        return;
      }
      video.muted = true;
      if (shouldPause) {
        video.pause();
      }
      video.currentTime = t;
      if (shouldPlay) {
        void video.play().catch(() => {});
      }
    },
    { t: seconds, shouldPause: pause, shouldPlay: play },
  );
  await page
    .waitForFunction(
      (t) => {
        const video = document.querySelector(".bpx-player-container video");
        return Boolean(video && !video.seeking && Math.abs(video.currentTime - t) <= 1.2);
      },
      seconds,
      { timeout: 10000 },
    )
    .catch(() => {});
}

async function getVideoState(page) {
  return page.evaluate(() => {
    const video = document.querySelector(".bpx-player-container video");
    return {
      currentTime: video ? Number(video.currentTime.toFixed(3)) : 0,
      duration: video && Number.isFinite(video.duration) ? Number(video.duration.toFixed(3)) : 0,
      paused: video ? Boolean(video.paused) : true,
    };
  });
}

async function inspectHostAndMarkers(page, rootId) {
  return page.evaluate((id) => {
    const root = document.getElementById(id);
    const nativeMarkers = Array.from(document.querySelectorAll(".biliskip-native-marker"))
      .map((el) => ({
        start: Number(el.dataset.start),
        end: Number(el.dataset.end),
        brand: el.dataset.brand || "",
      }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const pendingMarkers = Array.from(document.querySelectorAll(".biliskip-pending-marker")).map(
      (el) => Number(el.dataset.start),
    );
    const markBtn = document.querySelector(".biliskip-mark-button");
    const cancelBtn = document.querySelector(".biliskip-mark-cancel-button");
    const cancelRect = cancelBtn ? cancelBtn.getBoundingClientRect() : null;
    return {
      dataset: root ? { ...root.dataset } : null,
      nativeMarkers,
      pendingMarkers,
      hasMarkButton: Boolean(markBtn),
      markCapturing:
        markBtn?.dataset?.capturing === "true" && markBtn?.dataset?.markState === "end",
      cancelVisible: Boolean(
        cancelBtn &&
        !cancelBtn.hidden &&
        cancelRect &&
        cancelRect.width > 0 &&
        cancelRect.height > 0,
      ),
    };
  }, rootId);
}

async function saveShot(page, targetOut, name) {
  if (!targetOut) {
    return;
  }
  await page.screenshot({ path: path.join(targetOut, name) }).catch(() => {});
}

async function getChromeServiceWorker(context, extId) {
  let sw =
    context.serviceWorkers().find((worker) => worker.url().includes(extId)) ||
    context.serviceWorkers()[0] ||
    null;
  if (!sw) {
    sw = await context.waitForEvent("serviceworker", { timeout: 15000 }).catch(() => null);
  }
  return sw;
}

async function inspectChromeToolbarPopup(context, cdp, page, extId, shotPath = "") {
  const sw = await getChromeServiceWorker(context, extId);
  assert.ok(
    sw,
    "[chrome][manual-mark] Extension service worker unavailable for toolbar popup test",
  );
  await page.bringToFront().catch(() => {});
  await page.waitForTimeout(200);
  await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.windowId) {
      await chrome.action.openPopup({ windowId: tab.windowId });
    } else {
      await chrome.action.openPopup();
    }
  });
  const popupUrl = `chrome-extension://${extId}/popup.html`;
  let targetInfo = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    targetInfo = targetInfos.find((info) => info.url === popupUrl) || null;
    if (targetInfo) {
      break;
    }
    await page.waitForTimeout(100);
  }
  assert.ok(targetInfo, `[chrome][manual-mark] Toolbar popup target not found (${popupUrl})`);
  const { sessionId } = await cdp.send("Target.attachToTarget", {
    targetId: targetInfo.targetId,
    flatten: false,
  });

  let nextId = 1;
  const pending = new Map();
  const onMessage = (event) => {
    if (event.sessionId !== sessionId) {
      return;
    }
    const payload = JSON.parse(event.message);
    if (payload.id && pending.has(payload.id)) {
      const { resolve, reject } = pending.get(payload.id);
      pending.delete(payload.id);
      if (payload.error) {
        reject(new Error(payload.error.message || JSON.stringify(payload.error)));
      } else {
        resolve(payload.result);
      }
    }
  };
  cdp.on("Target.receivedMessageFromTarget", onMessage);

  const sendPopup = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      cdp
        .send("Target.sendMessageToTarget", {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch((err) => {
          pending.delete(id);
          reject(err);
        });
    });

  try {
    await sendPopup("Runtime.enable");
    await sendPopup("Page.enable");
    const evalPopup = async (expr) => {
      const res = await sendPopup("Runtime.evaluate", {
        expression: `(${expr})()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.text || "Toolbar popup eval failed");
      }
      return res.result?.value;
    };
    const readyDeadline = Date.now() + 10000;
    while (Date.now() < readyDeadline) {
      const ready = await evalPopup(`() => {
        const source = (document.querySelector("#source")?.textContent || "").trim();
        const status = (document.querySelector("#status")?.textContent || "").trim();
        const segs = document.querySelectorAll(".segment").length;
        return Boolean(source) && (Boolean(status) || segs > 0);
      }`);
      if (ready) {
        break;
      }
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(250);
    const snapshot = await evalPopup(`() => ({
      source: (document.querySelector("#source")?.textContent || "").trim(),
      statusBarHidden: Boolean(document.querySelector("#status-bar")?.hidden),
      statusText: (document.querySelector("#status")?.textContent || "").trim(),
      autoSkipChecked: document.querySelector("#toggle")?.getAttribute("aria-checked") === "true",
      summary: (document.querySelector("#summary")?.textContent || "").trim(),
      segments: Array.from(document.querySelectorAll(".segment")).map((el) => ({
        time: (el.querySelector(".segment-time")?.textContent || "").trim(),
        brand: (el.querySelector("strong")?.textContent || "").trim(),
      })),
    })`);
    if (shotPath) {
      const { data } = await sendPopup("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
      });
      await writeFile(shotPath, Buffer.from(data, "base64"));
    }
    return snapshot;
  } finally {
    await sendPopup("Page.close").catch(() => {});
    cdp.off("Target.receivedMessageFromTarget", onMessage);
    await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    await page.waitForTimeout(200);
  }
}

export const manualMarkScenario = {
  id: "manual-mark",
  title:
    "超长字幕视频手动零弹窗打点、快捷键穿透、微调不折叠、刷新持久化（Issue #8）、试听跳过与删除清理",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const {
      target,
      context,
      page,
      extId,
      rootId,
      panelId,
      targetOut,
      waitForBiliSkipReady,
      applySettings,
      clearVideoCache,
      resetSettings,
      report,
      options,
    } = ctx;
    const assertions = [];

    // Match the exact Issue #8 reporter profile (autoSkip + autoAnalyze + sharedRead + autoUpload).
    // A hard route blocker guarantees 0 real DeepSeek API calls and 0 unintended uploads.
    const runSettings = {
      ...DEFAULT_SETTINGS,
      autoSkip: true,
      autoAnalyze: true,
      consent: true,
      sharedRead: true,
      sharedUpload: true,
      autoUpload: true,
      modelProvider: "deepseek",
      asrEnabled: false,
      petDialogueVersion: PET_DIALOGUE_VERSION,
    };

    let blockedDeepseekCalls = 0;
    let blockedUploadCalls = 0;
    const blockDeepseekRoute = async (route) => {
      blockedDeepseekCalls += 1;
      await route.abort("blockedbyclient");
    };
    const blockUploadRoute = async (route) => {
      if (route.request().method() === "POST") {
        blockedUploadCalls += 1;
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    };
    await context.route("**://api.deepseek.com/**", blockDeepseekRoute);
    await context.route("**://biliskipad.bakapiano.com/v2/segments*", blockUploadRoute);

    let backupChromeStorage = null;
    if (target === "chrome") {
      const sw = await getChromeServiceWorker(context, extId);
      if (sw) {
        backupChromeStorage = await sw.evaluate(() => chrome.storage.local.get(null));
      }
    }

    const cdp = await context.newCDPSession(page);

    try {
      // 1. Clean state & open real Bilibili TOO_LONG video BV1ZKWg6HEVv.
      await clearVideoCache(TARGET_BVID);
      await applySettings(runSettings);
      if (target === "chrome") {
        // Configure a dummy DeepSeek key so Chrome toolbar popup.html renders "本地优先" (Issue #8).
        const sw = await getChromeServiceWorker(context, extId);
        assert.ok(sw, "[chrome][manual-mark] Missing service worker for test key setup");
        await sw.evaluate(
          (key) => chrome.storage.local.set({ deepseekKey: key }),
          TEST_DEEPSEEK_KEY,
        );
      }

      console.log(`[${target}][manual-mark] Opening ${TARGET_URL} ...`);
      await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      const initialDiag = await waitForBiliSkipReady(page, rootId);
      await waitForVideoReady(page);
      await page.waitForFunction(
        () =>
          Boolean(document.querySelector(".biliskip-mark-button")) &&
          Boolean(document.querySelector(".biliskip-player-button")),
        null,
        { timeout: 15000 },
      );

      // Clear any residual sessionStorage pending mark from a prior run.
      await page.evaluate((route) => {
        try {
          window.sessionStorage?.removeItem(`biliskip:pending-mark:${route}`);
        } catch {
          // Ignore storage restrictions.
        }
      }, TARGET_ROUTE);

      assert.equal(
        initialDiag.dataset?.video,
        TARGET_ROUTE,
        `[${target}][manual-mark] Expected route ${TARGET_ROUTE}, got ${initialDiag.dataset?.video}`,
      );
      const initialErrorCode = initialDiag.dataset?.errorCode || "";
      console.log(
        `[${target}][manual-mark] Initial state=${initialDiag.dataset?.state} errorCode=${initialErrorCode || "-"}`,
      );
      if (initialErrorCode === "TOO_LONG") {
        assertions.push("reproduced-too-long-initial-error");
      } else {
        assertions.push(`initial-state-${initialDiag.dataset?.state || "unknown"}`);
      }

      // On Chrome, verify real toolbar popup.html reproduces Issue #8 ("本地优先" + TOO_LONG banner, 0 API calls).
      if (target === "chrome" && initialErrorCode === "TOO_LONG") {
        const popupBefore = await inspectChromeToolbarPopup(
          context,
          cdp,
          page,
          extId,
          targetOut ? path.join(targetOut, "manual-mark-popup-before.png") : "",
        );
        assert.equal(
          popupBefore.source,
          "本地优先",
          `[chrome][manual-mark] Expected toolbar popup source="本地优先", got "${popupBefore.source}"`,
        );
        assert.equal(
          popupBefore.statusBarHidden,
          false,
          "[chrome][manual-mark] Expected TOO_LONG error banner visible in toolbar popup before mark",
        );
        assert.match(
          popupBefore.statusText,
          /12 万字符/,
          `[chrome][manual-mark] Unexpected toolbar popup status before mark: "${popupBefore.statusText}"`,
        );
        assert.equal(
          popupBefore.autoSkipChecked,
          true,
          "[chrome][manual-mark] Expected toolbar popup autoSkip enabled",
        );
        assertions.push("chrome-toolbar-popup-reproduces-issue8-local-priority");
      }

      // 2. Zero-modal marking via player bar .biliskip-mark-button + cancel, then ';' hotkey start/end.
      await setVideoTime(page, 65.0, { pause: true });
      await page.locator(".biliskip-mark-button").click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll(".biliskip-pending-marker").length > 0 &&
          !document.querySelector(".biliskip-mark-cancel-button")?.hidden,
        null,
        { timeout: 10000 },
      );
      const afterBarStart = await inspectHostAndMarkers(page, rootId);
      assert.ok(
        afterBarStart.pendingMarkers.length > 0,
        `[${target}][manual-mark] Expected .biliskip-pending-marker after .biliskip-mark-button click`,
      );
      assert.equal(
        afterBarStart.cancelVisible,
        true,
        `[${target}][manual-mark] Expected .biliskip-mark-cancel-button visible while capturing`,
      );
      assert.equal(
        afterBarStart.markCapturing,
        true,
        `[${target}][manual-mark] Expected .biliskip-mark-button capturing state active`,
      );
      const drawerOpenAfterStart = await page.evaluate(
        (id) => Boolean(document.getElementById(id)),
        panelId,
      );
      assert.equal(
        drawerOpenAfterStart,
        false,
        `[${target}][manual-mark] Zero-modal mark start must not open drawer`,
      );
      // Reveal player control bar briefly and capture screenshot 1 (player-bar mark button + timeline pin).
      await page
        .locator(".bpx-player-container")
        .hover()
        .catch(() => {});
      await page.waitForTimeout(250);
      await saveShot(page, targetOut, "manual-mark-1-pin.png");
      assertions.push("zero-modal-player-bar-start-and-timeline-pin");

      // Test cancel button hides pin & cancel button cleanly.
      await page.locator(".biliskip-mark-cancel-button").click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll(".biliskip-pending-marker").length === 0 &&
          Boolean(document.querySelector(".biliskip-mark-cancel-button")?.hidden),
        null,
        { timeout: 10000 },
      );
      assertions.push("player-bar-cancel-clears-pending-pin");

      // Now test zero-modal ';' hotkey flow: start at 65.0s -> seek to 125.0s -> end with ';'.
      await setVideoTime(page, 65.0, { pause: true });
      await page.keyboard.press(";");
      await page.waitForFunction(
        () =>
          document.querySelectorAll(".biliskip-pending-marker").length > 0 &&
          !document.querySelector(".biliskip-mark-cancel-button")?.hidden,
        null,
        { timeout: 10000 },
      );
      await setVideoTime(page, 125.0, { pause: true });
      await page.keyboard.press(";");
      await page.waitForFunction(
        (id) =>
          document.getElementById(id)?.dataset.state === "ready" &&
          document.querySelectorAll(".biliskip-native-marker").length > 0 &&
          document.querySelectorAll(".biliskip-pending-marker").length === 0,
        rootId,
        { timeout: 15000 },
      );
      const afterSave = await inspectHostAndMarkers(page, rootId);
      assert.equal(
        afterSave.dataset?.state,
        "ready",
        `[${target}][manual-mark] Expected state=ready after manual mark save, got ${JSON.stringify(afterSave.dataset)}`,
      );
      assert.equal(
        afterSave.dataset?.errorCode || "",
        "",
        `[${target}][manual-mark] Expected errorCode cleared after manual mark save, got ${afterSave.dataset?.errorCode}`,
      );
      assert.equal(
        afterSave.dataset?.cacheSource,
        "manual",
        `[${target}][manual-mark] Expected cacheSource=manual, got ${afterSave.dataset?.cacheSource}`,
      );
      assert.ok(
        afterSave.nativeMarkers.length >= 1,
        `[${target}][manual-mark] Expected golden marker`,
      );
      assert.ok(
        Math.abs(afterSave.nativeMarkers[0].start - 65) <= 1.5 &&
          Math.abs(afterSave.nativeMarkers[0].end - 125) <= 1.5,
        `[${target}][manual-mark] Unexpected saved marker range: ${JSON.stringify(afterSave.nativeMarkers[0])}`,
      );
      assertions.push("hotkey-semicolon-saves-marker-and-clears-error");

      // 3. Drawer keyboard pass-through (Space toggles pause/play, ArrowRight seeks).
      await setVideoTime(page, 25.0, { pause: true });
      await page.locator(".biliskip-player-button").click();
      await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
        timeout: 10000,
      });
      const firstSegment = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => hasClass(el, "segment"),
        10000,
      );
      assert.ok(firstSegment, `[${target}][manual-mark] Drawer did not render saved .segment row`);

      // Click drawer header/non-input area so focus is inside/around drawer, then press Space & ArrowRight.
      const beforeSpace = await getVideoState(page);
      assert.equal(
        beforeSpace.paused,
        true,
        `[${target}][manual-mark] Expected video paused before Space test`,
      );
      await page.keyboard.press("Space");
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && !video.paused);
        },
        null,
        { timeout: 5000 },
      );
      await page.keyboard.press("Space");
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.paused);
        },
        null,
        { timeout: 5000 },
      );

      const beforeRight = await getVideoState(page);
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        (prev) => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= prev + 1.5);
        },
        beforeRight.currentTime,
        { timeout: 5000 },
      );
      assertions.push("drawer-keyboard-passthrough-space-and-arrow-right");

      // 4. Fine-tuning stability: open 微调, click -0.5s & edit brand -> stays open, 0.1s precision, timeline updates.
      const editToggle = await waitForDrawerNode(
        cdp,
        panelId,
        (el) =>
          el.nodeName === "BUTTON" &&
          String(getAttr(el, "aria-label") || "").startsWith("微调第 1 段"),
        10000,
      );
      assert.ok(editToggle, `[${target}][manual-mark] Missing 微调 button in drawer`);
      await clickCdpNode(page, cdp, editToggle);

      const editBox = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => hasClass(el, "segment-edit"),
        10000,
      );
      assert.ok(editBox, `[${target}][manual-mark] Clicking 微调 did not open .segment-edit`);

      const initialStartMarker = (await inspectHostAndMarkers(page, rootId)).nativeMarkers[0].start;
      const expectedStartAfterMinus = Math.round((initialStartMarker - 0.5) * 10) / 10;

      const minusHalfBtn = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-boundary") === "start:-0.5",
        5000,
      );
      assert.ok(minusHalfBtn, `[${target}][manual-mark] Missing start:-0.5 button`);
      await clickCdpNode(page, cdp, minusHalfBtn);

      await page.waitForFunction(
        (targetStart) => {
          const marker = document.querySelector(".biliskip-native-marker");
          return Boolean(marker && Math.abs(Number(marker.dataset.start) - targetStart) <= 0.05);
        },
        expectedStartAfterMinus,
        { timeout: 10000 },
      );

      // Verify .segment-edit did NOT collapse and start input displays 0.1s precision.
      const shadowAfterMinus = await getDrawerShadow(cdp, panelId);
      const editBoxStillOpen = findNode(shadowAfterMinus, (el) => hasClass(el, "segment-edit"));
      assert.ok(
        editBoxStillOpen,
        `[${target}][manual-mark] Fine-tune editor collapsed after clicking -0.5s!`,
      );
      const startInputNode = findNode(
        shadowAfterMinus,
        (el) => getAttr(el, "data-edit-input") === "start",
      );
      assert.ok(
        startInputNode,
        `[${target}][manual-mark] Missing start time input in .segment-edit`,
      );
      const startInputValue = await getInputValue(cdp, startInputNode);
      assert.match(
        startInputValue,
        /^\d{2}:\d{2}\.\d$/,
        `[${target}][manual-mark] Expected 0.1s precision in start input, got "${startInputValue}"`,
      );
      const segTimeNode = findNode(shadowAfterMinus, (el) => hasClass(el, "segment-time"));
      const segTimeText = collectText(segTimeNode);
      assert.match(
        segTimeText,
        /\.\d/,
        `[${target}][manual-mark] Expected 0.1s precision in .segment-time, got "${segTimeText}"`,
      );

      // 4b. Rapid -2s stress test: measure top, click 5 times rapidly (~60ms apart), assert 0 errors, 0px shift, exact -10s.
      const minusTwoBefore = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-boundary") === "start:-2",
      );
      assert.ok(
        minusTwoBefore && minusTwoBefore.width > 0 && minusTwoBefore.height > 0,
        `[${target}][manual-mark] Invalid start:-2 bounding rect: ${JSON.stringify(minusTwoBefore)}`,
      );
      const rapidClickX = minusTwoBefore.left + minusTwoBefore.width / 2;
      const rapidClickY = minusTwoBefore.top + minusTwoBefore.height / 2;
      const rapidClicks = 5;
      const expectedStartAfterRapid = Math.max(
        0,
        Math.round((expectedStartAfterMinus - 2 * rapidClicks) * 10) / 10,
      );
      for (let i = 0; i < rapidClicks; i++) {
        await page.mouse.click(rapidClickX, rapidClickY);
        if (i < rapidClicks - 1) {
          await page.waitForTimeout(60);
        }
      }
      await page.waitForFunction(
        (targetStart) => {
          const marker = document.querySelector(".biliskip-native-marker");
          return Boolean(marker && Math.abs(Number(marker.dataset.start) - targetStart) <= 0.05);
        },
        expectedStartAfterRapid,
        { timeout: 10000 },
      );
      await page.waitForTimeout(300);
      const problemAfterRapid = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem",
      );
      assert.equal(
        problemAfterRapid?.text || "",
        "",
        `[${target}][manual-mark] Rapid -2s clicks triggered unexpected #problem alert: "${problemAfterRapid?.text}"`,
      );
      assert.equal(
        report.biliskipErrors.length,
        0,
        `[${target}][manual-mark] Rapid -2s clicks caused BiliSkip pageerror`,
      );
      const minusTwoAfterRapid = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-boundary") === "start:-2",
      );
      assert.ok(
        minusTwoAfterRapid,
        `[${target}][manual-mark] Fine-tune editor collapsed after rapid -2s clicks!`,
      );
      assert.equal(
        Math.abs(minusTwoAfterRapid.top - minusTwoBefore.top),
        0,
        `[${target}][manual-mark] Rapid -2s shifted button top from ${minusTwoBefore.top} to ${minusTwoAfterRapid.top}`,
      );
      assertions.push("rapid-minus-2s-zero-error-zero-shift-accurate-sum");

      // 4c. Floating toast 0-layout-shift test: trigger validation error while 微调 is open.
      const startInputForToast = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-input") === "start",
        5000,
      );
      assert.ok(startInputForToast, `[${target}][manual-mark] Missing start input for toast test`);
      await clickCdpNode(page, cdp, startInputForToast);
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("not-a-time");
      await page.keyboard.press("Enter");

      const visibleProblemLayer = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem-layer" && getAttr(el, "hidden") === null,
        5000,
      );
      assert.ok(
        visibleProblemLayer,
        `[${target}][manual-mark] Expected floating #problem-layer to become visible on invalid timestamp`,
      );
      const problemLayerLayout = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem-layer",
      );
      const problemTextLayout = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem",
      );
      assert.equal(
        problemLayerLayout?.position,
        "absolute",
        `[${target}][manual-mark] Expected #problem-layer position=absolute, got ${problemLayerLayout?.position}`,
      );
      assert.ok(
        problemTextLayout && !problemTextLayout.hidden && problemTextLayout.text.length > 0,
        `[${target}][manual-mark] Expected non-empty visible #problem text, got ${JSON.stringify(problemTextLayout)}`,
      );
      const minusTwoDuringToast = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-boundary") === "start:-2",
      );
      assert.equal(
        Math.abs(minusTwoDuringToast.top - minusTwoBefore.top),
        0,
        `[${target}][manual-mark] Floating toast shifted -2s button top from ${minusTwoBefore.top} to ${minusTwoDuringToast.top}`,
      );
      await page.waitForTimeout(150);
      await saveShot(page, targetOut, "manual-mark-toast.png");

      // Dismiss floating toast via × button and confirm 0px shift on dismiss as well.
      const closeToastBtn = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem-close",
        5000,
      );
      assert.ok(closeToastBtn, `[${target}][manual-mark] Missing #problem-close button`);
      await clickCdpNode(page, cdp, closeToastBtn);
      const hiddenToastCheck = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "id") === "problem-layer" && getAttr(el, "hidden") !== null,
        5000,
      );
      assert.ok(
        hiddenToastCheck,
        `[${target}][manual-mark] Clicking #problem-close did not hide #problem-layer`,
      );
      const minusTwoAfterToastClose = await queryDrawerNodeLayout(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-boundary") === "start:-2",
      );
      assert.equal(
        Math.abs(minusTwoAfterToastClose.top - minusTwoBefore.top),
        0,
        `[${target}][manual-mark] Dismissing toast shifted -2s button top from ${minusTwoBefore.top} to ${minusTwoAfterToastClose.top}`,
      );
      assertions.push("floating-toast-zero-layout-shift");

      // Edit brand input and commit with Enter -> verify editor stays open & marker/UI update.
      const brandInputNode = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "data-edit-brand") === "true",
        5000,
      );
      assert.ok(brandInputNode, `[${target}][manual-mark] Missing brand input in .segment-edit`);
      await clickCdpNode(page, cdp, brandInputNode);
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("测试品牌");
      await page.keyboard.press("Enter");

      await page.waitForFunction(
        () => document.querySelector(".biliskip-native-marker")?.dataset.brand === "测试品牌",
        null,
        { timeout: 10000 },
      );

      const shadowAfterBrand = await getDrawerShadow(cdp, panelId);
      const editBoxAfterBrand = findNode(shadowAfterBrand, (el) => hasClass(el, "segment-edit"));
      assert.ok(
        editBoxAfterBrand,
        `[${target}][manual-mark] Fine-tune editor collapsed after brand edit!`,
      );
      await page.waitForTimeout(250);
      await saveShot(page, targetOut, "manual-mark-2-finetune.png");
      assertions.push("finetune-stays-open-0.1s-precision-and-brand-edit");

      // 5. Issue #8 Refresh Persistence & Auto-Skip after reload.
      await page.keyboard.press("Escape");
      // If focus was still inside the brand input, first Escape blurred it; press again if drawer still open.
      const stillOpen = await page.evaluate((id) => Boolean(document.getElementById(id)), panelId);
      if (stillOpen) {
        await page.keyboard.press("Escape");
      }
      await page.waitForFunction((id) => !document.getElementById(id), panelId, { timeout: 5000 });
      await page.waitForTimeout(600);

      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      const reloaded = await waitForBiliSkipReady(page, rootId);
      await waitForVideoReady(page);
      await page.waitForFunction(
        (id) =>
          document.getElementById(id)?.dataset.state === "ready" &&
          document.querySelectorAll(".biliskip-native-marker").length > 0,
        rootId,
        { timeout: 15000 },
      );
      const postReload = await inspectHostAndMarkers(page, rootId);
      assert.equal(
        postReload.dataset?.state,
        "ready",
        `[${target}][manual-mark] Issue #8 regression: reload did not stay ready (${JSON.stringify(postReload.dataset)})`,
      );
      assert.equal(
        postReload.dataset?.errorCode || "",
        "",
        `[${target}][manual-mark] Issue #8 regression: reload showed blocking error ${postReload.dataset?.errorCode}`,
      );
      assert.equal(
        postReload.dataset?.cacheSource,
        "manual",
        `[${target}][manual-mark] Expected reloaded cacheSource=manual, got ${postReload.dataset?.cacheSource}`,
      );
      assert.ok(
        postReload.nativeMarkers.length >= 1,
        `[${target}][manual-mark] Expected golden marker restored after reload`,
      );
      const restored = postReload.nativeMarkers[0];
      assert.ok(
        Math.abs(restored.start - expectedStartAfterRapid) <= 0.05 &&
          Math.abs(restored.end - 125) <= 1.5,
        `[${target}][manual-mark] Restored marker mismatch: ${JSON.stringify(restored)}`,
      );
      assert.equal(
        restored.brand,
        "测试品牌",
        `[${target}][manual-mark] Restored brand mismatch: ${restored.brand}`,
      );
      await page
        .locator(".bpx-player-container")
        .hover()
        .catch(() => {});
      await page.waitForTimeout(250);
      await saveShot(page, targetOut, "manual-mark-3-reloaded.png");
      assertions.push("issue8-reload-persists-manual-marker-no-too-long-error");

      // Seek just before start with autoSkip enabled -> verify auto-skip jumps to end!
      await setVideoTime(page, Math.max(0, restored.start - 0.8), { pause: false, play: true });
      await page.waitForFunction(
        (expectedEnd) => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= expectedEnd - 1.5);
        },
        restored.end,
        { timeout: 8000 },
      );
      const afterAutoSkip = await getVideoState(page);
      assert.ok(
        Math.abs(afterAutoSkip.currentTime - restored.end) <= 5,
        `[${target}][manual-mark] Expected auto-skip near ${restored.end}s, got ${afterAutoSkip.currentTime}s`,
      );
      assertions.push("post-reload-auto-skip-executes");

      // On Chrome, open real toolbar popup.html after reload & auto-skip: assert ZERO TOO_LONG error and 0 API calls.
      if (target === "chrome") {
        const popupAfter = await inspectChromeToolbarPopup(
          context,
          cdp,
          page,
          extId,
          targetOut ? path.join(targetOut, "manual-mark-popup-after-reload.png") : "",
        );
        assert.equal(
          popupAfter.source,
          "手动标记",
          `[chrome][manual-mark] Expected post-reload toolbar popup source="手动标记", got "${popupAfter.source}"`,
        );
        assert.equal(
          popupAfter.statusBarHidden,
          true,
          `[chrome][manual-mark] Issue #8 regression: post-reload toolbar popup showed error "${popupAfter.statusText}"`,
        );
        assert.equal(
          popupAfter.segments.length,
          1,
          `[chrome][manual-mark] Expected 1 manual segment in post-reload toolbar popup, got ${popupAfter.segments.length}`,
        );
        assert.equal(
          popupAfter.segments[0].brand,
          "测试品牌",
          `[chrome][manual-mark] Toolbar popup brand mismatch: ${popupAfter.segments[0].brand}`,
        );
        assertions.push("chrome-toolbar-popup-post-reload-no-too-long-error");
      }

      // 6. True 试听跳过 (seeks to start - 2s, unpauses, and triggers skip) & Clean Teardown (删除).
      await setVideoTime(page, 12.0, { pause: true });
      await page.locator(".biliskip-player-button").click();
      await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
        timeout: 10000,
      });
      const previewSkipBtn = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "data-segment-action") === "previewSkip",
        10000,
      );
      assert.ok(previewSkipBtn, `[${target}][manual-mark] Missing 试听跳过 button`);
      await clickCdpNode(page, cdp, previewSkipBtn);

      // Verify video unpaused and jumped near start - 2s (or already skipped), then completes skip to end.
      await page.waitForFunction(
        (startSec) => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && !video.paused && video.currentTime >= startSec - 3.5);
        },
        restored.start,
        { timeout: 5000 },
      );
      await page.waitForFunction(
        (expectedEnd) => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= expectedEnd - 1.5);
        },
        restored.end,
        { timeout: 10000 },
      );
      const afterPreviewSkip = await getVideoState(page);
      assert.ok(
        Math.abs(afterPreviewSkip.currentTime - restored.end) <= 5,
        `[${target}][manual-mark] Expected 试听跳过 to skip near ${restored.end}s, got ${afterPreviewSkip.currentTime}s`,
      );
      await setVideoTime(page, restored.end, { pause: true });
      assertions.push("preview-skip-seeks-unpauses-and-skips");

      // Click 删除 on the manual segment so the persistent E2E profile is left clean.
      const deleteBtn = await waitForDrawerNode(
        cdp,
        panelId,
        (el) => getAttr(el, "data-segment-action") === "delete",
        10000,
      );
      assert.ok(deleteBtn, `[${target}][manual-mark] Missing 删除 button for manual segment`);
      await clickCdpNode(page, cdp, deleteBtn);

      await page.waitForFunction(
        (id) =>
          document.querySelectorAll(".biliskip-native-marker").length === 0 &&
          document.getElementById(id)?.dataset.state === "idle",
        rootId,
        { timeout: 10000 },
      );
      const shadowAfterDelete = await getDrawerShadow(cdp, panelId);
      const leftoverSegments = findAllNodes(shadowAfterDelete, (el) => hasClass(el, "segment"));
      assert.equal(
        leftoverSegments.length,
        0,
        `[${target}][manual-mark] Expected 0 segments after 删除, got ${leftoverSegments.length}`,
      );
      assertions.push("delete-cleans-manual-segment");

      // Confirm zero paid LLM calls, zero unintended shared uploads, and zero BiliSkip pageerrors.
      assert.equal(
        blockedDeepseekCalls,
        0,
        `[${target}] Unexpected DeepSeek request intercepted (${blockedDeepseekCalls}).`,
      );
      assert.equal(
        blockedUploadCalls,
        0,
        `[${target}] Unexpected shared-cache upload POST for manual record (${blockedUploadCalls}).`,
      );
      if (!options.allowModel) {
        assert.equal(report.modelRequests, 0, `[${target}] Unexpected paid DeepSeek API call.`);
      }
      assert.equal(report.biliskipErrors.length, 0, `[${target}] BiliSkip pageerror detected.`);

      const metrics = {
        bvid: TARGET_BVID,
        initialState: initialDiag.dataset?.state || "",
        initialErrorCode,
        restoredStart: restored.start,
        restoredEnd: restored.end,
        restoredBrand: restored.brand,
        reloadedState: reloaded.dataset?.state || "",
      };
      console.log(`[${target}][manual-mark] Metrics: ${JSON.stringify(metrics)}`);
      return { assertions, metrics };
    } finally {
      await context.unroute("**://api.deepseek.com/**", blockDeepseekRoute).catch(() => {});
      await context
        .unroute("**://biliskipad.bakapiano.com/v2/segments*", blockUploadRoute)
        .catch(() => {});
      await cdp.detach().catch(() => {});
      await clearVideoCache(TARGET_BVID).catch(() => {});
      if (target === "chrome" && backupChromeStorage) {
        const sw = await getChromeServiceWorker(context, extId).catch(() => null);
        if (sw) {
          await sw
            .evaluate(async (saved) => {
              await chrome.storage.local.clear();
              if (saved && Object.keys(saved).length > 0) {
                await chrome.storage.local.set(saved);
              }
            }, backupChromeStorage)
            .catch(() => {});
        }
      } else {
        await resetSettings().catch(() => {});
      }
    }
  },
};
