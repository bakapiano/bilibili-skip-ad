import assert from "node:assert/strict";

import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const NO_SUB_BVID = "BV11t2TzFEK6";
const NO_SUB_URL = `https://www.bilibili.com/video/${NO_SUB_BVID}/`;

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

async function waitForReadyMarkers(page, rootId, timeout = 30000) {
  await page.waitForFunction(
    (id) => {
      const host = document.getElementById(id);
      return (
        host?.dataset.state === "ready" &&
        Boolean(document.querySelector(".biliskip-player-button")) &&
        document.querySelectorAll(".biliskip-native-marker").length > 0
      );
    },
    rootId,
    { timeout },
  );
  return page.evaluate((id) => {
    const host = document.getElementById(id);
    return {
      state: host?.dataset.state || "",
      cacheSource: host?.dataset.cacheSource || "",
      apiCalls: host?.dataset.apiCalls || "0",
      markerCount: document.querySelectorAll(".biliskip-native-marker").length,
    };
  }, rootId);
}

async function openDrawer(page, cdp, panelId) {
  await page
    .locator(".bpx-player-video-wrap")
    .first()
    .hover()
    .catch(() => {});
  await page.waitForTimeout(250);
  const btn = page.locator(".biliskip-player-button").first();
  await btn.waitFor({ timeout: 10000 });
  await btn.click();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const host = findNode(root, (el) => getAttr(el, "id") === panelId);
    const shadow = host?.shadowRoots?.[0] || null;
    if (shadow && findNode(shadow, (el) => getAttr(el, "id") === "source")) {
      return shadow;
    }
    await page.waitForTimeout(150);
  }
  throw new Error(`Drawer shadow root did not render for #${panelId}`);
}

export const noSubtitleSharedScenario = {
  id: "no-subtitle-shared",
  title: "无字幕视频通过精确 cid + 时长回退命中他人转写共享缓存（0 转写 / 0 模型调用）",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const {
      target,
      page,
      rootId,
      panelId,
      waitForBiliSkipReady,
      applySettings,
      clearVideoCache,
      resetSettings,
    } = ctx;
    const assertions = [];
    const cdp = await page.context().newCDPSession(page);
    try {
      await clearVideoCache(NO_SUB_BVID);
      await applySettings({
        ...DEFAULT_SETTINGS,
        autoSkip: true,
        bsbRead: false,
        sharedRead: true,
        sharedUpload: false,
        autoUpload: false,
        asrEnabled: false,
        apiKey: "",
        consent: false,
        petDialogueVersion: PET_DIALOGUE_VERSION,
      });
      console.log(`[${target}][no-subtitle-shared] Opening ${NO_SUB_URL} ...`);
      await page.goto(NO_SUB_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      const first = await waitForReadyMarkers(page, rootId);
      assert.equal(first.state, "ready", `[${target}] expected ready state on ${NO_SUB_BVID}`);
      assert.equal(
        first.cacheSource,
        "shared",
        `[${target}] expected cacheSource=shared via exact-cid fallback, got ${first.cacheSource}`,
      );
      assert.equal(first.apiCalls, "0", `[${target}] expected zero AI calls`);
      assert.ok(first.markerCount >= 1, `[${target}] expected golden timeline markers`);
      assertions.push("no-sub-cid-shared-hit-zero-asr");

      const shadow = await openDrawer(page, cdp, panelId);
      const sourceText = collectText(findNode(shadow, (el) => getAttr(el, "id") === "source"));
      assert.equal(sourceText, "线上缓存", `[${target}] unexpected #source: ${sourceText}`);
      const segments = findAllNodes(shadow, (el) => hasClass(el, "segment"));
      assert.ok(segments.length >= 1, `[${target}] expected >= 1 .segment in drawer`);
      for (const seg of segments) {
        assert.doesNotMatch(collectText(seg), /·/);
      }
      assertions.push("no-sub-drawer-badge-and-segments");

      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      const reloaded = await waitForReadyMarkers(page, rootId);
      assert.equal(
        reloaded.cacheSource,
        "local-cache",
        `[${target}] expected local-cache after reload, got ${reloaded.cacheSource}`,
      );
      assert.equal(reloaded.apiCalls, "0");
      assert.ok(reloaded.markerCount >= 1);
      assertions.push("no-sub-reload-local-cache");

      return { assertions };
    } finally {
      await resetSettings().catch(() => {});
      await cdp.detach().catch(() => {});
    }
  },
};
