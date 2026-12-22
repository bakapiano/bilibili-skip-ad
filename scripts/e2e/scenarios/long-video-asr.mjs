import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../../../extension/lib/constants.js";
import { fromUrl } from "../../../extension/lib/core.js";
import { PET_DIALOGUE_VERSION } from "../../../extension/lib/pet-config.js";
import { MOCK_AD_RESULT, MOCK_ASR_TEXT } from "../mock-gateway-server.mjs";

const LONG_BVID = "BV1hK4y1b7TJ";
const LONG_AID = "882939610";
const WATCHLATER_URL = `https://www.bilibili.com/list/watchlater?oid=${LONG_AID}&bvid=${LONG_BVID}`;
const FALLBACK_VIDEO_URL = `https://www.bilibili.com/video/${LONG_BVID}/`;
const MAX_ALLOWED_RANGE_BYTES = 16 * 1024 * 1024;
const BOUNDED_RANGE_RE = /^bytes=(\d+)-(\d+)$/i;

/**
 * Intercepts BiliSkip's audio CDN fetches on extension targets (Chrome Offscreen & Tampermonkey
 * background) and enforces the strict post-2026-12-17 Bilibili CDN rules from Issue #15:
 * - Missing Range header -> HTTP 567 (Tencent COSOV overseas node behavior)
 * - Unbounded Range (bytes=0-) or chunk > 16 MiB -> HTTP 403 (Akamai node behavior)
 * - Valid bounded Range -> continues through to the real Bilibili CDN.
 */
async function installStrictAudioRangeGate(context) {
  const browser = context.browser();
  if (!browser || typeof browser.newBrowserCDPSession !== "function") {
    return {
      records: [],
      async dispose() {},
    };
  }
  const cdp = await browser.newBrowserCDPSession();
  const records = [];

  const inspectRangeHeader = (headers) => {
    const entry = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === "range");
    const raw = entry ? String(entry[1]).trim() : "";
    if (!raw) {
      return { ok: false, status: 567, reason: "missing-range", raw };
    }
    const match = raw.match(BOUNDED_RANGE_RE);
    if (!match) {
      return { ok: false, status: 403, reason: "unbounded-range", raw };
    }
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
      return { ok: false, status: 403, reason: "invalid-range", raw };
    }
    const span = end - start + 1;
    if (span > MAX_ALLOWED_RANGE_BYTES) {
      return { ok: false, status: 403, reason: "range-too-large", raw, span };
    }
    return { ok: true, status: 206, reason: "ok", raw, start, end, span };
  };

  // Attach to existing and future extension targets using dedicated Target.attachToTarget sessions.
  const sessionClients = new Map();
  const attachingTargets = new Set();
  const attachTarget = async (targetInfo) => {
    const targetId = targetInfo?.targetId;
    const url = targetInfo?.url || "";
    if (
      !targetId ||
      sessionClients.has(targetId) ||
      attachingTargets.has(targetId) ||
      !url.startsWith("chrome-extension://")
    ) {
      return;
    }
    attachingTargets.add(targetId);
    try {
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: false });
      sessionClients.set(targetId, sessionId);
      await cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({
          id: 1,
          method: "Fetch.enable",
          params: {
            patterns: [
              { urlPattern: "*bilivideo.com*.m4s*" },
              { urlPattern: "*bilivideo.cn*.m4s*" },
              { urlPattern: "*hdslb.com*.m4s*" },
            ],
          },
        }),
      });
    } catch {
      attachingTargets.delete(targetId);
    }
  };

  let nextMsgId = 10;
  cdp.on("Target.receivedMessageFromTarget", async ({ sessionId, message }) => {
    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed.method !== "Fetch.requestPaused") {
      return;
    }
    const params = parsed.params;
    const reqUrl = params.request?.url || "";
    const verdict = inspectRangeHeader(params.request?.headers);
    records.push({ url: reqUrl, ...verdict });
    const reply = verdict.ok
      ? {
          id: ++nextMsgId,
          method: "Fetch.continueRequest",
          params: { requestId: params.requestId },
        }
      : {
          id: ++nextMsgId,
          method: "Fetch.fulfillRequest",
          params: {
            requestId: params.requestId,
            responseCode: verdict.status,
            responsePhrase: verdict.status === 567 ? "Range Required" : "Forbidden",
            responseHeaders: [
              { name: "Content-Type", value: "text/plain" },
              { name: "Access-Control-Allow-Origin", value: "*" },
            ],
            body: Buffer.from(`CDN rejected audio request: ${verdict.reason}`).toString("base64"),
          },
        };
    console.log(
      `[range-gate] ${verdict.ok ? "ALLOW" : `REJECT ${verdict.status}`} (${verdict.reason}, Range="${verdict.raw || "<none>"}") ${reqUrl.slice(0, 90)}`,
    );
    await cdp
      .send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify(reply) })
      .catch((err) => {
        console.warn("[range-gate] reply failed:", err?.message || err);
      });
  });

  cdp.on("Target.targetCreated", ({ targetInfo }) => {
    void attachTarget(targetInfo);
  });
  cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
    void attachTarget(targetInfo);
  });

  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { targetInfos } = await cdp.send("Target.getTargets");
  for (const info of targetInfos || []) {
    await attachTarget(info);
  }

  return {
    records,
    async dispose() {
      for (const sessionId of sessionClients.values()) {
        await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
      sessionClients.clear();
      await cdp.detach().catch(() => {});
    },
  };
}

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

function hasAttr(node, name) {
  if (!Array.isArray(node?.attributes)) {
    return false;
  }
  for (let i = 0; i < node.attributes.length; i += 2) {
    if (node.attributes[i] === name) {
      return true;
    }
  }
  return false;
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

function findNodeById(node, targetId) {
  if (!node) {
    return null;
  }
  if (node.nodeType === 1 && getAttr(node, "id") === targetId) {
    return node;
  }
  for (const child of node.children || []) {
    const found = findNodeById(child, targetId);
    if (found) {
      return found;
    }
  }
  for (const sr of node.shadowRoots || []) {
    const found = findNodeById(sr, targetId);
    if (found) {
      return found;
    }
  }
  return null;
}

async function inspectDrawerViaCdp(cdp, panelId) {
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const host = findNodeById(root, panelId);
    const shadow = host?.shadowRoots?.[0] || null;
    if (!shadow) {
      return { open: false, status: "", analyzeText: "", analyzeDisabled: true, analyzeNode: null };
    }
    const statusNode = findNodeById(shadow, "status");
    const analyzeNode = findNodeById(shadow, "analyze");
    return {
      open: true,
      status: collectText(statusNode),
      analyzeText: collectText(analyzeNode),
      analyzeDisabled:
        !analyzeNode || hasAttr(analyzeNode, "disabled") || hasAttr(analyzeNode, "hidden"),
      analyzeNode,
    };
  } catch {
    return { open: false, status: "", analyzeText: "", analyzeDisabled: true, analyzeNode: null };
  }
}

async function clickDrawerAnalyze(page, cdp, panelId, target) {
  const drawer = await inspectDrawerViaCdp(cdp, panelId);
  assert.ok(
    drawer.open && drawer.analyzeNode && !drawer.analyzeDisabled,
    `[${target}][long-video-asr] Enabled #analyze button not found in drawer (open=${drawer.open}, disabled=${drawer.analyzeDisabled}, text="${drawer.analyzeText}", status="${drawer.status}")`,
  );
  const { backendNodeId } = drawer.analyzeNode;
  await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId });
  const quad = model.content;
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  await page.mouse.click(x, y);
  return drawer.analyzeText;
}

export const longVideoAsrScenario = {
  id: "long-video-asr",
  title: "长视频（718s 无字幕）稍后再看入口真实音频拉取、转写、分析、标记与本地缓存复用",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const {
      target,
      page,
      rootId,
      panelId,
      mockServer,
      waitForBiliSkipReady,
      applySettings,
      clearVideoCache,
      resetSettings,
      report,
      options,
    } = ctx;
    assert.ok(mockServer, `[${target}][long-video-asr] Requires local mockServer for LLM.`);

    const asrMode = options.asrMode || "api";
    const asrUrl = options.asrUrl || mockServer.baseUrl;
    const asrModel = options.asrModel || "Qwen/Qwen3-ASR-0.6B";
    const asrConcurrency = options.asrConcurrency || 4;
    const usingMockAsr = asrMode === "api" && asrUrl === mockServer.baseUrl;
    const assertions = [];

    const runSettings = {
      ...DEFAULT_SETTINGS,
      autoSkip: true,
      autoAnalyze: false,
      consent: true,
      sharedRead: asrMode !== "local",
      sharedUpload: false,
      autoUpload: false,
      asrUpload: false,
      asrEnabled: true,
      asrProvider: asrMode,
      asrApiUrl: asrMode === "api" ? asrUrl : "",
      asrApiProtocol: "openai_audio",
      asrApiModel: asrMode === "api" ? asrModel : "",
      asrApiNoKey: true,
      asrConcurrency,
      modelProvider: "compatible",
      gatewayUrl: mockServer.baseUrl,
      gatewayModel: "mock-chat-model",
      gatewayProtocol: "openai",
      gatewayNoKey: true,
      gatewayEndpoint: "",
      petDialogueVersion: PET_DIALOGUE_VERSION,
    };

    const uploadBlockedRequests = [];
    const onRequest = (request) => {
      try {
        const u = new URL(request.url());
        if (
          request.method() === "POST" &&
          u.hostname === "biliskipad.bakapiano.com" &&
          u.pathname.startsWith("/v2/segments")
        ) {
          uploadBlockedRequests.push(request.url());
        }
      } catch {
        // Ignore non-HTTP URLs.
      }
    };
    ctx.context.on("request", onRequest);
    const cdp = await ctx.context.newCDPSession(page);
    const rangeGate = await installStrictAudioRangeGate(ctx.context);

    try {
      // 1. Clear local cache for BV1hK4y1b7TJ and apply isolated zero-upload ASR + mock LLM settings.
      await clearVideoCache(LONG_BVID);
      await applySettings(runSettings);
      mockServer.reset();
      if (asrMode === "local") {
        // Real SenseVoice cues are ~2-4s each; span cues 2..12 so the mock ad block exceeds the
        // minimum ad duration threshold during local WASM E2E runs.
        mockServer.setBehavior({
          adResult: {
            ...MOCK_AD_RESULT,
            blocks: MOCK_AD_RESULT.blocks.map((block) => ({ ...block, start: 2, end: 12 })),
          },
        });
      }

      // 2. Open watchlater URL; fall back cleanly to /video/BV1hK4y1b7TJ/ if guest or not in watchlater list.
      console.log(
        `[${target}][long-video-asr] Opening ${WATCHLATER_URL} (mode=${asrMode}, url=${asrMode === "api" ? asrUrl : "local-wasm"}, model=${asrMode === "api" ? asrModel : "sensevoice"}, concurrency=${asrConcurrency}) ...`,
      );
      await page.goto(WATCHLATER_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(3500);

      const initialState = await page
        .evaluate(() => {
          const video = document.querySelector(".bpx-player-container video");
          return {
            url: location.href,
            hasContainer: Boolean(document.querySelector(".bpx-player-container")),
            hasVideo: Boolean(video),
            duration: Number.isFinite(video?.duration) ? video.duration : 0,
          };
        })
        .catch(() => ({ url: page.url(), hasContainer: false, hasVideo: false, duration: 0 }));

      const landedIdentity = fromUrl(initialState.url);
      const hitWatchlater =
        initialState.url.includes("/list/watchlater") &&
        landedIdentity?.bvid === LONG_BVID &&
        initialState.hasVideo &&
        initialState.duration > 600;

      if (hitWatchlater) {
        console.log(
          `[${target}][long-video-asr] Stayed on /list/watchlater for ${LONG_BVID} (duration=${Math.round(initialState.duration)}s).`,
        );
        assertions.push("watchlater-url-hit");
      } else {
        console.log(
          `[${target}][long-video-asr] Watchlater landed on ${initialState.url} (duration=${Math.round(initialState.duration)}s); falling back to ${FALLBACK_VIDEO_URL}.`,
        );
        await page.goto(FALLBACK_VIDEO_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
        assertions.push("watchlater-fallback-to-video");
      }

      // Wait for BiliSkip mount & player button on BV1hK4y1b7TJ:p1.
      await waitForBiliSkipReady(page, rootId);
      await page.waitForFunction(
        (id) =>
          document.getElementById(id)?.dataset.video === "BV1hK4y1b7TJ:p1" &&
          Boolean(document.querySelector(".biliskip-player-button")),
        rootId,
        { timeout: 25000 },
      );

      // 3. Trigger full transcription + analysis via real UI drawer click.
      const pipelineStarted = Date.now();
      await page.locator(".biliskip-player-button").click();
      await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
        timeout: 10000,
      });

      const analyzeReadyDeadline = Date.now() + 20000;
      while (Date.now() < analyzeReadyDeadline) {
        const drawer = await inspectDrawerViaCdp(cdp, panelId);
        if (drawer.open && drawer.analyzeText && !drawer.analyzeDisabled) {
          break;
        }
        await page.waitForTimeout(150);
      }

      const clickedLabel = await clickDrawerAnalyze(page, cdp, panelId, target);
      console.log(`[${target}][long-video-asr] Clicked #analyze ("${clickedLabel}") ...`);

      // Wait for transcription + mock LLM analysis to complete (up to 18 min for 718s WASM).
      const waitTimeoutMs = asrMode === "local" ? 1080_000 : 300_000;
      const deadline = Date.now() + waitTimeoutMs;
      let lastLogAt = 0;
      let finalDataset = null;
      while (Date.now() < deadline) {
        const snapshot = await page.evaluate((id) => {
          const root = document.getElementById(id);
          return root ? { ...root.dataset } : null;
        }, rootId);
        if (snapshot?.state === "ready" && snapshot?.video === `${LONG_BVID}:p1`) {
          finalDataset = snapshot;
          break;
        }
        if (snapshot?.state === "error") {
          const drawer = await inspectDrawerViaCdp(cdp, panelId);
          throw new Error(
            `[${target}][long-video-asr] Pipeline failed with errorCode=${snapshot.errorCode || "unknown"} status="${drawer.status}"`,
          );
        }
        if (Date.now() - lastLogAt >= 10000) {
          lastLogAt = Date.now();
          const drawer = await inspectDrawerViaCdp(cdp, panelId);
          const asrOkCount = mockServer.requests.filter(
            (r) => r.path === "/v1/audio/transcriptions" && r.status === 200,
          ).length;
          console.log(
            `[${target}][long-video-asr] Progress (${Math.round((Date.now() - pipelineStarted) / 1000)}s): state=${snapshot?.state || "-"} status="${drawer.status}" mockAsrChunks=${asrOkCount}`,
          );
        }
        await page.waitForTimeout(500);
      }

      const pipelineElapsedMs = Date.now() - pipelineStarted;
      assert.ok(
        finalDataset,
        `[${target}][long-video-asr] Timed out after ${Math.round(waitTimeoutMs / 1000)}s waiting for ready state.`,
      );

      // Close drawer if still open, then wait for timeline markers to render.
      await page.keyboard.press("Escape").catch(() => {});
      await page
        .waitForFunction(
          () => document.querySelectorAll(".biliskip-native-marker").length > 0,
          null,
          {
            timeout: 15000,
          },
        )
        .catch(() => {});

      const readyDom = await page.evaluate((id) => {
        const root = document.getElementById(id);
        return {
          url: location.href,
          dataset: root ? { ...root.dataset } : null,
          markerCount: document.querySelectorAll(".biliskip-native-marker").length,
          hasPlayerButton: Boolean(document.querySelector(".biliskip-player-button")),
        };
      }, rootId);

      // 4. Core assertions.
      assert.equal(readyDom.dataset?.state, "ready", `[${target}] Expected ready state`);
      assert.equal(readyDom.dataset?.video, `${LONG_BVID}:p1`);
      assert.ok(readyDom.markerCount > 0, `[${target}] Expected gold timeline markers > 0`);
      assert.equal(readyDom.hasPlayerButton, true);
      assert.equal(
        uploadBlockedRequests.length,
        0,
        `[${target}] Unexpected upload to shared cache: ${uploadBlockedRequests.join(", ")}`,
      );
      if (!options.allowModel) {
        assert.equal(report.modelRequests, 0, `[${target}] Unexpected paid DeepSeek API call.`);
      }
      assert.equal(report.biliskipErrors.length, 0, `[${target}] BiliSkip pageerror detected.`);
      assertions.push("long-video-ready-and-markers");

      assert.ok(
        rangeGate.records.length >= 1,
        `[${target}] Expected strict CDN Range gate to observe >= 1 audio .m4s request, got 0.`,
      );
      assert.equal(
        rangeGate.records.every((entry) => entry.ok),
        true,
        `[${target}] Strict CDN Range gate rejected audio request(s): ${JSON.stringify(rangeGate.records)}`,
      );
      assertions.push("audio-bounded-range-verified");

      const llmReqs = mockServer.requests.filter(
        (req) => req.kind === "chat_llm" && req.status === 200,
      );
      assert.ok(llmReqs.length >= 1, `[${target}] Expected mock LLM to receive analysis request.`);
      const llmUserText = llmReqs[0].userText || "";
      assert.ok(
        llmUserText.length > 200,
        `[${target}] Expected non-trivial transcript sent to mock LLM, got ${llmUserText.length} chars.`,
      );

      let asrChunkCount = 0;
      let totalWavBytes = 0;
      if (usingMockAsr) {
        const asrReqs = mockServer.requests.filter(
          (req) => req.path === "/v1/audio/transcriptions" && req.status === 200,
        );
        asrChunkCount = asrReqs.length;
        totalWavBytes = asrReqs.reduce((sum, req) => sum + (req.wavBytes || 0), 0);
        assert.ok(
          asrChunkCount >= 20,
          `[${target}] Expected >= 20 valid WAV chunks for 718s audio, got ${asrChunkCount}.`,
        );
        assert.equal(
          asrReqs.every((req) => req.wavValid === true),
          true,
          `[${target}] Found invalid WAV chunk in mock ASR requests.`,
        );
        assert.ok(
          totalWavBytes >= 15_000_000,
          `[${target}] Expected >= 15,000,000 WAV bytes for 718s PCM, got ${totalWavBytes}.`,
        );
        assert.ok(
          llmUserText.includes(MOCK_ASR_TEXT),
          `[${target}] Expected mock LLM userText to contain transcribed ASR text.`,
        );
        assertions.push("mock-asr-chunks-and-wav-bytes-verified");
      } else {
        // Real WASM SenseVoice or real GPU vLLM: verify real multi-line Chinese transcript reached LLM.
        const cueLineCount = llmUserText.split("\n").filter((line) => /^\d+\|/.test(line)).length;
        assert.ok(
          cueLineCount >= 20,
          `[${target}] Expected >= 20 transcribed cue lines for 718s video, got ${cueLineCount} (${llmUserText.length} chars).`,
        );
        assertions.push(
          asrMode === "local"
            ? "local-wasm-transcript-verified"
            : "external-asr-transcript-verified",
        );
      }

      // 5. Reload and verify local-cache hit with ZERO new ASR or LLM requests.
      mockServer.reset();
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      await page
        .waitForFunction(
          (id) =>
            document.getElementById(id)?.dataset.state === "ready" &&
            document.querySelectorAll(".biliskip-native-marker").length > 0,
          rootId,
          { timeout: 20000 },
        )
        .catch(() => {});
      const reloaded = await waitForBiliSkipReady(page, rootId);
      assert.equal(
        reloaded.dataset?.state,
        "ready",
        `[${target}] Reload did not reach ready (${JSON.stringify(reloaded.dataset)}).`,
      );
      assert.equal(
        reloaded.dataset?.cacheSource,
        "local-cache",
        `[${target}] Expected reload to hit local-cache, got ${reloaded.dataset?.cacheSource}.`,
      );
      assert.ok(reloaded.markerCount > 0, `[${target}] Expected markers after reload.`);
      const postReloadCalls = mockServer.requests.filter(
        (req) => req.path === "/v1/audio/transcriptions" || req.kind === "chat_llm",
      );
      assert.equal(
        postReloadCalls.length,
        0,
        `[${target}] Reload unexpectedly triggered ${postReloadCalls.length} ASR/LLM request(s).`,
      );
      assertions.push("reload-local-cache-zero-retranscribe");

      const metrics = {
        bvid: LONG_BVID,
        asrMode,
        asrUrl: asrMode === "api" ? asrUrl : "local-wasm",
        asrModel: asrMode === "api" ? asrModel : "sensevoice-int8",
        asrConcurrency,
        hitWatchlater,
        pipelineElapsedMs,
        markerCount: readyDom.markerCount,
        asrChunkCount,
        totalWavBytes,
        llmPromptChars: llmUserText.length,
      };
      console.log(`[${target}][long-video-asr] Metrics: ${JSON.stringify(metrics)}`);
      return { assertions, metrics };
    } finally {
      await rangeGate.dispose().catch(() => {});
      await cdp.detach().catch(() => {});
      ctx.context.off("request", onRequest);
      await clearVideoCache(LONG_BVID).catch(() => {});
      await resetSettings().catch(() => {});
    }
  },
};
