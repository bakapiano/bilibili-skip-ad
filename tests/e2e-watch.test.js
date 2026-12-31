import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  acquirePauseLock,
  getDevControlPaths,
  getDevControlStatus,
  isLockExpired,
  parseControlArgs,
  readActivePauseLocks,
  readReloadTrigger,
  releasePauseLock,
  runDevControlCli,
  sanitizeOwnerName,
  triggerDevReload,
  writeReloadTrigger,
} from "../scripts/dev-control.mjs";
import { SCENARIO_IDS, selectScenarios } from "../scripts/e2e/scenarios/index.mjs";
import {
  bilibiliCookieFingerprint,
  classifyChangedFile,
  createDevControlCoordinator,
  createReloadScheduler,
  decodeTampermonkeyValue,
  encodeTampermonkeyValue,
  hasBilibiliLoginCookie,
  normalizeSharedConfig,
  parseArgs,
  pickActivePage,
  reloadChromeSession,
  reloadUnpackedChromeExtension,
  resolveChromiumExecutablePath,
  resolveSharedConfigUpdate,
  sanitizeDevLogText,
  selectStaleE2ePids,
} from "../scripts/e2e-browser.mjs";

test("parseArgs enables dev, watch, replace, noConfig and allowModel flags", () => {
  const opts = parseArgs([
    "--dev",
    "--watch",
    "--replace",
    "--no-config",
    "--allow-model",
    "--target=chrome",
    "--video=BV1pikzzgEGm",
  ]);
  assert.equal(opts.dev, true);
  assert.equal(opts.watch, true);
  assert.equal(opts.replace, true);
  assert.equal(opts.noConfig, true);
  assert.equal(opts.allowModel, true);
  assert.equal(opts.keepOpen, true);
  assert.equal(opts.headless, false);
  assert.equal(opts.target, "chrome");
  assert.deepEqual(opts.videos, ["BV1pikzzgEGm"]);
});

test("selectStaleE2ePids isolates dev processes from e2e processes and personal Chrome", () => {
  const processes = [
    { pid: 100, name: "node.exe", commandLine: "node scripts/e2e-browser.mjs --dev --watch" },
    { pid: 101, name: "node.exe", commandLine: "node scripts/e2e-browser.mjs --dev --watch" },
    { pid: 102, name: "node.exe", commandLine: "node scripts/e2e-browser.mjs --keep-open" },
    { pid: 103, name: "node.exe", commandLine: "node scripts/e2e-browser.mjs --dev --replace" },
    {
      pid: 200,
      name: "chrome.exe",
      commandLine:
        "chrome.exe --user-data-dir=E:\\bilibili-skip-ad\\.runtime\\e2e\\profiles\\chrome-ext",
    },
    {
      pid: 201,
      name: "chrome.exe",
      commandLine:
        "chrome.exe --user-data-dir=C:\\Users\\Administrator\\AppData\\Local\\Google\\Chrome\\User Data",
    },
    {
      pid: 202,
      name: "chrome.exe",
      commandLine:
        "chrome.exe --user-data-dir=E:\\bilibili-skip-ad\\.runtime\\dev\\profiles\\chrome-ext",
    },
    { pid: 300, name: "node.exe", commandLine: "node server/index.js" },
  ];

  const devPids = selectStaleE2ePids(processes, {
    selfPid: 100,
    parentPid: 101,
    profileRoot: "E:\\bilibili-skip-ad\\.runtime\\dev\\profiles",
    devMode: true,
  });
  assert.deepEqual(devPids, [103, 202]);

  const e2ePids = selectStaleE2ePids(processes, {
    selfPid: 100,
    parentPid: 101,
    profileRoot: "E:\\bilibili-skip-ad\\.runtime\\e2e\\profiles",
    devMode: false,
  });
  assert.deepEqual(e2ePids, [102, 200]);
});

test("normalizeSharedConfig and resolveSharedConfigUpdate sync changes from either window", () => {
  assert.equal(normalizeSharedConfig({}), null);

  const baseline = normalizeSharedConfig({
    settings: {
      autoSkip: false,
      modelProvider: "compatible",
      gatewayUrl: "http://127.0.0.1:7863/v1",
    },
    gatewaySecret: { base: "http://127.0.0.1:7863/v1", key: "k1" },
    sharedToken: "tok",
    sharedTokenOrigin: "https://biliskipad.bakapiano.com",
  });
  assert.ok(baseline);

  assert.equal(resolveSharedConfigUpdate(baseline, baseline, baseline), null);

  const usChanged = {
    ...baseline,
    settings: { ...baseline.settings, autoSkip: true },
    sharedToken: "",
    sharedTokenOrigin: "",
  };
  const fromUs = resolveSharedConfigUpdate(baseline, baseline, usChanged);
  assert.ok(fromUs);
  assert.equal(fromUs.source, "userscript");
  assert.equal(fromUs.config.settings.autoSkip, true);
  assert.equal(fromUs.config.sharedToken, "tok");

  const chromeChanged = {
    ...baseline,
    settings: { ...baseline.settings, gatewayModel: "workbyyd-model" },
  };
  const fromChrome = resolveSharedConfigUpdate(baseline, chromeChanged, baseline);
  assert.ok(fromChrome);
  assert.equal(fromChrome.source, "chrome");
  assert.equal(fromChrome.config.settings.gatewayModel, "workbyyd-model");
});

test("parseArgs preserves non-watch defaults for --headless and --keep-open", () => {
  const headless = parseArgs(["--headless"]);
  assert.equal(headless.watch, false);
  assert.equal(headless.headless, true);
  assert.equal(headless.keepOpen, false);

  const preview = parseArgs(["--keep-open"]);
  assert.equal(preview.watch, false);
  assert.equal(preview.keepOpen, true);
  assert.equal(preview.headless, false);
});

test("classifyChangedFile maps extension, UI asset, userscript and ignored files", () => {
  const extScript = classifyChangedFile("extension\\pet.js");
  assert.ok(extScript);
  assert.equal(extScript.file, "extension/pet.js");
  assert.equal(extScript.rebuildUi, false);
  assert.deepEqual([...extScript.targets].sort(), ["chrome", "userscript"]);

  const uiCss = classifyChangedFile("extension/player-panel.css");
  assert.ok(uiCss);
  assert.equal(uiCss.rebuildUi, true);
  assert.deepEqual([...uiCss.targets].sort(), ["chrome", "userscript"]);

  const sectionSvg = classifyChangedFile("extension/icons/section-pet.svg");
  assert.ok(sectionSvg);
  assert.equal(sectionSvg.rebuildUi, true);

  const sharedPreactUi = classifyChangedFile("src/ui/settings/SettingsApp.tsx");
  assert.ok(sharedPreactUi);
  assert.equal(sharedPreactUi.rebuildUi, true);
  assert.deepEqual([...sharedPreactUi.targets].sort(), ["chrome", "userscript"]);

  const userscriptFile = classifyChangedFile("src/adapters/userscript/main.ts");
  assert.ok(userscriptFile);
  assert.equal(userscriptFile.rebuildUi, false);
  assert.deepEqual([...userscriptFile.targets], ["userscript"]);

  const srcCoreFile = classifyChangedFile("src/core/service.ts");
  assert.ok(srcCoreFile);
  assert.equal(srcCoreFile.rebuildExtension, true);
  assert.equal(srcCoreFile.rebuildUi, false);
  assert.deepEqual([...srcCoreFile.targets].sort(), ["chrome", "userscript"]);

  const srcUiFile = classifyChangedFile("src/ui/settings/SettingsApp.tsx");
  assert.ok(srcUiFile);
  assert.equal(srcUiFile.rebuildExtension, true);
  assert.equal(srcUiFile.rebuildUi, true);
  assert.deepEqual([...srcUiFile.targets].sort(), ["chrome", "userscript"]);

  const srcUserscriptFile = classifyChangedFile("src/adapters/userscript/runtime.ts");
  assert.ok(srcUserscriptFile);
  assert.equal(srcUserscriptFile.rebuildExtension, false);
  assert.equal(srcUserscriptFile.rebuildUi, false);
  assert.deepEqual([...srcUserscriptFile.targets], ["userscript"]);

  // Legacy ui/ and userscript/*.js sources were retired in favor of src/.
  assert.equal(classifyChangedFile("ui/settings-app.jsx"), null);
  assert.equal(classifyChangedFile("userscript/main.js"), null);
  assert.equal(classifyChangedFile("extension/settings-ui.js"), null);
  assert.equal(classifyChangedFile("extension/panel-ui.js"), null);
  assert.equal(classifyChangedFile("extension/asr/vendor/onnx.wasm"), null);
  assert.equal(classifyChangedFile("extension/pet.js.tmp"), null);
  assert.equal(classifyChangedFile("extension/pet.js.swp"), null);
  assert.equal(classifyChangedFile("docs/README.md"), null);
});

test("createReloadScheduler debounces bursts, serializes mid-flight edits and survives errors", async () => {
  const batches = [];
  const errors = [];
  let releaseFirst = null;

  const scheduler = createReloadScheduler({
    delayMs: 25,
    onReload: async (batch) => {
      batches.push(batch);
      if (batches.length === 1) {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
      } else if (batches.length === 2) {
        throw new Error("simulated syntax error");
      }
    },
    onError: (error) => {
      errors.push(error.message);
    },
  });

  scheduler.schedule({
    file: "extension/pet.js",
    rebuildUi: false,
    targets: new Set(["chrome", "userscript"]),
  });
  scheduler.schedule({
    file: "extension/player-panel.css",
    rebuildUi: true,
    targets: new Set(["chrome", "userscript"]),
  });

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(batches.length, 1);
  assert.equal(batches[0].rebuildUi, true);
  assert.deepEqual(batches[0].files.sort(), ["extension/pet.js", "extension/player-panel.css"]);

  // Schedule another edit while the first reload is still running.
  scheduler.schedule({
    file: "src/adapters/userscript/main.ts",
    rebuildUi: false,
    targets: new Set(["userscript"]),
  });
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(batches.length, 1);

  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(batches.length, 2);
  assert.deepEqual([...batches[1].targets], ["userscript"]);
  assert.deepEqual(errors, ["simulated syntax error"]);

  // Watcher still works cleanly after an error.
  await scheduler.flushNow({
    file: "manual",
    rebuildUi: false,
    targets: new Set(["chrome"]),
  });
  assert.equal(batches.length, 3);
  assert.deepEqual([...batches[2].targets], ["chrome"]);
  scheduler.dispose();
});

test("hasBilibiliLoginCookie detects non-empty SESSDATA cookies only", () => {
  assert.equal(hasBilibiliLoginCookie([]), false);
  assert.equal(hasBilibiliLoginCookie([{ name: "buvid3", value: "abc" }]), false);
  assert.equal(hasBilibiliLoginCookie([{ name: "SESSDATA", value: "" }]), false);
  assert.equal(hasBilibiliLoginCookie([{ name: "SESSDATA", value: "token" }]), true);
});

test("encodeTampermonkeyValue and decodeTampermonkeyValue round-trip objects and strings", () => {
  const settings = { sharedRead: false, gatewayUrl: "http://127.0.0.1:7863/v1" };
  const encodedObj = encodeTampermonkeyValue(settings);
  assert.equal(encodedObj.startsWith("o{"), true);
  assert.deepEqual(decodeTampermonkeyValue(encodedObj), settings);

  const encodedStr = encodeTampermonkeyValue("sk-demo-key");
  assert.equal(encodedStr, "ssk-demo-key");
  assert.equal(decodeTampermonkeyValue(encodedStr), "sk-demo-key");
});

test("pickActivePage prefers open Bilibili video tabs and skips closed or internal pages", () => {
  const page = (url, closed = false) => ({ url: () => url, isClosed: () => closed });
  const chosen = pickActivePage([
    page("https://www.bilibili.com/video/BV1old/", true),
    page("chrome://extensions/"),
    page("https://www.bilibili.com/"),
    page("https://www.bilibili.com/video/BV1new/"),
    page("chrome-extension://abc/options.html"),
  ]);
  assert.equal(chosen.url(), "https://www.bilibili.com/video/BV1new/");
});

test("sanitizeDevLogText redacts Bearer tokens, API keys and cookie secrets", () => {
  const raw = "Authorization: Bearer abc123.xyz key=secret999 sk-test12345678 SESSDATA=mycookie";
  const cleaned = sanitizeDevLogText(raw);
  assert.equal(cleaned.includes("abc123"), false);
  assert.equal(cleaned.includes("secret999"), false);
  assert.equal(cleaned.includes("sk-test12345678"), false);
  assert.equal(cleaned.includes("mycookie"), false);
});

test("bilibiliCookieFingerprint tracks auth cookies deterministically", () => {
  const fp1 = bilibiliCookieFingerprint([
    { name: "SESSDATA", value: "a" },
    { name: "bili_jct", value: "b" },
    { name: "other", value: "1" },
  ]);
  const fp2 = bilibiliCookieFingerprint([
    { name: "bili_jct", value: "b" },
    { name: "SESSDATA", value: "a" },
    { name: "other", value: "2" },
  ]);
  assert.equal(fp1, fp2);
});

async function withTempDevDir(callback) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "biliskip-dev-ctrl-"));
  try {
    return await callback(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("pause locks enforce TTL expiry and automatically prune expired files", async () => {
  await withTempDevDir(async (devDir) => {
    const t0 = Date.parse("2026-12-06T12:00:00.000Z");
    assert.equal(sanitizeOwnerName("../weird owner/1"), "-weird-owner-1");
    assert.equal(isLockExpired({ expiresAt: "2026-12-06T12:00:00.000Z" }, t0), true);
    assert.equal(isLockExpired({ expiresAt: "2026-12-06T12:00:01.000Z" }, t0), false);

    const created = await acquirePauseLock({
      devDir,
      owner: "agent-alpha",
      ttlSeconds: 60,
      reason: "editing ui",
      pid: 4242,
      now: t0,
    });
    assert.equal(created.paused, true);
    assert.equal(created.lock.owner, "agent-alpha");
    assert.equal(created.lock.pid, 4242);
    assert.equal(created.lock.reason, "editing ui");
    assert.equal(created.lock.createdAt, "2026-12-06T12:00:00.000Z");
    assert.equal(created.lock.expiresAt, "2026-12-06T12:01:00.000Z");

    const beforeExpiry = await readActivePauseLocks({ devDir, now: t0 + 30_000, prune: true });
    assert.equal(beforeExpiry.length, 1);
    assert.equal(beforeExpiry[0].owner, "agent-alpha");

    const afterExpiry = await readActivePauseLocks({ devDir, now: t0 + 61_000, prune: true });
    assert.equal(afterExpiry.length, 0);

    const { locksDir } = getDevControlPaths(devDir);
    const remainingFiles = await readdir(locksDir);
    assert.deepEqual(remainingFiles, []);
  });
});

test("multi-owner pause locks stay paused until the last lock is released", async () => {
  await withTempDevDir(async (devDir) => {
    const t0 = Date.parse("2026-12-06T12:00:00.000Z");
    await acquirePauseLock({ devDir, owner: "agent-a", ttlSeconds: 1800, now: t0 });
    await acquirePauseLock({ devDir, owner: "agent-b", ttlSeconds: 1800, now: t0 + 1000 });

    // Releasing agent-a via reload must NOT write reload-trigger.json while agent-b holds a lock.
    const firstReload = await triggerDevReload({
      devDir,
      owner: "agent-a",
      reason: "agent-a done",
      now: t0 + 2000,
    });
    assert.equal(firstReload.removed, true);
    assert.deepEqual(firstReload.removedOwners, ["agent-a"]);
    assert.equal(firstReload.paused, true);
    assert.equal(firstReload.triggered, false);
    assert.equal(await readReloadTrigger({ devDir }), null);

    // Releasing the last owner (agent-b) writes reload-trigger.json and resumes.
    const finalReload = await triggerDevReload({
      devDir,
      owner: "agent-b",
      reason: "all done",
      now: t0 + 3000,
    });
    assert.equal(finalReload.removed, true);
    assert.equal(finalReload.paused, false);
    assert.equal(finalReload.triggered, true);
    assert.equal(finalReload.trigger.reason, "all done");

    const triggerOnDisk = await readReloadTrigger({ devDir });
    assert.equal(triggerOnDisk.id, finalReload.trigger.id);

    // Releasing --all clears multiple concurrent owners at once.
    await acquirePauseLock({ devDir, owner: "agent-c", ttlSeconds: 1800, now: t0 + 4000 });
    await acquirePauseLock({ devDir, owner: "agent-d", ttlSeconds: 1800, now: t0 + 4000 });
    const releasedAll = await releasePauseLock({ devDir, all: true, now: t0 + 5000 });
    assert.equal(releasedAll.paused, false);
    assert.deepEqual(releasedAll.removedOwners, ["agent-c", "agent-d"]);
  });
});

test("createReloadScheduler queues edits while paused and flushes once merged on resume", async () => {
  const batches = [];
  const scheduler = createReloadScheduler({
    delayMs: 20,
    initialPaused: true,
    onReload: async (batch) => {
      batches.push(batch);
    },
  });

  scheduler.schedule({
    file: "extension/pet.js",
    rebuildUi: false,
    targets: new Set(["chrome", "userscript"]),
  });
  scheduler.schedule({
    file: "extension/player-panel.css",
    rebuildUi: true,
    targets: new Set(["chrome", "userscript"]),
  });
  scheduler.schedule({
    file: "src/adapters/userscript/main.ts",
    rebuildUi: false,
    targets: new Set(["userscript"]),
  });

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(batches.length, 0);
  assert.equal(scheduler.getQueuedCount(), 3);

  // One-shot forced flush works while staying paused for subsequent edits.
  await scheduler.flushNow(
    {
      file: "manual-reload",
      rebuildUi: true,
      targets: new Set(["chrome"]),
    },
    { force: true },
  );
  assert.equal(batches.length, 1);
  assert.equal(scheduler.isPaused(), true);
  assert.equal(scheduler.getQueuedCount(), 0);
  assert.deepEqual(batches[0].files.sort(), [
    "extension/pet.js",
    "extension/player-panel.css",
    "manual-reload",
    "src/adapters/userscript/main.ts",
  ]);

  // Queue again while still paused, then unpause -> single merged flush.
  scheduler.schedule({
    file: "src/ui/settings/SettingsApp.tsx",
    rebuildUi: true,
    targets: new Set(["chrome", "userscript"]),
  });
  scheduler.schedule({
    file: "extension/background.js",
    rebuildUi: false,
    targets: new Set(["chrome", "userscript"]),
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(batches.length, 1);
  assert.equal(scheduler.getQueuedCount(), 2);

  await scheduler.setPaused(false);
  assert.equal(batches.length, 2);
  assert.equal(scheduler.getQueuedCount(), 0);
  assert.equal(batches[1].rebuildUi, true);
  assert.deepEqual(batches[1].files.sort(), [
    "extension/background.js",
    "src/ui/settings/SettingsApp.tsx",
  ]);
  scheduler.dispose();
});

test("createDevControlCoordinator handles multi-owner locks, TTL expiry, reload-trigger and manual pause", async () => {
  await withTempDevDir(async (devDir) => {
    let clock = Date.parse("2026-12-06T12:00:00.000Z");
    const batches = [];
    const logs = [];
    const snapshots = [];

    // Write a stale trigger before startup; init() must ignore it.
    await writeReloadTrigger({ devDir, id: "stale-trigger", reason: "old", now: clock - 10_000 });

    const scheduler = createReloadScheduler({
      delayMs: 25,
      onReload: async (batch) => {
        batches.push(batch);
      },
    });
    const coordinator = createDevControlCoordinator({
      devDir,
      scheduler,
      getActiveTargets: () => ["chrome", "userscript"],
      now: () => clock,
      onStateChange: (snapshot) => snapshots.push(snapshot),
      onLog: (line) => logs.push(line),
    });

    await coordinator.init();
    assert.equal(batches.length, 0);
    assert.equal(coordinator.getSnapshot().reloadPaused, false);

    // Acquire two concurrent locks -> edits accumulate without reloading.
    await acquirePauseLock({ devDir, owner: "worker-1", ttlSeconds: 30, now: clock });
    await acquirePauseLock({ devDir, owner: "worker-2", ttlSeconds: 60, now: clock });
    await coordinator.sync();
    assert.equal(coordinator.getSnapshot().reloadPaused, true);
    assert.deepEqual(coordinator.getSnapshot().pauseOwners, ["worker-1", "worker-2"]);

    scheduler.schedule({
      file: "extension/pet.js",
      rebuildUi: false,
      targets: new Set(["chrome", "userscript"]),
    });
    scheduler.schedule({
      file: "src/ui/settings/SettingsApp.tsx",
      rebuildUi: true,
      targets: new Set(["chrome", "userscript"]),
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(batches.length, 0);

    // Advance past worker-1 TTL only; worker-2 is still active -> no flush yet.
    clock += 35_000;
    await coordinator.sync();
    assert.equal(coordinator.getSnapshot().reloadPaused, true);
    assert.deepEqual(coordinator.getSnapshot().pauseOwners, ["worker-2"]);
    assert.equal(batches.length, 0);

    // Advance past worker-2 TTL -> expired lock pruned & single merged flush runs.
    clock += 35_000;
    await coordinator.sync();
    assert.equal(coordinator.getSnapshot().reloadPaused, false);
    assert.deepEqual(coordinator.getSnapshot().pauseOwners, []);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].rebuildUi, true);
    assert.deepEqual(batches[0].files.sort(), [
      "extension/pet.js",
      "src/ui/settings/SettingsApp.tsx",
    ]);

    // Reload trigger with NO queued files triggers a full rebuild + reload of open sessions.
    await writeReloadTrigger({ devDir, id: "trig-empty", reason: "verify-passed", now: clock });
    await coordinator.sync();
    assert.equal(batches.length, 2);
    assert.equal(batches[1].rebuildUi, true);
    assert.deepEqual([...batches[1].targets].sort(), ["chrome", "userscript"]);
    assert.deepEqual(batches[1].files, ["reload-trigger:verify-passed"]);

    // Releasing last lock + writing reload-trigger together flushes queued edits ONCE (no double reload).
    await acquirePauseLock({ devDir, owner: "worker-3", ttlSeconds: 60, now: clock });
    await coordinator.sync();
    scheduler.schedule({
      file: "src/adapters/userscript/main.ts",
      rebuildUi: false,
      targets: new Set(["userscript"]),
    });
    await triggerDevReload({ devDir, owner: "worker-3", reason: "merged", now: clock + 1000 });
    await coordinator.sync();
    assert.equal(batches.length, 3);
    assert.deepEqual(batches[2].files, ["src/adapters/userscript/main.ts"]);
    assert.deepEqual([...batches[2].targets], ["userscript"]);

    // Manual terminal `p` toggle pauses & flushes cleanly when toggled back off.
    await coordinator.toggleManualPause();
    assert.equal(coordinator.getSnapshot().reloadPaused, true);
    assert.deepEqual(coordinator.getSnapshot().pauseOwners, ["manual"]);
    scheduler.schedule({
      file: "extension/content.js",
      rebuildUi: false,
      targets: new Set(["chrome", "userscript"]),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(batches.length, 3);

    await coordinator.toggleManualPause();
    assert.equal(coordinator.getSnapshot().reloadPaused, false);
    assert.equal(batches.length, 4);
    assert.deepEqual(batches[3].files, ["extension/content.js"]);
    assert.ok(logs.length > 0);
    assert.ok(snapshots.length > 0);
    scheduler.dispose();
  });
});

test("dev-control CLI parses flags and reports lock and status.json state", async () => {
  assert.deepEqual(
    parseControlArgs(["pause", "--owner=swarm-1", "--ttl=120", "--reason=refactor"]),
    {
      command: "pause",
      owner: "swarm-1",
      ttlSeconds: 120,
      reason: "refactor",
      all: false,
      json: false,
    },
  );
  assert.throws(() => parseControlArgs(["pause", "--ttl=0"]), /Invalid --ttl/);
  assert.throws(() => parseControlArgs(["unknown"]), /Unknown command/);

  await withTempDevDir(async (devDir) => {
    const t0 = Date.parse("2026-12-06T12:00:00.000Z");
    const output = [];
    const log = (line) => output.push(line);

    await runDevControlCli(["pause", "--owner=cli-user", "--ttl=300", "--reason=batch-edit"], {
      devDir,
      now: t0,
      log,
    });

    const { statusFile } = getDevControlPaths(devDir);
    await writeFile(
      statusFile,
      `${JSON.stringify({ updatedAt: new Date(t0).toISOString(), pid: 9999, reloadPaused: true, manualPaused: false, pauseOwners: ["cli-user"], queuedFiles: 4, targets: {} })}\n`,
      "utf8",
    );

    const status = await getDevControlStatus({ devDir, now: t0 + 1000 });
    assert.equal(status.paused, true);
    assert.deepEqual(status.pauseOwners, ["cli-user"]);
    assert.equal(status.queuedFiles, 4);

    await runDevControlCli(["status"], { devDir, now: t0 + 1000, log });
    assert.ok(
      output.some((line) => line.includes("status=PAUSED") && line.includes("queuedFiles=4")),
    );

    await runDevControlCli(["resume", "--owner=cli-user"], { devDir, now: t0 + 2000, log });
    const afterResume = await getDevControlStatus({ devDir, now: t0 + 2000 });
    assert.equal(afterResume.paused, false);
    assert.deepEqual(afterResume.pauseOwners, []);
  });
});

test("normalizeSharedConfig and resolveSharedConfigUpdate sync asrApiSecret", () => {
  const baseline = normalizeSharedConfig({
    settings: { asrProvider: "api", asrApiUrl: "http://127.0.0.1:8001/v1" },
    asrApiSecret: { base: "https://dashscope.aliyuncs.com/compatible-mode/v1", key: "k-old" },
  });
  assert.ok(baseline);
  assert.equal(baseline.asrApiSecret.key, "k-old");
  assert.equal(resolveSharedConfigUpdate(baseline, baseline, baseline), null);

  const updated = {
    ...baseline,
    asrApiSecret: { base: "https://dashscope.aliyuncs.com/compatible-mode/v1", key: "k-new" },
  };
  const resolved = resolveSharedConfigUpdate(baseline, updated, baseline);
  assert.ok(resolved);
  assert.equal(resolved.source, "chrome");
  assert.equal(resolved.config.asrApiSecret.key, "k-new");
});

test("reloadUnpackedChromeExtension refreshes unpacked extension and reloadChromeSession reloads options tabs", async () => {
  const actions = [];
  const optionsPage = {
    url: () => "chrome-extension://ext123/options.html",
    isClosed: () => false,
    reload: async () => {
      actions.push("reload:options");
    },
  };
  const videoPage = {
    url: () => "https://www.bilibili.com/video/BV1pikzzgEGm/",
    isClosed: () => false,
    evaluate: async () => null,
    waitForFunction: async () => {},
    waitForTimeout: async () => {},
    reload: async () => {
      actions.push("reload:video");
    },
  };
  const extPage = {
    goto: async (url) => {
      actions.push(`goto:${url}`);
    },
    evaluate: async (_fn, id) => {
      actions.push(`developerPrivate.reload:${id}`);
      return { supported: true, error: "" };
    },
    close: async () => {
      actions.push("close:extPage");
    },
  };
  const context = {
    newPage: async () => extPage,
    pages: () => [optionsPage, videoPage],
    serviceWorkers: () => [{ url: () => "chrome-extension://ext123/background.js" }],
    waitForEvent: async () => {},
  };

  const startup = await reloadUnpackedChromeExtension(context, "ext123");
  assert.equal(startup.reloadedVia, "developerPrivate.reload");
  assert.deepEqual(actions, [
    "goto:chrome://extensions/?id=ext123",
    "developerPrivate.reload:ext123",
    "close:extPage",
  ]);

  actions.length = 0;
  const session = {
    context,
    extId: "ext123",
    page: videoPage,
    rootId: "biliskip-extension-root",
    panelId: "biliskip-extension-panel",
  };
  const hot = await reloadChromeSession(session);
  assert.equal(hot.reloadedVia, "developerPrivate.reload");
  assert.ok(actions.includes("reload:options"));
  assert.ok(actions.includes("reload:video"));
  assert.ok(session.lastReloadAt);
});

test("parseArgs parses --suite and --only and selectScenarios filters modular E2E suites", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.suite, "all");
  assert.deepEqual(defaults.only, []);

  const localOpts = parseArgs(["--suite=local", "--headless"]);
  assert.equal(localOpts.suite, "local");
  assert.equal(localOpts.headless, true);

  const onlyOpts = parseArgs(["--only=llm-gateway,asr-api", "--only=llm-gateway"]);
  assert.deepEqual(onlyOpts.only, ["llm-gateway", "asr-api"]);

  assert.throws(() => parseArgs(["--suite=bogus"]), /Unsupported --suite=bogus/);
  assert.throws(() => parseArgs(["--only=,"]), /--only requires/);

  assert.deepEqual(SCENARIO_IDS, [
    "settings-presets",
    "llm-gateway",
    "asr-api",
    "spa-autoplay",
    "player-skip",
    "playback-urls",
    "manual-mark",
    "player-shortcuts",
    "long-video-asr",
    "local-asr",
    "collection-stress",
    "bsb-community",
    "no-subtitle-shared",
  ]);
  assert.deepEqual(
    selectScenarios({ suite: "local", target: "chrome" }).map((s) => s.id),
    ["settings-presets", "llm-gateway", "asr-api", "spa-autoplay"],
  );
  assert.deepEqual(
    selectScenarios({ suite: "player", target: "userscript" }).map((s) => s.id),
    [
      "player-skip",
      "playback-urls",
      "manual-mark",
      "player-shortcuts",
      "long-video-asr",
      "local-asr",
      "collection-stress",
      "bsb-community",
      "no-subtitle-shared",
    ],
  );
  assert.deepEqual(
    selectScenarios({ suite: "all", only: ["asr-api", "player-skip"], target: "chrome" }).map(
      (s) => s.id,
    ),
    ["asr-api", "player-skip"],
  );
  assert.throws(
    () => selectScenarios({ suite: "all", only: ["unknown-id"], target: "chrome" }),
    /Unknown scenario "unknown-id"/,
  );

  const asrOpts = parseArgs([
    "--only=long-video-asr",
    "--asr-mode=local",
    "--asr-url=http://127.0.0.1:8001/v1",
    "--asr-model=Qwen/Qwen3-ASR-0.6B",
    "--asr-concurrency=6",
  ]);
  assert.equal(asrOpts.asrMode, "local");
  assert.equal(asrOpts.asrUrl, "http://127.0.0.1:8001/v1");
  assert.equal(asrOpts.asrModel, "Qwen/Qwen3-ASR-0.6B");
  assert.equal(asrOpts.asrConcurrency, 6);
  assert.throws(() => parseArgs(["--asr-mode=bogus"]), /Unsupported --asr-mode=bogus/);
  assert.throws(() => parseArgs(["--asr-concurrency=3"]), /Unsupported --asr-concurrency=3/);
  assert.throws(() => parseArgs(["--asr-url=not-a-url"]), /Invalid --asr-url/);
});

test("resolveChromiumExecutablePath honors env override, existing expected binary, and newest installed Playwright revision fallback", () => {
  const expected = path.join("C:", "ms-playwright", "chromium-1243", "chrome-win64", "chrome.exe");
  const chromium = { executablePath: () => expected };

  // 1. Explicit BILISKIP_CHROME wins unconditionally
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: { BILISKIP_CHROME: "  D:\\custom\\chrome.exe  " },
      exists: () => false,
      listDirs: () => [],
    }),
    "D:\\custom\\chrome.exe",
  );

  // 2. Existing default Playwright binary is used without scanning or logging
  const logs = [];
  let listed = false;
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: {},
      exists: (target) => target === expected,
      listDirs: () => {
        listed = true;
        return [];
      },
      log: (msg) => logs.push(msg),
    }),
    expected,
  );
  assert.equal(listed, false);
  assert.equal(logs.length, 0);

  // 3. Missing expected binary falls back to highest numeric chromium-<rev> in cache dir (ignoring PLAYWRIGHT_BROWSERS_PATH=0)
  const localAppData = path.join("C:", "Users", "dev", "AppData", "Local");
  const cacheDir = path.join(localAppData, "ms-playwright");
  const rev999Win = path.join(cacheDir, "chromium-999", "chrome-win", "chrome.exe");
  const rev1254Win64 = path.join(cacheDir, "chromium-1254", "chrome-win64", "chrome.exe");
  const existing = new Set([rev999Win, rev1254Win64]);
  const fallbackLogs = [];
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: { LOCALAPPDATA: localAppData, PLAYWRIGHT_BROWSERS_PATH: "0" },
      platform: "win32",
      exists: (target) => existing.has(target),
      listDirs: (dir) =>
        dir === cacheDir
          ? ["chromium-999", "chromium-1254", "chromium-1260", "chromium_headless_shell-1254"]
          : [],
      log: (msg) => fallbackLogs.push(msg),
    }),
    rev1254Win64,
  );
  assert.equal(fallbackLogs.length, 1);
  assert.match(fallbackLogs[0], /Using installed Playwright Chromium fallback/);

  // 4. Respects custom PLAYWRIGHT_BROWSERS_PATH and supports macOS & Linux layouts
  const customCache = path.join("opt", "pw-browsers");
  const macBin = path.join(
    customCache,
    "chromium-1254",
    "chrome-mac-arm64",
    "Chromium.app",
    "Contents",
    "MacOS",
    "Chromium",
  );
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: { PLAYWRIGHT_BROWSERS_PATH: customCache },
      platform: "darwin",
      exists: (target) => target === macBin,
      listDirs: (dir) => {
        if (dir === customCache) {
          return ["chromium-1254"];
        }
        if (dir === path.join(customCache, "chromium-1254")) {
          return ["chrome-mac-arm64"];
        }
        return [];
      },
      log: () => {},
    }),
    macBin,
  );

  const linuxHome = path.join("home", "dev");
  const linuxCache = path.join(linuxHome, ".cache", "ms-playwright");
  const linuxBin = path.join(linuxCache, "chromium-1255", "chrome-linux", "chrome");
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: {},
      platform: "linux",
      homeDir: linuxHome,
      exists: (target) => target === linuxBin,
      listDirs: (dir) => (dir === linuxCache ? ["chromium-1255"] : []),
      log: () => {},
    }),
    linuxBin,
  );

  // 5. Returns expected unchanged when no fallback exists
  assert.equal(
    resolveChromiumExecutablePath(chromium, {
      env: { LOCALAPPDATA: localAppData },
      platform: "win32",
      exists: () => false,
      listDirs: () => [],
      log: () => {},
    }),
    expected,
  );
});
