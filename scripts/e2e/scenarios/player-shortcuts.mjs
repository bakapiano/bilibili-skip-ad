import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";

const TARGET_BVID = "BV1pikzzgEGm";
const TARGET_URL = `https://www.bilibili.com/video/${TARGET_BVID}/`;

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
  return (getAttr(node, "class") || "").split(/\s+/).includes(className);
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
  return parts.join("");
}

function findNode(root, predicate) {
  if (!root) {
    return null;
  }
  if (predicate(root)) {
    return root;
  }
  for (const child of root.children || []) {
    const match = findNode(child, predicate);
    if (match) {
      return match;
    }
  }
  for (const sr of root.shadowRoots || []) {
    const match = findNode(sr, predicate);
    if (match) {
      return match;
    }
  }
  return null;
}

async function getShadowById(cdp, hostId) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = findNode(root, (n) => getAttr(n, "id") === hostId);
  return host?.shadowRoots?.[0] || null;
}

async function inspectNoticeViaCdp(cdp, noticeId) {
  const shadow = await getShadowById(cdp, noticeId);
  if (!shadow) {
    return { mounted: false, card: false };
  }
  const card = findNode(shadow, (n) => hasClass(n, "notice-card"));
  if (!card) {
    return { mounted: true, card: false };
  }
  const titleNode = findNode(card, (n) => hasClass(n, "notice-title"));
  const primaryNode = findNode(card, (n) => hasClass(n, "notice-primary-btn"));
  const secondaryNode = findNode(card, (n) => hasClass(n, "notice-secondary-btn"));
  const closeNode = findNode(card, (n) => hasClass(n, "notice-close"));
  return {
    mounted: true,
    card: true,
    mode: getAttr(card, "data-mode") || "",
    title: collectText(titleNode).trim(),
    primaryText: primaryNode ? collectText(primaryNode).trim() : null,
    secondaryText: secondaryNode ? collectText(secondaryNode).trim() : null,
    closeNodeId: closeNode?.nodeId || 0,
  };
}

async function clickCdpNode(page, cdp, nodeId) {
  const { quads } = await cdp.send("DOM.getContentQuads", { nodeId });
  assert.ok(Array.isArray(quads) && quads.length > 0, `Node ${nodeId} has no clickable box.`);
  const quad = quads[0];
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  await page.mouse.click(x, y);
}

async function waitForNotice(cdp, noticeId, predicate, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await inspectNoticeViaCdp(cdp, noticeId);
    if (predicate(last)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for notice (${label}): last=${JSON.stringify(last)}`);
}

async function setVideoTime(page, seconds, { play = false } = {}) {
  await page.evaluate(
    ({ t, shouldPlay }) => {
      const video = document.querySelector(".bpx-player-container video");
      if (!video) {
        return;
      }
      video.muted = true;
      video.currentTime = t;
      if (shouldPlay) {
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    },
    { t: seconds, shouldPlay: play },
  );
}

async function getVideoTime(page) {
  return page.evaluate(() => {
    const video = document.querySelector(".bpx-player-container video");
    return video ? Number(video.currentTime) : 0;
  });
}

export const playerShortcutsScenario = {
  id: "player-shortcuts",
  title: "播放器快捷键：无缝两段连跳、仅「不是广告」单按钮回退、切换自动跳过与输入框屏蔽",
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
    const noticeId =
      target === "chrome" ? "biliskip-extension-notice" : "biliskip-userscript-notice";
    const assertions = [];
    const cdp = await ctx.context.newCDPSession(page);

    try {
      await clearVideoCache(TARGET_BVID);
      await applySettings({
        ...DEFAULT_SETTINGS,
        autoSkip: true,
        autoAnalyze: false,
        consent: true,
        bsbRead: false,
        sharedRead: true,
        sharedUpload: false,
        autoUpload: false,
        shortcutsEnabled: true,
        petDialogueVersion: PET_DIALOGUE_VERSION,
      });

      await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      await page.waitForFunction(
        () => document.querySelectorAll(".biliskip-native-marker").length >= 2,
        null,
        { timeout: 20000 },
      );

      // Ensure video is ready & seek right before segment 0 (156.04-252.48) + segment 1 (252.48-368.94).
      await setVideoTime(page, 154.5, { play: true });
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= 365);
        },
        null,
        { timeout: 15000 },
      );

      // 1. Verify chained skip toast shows ONLY "不是广告⌫" (no separate undo button).
      const skippedNotice = await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "skipped",
        "chained skipped toast",
      );
      assert.equal(skippedNotice.primaryText, null, "Skipped toast must not show separate undo.");
      assert.equal(skippedNotice.secondaryText, "不是广告⌫");
      assert.ok(skippedNotice.closeNodeId > 0, "Expected close button on skipped toast.");
      assertions.push("chained-skip-single-dismiss-button");

      // 2. Close toast to simulate 4s expiry, then Backspace still dismisses both & seeks back to ~156s.
      await clickCdpNode(page, cdp, skippedNotice.closeNodeId);
      await waitForNotice(cdp, noticeId, (n) => !n.card, "skipped toast closed");
      await page.keyboard.press("Backspace");

      const dismissFlash = await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "flash" && /已标记不是广告并跳回/.test(n.title),
        "dismiss+seekBack flash after toast expired",
      );
      assert.ok(dismissFlash.card);
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= 150 && video.currentTime <= 165);
        },
        null,
        { timeout: 10000 },
      );
      await page.waitForFunction(
        () => document.querySelectorAll(".biliskip-native-marker").length === 0,
        null,
        { timeout: 10000 },
      );

      // Continue playing past segment 0 and segment 1 starts -> must NOT auto-skip again.
      await page.waitForTimeout(2500);
      const timeAfterDismiss = await getVideoTime(page);
      assert.ok(
        timeAfterDismiss >= 154 && timeAfterDismiss < 200,
        `Expected playback to stay inside segment 0 after dismiss, got ${timeAfterDismiss}`,
      );
      assertions.push("backspace-after-toast-dismisses-chained-and-stays");

      // 3. Shift+S toggles autoSkip OFF then ON with flash feedback.
      await page.keyboard.press("Shift+KeyS");
      await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "flash" && /已暂停自动跳过/.test(n.title),
        "Shift+S pause autoSkip flash",
      );
      await page.keyboard.press("Shift+KeyS");
      await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "flash" && /已开启自动跳过/.test(n.title),
        "Shift+S enable autoSkip flash",
      );
      assertions.push("shift-s-toggles-autoskip");

      // 4. Open drawer, restore segment 0, and verify shortcuts work WHILE DRAWER REMAINS OPEN.
      await page.locator(".biliskip-player-button").click();
      await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
        timeout: 10000,
      });
      const restoreDeadline = Date.now() + 10000;
      let restoreNodeId = 0;
      while (Date.now() < restoreDeadline) {
        const drawerShadow = await getShadowById(cdp, panelId);
        const btn = findNode(
          drawerShadow,
          (n) => n.localName === "button" && hasClass(n, "restore-btn"),
        );
        if (btn?.nodeId) {
          restoreNodeId = btn.nodeId;
          break;
        }
        await page.waitForTimeout(100);
      }
      assert.ok(restoreNodeId > 0, "Expected 恢复 button for dismissed segment in drawer.");
      await clickCdpNode(page, cdp, restoreNodeId);
      await page.waitForFunction(
        () => document.querySelectorAll(".biliskip-native-marker").length >= 1,
        null,
        { timeout: 10000 },
      );

      // Drawer is still open in video view: Shift+S pauses autoSkip and Enter skips active ad segment.
      await page.keyboard.press("Shift+KeyS");
      await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "flash" && /已暂停自动跳过/.test(n.title),
        "Shift+S pause autoSkip while drawer open",
      );
      await setVideoTime(page, 175, { play: false });
      const segNoticeOpen = await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "segment",
        "segment notice in manual mode while drawer open",
      );
      assert.equal(segNoticeOpen.primaryText, "跳过广告↵");
      assert.equal(segNoticeOpen.secondaryText, "不是广告⌫");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= 250);
        },
        null,
        { timeout: 10000 },
      );
      assert.equal(
        await page.evaluate((id) => Boolean(document.getElementById(id)), panelId),
        true,
        "Drawer should remain open after pressing Enter to skip.",
      );
      assertions.push("drawer-open-enter-and-shift-s-work");

      // Escape still closes the open drawer cleanly.
      await page.keyboard.press("Escape");
      await page.waitForFunction((id) => !document.getElementById(id), panelId, {
        timeout: 10000,
      });

      // Seek back into segment 0 with drawer closed and verify Enter skips again.
      await setVideoTime(page, 175, { play: false });
      const segNotice = await waitForNotice(
        cdp,
        noticeId,
        (n) => n.card && n.mode === "segment",
        "segment notice in manual mode with drawer closed",
      );
      assert.equal(segNotice.primaryText, "跳过广告↵");
      assert.equal(segNotice.secondaryText, "不是广告⌫");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => {
          const video = document.querySelector(".bpx-player-container video");
          return Boolean(video && video.currentTime >= 250);
        },
        null,
        { timeout: 10000 },
      );
      assertions.push("enter-skips-active-segment");

      // 5. Typing inside an input box must suppress player shortcuts.
      await page.evaluate(() => {
        const input = document.createElement("input");
        input.id = "biliskip-e2e-editable-guard";
        input.style.cssText = "position:fixed;top:8px;left:8px;z-index:999999";
        document.body.append(input);
        input.focus();
      });
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+KeyS");
      await page.waitForTimeout(300);
      const inputNotice = await inspectNoticeViaCdp(cdp, noticeId);
      assert.equal(
        inputNotice.mode === "flash" && /自动跳过/.test(inputNotice.title || ""),
        false,
        "Shortcuts must not trigger while an input element is focused.",
      );
      await page.evaluate(() => {
        document.getElementById("biliskip-e2e-editable-guard")?.remove();
      });
      assertions.push("editable-input-suppresses-shortcuts");

      return { assertions };
    } finally {
      await cdp.detach().catch(() => {});
      await clearVideoCache(TARGET_BVID).catch(() => {});
      await resetSettings().catch(() => {});
    }
  },
};
