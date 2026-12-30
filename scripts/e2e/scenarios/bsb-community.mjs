import assert from "node:assert/strict";

import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const BSB_ONLY_BVID = "BV1CRUezVEHd";
const BSB_ONLY_URL = `https://www.bilibili.com/video/${BSB_ONLY_BVID}/`;
const SHARED_BVID = "BV1pikzzgEGm";
const SHARED_URL = `https://www.bilibili.com/video/${SHARED_BVID}/`;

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

async function clickDrawerNode(page, cdp, panelId, predicate, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const shadow = await getDrawerShadow(cdp, panelId);
      const node = findNode(shadow, predicate);
      if (node?.backendNodeId) {
        await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node.backendNodeId });
        const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: node.backendNodeId });
        const quad = model?.border || model?.content;
        if (quad && quad.length >= 8) {
          const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
          const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
          await page.mouse.click(x, y);
          return node;
        }
      }
    } catch {
      // Retry while drawer animates or re-renders.
    }
    await page.waitForTimeout(120);
  }
  throw new Error(`Timed out clicking drawer node: ${label}`);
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
    const shadow = await getDrawerShadow(cdp, panelId);
    if (shadow && findNode(shadow, (el) => getAttr(el, "id") === "source")) {
      return shadow;
    }
    await page.waitForTimeout(150);
  }
  throw new Error(`Drawer shadow root did not render for #${panelId}`);
}

export const bsbCommunityScenario = {
  id: "bsb-community",
  title: "空降助手实时社区直连命中（含 302 镜像）、抽屉标签与人工核对提交面板双端验证",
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
      // Part A: Live BSB-only video (not in BiliSkip shared cache, zero AI calls).
      await resetSettings();
      await clearVideoCache(BSB_ONLY_BVID);
      console.log(`[${target}][bsb-community] Opening ${BSB_ONLY_URL} ...`);
      await page.goto(BSB_ONLY_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      const first = await waitForReadyMarkers(page, rootId);
      assert.equal(first.state, "ready", `[${target}] expected ready state on ${BSB_ONLY_BVID}`);
      assert.equal(
        first.cacheSource,
        "bsb-live",
        `[${target}] expected cacheSource=bsb-live on ${BSB_ONLY_BVID}, got ${first.cacheSource}`,
      );
      assert.equal(first.apiCalls, "0", `[${target}] expected zero AI calls on BSB hit`);
      assert.ok(first.markerCount > 0, `[${target}] expected golden timeline markers`);
      assertions.push("bsb-live-direct-hit-and-markers");

      const bsbShadow = await openDrawer(page, cdp, panelId);
      const sourceEl = findNode(bsbShadow, (el) => getAttr(el, "id") === "source");
      const sourceText = collectText(sourceEl);
      assert.equal(sourceText, "空降助手社区", `[${target}] unexpected #source: ${sourceText}`);
      assert.equal(hasClass(sourceEl, "is-bsb"), true, `[${target}] expected #source.is-bsb`);
      const syncWrap = findNode(bsbShadow, (el) => getAttr(el, "id") === "bsb-sync-wrap");
      assert.ok(syncWrap && getAttr(syncWrap, "hidden") !== null, "bsb-sync-wrap must stay hidden");
      const segments = findAllNodes(bsbShadow, (el) => hasClass(el, "segment"));
      assert.ok(segments.length >= 1, `[${target}] expected >= 1 .segment in drawer`);
      for (const seg of segments) {
        assert.doesNotMatch(collectText(seg), /·/);
      }
      assertions.push("bsb-drawer-badge-and-no-duplicate-sync-bar");

      // Reload verifies local-cache reuse without extra AI calls.
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      const reloaded = await waitForReadyMarkers(page, rootId);
      assert.equal(
        reloaded.cacheSource,
        "local-cache",
        `[${target}] expected local-cache after reload, got ${reloaded.cacheSource}`,
      );
      assert.equal(reloaded.apiCalls, "0");
      assert.ok(reloaded.markerCount > 0);
      assertions.push("bsb-reload-local-cache");

      // Part B: Human-verified submit checklist UI on non-BSB video (read-only, never POSTs).
      await clearVideoCache(SHARED_BVID);
      await applySettings({
        ...DEFAULT_SETTINGS,
        autoSkip: true,
        bsbRead: false,
        sharedRead: true,
        sharedUpload: false,
        autoUpload: false,
        petDialogueVersion: PET_DIALOGUE_VERSION,
      });
      console.log(`[${target}][bsb-community] Opening ${SHARED_URL} for submit UI check ...`);
      await page.goto(SHARED_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      const sharedState = await waitForReadyMarkers(page, rootId);
      assert.equal(sharedState.state, "ready");
      assert.ok(sharedState.markerCount > 0);
      const sharedShadow = await openDrawer(page, cdp, panelId);
      const sharedSyncWrap = findNode(sharedShadow, (el) => getAttr(el, "id") === "bsb-sync-wrap");
      assert.ok(
        sharedSyncWrap && getAttr(sharedSyncWrap, "hidden") === null,
        `[${target}] expected #bsb-sync-wrap visible on non-BSB record`,
      );
      assert.match(collectText(sharedSyncWrap), /同步给空降助手社区/);
      await clickDrawerNode(
        page,
        cdp,
        panelId,
        (el) => hasClass(el, "bsb-toggle-btn"),
        ".bsb-toggle-btn",
      );
      await page.waitForTimeout(300);
      const expandedShadow = await getDrawerShadow(cdp, panelId);
      const syncPanel = findNode(expandedShadow, (el) => hasClass(el, "bsb-sync-panel"));
      assert.ok(syncPanel, `[${target}] expected .bsb-sync-panel after clicking 核对并提交`);
      const panelText = collectText(syncPanel);
      assert.doesNotMatch(panelText, /·/);
      const segRows = findAllNodes(syncPanel, (el) => hasClass(el, "bsb-seg-row"));
      assert.ok(segRows.length >= 1, `[${target}] expected >= 1 .bsb-seg-row`);
      const catSelect = findNode(syncPanel, (el) => hasClass(el, "bsb-cat-select"));
      assert.ok(catSelect, `[${target}] expected .bsb-cat-select`);
      const catValues = findAllNodes(catSelect, (el) => el.nodeName === "OPTION").map((opt) =>
        getAttr(opt, "value"),
      );
      assert.deepEqual(catValues, ["sponsor", "selfpromo"]);
      assert.ok(findNode(syncPanel, (el) => hasClass(el, "bsb-preview-btn")));
      const submitBtn = findNode(syncPanel, (el) => hasClass(el, "bsb-submit-btn"));
      assert.ok(submitBtn, `[${target}] expected .bsb-submit-btn`);
      assert.match(collectText(submitBtn), /确认提交（\d+ 段）/);
      assertions.push("bsb-submit-checklist-ui-readonly");

      return { assertions };
    } finally {
      await cdp.detach().catch(() => {});
    }
  },
};
