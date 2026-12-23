import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, watch } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BUILD_VERSION, DEFAULT_SETTINGS, SETTINGS_VERSION } from "../extension/lib/constants.js";
import { isPlaybackPageUrl } from "../extension/lib/core.js";
import { PET_DIALOGUE_VERSION } from "../extension/lib/pet-config.js";
import { buildExtension } from "./build-extension.js";
import {
  playerAssetsSource,
  settingsCssSource,
  settingsUiBundleSource,
} from "./build-ui-assets.js";
import { bundleUserscript } from "./build-userscript.js";
import {
  PAUSE_LOCKS_DIRNAME,
  RELOAD_TRIGGER_FILENAME,
  getDevControlPaths,
  readActivePauseLocks,
  readReloadTrigger,
} from "./dev-control.mjs";
import { startMockGatewayServer } from "./e2e/mock-gateway-server.mjs";
import { PLAYER_SKIP_SCENARIO, selectScenarios } from "./e2e/scenarios/index.mjs";

const execFileAsync = promisify(execFile);

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RUNTIME_ROOT = path.join(ROOT, ".runtime");
const E2E_RUNTIME = path.join(RUNTIME_ROOT, "e2e");
const DEV_RUNTIME = path.join(RUNTIME_ROOT, "dev");
const SHARED_COOKIES_FILE = path.join(RUNTIME_ROOT, "bilibili-cookies.json");
const LEGACY_COOKIES_FILE = path.join(E2E_RUNTIME, "bilibili-cookies.json");
const SHARED_CONFIG_FILE = path.join(RUNTIME_ROOT, "biliskip-config.json");
const TAMPERMONKEY_DIR = path.join(E2E_RUNTIME, "extensions", "tampermonkey");
const OUTPUT_ROOT = path.join(ROOT, ".tmp", "e2e");
const DEV_TELEMETRY_DIR = path.join(ROOT, ".tmp", "dev");
const DEV_CONSOLE_LOG = path.join(DEV_TELEMETRY_DIR, "console.log");
const DEV_STATUS_FILE = path.join(DEV_TELEMETRY_DIR, "status.json");
const DEFAULT_VIDEOS = ["BV1pikzzgEGm", "BV14pkxzrErG", "BV1Lmd2BAEad", "BV1rukezpEMW"];
const TAMPERMONKEY_IDS = [
  "dhdgffkkebhmkfjojejmpbldmpobfkfo",
  "gcalenpjmijncebpfijmoaglllgpjagf",
  "iikmkjmpaadaobahmlepeloendndfphd",
];
const UI_ASSET_SOURCES = new Set([
  "extension/popup.css",
  "extension/switches.css",
  "extension/player-panel.css",
  "extension/icons/icon.svg",
  "extension/icons/player-icon.svg",
  "extension/icons/link-home.svg",
  "extension/icons/link-github.svg",
]);

function profilesDirFor(options) {
  return path.join(options.dev ? DEV_RUNTIME : E2E_RUNTIME, "profiles");
}

export function parseArgs(argv) {
  const options = {
    target: "both",
    suite: "all",
    only: [],
    dev: false,
    headless: false,
    keepOpen: false,
    watch: false,
    replace: false,
    noConfig: false,
    allowModel: false,
    mute: true,
    fresh: false,
    login: false,
    asrMode: "api",
    asrUrl: "",
    asrModel: "Qwen/Qwen3-ASR-0.6B",
    asrConcurrency: 4,
    videos: [...DEFAULT_VIDEOS],
  };
  for (const arg of argv) {
    if (arg === "--dev") {
      options.dev = true;
      options.keepOpen = true;
      options.headless = false;
    } else if (arg === "--headless") {
      options.headless = true;
    } else if (arg === "--headed") {
      options.headless = false;
    } else if (arg === "--keep-open") {
      options.keepOpen = true;
      options.headless = false;
    } else if (arg === "--watch") {
      options.watch = true;
      options.keepOpen = true;
      options.headless = false;
    } else if (arg === "--replace") {
      options.replace = true;
    } else if (arg === "--no-config") {
      options.noConfig = true;
    } else if (arg === "--allow-model") {
      options.allowModel = true;
    } else if (arg === "--unmute") {
      options.mute = false;
    } else if (arg === "--fresh") {
      options.fresh = true;
    } else if (arg === "--login") {
      options.login = true;
      options.headless = false;
    } else if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      if (!["chrome", "userscript", "both"].includes(value)) {
        throw new Error(`Unsupported --target=${value}. Use chrome, userscript, or both.`);
      }
      options.target = value;
    } else if (arg.startsWith("--suite=")) {
      const value = arg.slice("--suite=".length);
      if (!["all", "local", "player"].includes(value)) {
        throw new Error(`Unsupported --suite=${value}. Use all, local, or player.`);
      }
      options.suite = value;
    } else if (arg.startsWith("--only=")) {
      const ids = arg
        .slice("--only=".length)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (ids.length === 0) {
        throw new Error("--only requires one or more comma-separated scenario IDs.");
      }
      options.only = [...new Set([...options.only, ...ids])];
    } else if (arg.startsWith("--video=")) {
      const bvid = arg.slice("--video=".length).trim();
      if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
        throw new Error(`Invalid BVID: ${bvid}`);
      }
      options.videos = [bvid];
    } else if (arg.startsWith("--asr-mode=")) {
      const value = arg.slice("--asr-mode=".length).trim();
      if (!["api", "local"].includes(value)) {
        throw new Error(`Unsupported --asr-mode=${value}. Use api or local.`);
      }
      options.asrMode = value;
    } else if (arg.startsWith("--asr-url=")) {
      const value = arg.slice("--asr-url=".length).trim();
      if (!value) {
        throw new Error("--asr-url requires a non-empty URL.");
      }
      let parsed;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`Invalid --asr-url=${value}`);
      }
      if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error(`Unsupported protocol in --asr-url=${value}`);
      }
      options.asrUrl = value;
    } else if (arg.startsWith("--asr-model=")) {
      const value = arg.slice("--asr-model=".length).trim();
      if (!value) {
        throw new Error("--asr-model requires a non-empty model ID.");
      }
      options.asrModel = value;
    } else if (arg.startsWith("--asr-concurrency=")) {
      const value = Number(arg.slice("--asr-concurrency=".length).trim());
      if (![1, 2, 4, 6, 8].includes(value)) {
        throw new Error(`Unsupported --asr-concurrency=${value}. Use 1, 2, 4, 6, or 8.`);
      }
      options.asrConcurrency = value;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "BiliSkip unified dual-platform dev preview & real-Bilibili E2E runner",
          "",
          "Usage: node scripts/e2e-browser.mjs [options]",
          "  --dev                             Pure dev preview mode (separate profile, no E2E assertions)",
          "  --target=chrome|userscript|both   Platform to launch (default: both)",
          "  --suite=all|local|player          Scenario suite to run (default: all)",
          "  --only=id1,id2                    Run only specific scenario IDs",
          "  --headless                        Run headless without visible windows",
          "  --headed                          Run with visible windows (default)",
          "  --keep-open                       Keep browser window(s) open after startup for inspection",
          "  --watch                           Watch extension/ and userscript/ and hot-reload open preview(s)",
          "  --replace                         Terminate stale runner/profile browser processes in same mode before launch",
          "  --no-config                       Skip loading shared .runtime/biliskip-config.json",
          "  --allow-model                     Allow real model/gateway calls during E2E verification",
          "  --unmute                          Allow audio playback (muted by default)",
          "  --video=BVxxxxxxxxxx              Open/verify a specific Bilibili video",
          "  --asr-mode=api|local              ASR backend for long-video-asr scenario (default: api)",
          "  --asr-url=<baseUrl>               Custom ASR API base URL (default: local mock server)",
          "  --asr-model=<id>                  ASR model ID for API mode (default: Qwen/Qwen3-ASR-0.6B)",
          "  --asr-concurrency=<1|2|4|6|8>     ASR concurrency (default: 4)",
          "  --fresh                           Reset persistent profile(s) before launch",
          "  --login                           Open persistent browser on bilibili.com to save shared login cookies",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export function normalizeSharedConfig(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const settings =
    raw.settings && typeof raw.settings === "object" && !Array.isArray(raw.settings)
      ? structuredClone(raw.settings)
      : null;
  const deepseekKey = typeof raw.deepseekKey === "string" ? raw.deepseekKey : "";
  const gatewaySecret =
    raw.gatewaySecret && typeof raw.gatewaySecret === "object" && !Array.isArray(raw.gatewaySecret)
      ? structuredClone(raw.gatewaySecret)
      : null;
  const asrApiSecret =
    raw.asrApiSecret && typeof raw.asrApiSecret === "object" && !Array.isArray(raw.asrApiSecret)
      ? structuredClone(raw.asrApiSecret)
      : null;
  const sharedToken = typeof raw.sharedToken === "string" ? raw.sharedToken : "";
  const sharedTokenOrigin = typeof raw.sharedTokenOrigin === "string" ? raw.sharedTokenOrigin : "";
  if (!settings && !deepseekKey && !gatewaySecret && !asrApiSecret && !sharedToken) {
    return null;
  }
  return {
    version: 1,
    settings,
    deepseekKey,
    gatewaySecret,
    asrApiSecret,
    sharedToken,
    sharedTokenOrigin,
  };
}

function configFingerprint(config) {
  if (!config) {
    return "";
  }
  const stable = (value) => {
    if (Array.isArray(value)) {
      return value.map(stable);
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, stable(value[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(
    stable({
      settings: config.settings || null,
      deepseekKey: config.deepseekKey || "",
      gatewaySecret: config.gatewaySecret || null,
      asrApiSecret: config.asrApiSecret || null,
    }),
  );
}

export function resolveSharedConfigUpdate(baseline, chromeSnapshot, userscriptSnapshot) {
  const base = normalizeSharedConfig(baseline);
  const chrome = normalizeSharedConfig(chromeSnapshot);
  const userscript = normalizeSharedConfig(userscriptSnapshot);
  const baseFp = configFingerprint(base);
  const chromeChanged = Boolean(chrome) && configFingerprint(chrome) !== baseFp;
  const userscriptChanged = Boolean(userscript) && configFingerprint(userscript) !== baseFp;

  let chosen = null;
  let source = "";
  if (chromeChanged) {
    chosen = chrome;
    source = "chrome";
  } else if (userscriptChanged) {
    chosen = {
      ...userscript,
      sharedToken: chrome?.sharedToken || base?.sharedToken || "",
      sharedTokenOrigin: chrome?.sharedTokenOrigin || base?.sharedTokenOrigin || "",
    };
    source = "userscript";
  } else if (!base && (chrome || userscript)) {
    chosen = chrome || userscript;
    source = chrome ? "chrome" : "userscript";
  }
  if (!chosen) {
    return null;
  }
  return { config: chosen, source };
}

export function selectStaleE2ePids(
  processes,
  {
    selfPid,
    parentPid = -1,
    profileRoot = path.join(E2E_RUNTIME, "profiles"),
    scriptPath = "scripts/e2e-browser.mjs",
    devMode = false,
  },
) {
  const normProfile = profileRoot.replaceAll("\\", "/").toLowerCase();
  const normScript = scriptPath.replaceAll("\\", "/").toLowerCase();
  const result = [];
  for (const proc of processes || []) {
    const pid = Number(proc?.pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid || pid === parentPid) {
      continue;
    }
    const name = String(proc?.name || "").toLowerCase();
    const cmd = String(proc?.commandLine || "")
      .replaceAll("\\", "/")
      .toLowerCase();
    if (!cmd) {
      continue;
    }
    const isModeBrowser =
      (name.includes("chrome") || name.includes("chromium")) && cmd.includes(normProfile);
    const hasDevFlag = /(?:^|\s)--dev(?:\s|$)/.test(cmd);
    const isModeRunner =
      name.includes("node") && cmd.includes(normScript) && hasDevFlag === devMode;
    if (isModeBrowser || isModeRunner) {
      result.push(pid);
    }
  }
  return result;
}

async function listCandidateProcesses() {
  if (process.platform === "win32") {
    const psScript = [
      "$procs = Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe' OR Name = 'node.exe'\" |",
      "  Select-Object @{Name='pid';Expression={$_.ProcessId}},@{Name='name';Expression={$_.Name}},@{Name='commandLine';Expression={$_.CommandLine}};",
      "if ($procs) { $procs | ConvertTo-Json -Compress } else { '[]' }",
    ].join(" ");
    const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", psScript], {
      timeout: 10000,
    });
    const text = stdout.trim();
    if (!text) {
      return [];
    }
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,comm=,args="], { timeout: 10000 });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\d+)\s+(\S+)\s+(.*)$/);
      if (!match) {
        return null;
      }
      return { pid: Number(match[1]), name: match[2], commandLine: match[3] };
    })
    .filter(Boolean);
}

async function cleanupExistingE2eProcesses(options) {
  let candidates;
  try {
    candidates = await listCandidateProcesses();
  } catch (error) {
    console.warn(`[replace] Skipping stale process scan: ${error.message}`);
    return 0;
  }
  const pids = selectStaleE2ePids(candidates, {
    selfPid: process.pid,
    parentPid: process.ppid,
    profileRoot: profilesDirFor(options),
    devMode: options.dev,
  });
  if (pids.length === 0) {
    return 0;
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      if (process.platform === "win32") {
        await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          timeout: 5000,
        }).catch(() => {});
      }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 700));
  console.log(
    `[replace] Terminated ${pids.length} stale ${options.dev ? "dev" : "E2E"} process(es) before launch.`,
  );
  return pids.length;
}

export function classifyChangedFile(relativePath) {
  if (!relativePath || typeof relativePath !== "string") {
    return null;
  }
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  const base = path.posix.basename(normalized);
  if (
    !base ||
    base === ".DS_Store" ||
    base.endsWith(".tmp") ||
    base.endsWith(".swp") ||
    base.endsWith(".swo") ||
    base.endsWith("~") ||
    normalized.startsWith("extension/asr/vendor/") ||
    normalized === "extension/settings-ui.js" ||
    normalized === "extension/panel-ui.js"
  ) {
    return null;
  }
  if (normalized.startsWith("src/adapters/userscript/")) {
    return {
      file: normalized,
      rebuildUi: false,
      rebuildExtension: false,
      targets: new Set(["userscript"]),
    };
  }
  if (normalized.startsWith("src/ui/")) {
    return {
      file: normalized,
      rebuildUi: true,
      rebuildExtension: true,
      targets: new Set(["chrome", "userscript"]),
    };
  }
  if (normalized.startsWith("src/")) {
    return {
      file: normalized,
      rebuildUi: false,
      rebuildExtension: true,
      targets: new Set(["chrome", "userscript"]),
    };
  }
  if (normalized.startsWith("extension/")) {
    const rebuildUi =
      UI_ASSET_SOURCES.has(normalized) || /^extension\/icons\/section-[^/]+\.svg$/.test(normalized);
    return {
      file: normalized,
      rebuildUi,
      rebuildExtension: false,
      targets: new Set(["chrome", "userscript"]),
    };
  }
  return null;
}

export function hasBilibiliLoginCookie(cookies) {
  if (!Array.isArray(cookies)) {
    return false;
  }
  return cookies.some(
    (cookie) =>
      cookie?.name === "SESSDATA" && typeof cookie.value === "string" && cookie.value.length > 0,
  );
}

export function bilibiliCookieFingerprint(cookies) {
  if (!Array.isArray(cookies)) {
    return "";
  }
  const keyNames = new Set(["SESSDATA", "bili_jct", "DedeUserID", "buvid3"]);
  return cookies
    .filter((cookie) => keyNames.has(cookie?.name))
    .map((cookie) => `${cookie.name}=${cookie.value || ""}`)
    .sort()
    .join("&");
}

export function sanitizeDevLogText(text) {
  return String(text || "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-<redacted>")
    .replace(
      /(\b(?:SESSDATA|bili_jct|api[_-]?key|key|token|secret)\b\s*[=:]\s*)[^\s&;"',}]+/gi,
      "$1<redacted>",
    );
}

export function pickActivePage(pages) {
  const open = (pages || []).filter((page) => page && !page.isClosed());
  const nonInternal = open.filter((page) => {
    const url = String(page.url() || "");
    return (
      url &&
      !url.startsWith("chrome://") &&
      !url.startsWith("chrome-extension://") &&
      url !== "about:blank"
    );
  });
  const videoPages = nonInternal.filter((page) => isPlaybackPageUrl(String(page.url() || "")));
  if (videoPages.length > 0) {
    return videoPages.at(-1);
  }
  const biliPages = nonInternal.filter((page) => String(page.url() || "").includes("bilibili.com"));
  if (biliPages.length > 0) {
    return biliPages.at(-1);
  }
  return nonInternal.at(-1) || open.at(-1) || null;
}

function resolveActivePage(session) {
  const picked = pickActivePage(session.context.pages());
  if (picked) {
    session.page = picked;
    return picked;
  }
  return session.page && !session.page.isClosed() ? session.page : null;
}

export function createReloadScheduler({
  delayMs = 350,
  initialPaused = false,
  onReload,
  onError = console.error,
  onPendingChange = null,
}) {
  let timer = null;
  let running = false;
  let disposed = false;
  let paused = Boolean(initialPaused);
  let pending = null;

  function getState() {
    return {
      paused,
      running,
      queuedFiles: pending ? pending.files.size : 0,
      pendingFiles: pending ? [...pending.files] : [],
    };
  }

  function notifyPendingChange() {
    if (typeof onPendingChange === "function") {
      onPendingChange(getState());
    }
  }

  function mergePending(event) {
    if (!pending) {
      pending = {
        targets: new Set(),
        rebuildUi: false,
        rebuildExtension: false,
        files: new Set(),
      };
    }
    for (const target of event.targets || []) {
      pending.targets.add(target);
    }
    if (event.rebuildUi) {
      pending.rebuildUi = true;
    }
    if (event.rebuildExtension) {
      pending.rebuildExtension = true;
    }
    for (const file of event.files || (event.file ? [event.file] : [])) {
      pending.files.add(file);
    }
  }

  async function drain({ ignorePause = false } = {}) {
    if (running || disposed || !pending || (paused && !ignorePause)) {
      return;
    }
    running = true;
    try {
      while (!disposed && pending && (!paused || ignorePause)) {
        const batch = {
          targets: new Set(pending.targets),
          rebuildUi: pending.rebuildUi,
          rebuildExtension: pending.rebuildExtension,
          files: [...pending.files],
        };
        pending = null;
        notifyPendingChange();
        try {
          await onReload(batch);
        } catch (error) {
          onError(error);
        }
        if (ignorePause) {
          break;
        }
      }
    } finally {
      running = false;
      notifyPendingChange();
    }
  }

  function schedule(event) {
    if (disposed || !event) {
      return;
    }
    mergePending(event);
    notifyPendingChange();
    if (paused) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, delayMs);
  }

  async function setPaused(nextPaused, { flush = true } = {}) {
    const normalized = Boolean(nextPaused);
    if (paused === normalized) {
      return;
    }
    paused = normalized;
    if (paused) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      notifyPendingChange();
      return;
    }
    notifyPendingChange();
    if (flush && pending) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await drain();
    }
  }

  async function flushNow(event = null, { force = false } = {}) {
    if (disposed) {
      return;
    }
    if (event) {
      mergePending(event);
      notifyPendingChange();
    }
    if (paused && !force) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await drain({ ignorePause: force });
  }

  function dispose() {
    disposed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  }

  return {
    schedule,
    flushNow,
    setPaused,
    isPaused: () => paused,
    getQueuedCount: () => (pending ? pending.files.size : 0),
    getState,
    dispose,
  };
}

export function createDevControlCoordinator({
  devDir = DEV_TELEMETRY_DIR,
  scheduler,
  getActiveTargets = () => ["chrome", "userscript"],
  now = () => Date.now(),
  onStateChange = () => {},
  onLog = console.log,
}) {
  let manualPaused = false;
  let activeLocks = [];
  let lastTriggerId = "";
  let syncing = false;
  let syncAgain = false;

  function getSnapshot() {
    const pauseOwners = activeLocks.map((lock) => lock.owner);
    if (manualPaused && !pauseOwners.includes("manual")) {
      pauseOwners.push("manual");
    }
    return {
      reloadPaused: manualPaused || activeLocks.length > 0,
      manualPaused,
      pauseOwners,
      activeLocks: [...activeLocks],
      queuedFiles: scheduler.getQueuedCount(),
    };
  }

  async function init() {
    const existingTrigger = await readReloadTrigger({ devDir });
    lastTriggerId = existingTrigger?.id || "";
    activeLocks = await readActivePauseLocks({ devDir, now: now(), prune: true });
    const initiallyPaused = manualPaused || activeLocks.length > 0;
    await scheduler.setPaused(initiallyPaused, { flush: false });
    const snapshot = getSnapshot();
    if (initiallyPaused) {
      onLog(
        `[watch] Hot-reload starts PAUSED (${snapshot.pauseOwners.join(", ")}). Changes will queue until resumed.`,
      );
    }
    onStateChange(snapshot);
    return snapshot;
  }

  async function syncOnce() {
    const prevSnapshot = getSnapshot();
    const prevOwnersKey = prevSnapshot.pauseOwners.join(",");
    activeLocks = await readActivePauseLocks({ devDir, now: now(), prune: true });
    const trigger = await readReloadTrigger({ devDir });
    const nextPaused = manualPaused || activeLocks.length > 0;
    const hasNewTrigger = Boolean(trigger && trigger.id !== lastTriggerId);
    const nextOwnersKey = getSnapshot().pauseOwners.join(",");
    const stateChanged =
      prevSnapshot.reloadPaused !== nextPaused || prevOwnersKey !== nextOwnersKey;

    if (hasNewTrigger) {
      lastTriggerId = trigger.id;
      if (!nextPaused) {
        await scheduler.setPaused(false, { flush: false });
        const queued = scheduler.getQueuedCount();
        if (queued > 0) {
          onLog(
            `\n[watch] Reload trigger (${trigger.id}) received -> flushing ${queued} queued file(s)...`,
          );
          await scheduler.flushNow();
        } else {
          const targets = new Set(getActiveTargets());
          if (targets.size > 0) {
            onLog(
              `\n[watch] Reload trigger (${trigger.id}) received -> rebuilding & reloading [${[...targets].join(", ")}]...`,
            );
            await scheduler.flushNow({
              file: trigger.reason ? `reload-trigger:${trigger.reason}` : "reload-trigger",
              rebuildUi: true,
              targets,
            });
          }
        }
      } else {
        await scheduler.setPaused(true, { flush: false });
        onLog(
          `\n[watch] Reload trigger (${trigger.id}) skipped while paused (${getSnapshot().pauseOwners.join(", ")}).`,
        );
      }
      const snapshot = getSnapshot();
      onStateChange(snapshot);
      return snapshot;
    }

    if (prevSnapshot.reloadPaused !== nextPaused) {
      if (nextPaused) {
        onLog(
          `\n[watch] Hot-reload PAUSED (${getSnapshot().pauseOwners.join(", ")}). File edits will queue until resumed.`,
        );
      } else {
        const queued = scheduler.getQueuedCount();
        onLog(
          `\n[watch] Hot-reload RESUMED${queued > 0 ? ` -> flushing ${queued} queued file(s)...` : "."}`,
        );
      }
    }

    await scheduler.setPaused(nextPaused);
    const snapshot = getSnapshot();
    if (stateChanged || prevSnapshot.queuedFiles !== snapshot.queuedFiles) {
      onStateChange(snapshot);
    }
    return snapshot;
  }

  async function sync() {
    if (syncing) {
      syncAgain = true;
      return getSnapshot();
    }
    syncing = true;
    let snapshot;
    try {
      do {
        syncAgain = false;
        snapshot = await syncOnce();
      } while (syncAgain);
    } finally {
      syncing = false;
    }
    return snapshot;
  }

  async function toggleManualPause() {
    manualPaused = !manualPaused;
    activeLocks = await readActivePauseLocks({ devDir, now: now(), prune: true });
    if (manualPaused) {
      await scheduler.setPaused(true, { flush: false });
      onLog(
        `\n[watch] Manual pause ON (${getSnapshot().pauseOwners.join(", ")}; queued=${scheduler.getQueuedCount()}). Press p again to resume.`,
      );
    } else if (activeLocks.length > 0) {
      await scheduler.setPaused(true, { flush: false });
      onLog(
        `\n[watch] Manual pause OFF, still paused by lock(s): ${activeLocks.map((lock) => lock.owner).join(", ")}.`,
      );
    } else {
      const queued = scheduler.getQueuedCount();
      onLog(
        `\n[watch] Manual pause OFF${queued > 0 ? ` -> flushing ${queued} queued file(s)...` : " (hot-reload active)."}`,
      );
      await scheduler.setPaused(false);
    }
    const snapshot = getSnapshot();
    onStateChange(snapshot);
    return snapshot;
  }

  return {
    init,
    sync,
    toggleManualPause,
    getSnapshot,
  };
}

async function loadPlaywright() {
  const candidates = [
    path.join(ROOT, "node_modules", "playwright", "index.mjs"),
    path.join(ROOT, "video", "node_modules", "playwright", "index.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return import(pathToFileURL(candidate).href);
    }
  }
  throw new Error("Playwright not found in node_modules or video/node_modules.");
}

async function ensureTampermonkeyExtension() {
  if (existsSync(path.join(TAMPERMONKEY_DIR, "manifest.json"))) {
    return TAMPERMONKEY_DIR;
  }
  const explicit = process.env.BILISKIP_TM_DIR;
  let sourceDir = explicit && existsSync(path.join(explicit, "manifest.json")) ? explicit : "";
  if (!sourceDir && process.env.LOCALAPPDATA) {
    const chromeExtRoot = path.join(
      process.env.LOCALAPPDATA,
      "Google",
      "Chrome",
      "User Data",
      "Default",
      "Extensions",
    );
    for (const id of TAMPERMONKEY_IDS) {
      const idDir = path.join(chromeExtRoot, id);
      if (!existsSync(idDir)) {
        continue;
      }
      const versions = (await readdir(idDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
        .reverse();
      for (const version of versions) {
        const candidate = path.join(idDir, version);
        if (existsSync(path.join(candidate, "manifest.json"))) {
          sourceDir = candidate;
          break;
        }
      }
      if (sourceDir) {
        break;
      }
    }
  }
  if (!sourceDir) {
    throw new Error(
      "Tampermonkey 5.4+ unpacked directory not found. Install Tampermonkey in Chrome or set BILISKIP_TM_DIR.",
    );
  }
  await mkdir(TAMPERMONKEY_DIR, { recursive: true });
  await cp(sourceDir, TAMPERMONKEY_DIR, { recursive: true, force: true });
  await rm(path.join(TAMPERMONKEY_DIR, "_metadata"), { recursive: true, force: true });
  return TAMPERMONKEY_DIR;
}

function browserArgs(extensionPath, options, windowPosition) {
  const args = [
    "--lang=zh-CN",
    "--no-proxy-server",
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
  ];
  if (options.mute) {
    args.push("--mute-audio");
  }
  if (!options.headless && windowPosition) {
    args.push(`--window-position=${windowPosition.x},${windowPosition.y}`);
    args.push(`--window-size=${windowPosition.width},${windowPosition.height}`);
  }
  return args;
}

async function restoreBilibiliCookies(context) {
  const sourceFile = existsSync(SHARED_COOKIES_FILE)
    ? SHARED_COOKIES_FILE
    : existsSync(LEGACY_COOKIES_FILE)
      ? LEGACY_COOKIES_FILE
      : "";
  if (!sourceFile) {
    return false;
  }
  const cookies = JSON.parse(await readFile(sourceFile, "utf8"));
  if (Array.isArray(cookies) && cookies.length > 0) {
    await context.addCookies(cookies);
    return true;
  }
  return false;
}

async function readSharedConfigFile() {
  if (!existsSync(SHARED_CONFIG_FILE)) {
    return null;
  }
  try {
    return normalizeSharedConfig(JSON.parse(await readFile(SHARED_CONFIG_FILE, "utf8")));
  } catch (error) {
    console.warn(`[config] Failed to read ${SHARED_CONFIG_FILE}: ${error.message}`);
    return null;
  }
}

async function writeSharedConfigFile(config) {
  const normalized = normalizeSharedConfig(config);
  if (!normalized) {
    return false;
  }
  await mkdir(RUNTIME_ROOT, { recursive: true });
  const payload = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(SHARED_CONFIG_FILE, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return true;
}

async function withChromeStoragePage(context, extId, callback) {
  const worker = context.serviceWorkers()[0] || null;
  if (worker) {
    try {
      return await callback(worker);
    } catch {
      // Fall back to options page if service worker is dormant.
    }
  }
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    return await callback(page);
  } finally {
    await page.close().catch(() => {});
  }
}

export async function applyConfigToChrome(context, extId, config) {
  const normalized = normalizeSharedConfig(config);
  if (!normalized) {
    return false;
  }
  return withChromeStoragePage(context, extId, (target) =>
    target.evaluate(
      async ({ cfg, settingsVersion, petDialogueVersion }) => {
        // Wait for background.js startup migration (`ready`) before writing shared config.
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const check = await chrome.storage.local.get(["settingsVersion", "settings"]);
          if (
            check.settingsVersion === settingsVersion &&
            check.settings?.petDialogueVersion === petDialogueVersion
          ) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const existing = await chrome.storage.local.get(["settings"]);
        const patch = { settingsVersion };
        if (cfg.settings) {
          patch.settings = {
            ...(existing.settings || {}),
            ...cfg.settings,
            petDialogueVersion,
          };
        }
        if (cfg.deepseekKey) {
          patch.deepseekKey = cfg.deepseekKey;
        }
        if (cfg.gatewaySecret) {
          patch.gatewaySecret = cfg.gatewaySecret;
        }
        if (cfg.asrApiSecret) {
          patch.asrApiSecret = cfg.asrApiSecret;
        }
        if (cfg.sharedToken) {
          patch.sharedToken = cfg.sharedToken;
          patch.sharedTokenOrigin = cfg.sharedTokenOrigin || cfg.settings?.sharedBaseUrl || "";
        }
        await chrome.storage.local.set(patch);
        return true;
      },
      {
        cfg: normalized,
        settingsVersion: SETTINGS_VERSION,
        petDialogueVersion: PET_DIALOGUE_VERSION,
      },
    ),
  );
}

export async function readConfigFromChrome(context, extId) {
  try {
    const raw = await withChromeStoragePage(context, extId, (target) =>
      target.evaluate(() =>
        chrome.storage.local.get([
          "settings",
          "deepseekKey",
          "gatewaySecret",
          "asrApiSecret",
          "sharedToken",
          "sharedTokenOrigin",
        ]),
      ),
    );
    return normalizeSharedConfig(raw);
  } catch {
    return null;
  }
}

export function encodeTampermonkeyValue(value) {
  const tag = (typeof value)[0];
  if (tag === "o") {
    return `o${JSON.stringify(value)}`;
  }
  return `${tag}${value}`;
}

export function decodeTampermonkeyValue(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    return raw;
  }
  const tag = raw[0];
  const body = raw.slice(1);
  if (tag === "o") {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (tag === "s") {
    return body;
  }
  if (tag === "b") {
    return body === "true";
  }
  if (tag === "n") {
    return Number(body);
  }
  return raw;
}

export async function applyConfigToTampermonkey(context, extId, config) {
  const normalized = normalizeSharedConfig(config);
  if (!normalized) {
    return false;
  }
  const entries = [];
  if (normalized.settings) {
    entries.push(["biliskip:v1:settings", encodeTampermonkeyValue(normalized.settings)]);
  }
  if (normalized.deepseekKey) {
    entries.push(["biliskip:v1:deepseekKey", encodeTampermonkeyValue(normalized.deepseekKey)]);
  }
  if (normalized.gatewaySecret) {
    entries.push(["biliskip:v1:gatewaySecret", encodeTampermonkeyValue(normalized.gatewaySecret)]);
  }
  if (normalized.asrApiSecret) {
    entries.push(["biliskip:v1:asrApiSecret", encodeTampermonkeyValue(normalized.asrApiSecret)]);
  }
  if (entries.length === 0) {
    return false;
  }
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html#nav=dashboard`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    const applied = await page.evaluate(async (encodedEntries) => {
      const all = await chrome.storage.local.get(null);
      const stKey = Object.keys(all).find((key) => key.startsWith("!extdb.@st#"));
      if (!stKey) {
        return false;
      }
      const uuid = stKey.slice("!extdb.@st#".length);
      for (const [key, value] of encodedEntries) {
        await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            {
              method: "saveStorageKey",
              uuid,
              key,
              value,
              removed: false,
              ts: Date.now(),
              id: "options",
            },
            () => resolve(true),
          );
        });
      }
      return true;
    }, entries);
    if (applied) {
      await page.waitForTimeout(300);
    }
    return applied;
  } finally {
    await page.close().catch(() => {});
  }
}

export async function readConfigFromTampermonkey(context, extId) {
  try {
    const raw = await withChromeStoragePage(context, extId, (target) =>
      target.evaluate(async () => {
        const all = await chrome.storage.local.get(null);
        const stKey = Object.keys(all).find((key) => key.startsWith("!extdb.@st#"));
        const data = stKey ? all[stKey]?.value?.data || {} : {};
        return {
          settings: data["biliskip:v1:settings"] ?? null,
          deepseekKey: data["biliskip:v1:deepseekKey"] ?? "",
          gatewaySecret: data["biliskip:v1:gatewaySecret"] ?? null,
          asrApiSecret: data["biliskip:v1:asrApiSecret"] ?? null,
        };
      }),
    );
    return normalizeSharedConfig({
      settings: decodeTampermonkeyValue(raw?.settings),
      deepseekKey: decodeTampermonkeyValue(raw?.deepseekKey),
      gatewaySecret: decodeTampermonkeyValue(raw?.gatewaySecret),
      asrApiSecret: decodeTampermonkeyValue(raw?.asrApiSecret),
    });
  } catch {
    return null;
  }
}

function defaultListDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function playwrightCacheDir({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
} = {}) {
  const configured = String(env.PLAYWRIGHT_BROWSERS_PATH || "").trim();
  if (configured && configured !== "0") {
    return configured;
  }
  if (platform === "win32") {
    const localAppData =
      String(env.LOCALAPPDATA || "").trim() || path.join(homeDir, "AppData", "Local");
    return path.join(localAppData, "ms-playwright");
  }
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Caches", "ms-playwright");
  }
  const xdgCache = String(env.XDG_CACHE_HOME || "").trim() || path.join(homeDir, ".cache");
  return path.join(xdgCache, "ms-playwright");
}

function chromiumBinaryCandidates(revDir, platform, listDirs) {
  if (platform === "win32") {
    return [
      path.join(revDir, "chrome-win64", "chrome.exe"),
      path.join(revDir, "chrome-win", "chrome.exe"),
    ];
  }
  if (platform === "darwin") {
    const macDirs = listDirs(revDir)
      .filter((name) => name.startsWith("chrome-mac"))
      .sort();
    if (macDirs.length > 0) {
      return macDirs.map((name) =>
        path.join(revDir, name, "Chromium.app", "Contents", "MacOS", "Chromium"),
      );
    }
    return [
      path.join(revDir, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
      path.join(revDir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
    ];
  }
  return [
    path.join(revDir, "chrome-linux", "chrome"),
    path.join(revDir, "chrome-linux64", "chrome"),
  ];
}

export function resolveChromiumExecutablePath(
  chromium,
  {
    env = process.env,
    exists = existsSync,
    listDirs = defaultListDirs,
    platform = process.platform,
    homeDir = os.homedir(),
    log = console.log,
  } = {},
) {
  const override = String(env.BILISKIP_CHROME || "").trim();
  if (override) {
    return override;
  }
  const expected = chromium?.executablePath?.() || "";
  if (expected && exists(expected)) {
    return expected;
  }
  const cacheDir = playwrightCacheDir({ env, platform, homeDir });
  const revisions = listDirs(cacheDir)
    .map((name) => {
      const match = /^chromium-(\d+)$/.exec(name);
      return match ? { name, rev: Number(match[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.rev - a.rev);
  for (const item of revisions) {
    const revDir = path.join(cacheDir, item.name);
    for (const candidate of chromiumBinaryCandidates(revDir, platform, listDirs)) {
      if (exists(candidate)) {
        log?.(`[browser] Using installed Playwright Chromium fallback: ${candidate}`);
        return candidate;
      }
    }
  }
  return expected;
}

async function launchProfile(
  chromium,
  name,
  extensionPath,
  options,
  windowPosition,
  reset = false,
) {
  const profileDir = path.join(profilesDirFor(options), name);
  if (options.fresh || reset) {
    await rm(profileDir, { recursive: true, force: true });
  }
  await mkdir(profileDir, { recursive: true });
  const executablePath = resolveChromiumExecutablePath(chromium);
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: options.headless,
    locale: "zh-CN",
    viewport: options.headless ? { width: 1440, height: 860 } : null,
    args: browserArgs(extensionPath, options, windowPosition),
  });
  await restoreBilibiliCookies(context);
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker", { timeout: 20000 }));
  return { context, worker, extId: new URL(worker.url()).host, profileDir };
}

async function enableUserScriptsPermission(context, extId) {
  const page = await context.newPage();
  try {
    await page.goto(`chrome://extensions/?id=${extId}`);
    await page.waitForTimeout(800);
    const enabled = await page.evaluate(() => {
      const findRow = (root) => {
        for (const element of root.querySelectorAll("*")) {
          if (
            element.id === "allow-user-scripts" ||
            (element.tagName === "EXTENSIONS-TOGGLE-ROW" &&
              /user script|用户脚本/i.test(element.innerText || ""))
          ) {
            return element;
          }
          if (element.shadowRoot) {
            const nested = findRow(element.shadowRoot);
            if (nested) {
              return nested;
            }
          }
        }
        return null;
      };
      const row = findRow(document);
      if (!row) {
        return "not-found";
      }
      if (!row.checked) {
        const toggle = row.shadowRoot?.querySelector("cr-toggle") || row;
        toggle.click();
        return "enabled-now";
      }
      return "already-enabled";
    });
    if (enabled === "enabled-now") {
      await page.waitForTimeout(1000);
    }
    return enabled;
  } finally {
    await page.close();
  }
}

async function installUserscriptIntoTampermonkey(context, extId, userscriptCode) {
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(userscriptCode);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html#nav=utils`);
    const urlInput = page.locator("#input_dXRpbHNfdXRpbHM_url");
    await urlInput.waitFor({ timeout: 15000 });
    await urlInput.fill(`http://127.0.0.1:${port}/biliskip.user.js`);
    await page.locator("#input_dXRpbHNfdXRpbHNfaV91cmw_bu").click();
    let ask = null;
    const deadline = Date.now() + 20000;
    while (!ask && Date.now() < deadline) {
      ask = context.pages().find((candidate) => candidate.url().includes("ask.html")) || null;
      if (!ask) {
        await page.waitForTimeout(250);
      }
    }
    assert.ok(ask, "Tampermonkey install confirmation tab (ask.html) did not open.");
    await ask.waitForLoadState("domcontentloaded");
    const confirmButton = ask
      .locator(
        "input.button.install, input.button.reinstall, input.button.update, input.button.overwrite",
      )
      .first();
    await confirmButton.waitFor({ timeout: 15000 });
    const closePromise = ask.waitForEvent("close", { timeout: 60000 });
    await confirmButton.click();
    await closePromise;
    // Give Tampermonkey a moment to register the freshly installed script before navigation.
    await page.waitForTimeout(2000);
  } finally {
    await page.close();
    server.close();
  }
}

async function enableChromeAutoSkip(context, extId) {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html`);
    const checkbox = page.locator("#auto-skip");
    await checkbox.waitFor({ timeout: 15000 });
    if (!(await checkbox.isChecked())) {
      await checkbox.check();
    }
    await page.waitForFunction(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      return Boolean(settings?.autoSkip && settings?.sharedRead);
    });
    const manifest = await page.evaluate(() => chrome.runtime.getManifest());
    return {
      version: manifest.version,
      localOnly: /local trial/i.test(manifest.version_name || ""),
    };
  } finally {
    await page.close();
  }
}

async function waitForBiliSkipReady(page, rootId) {
  const mounted = await page
    .waitForFunction((id) => Boolean(document.getElementById(id)), rootId, { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  if (!mounted) {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForFunction((id) => Boolean(document.getElementById(id)), rootId, {
      timeout: 20000,
    });
  }
  await page.waitForFunction(
    (id) => ["ready", "idle", "error"].includes(document.getElementById(id)?.dataset.state),
    rootId,
    { timeout: 30000 },
  );
  await page.waitForTimeout(1000);
  return page.evaluate((id) => {
    const root = document.getElementById(id);
    const markers = Array.from(document.querySelectorAll(".biliskip-native-marker"))
      .map((marker) => ({
        start: Number(marker.dataset.start),
        end: Number(marker.dataset.end),
        brand: marker.dataset.brand || "",
      }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const button = document.querySelector(".biliskip-player-button");
    return {
      url: location.href,
      title: document.title,
      dataset: root ? { ...root.dataset } : null,
      markerCount: markers.length,
      markers,
      firstMarker: markers[0] || null,
      hasPlayerButton: Boolean(button),
    };
  }, rootId);
}

function resolveExpectedSkipEnds(segment, markers = []) {
  const expectedEnds = [segment.end];
  let chainEnd = segment.end;
  const sorted = [...markers]
    .filter((item) => Number.isFinite(item?.start) && Number.isFinite(item?.end))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  for (const item of sorted) {
    if (item.start <= chainEnd + 2.5 && item.end > chainEnd) {
      chainEnd = item.end;
      expectedEnds.push(chainEnd);
    }
  }
  return expectedEnds;
}

async function verifySkipBehavior(page, rootId, segment, markers = []) {
  const ready = await page
    .waitForFunction(
      () => {
        const video = document.querySelector(".bpx-player-container video");
        return Boolean(video && Number.isFinite(video.duration) && video.duration > 30);
      },
      null,
      { timeout: 15000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!ready) {
    return { attempted: false, reason: "video-metadata-unavailable" };
  }
  const expectedEnds = resolveExpectedSkipEnds(segment, markers);
  // Seek just before the ad segment and let natural playback enter it (manual seek inside does not bounce).
  const leadIn = Math.max(0, segment.start - 0.8);
  await page.evaluate((seekTime) => {
    const video = document.querySelector(".bpx-player-container video");
    if (video) {
      video.muted = true;
      video.currentTime = seekTime;
      void video.play().catch(() => {});
    }
  }, leadIn);
  await page.waitForTimeout(2500);
  return page.evaluate(
    ({ id, ends }) => {
      const root = document.getElementById(id);
      const video = document.querySelector(".bpx-player-container video");
      const currentTime = video ? Number(video.currentTime.toFixed(3)) : null;
      const jumpedToEnd =
        currentTime !== null && ends.some((targetEnd) => Math.abs(currentTime - targetEnd) <= 3);
      return {
        attempted: true,
        currentTime,
        expectedEnd: ends[ends.length - 1],
        expectedEnds: ends,
        jumpedToEnd,
        lastAction: root?.dataset.lastAction || "",
      };
    },
    { id: rootId, ends: expectedEnds },
  );
}

function cleanE2eSettings() {
  return {
    ...DEFAULT_SETTINGS,
    autoSkip: true,
    sharedRead: true,
    sharedUpload: true,
    autoUpload: true,
    petDialogueVersion: PET_DIALOGUE_VERSION,
  };
}

async function applyChromeE2eSettings(context, extId, settings) {
  await withChromeStoragePage(context, extId, (target) =>
    target.evaluate(
      async ({ nextSettings, settingsVersion }) => {
        await chrome.storage.local.set({
          settings: nextSettings,
          settingsVersion,
          deepseekKey: "",
          gatewaySecret: null,
          asrApiSecret: null,
        });
      },
      { nextSettings: settings, settingsVersion: SETTINGS_VERSION },
    ),
  );
}

async function resetChromeE2eSettings(context, extId) {
  await applyChromeE2eSettings(context, extId, cleanE2eSettings());
}

async function applyTampermonkeyE2eSettings(context, extId, settings) {
  const entries = [
    ["biliskip:v1:settings", encodeTampermonkeyValue(settings)],
    ["biliskip:v1:deepseekKey", encodeTampermonkeyValue("")],
    ["biliskip:v1:gatewaySecret", encodeTampermonkeyValue(null)],
    ["biliskip:v1:asrApiSecret", encodeTampermonkeyValue(null)],
  ];
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html#nav=dashboard`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    await page.evaluate(async (encodedEntries) => {
      const all = await chrome.storage.local.get(null);
      const stKey = Object.keys(all).find((key) => key.startsWith("!extdb.@st#"));
      if (!stKey) {
        return;
      }
      const uuid = stKey.slice("!extdb.@st#".length);
      for (const [key, value] of encodedEntries) {
        await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            {
              method: "saveStorageKey",
              uuid,
              key,
              value,
              removed: false,
              ts: Date.now(),
              id: "options",
            },
            () => resolve(true),
          );
        });
      }
    }, entries);
    await page.waitForTimeout(250);
  } finally {
    await page.close().catch(() => {});
  }
}

async function resetTampermonkeyE2eSettings(context, extId) {
  await applyTampermonkeyE2eSettings(context, extId, cleanE2eSettings());
}

async function clearVideoCacheForTarget(context, extId, isChrome, bvid) {
  if (isChrome) {
    await withChromeStoragePage(context, extId, (target) =>
      target.evaluate(async (targetBvid) => {
        const db = await new Promise((resolve, reject) => {
          const req = globalThis.indexedDB.open("biliskip-v1", 2);
          req.onupgradeneeded = () => {
            const database = req.result;
            for (const [name, keyPath] of [
              ["records", "key"],
              ["contexts", "route"],
              ["jobs", "route"],
              ["outbox", "id"],
              ["events", "id"],
              ["transcripts", "key"],
            ]) {
              if (!database.objectStoreNames.contains(name)) {
                database.createObjectStore(
                  name,
                  name === "events" ? { keyPath, autoIncrement: true } : { keyPath },
                );
              }
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        try {
          for (const [storeName, keyField] of [
            ["records", "key"],
            ["transcripts", "key"],
            ["contexts", "route"],
            ["jobs", "route"],
            ["outbox", "id"],
          ]) {
            if (!db.objectStoreNames.contains(storeName)) {
              continue;
            }
            const rows = await new Promise((resolve, reject) => {
              const tx = db.transaction(storeName, "readonly");
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = () => resolve(req.result || []);
              req.onerror = () => reject(req.error);
            });
            const toDelete = rows
              .filter((row) => JSON.stringify(row).includes(targetBvid))
              .map((row) => row?.[keyField])
              .filter(Boolean);
            if (toDelete.length > 0) {
              await new Promise((resolve, reject) => {
                const tx = db.transaction(storeName, "readwrite");
                const store = tx.objectStore(storeName);
                for (const key of toDelete) {
                  store.delete(key);
                }
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
              });
            }
          }
        } finally {
          db.close();
        }
      }, bvid),
    );
    return;
  }

  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/options.html#nav=dashboard`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    await page.evaluate(async (targetBvid) => {
      const all = await chrome.storage.local.get(null);
      const stKey = Object.keys(all).find((key) => key.startsWith("!extdb.@st#"));
      if (!stKey) {
        return;
      }
      const uuid = stKey.slice("!extdb.@st#".length);
      const data = all[stKey]?.value?.data || {};
      for (const [key, value] of Object.entries(data)) {
        const isCacheKey =
          key.startsWith("biliskip:v1:records:") ||
          key.startsWith("biliskip:v1:transcripts:") ||
          key.startsWith("biliskip:v1:outbox:");
        if (isCacheKey && (key.includes(targetBvid) || String(value || "").includes(targetBvid))) {
          await new Promise((resolve) => {
            chrome.runtime.sendMessage(
              {
                method: "saveStorageKey",
                uuid,
                key,
                value: null,
                removed: true,
                ts: Date.now(),
                id: "options",
              },
              () => resolve(true),
            );
          });
        }
      }
    }, bvid);
    await page.waitForTimeout(250);
  } finally {
    await page.close().catch(() => {});
  }
}

async function ensureChromeLocalMockPermission(context, extId, extraUrls = []) {
  const patterns = new Set(["http://127.0.0.1/*"]);
  for (const rawUrl of extraUrls) {
    if (!rawUrl) {
      continue;
    }
    try {
      const parsed = new URL(rawUrl);
      patterns.add(`${parsed.protocol}//${parsed.hostname}/*`);
    } catch {
      // Ignore malformed extra URLs.
    }
  }
  const extPage = await context.newPage();
  try {
    try {
      await extPage.goto(`chrome://extensions/?id=${extId}`, {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
    } catch {
      await extPage.waitForTimeout(300);
      await extPage.goto(`chrome://extensions/?id=${extId}`, {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
    }
    await extPage.evaluate(
      async ({ id, origins }) => {
        if (chrome?.developerPrivate?.addHostPermission) {
          for (const origin of origins) {
            await chrome.developerPrivate.addHostPermission(id, origin).catch(() => {});
          }
        }
      },
      { id: extId, origins: [...patterns] },
    );
  } finally {
    await extPage.close().catch(() => {});
  }
}

async function attachClosedShadowTracker(page) {
  // Test-only observer to locate coordinates inside closed ShadowRoot drawers; interactions still use real mouse/keyboard.
  await page.addInitScript(() => {
    if (window.__BILISKIP_E2E_SHADOWS) {
      return;
    }
    const orig = Element.prototype.attachShadow;
    const roots = new WeakMap();
    window.__BILISKIP_E2E_SHADOWS = roots;
    Element.prototype.attachShadow = function (init) {
      const sr = orig.call(this, init);
      roots.set(this, sr);
      return sr;
    };
  });
}

async function openUserscriptSettingsDrawer(page, panelId) {
  const alreadyOpen = await page.evaluate((id) => Boolean(document.getElementById(id)), panelId);
  if (!alreadyOpen) {
    await page.locator(".biliskip-player-button").waitFor({ state: "visible", timeout: 20000 });
    await page.locator(".biliskip-player-button").click();
    await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
      timeout: 10000,
    });
    await page.waitForTimeout(250);
  }
  const settingsVisible = await page.evaluate((id) => {
    const sr = window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id));
    const mount = sr?.querySelector("#settings-mount");
    return Boolean(mount && !mount.hidden);
  }, panelId);
  if (!settingsVisible) {
    const pt = await page.evaluate((id) => {
      const sr = window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id));
      const el = sr?.querySelector("#options");
      if (!el) {
        return null;
      }
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, panelId);
    assert.ok(pt, "Missing #options button in userscript panel drawer.");
    await page.mouse.click(pt.x, pt.y);
  }
  await page.waitForFunction(
    (id) => {
      const sr = window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id));
      return (sr?.querySelector("#key-state")?.textContent || "").trim().length > 0;
    },
    panelId,
    { timeout: 10000 },
  );
}

function createSettingsDriver({ target, page, panelId, rootId }) {
  const isDrawer = target === "userscript";

  const clickPointOf = async (selector) => {
    const pt = await page.evaluate(
      ({ drawer, id, sel }) => {
        const root = drawer
          ? window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id))
          : document;
        const el = root?.querySelector(sel);
        if (!el) {
          return null;
        }
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      },
      { drawer: isDrawer, id: panelId, sel: selector },
    );
    assert.ok(pt, `Element not found in ${target} settings UI: ${selector}`);
    return pt;
  };

  const driver = {
    async openTab(tabId) {
      await driver.click(isDrawer ? `#jump-${tabId}` : `#nav-${tabId}`);
      await page.waitForTimeout(120);
    },
    async clickProvider(provider) {
      const selector = provider === "deepseek" ? "#preset-deepseek" : "#preset-custom";
      await driver.click(selector);
      await page.waitForTimeout(120);
    },
    async click(selector) {
      const pt = await clickPointOf(selector);
      await page.mouse.click(pt.x, pt.y);
    },
    async fillInput(selector, value, { blur = true } = {}) {
      const pt = await clickPointOf(selector);
      await page.mouse.click(pt.x, pt.y);
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      if (value) {
        await page.keyboard.type(value);
      }
      if (blur) {
        await page.keyboard.press("Tab");
      }
      await page.waitForTimeout(150);
    },
    async setToggle(selector, checked) {
      const state = await driver.query(selector);
      assert.equal(state.exists, true, `Toggle not found: ${selector}`);
      if (state.checked !== checked) {
        await driver.click(selector);
        await driver.waitFor(async () => (await driver.query(selector)).checked === checked);
      }
    },
    async selectOption(selector, value) {
      // Playwright locator.selectOption dispatches an untrusted Event("change") which settings-app ignores.
      // Focusing the <select> and stepping with real Arrow keys fires genuine isTrusted=true change events.
      const info = await page.evaluate(
        ({ drawer, id, sel, want }) => {
          const root = drawer
            ? window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id))
            : document;
          const select = root?.querySelector(sel);
          if (!select) {
            return null;
          }
          select.scrollIntoView({ block: "center" });
          select.focus();
          const options = [...select.options];
          const targetIndex = options.findIndex((o) => o.value === want);
          return { currentIndex: select.selectedIndex, targetIndex };
        },
        { drawer: isDrawer, id: panelId, sel: selector, want: value },
      );
      assert.ok(info && info.targetIndex >= 0, `Option "${value}" not found in ${selector}`);
      const delta = info.targetIndex - info.currentIndex;
      const key = delta > 0 ? "ArrowDown" : "ArrowUp";
      for (let i = 0; i < Math.abs(delta); i++) {
        await page.keyboard.press(key);
      }
      await driver.waitFor(async () => (await driver.query(selector)).value === value);
      await page.waitForTimeout(120);
    },
    async query(selector) {
      return page.evaluate(
        ({ drawer, id, sel }) => {
          const root = drawer
            ? window.__BILISKIP_E2E_SHADOWS?.get(document.getElementById(id))
            : document;
          const el = root?.querySelector(sel);
          if (!el) {
            return {
              exists: false,
              hidden: true,
              disabled: true,
              checked: false,
              value: "",
              text: "",
              ariaPressed: "",
              ariaExpanded: "",
              dataState: "",
              optionValues: [],
              hasSvg: false,
            };
          }
          return {
            exists: true,
            hidden: Boolean(el.hidden),
            disabled: Boolean(el.disabled),
            checked: Boolean(el.checked),
            value: typeof el.value === "string" ? el.value : "",
            text: (el.textContent || "").trim(),
            ariaPressed: el.getAttribute("aria-pressed") || "",
            ariaExpanded: el.getAttribute("aria-expanded") || "",
            dataState: el.dataset?.state || "",
            optionValues:
              el.tagName === "SELECT" ? [...el.options].map((option) => option.value) : [],
            hasSvg: Boolean(el.querySelector("svg")),
          };
        },
        { drawer: isDrawer, id: panelId, sel: selector },
      );
    },
    async waitFor(predicate, { timeout = 10000, label = "condition" } = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (await predicate()) {
          return;
        }
        await page.waitForTimeout(50);
      }
      throw new Error(`Timed out waiting for ${label} in ${target} settings UI.`);
    },
    async waitForSaved() {
      const statusId = isDrawer ? "#settings-status" : "#save-status";
      await driver.waitFor(
        async () => {
          const state = (await driver.query(statusId)).dataState;
          return state === "saved" || state === "";
        },
        { label: `${statusId} saved` },
      );
      await page.waitForTimeout(150);
    },
    async reloadSettings() {
      if (!isDrawer) {
        await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
        await page.waitForFunction(
          () => (document.querySelector("#key-status")?.textContent || "").trim().length > 0,
          null,
          { timeout: 10000 },
        );
        return;
      }
      await page.keyboard.press("Escape");
      await page.waitForFunction((id) => !document.getElementById(id), panelId, { timeout: 5000 });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      await waitForBiliSkipReady(page, rootId);
      await openUserscriptSettingsDrawer(page, panelId);
    },
  };

  return driver;
}

async function runTargetVerification(
  chromium,
  target,
  options,
  outDir,
  windowPosition,
  sharedConfig,
  mockServer = null,
) {
  const isChrome = target === "chrome";
  const rootId = isChrome ? "biliskip-extension-root" : "biliskip-userscript-root";
  const panelId = isChrome ? "biliskip-extension-panel" : "biliskip-userscript-panel";
  const targetOut = path.join(outDir, target);
  await mkdir(targetOut, { recursive: true });

  const selected = selectScenarios({ suite: options.suite, only: options.only, target });
  const localScenarios = selected.filter((item) => item.suite === "local");
  const runPlayerSkip = selected.some((item) => item.id === PLAYER_SKIP_SCENARIO.id);
  const extraPlayerScenarios = selected.filter(
    (item) => item.suite === "player" && item.id !== PLAYER_SKIP_SCENARIO.id && item.run,
  );

  let extensionPath = path.join(ROOT, "extension");
  let userscriptCode = "";
  if (!isChrome) {
    const built = await bundleUserscript();
    userscriptCode = built.code;
    await mkdir(path.join(ROOT, "dist"), { recursive: true });
    await writeFile(path.join(ROOT, "dist", "biliskip.user.js"), userscriptCode, "utf8");
    extensionPath = await ensureTampermonkeyExtension();
  }

  // Tampermonkey 5.x unpacked MV3 userScripts world can break across Chromium restarts,
  // so always boot userscript runs from a clean profile while reusing saved cookies & config.
  const { context, extId } = await launchProfile(
    chromium,
    isChrome ? "chrome-ext" : "userscript",
    extensionPath,
    options,
    windowPosition,
    !isChrome,
  );
  const report = {
    target,
    startedAt: new Date().toISOString(),
    modelRequests: 0,
    biliskipErrors: [],
    checks: {},
    scenarios: [],
  };

  context.on("request", (request) => {
    try {
      if (new URL(request.url()).hostname === "api.deepseek.com") {
        report.modelRequests += 1;
      }
    } catch {
      // Ignore non-HTTP internal URLs.
    }
  });

  let localOnly = false;
  try {
    if (isChrome) {
      // Chrome caches unpacked MV3 service workers in persistent profiles across restarts;
      // reload the unpacked extension on launch so background.js always matches disk.
      await reloadUnpackedChromeExtension(context, extId);
      const manifest = await withChromeStoragePage(context, extId, (p) =>
        p.evaluate(() => chrome.runtime.getManifest()),
      );
      assert.equal(manifest.version, BUILD_VERSION, "Loaded extension version mismatch.");
      report.version = manifest.version;
      localOnly = /local trial/i.test(manifest.version_name || "");
      report.mode = localOnly ? "local-only" : "shared-cache";
    } else {
      report.userScriptsPermission = await enableUserScriptsPermission(context, extId);
      await installUserscriptIntoTampermonkey(context, extId, userscriptCode);
      report.version = `${BUILD_VERSION}.1`;
      report.mode = "shared-cache";
    }

    const page = context.pages()[0] || (await context.newPage());
    page.on("pageerror", (error) => {
      if (/biliskip/i.test(error.message || "")) {
        report.biliskipErrors.push(error.message);
      }
    });

    // 1. Run local settings/LLM/ASR scenarios inside this single browser session.
    if (localScenarios.length > 0) {
      assert.ok(mockServer, "Local E2E scenarios require the local mock gateway server.");
      let settingsPage = page;
      if (isChrome) {
        await ensureChromeLocalMockPermission(context, extId);
        await resetChromeE2eSettings(context, extId);
        settingsPage = await context.newPage();
        settingsPage.on("pageerror", (error) => {
          report.biliskipErrors.push(error.message);
        });
        await settingsPage.goto(`chrome-extension://${extId}/options.html`, {
          waitUntil: "domcontentloaded",
          timeout: 15000,
        });
        await settingsPage.waitForFunction(
          () => (document.querySelector("#key-status")?.textContent || "").trim().length > 0,
          null,
          { timeout: 10000 },
        );
      } else {
        await resetTampermonkeyE2eSettings(context, extId);
        await attachClosedShadowTracker(page);
        const initialVideo = options.videos[0] || DEFAULT_VIDEOS[0];
        console.log(
          `[${target}] Opening https://www.bilibili.com/video/${initialVideo}/ for local scenarios ...`,
        );
        await page.goto(`https://www.bilibili.com/video/${initialVideo}/`, {
          waitUntil: "domcontentloaded",
          timeout: 45000,
        });
        await waitForBiliSkipReady(page, rootId);
        await openUserscriptSettingsDrawer(page, panelId);
      }

      const ui = createSettingsDriver({ target, page: settingsPage, panelId, rootId });
      const applySettings = (nextSettings) =>
        isChrome
          ? applyChromeE2eSettings(context, extId, nextSettings)
          : applyTampermonkeyE2eSettings(context, extId, nextSettings);
      const resetSettings = () =>
        isChrome
          ? resetChromeE2eSettings(context, extId)
          : resetTampermonkeyE2eSettings(context, extId);
      const clearVideoCache = (bvid) => clearVideoCacheForTarget(context, extId, isChrome, bvid);
      for (const scenario of localScenarios) {
        const started = Date.now();
        console.log(`[${target}] Running scenario "${scenario.id}" ...`);
        try {
          const outcome = await scenario.run({
            target,
            context,
            page: settingsPage,
            extId,
            rootId,
            panelId,
            mockServer,
            ui,
            waitForBiliSkipReady,
            applySettings,
            clearVideoCache,
            resetSettings,
          });
          const elapsedMs = Date.now() - started;
          report.scenarios.push({
            id: scenario.id,
            title: scenario.title,
            suite: scenario.suite,
            status: "passed",
            elapsedMs,
            assertions: outcome?.assertions || [],
          });
          console.log(`[${target}] Scenario "${scenario.id}" PASS (${elapsedMs}ms)`);
        } catch (error) {
          report.scenarios.push({
            id: scenario.id,
            title: scenario.title,
            suite: scenario.suite,
            status: "failed",
            elapsedMs: Date.now() - started,
            error: error.message,
          });
          throw error;
        }
      }

      if (isChrome) {
        await settingsPage.close().catch(() => {});
        await resetChromeE2eSettings(context, extId);
      } else {
        await page.keyboard.press("Escape").catch(() => {});
        await page
          .waitForFunction((id) => !document.getElementById(id), panelId, { timeout: 5000 })
          .catch(() => {});
        await resetTampermonkeyE2eSettings(context, extId);
      }
    }

    // 2. Run real Bilibili player/panel/skip/local-cache scenario if selected.
    if (runPlayerSkip) {
      const playerStarted = Date.now();
      const playerAssertions = [];
      if (isChrome) {
        if (sharedConfig && localScenarios.length === 0) {
          await applyConfigToChrome(context, extId, sharedConfig);
        }
        await enableChromeAutoSkip(context, extId);
      } else if (sharedConfig && localScenarios.length === 0) {
        await applyConfigToTampermonkey(context, extId, sharedConfig);
      }

      let matched = null;
      for (const bvid of options.videos) {
        console.log(`[${target}] Opening https://www.bilibili.com/video/${bvid}/ ...`);
        await page.goto(`https://www.bilibili.com/video/${bvid}/`, {
          waitUntil: "domcontentloaded",
          timeout: 45000,
        });
        const diag = await waitForBiliSkipReady(page, rootId);
        const readyWithAds = diag.dataset?.state === "ready" && diag.markerCount > 0;
        const readyLocalOnly =
          localOnly && diag.dataset?.state === "idle" && Boolean(diag.dataset?.subtitleSource);
        if (readyWithAds || readyLocalOnly) {
          matched = { bvid, ...diag };
          break;
        }
        console.log(
          `[${target}] ${bvid} state=${diag.dataset?.state} markers=${diag.markerCount} subtitle=${diag.dataset?.subtitleSource || "-"}, trying next...`,
        );
      }

      assert.ok(
        matched,
        `[${target}] No benchmark video reached expected ${localOnly ? "idle+subtitle (local-only)" : "ready+markers"} state.`,
      );
      assert.equal(matched.hasPlayerButton, true, `[${target}] Missing native player button.`);
      playerAssertions.push("player-button-and-markers");
      if (!options.allowModel) {
        assert.equal(report.modelRequests, 0, `[${target}] Unexpected paid DeepSeek API request.`);
      }
      assert.equal(report.biliskipErrors.length, 0, `[${target}] BiliSkip pageerror detected.`);

      report.video = {
        bvid: matched.bvid,
        title: matched.title,
        state: matched.dataset.state,
        cacheSource: matched.dataset.cacheSource,
        subtitleSource: matched.dataset.subtitleSource,
        markerCount: matched.markerCount,
        firstMarker: matched.firstMarker,
      };

      await page.screenshot({ path: path.join(targetOut, "player-ready.png") });

      // Open drawer with a real trusted user click.
      await page.locator(".biliskip-player-button").click();
      await page.waitForFunction((id) => Boolean(document.getElementById(id)), panelId, {
        timeout: 10000,
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(targetOut, "panel-open.png") });
      report.checks.panelOpened = true;
      await page.keyboard.press("Escape");
      await page.waitForFunction((id) => !document.getElementById(id), panelId, { timeout: 5000 });
      report.checks.panelClosed = true;
      playerAssertions.push("panel-open-and-close");

      // Test real skip behavior when Chrome autoSkip is enabled and ad markers are present.
      if (isChrome && matched.firstMarker) {
        const skipResult = await verifySkipBehavior(
          page,
          rootId,
          matched.firstMarker,
          matched.markers,
        );
        report.checks.autoSkip = skipResult;
        if (skipResult.attempted) {
          assert.equal(
            skipResult.jumpedToEnd,
            true,
            `[${target}] Expected seek into ad to skip near ${skipResult.expectedEnds.join(" or ")}, got ${skipResult.currentTime}`,
          );
          playerAssertions.push("auto-skip");
        }
      }

      // Reload and confirm persistence / clean re-mount with zero API calls.
      await page.waitForTimeout(1500);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
      const reloaded = await waitForBiliSkipReady(page, rootId);
      if (matched.dataset.state === "ready") {
        assert.equal(
          reloaded.dataset?.state,
          "ready",
          `[${target}] Reload did not reach ready (${JSON.stringify(reloaded.dataset)}).`,
        );
        assert.equal(
          reloaded.dataset?.cacheSource,
          "local-cache",
          `[${target}] Expected reload to hit local-cache, got ${reloaded.dataset?.cacheSource}`,
        );
        report.checks.reloadLocalCache = true;
        playerAssertions.push("reload-local-cache");
      } else {
        assert.equal(
          reloaded.hasPlayerButton,
          true,
          `[${target}] Reload lost native player button.`,
        );
        assert.ok(
          reloaded.dataset?.state === "idle" || reloaded.dataset?.errorCode === "NO_SUBTITLE",
          `[${target}] Unexpected reload state in local-only mode: ${JSON.stringify(reloaded.dataset)}`,
        );
        report.checks.reloadState = reloaded.dataset?.state;
      }
      if (!options.allowModel) {
        assert.equal(
          report.modelRequests,
          0,
          `[${target}] Reload triggered unexpected model call.`,
        );
      }
      report.scenarios.push({
        id: PLAYER_SKIP_SCENARIO.id,
        title: PLAYER_SKIP_SCENARIO.title,
        suite: PLAYER_SKIP_SCENARIO.suite,
        status: "passed",
        elapsedMs: Date.now() - playerStarted,
        assertions: playerAssertions,
      });
    }

    // 3. Run additional modular player scenarios (e.g. playback-urls, long-video-asr) in the same session.
    if (extraPlayerScenarios.length > 0) {
      const hasLongVideoAsr = extraPlayerScenarios.some(
        (item) => item.id === "long-video-asr" || item.id === "local-asr",
      );
      const hasCollectionStress = extraPlayerScenarios.some(
        (item) => item.id === "collection-stress",
      );
      if (hasLongVideoAsr) {
        await attachClosedShadowTracker(page);
      }
      if (isChrome) {
        if (hasLongVideoAsr || hasCollectionStress) {
          await ensureChromeLocalMockPermission(
            context,
            extId,
            hasLongVideoAsr ? [options.asrUrl] : [],
          );
        }
        if (!runPlayerSkip) {
          if (sharedConfig && localScenarios.length === 0) {
            await applyConfigToChrome(context, extId, sharedConfig);
          }
          await enableChromeAutoSkip(context, extId);
        }
      } else if (!runPlayerSkip && sharedConfig && localScenarios.length === 0) {
        await applyConfigToTampermonkey(context, extId, sharedConfig);
      }
      const applySettings = (nextSettings) =>
        isChrome
          ? applyChromeE2eSettings(context, extId, nextSettings)
          : applyTampermonkeyE2eSettings(context, extId, nextSettings);
      const resetSettings = () =>
        isChrome
          ? resetChromeE2eSettings(context, extId)
          : resetTampermonkeyE2eSettings(context, extId);
      const clearVideoCache = (bvid) => clearVideoCacheForTarget(context, extId, isChrome, bvid);
      for (const scenario of extraPlayerScenarios) {
        const started = Date.now();
        console.log(`[${target}] Running scenario "${scenario.id}" ...`);
        try {
          const outcome = await scenario.run({
            target,
            context,
            page,
            extId,
            rootId,
            panelId,
            targetOut,
            mockServer,
            waitForBiliSkipReady,
            applySettings,
            clearVideoCache,
            resetSettings,
            report,
            options,
          });
          const elapsedMs = Date.now() - started;
          report.scenarios.push({
            id: scenario.id,
            title: scenario.title,
            suite: scenario.suite,
            status: "passed",
            elapsedMs,
            assertions: outcome?.assertions || [],
            ...(outcome?.metrics ? { metrics: outcome.metrics } : {}),
          });
          console.log(`[${target}] Scenario "${scenario.id}" PASS (${elapsedMs}ms)`);
        } catch (error) {
          report.scenarios.push({
            id: scenario.id,
            title: scenario.title,
            suite: scenario.suite,
            status: "failed",
            elapsedMs: Date.now() - started,
            error: error.message,
          });
          throw error;
        }
      }
    }

    if (!options.allowModel) {
      assert.equal(report.modelRequests, 0, `[${target}] Unexpected paid DeepSeek API request.`);
    }
    assert.equal(report.biliskipErrors.length, 0, `[${target}] BiliSkip pageerror detected.`);
    report.ok = true;

    return { target, context, page, extId, rootId, panelId, report };
  } catch (error) {
    report.ok = false;
    report.error = error.message;
    await context.close().catch(() => {});
    throw error;
  }
}

async function launchDevTarget(chromium, target, options, windowPosition, sharedConfig) {
  const isChrome = target === "chrome";
  const rootId = isChrome ? "biliskip-extension-root" : "biliskip-userscript-root";
  const panelId = isChrome ? "biliskip-extension-panel" : "biliskip-userscript-panel";

  let extensionPath = path.join(ROOT, "extension");
  let userscriptCode = "";
  if (!isChrome) {
    const built = await bundleUserscript();
    userscriptCode = built.code;
    await mkdir(path.join(ROOT, "dist"), { recursive: true });
    await writeFile(path.join(ROOT, "dist", "biliskip.user.js"), userscriptCode, "utf8");
    extensionPath = await ensureTampermonkeyExtension();
  }

  const { context, extId } = await launchProfile(
    chromium,
    isChrome ? "chrome-ext" : "userscript",
    extensionPath,
    options,
    windowPosition,
    !isChrome,
  );

  try {
    if (isChrome) {
      // Refresh unpacked MV3 service worker ScriptCache so persistent dev profiles never boot stale background.js.
      const reloadInfo = await reloadUnpackedChromeExtension(context, extId);
      console.log(
        `[dev][chrome] Refreshed unpacked extension on launch (${reloadInfo.reloadedVia}).`,
      );
      if (sharedConfig) {
        await applyConfigToChrome(context, extId, sharedConfig);
      }
    } else {
      await enableUserScriptsPermission(context, extId);
      await installUserscriptIntoTampermonkey(context, extId, userscriptCode);
      if (sharedConfig) {
        await applyConfigToTampermonkey(context, extId, sharedConfig);
      }
    }

    const page = context.pages()[0] || (await context.newPage());
    const initialVideo = options.videos[0] || DEFAULT_VIDEOS[0];
    console.log(`[dev][${target}] Opening https://www.bilibili.com/video/${initialVideo}/ ...`);
    await page.goto(`https://www.bilibili.com/video/${initialVideo}/`, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    return { target, context, page, extId, rootId, panelId };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

async function syncAndSaveSharedConfig(
  sessions,
  configState,
  { force = false, pushToAll = false } = {},
) {
  const chromeSession = sessions.find((session) => session.target === "chrome") || null;
  const userscriptSession = sessions.find((session) => session.target === "userscript") || null;
  const chromeSnapshot = chromeSession
    ? await readConfigFromChrome(chromeSession.context, chromeSession.extId)
    : null;
  const userscriptSnapshot = userscriptSession
    ? await readConfigFromTampermonkey(userscriptSession.context, userscriptSession.extId)
    : null;

  let resolved = resolveSharedConfigUpdate(
    configState.baseline,
    chromeSnapshot,
    userscriptSnapshot,
  );
  if (!resolved && force) {
    const fallback = chromeSnapshot || userscriptSnapshot || configState.baseline;
    if (fallback) {
      resolved = {
        config: fallback,
        source: chromeSnapshot ? "chrome" : userscriptSnapshot ? "userscript" : "baseline",
      };
    }
  }
  if (!resolved) {
    return false;
  }
  configState.lastWrittenFp = configFingerprint(resolved.config);
  await writeSharedConfigFile(resolved.config);
  configState.baseline = resolved.config;
  console.log(
    `[config] Saved shared BiliSkip config (from ${resolved.source}) to ${SHARED_CONFIG_FILE}`,
  );
  if (pushToAll) {
    if (chromeSession && resolved.source !== "chrome") {
      await applyConfigToChrome(chromeSession.context, chromeSession.extId, resolved.config).catch(
        () => {},
      );
    }
    if (userscriptSession && resolved.source !== "userscript") {
      await applyConfigToTampermonkey(
        userscriptSession.context,
        userscriptSession.extId,
        resolved.config,
      ).catch(() => {});
    }
  }
  return true;
}

async function saveBilibiliCookiesFromSessions(
  sessions,
  { force = false, cookieState = null } = {},
) {
  const ordered = [
    ...sessions.filter((session) => session.target === "chrome"),
    ...sessions.filter((session) => session.target !== "chrome"),
  ];
  for (const session of ordered) {
    try {
      const cookies = await session.context.cookies([
        "https://www.bilibili.com",
        "https://api.bilibili.com",
      ]);
      const loggedIn = hasBilibiliLoginCookie(cookies);
      if (!force && !loggedIn) {
        continue;
      }
      const fp = bilibiliCookieFingerprint(cookies);
      if (!force && cookieState && fp && fp === cookieState.lastFingerprint) {
        return false;
      }
      await mkdir(RUNTIME_ROOT, { recursive: true });
      await writeFile(SHARED_COOKIES_FILE, `${JSON.stringify(cookies, null, 2)}\n`, "utf8");
      if (cookieState) {
        cookieState.lastFingerprint = fp;
      }
      console.log(
        `[cookies] Saved ${cookies.length} Bilibili cookies (${loggedIn ? "logged-in" : "guest"}) to ${SHARED_COOKIES_FILE}`,
      );
      return true;
    } catch {
      // Skip closed or unreachable browser contexts.
    }
  }
  if (force) {
    console.log("[cookies] No active browser context available to save cookies.");
  }
  return false;
}

async function appendDevLog(line) {
  try {
    await mkdir(DEV_TELEMETRY_DIR, { recursive: true });
    await appendFile(
      DEV_CONSOLE_LOG,
      `[${new Date().toISOString()}] ${sanitizeDevLogText(line)}\n`,
      "utf8",
    );
  } catch {
    // Ignore best-effort dev telemetry write failures.
  }
}

function attachSessionLoggers(session) {
  const observedPages = new WeakSet();
  const bindPage = (page) => {
    if (!page || observedPages.has(page)) {
      return;
    }
    observedPages.add(page);
    page.on("pageerror", (error) => {
      const text = sanitizeDevLogText(error?.message || String(error));
      const line = `[${session.target}][pageerror] ${text}`;
      console.error(`[dev]${line}`);
      void appendDevLog(line);
    });
    page.on("console", (message) => {
      const type = message.type();
      const rawText = message.text() || "";
      const isBiliSkip = /biliskip/i.test(rawText);
      if (type === "error" || (type === "warning" && isBiliSkip)) {
        const text = sanitizeDevLogText(rawText);
        const line = `[${session.target}][console.${type}] ${text}`;
        if (isBiliSkip) {
          console.error(`[dev]${line}`);
        }
        void appendDevLog(line);
      }
    });
  };
  for (const page of session.context.pages()) {
    bindPage(page);
  }
  session.context.on("page", bindPage);
}

async function writeDevStatus(sessions, controlState = null) {
  const targets = {};
  for (const session of sessions) {
    const page = resolveActivePage(session);
    if (!page) {
      targets[session.target] = {
        open: false,
        lastReloadAt: session.lastReloadAt || null,
      };
      continue;
    }
    try {
      const info = await page.evaluate((id) => {
        const root = document.getElementById(id);
        const markers = document.querySelectorAll(".biliskip-native-marker").length;
        return {
          url: location.href,
          title: document.title,
          state: root?.dataset?.state || "",
          cacheSource: root?.dataset?.cacheSource || "",
          subtitleSource: root?.dataset?.subtitleSource || "",
          errorCode: root?.dataset?.errorCode || "",
          markerCount: markers,
        };
      }, session.rootId);
      targets[session.target] = {
        open: true,
        ...info,
        lastReloadAt: session.lastReloadAt || null,
      };
    } catch {
      targets[session.target] = {
        open: true,
        url: page.url(),
        lastReloadAt: session.lastReloadAt || null,
      };
    }
  }
  const payload = {
    updatedAt: new Date().toISOString(),
    pid: process.pid,
    reloadPaused: Boolean(controlState?.reloadPaused),
    manualPaused: Boolean(controlState?.manualPaused),
    pauseOwners: Array.isArray(controlState?.pauseOwners) ? controlState.pauseOwners : [],
    queuedFiles: Number(controlState?.queuedFiles || 0),
    targets,
  };
  try {
    await mkdir(DEV_TELEMETRY_DIR, { recursive: true });
    await writeFile(DEV_STATUS_FILE, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } catch {
    // Ignore best-effort dev telemetry write failures.
  }
}

async function syncPlayerAssetsIfChanged() {
  const outputs = [
    ["extension/player-assets.js", await playerAssetsSource()],
    ["extension/settings-ui.js", await settingsUiBundleSource()],
    ["extension/options.css", await settingsCssSource()],
  ];
  let changed = false;
  for (const [relativePath, nextSource] of outputs) {
    const targetPath = path.join(ROOT, relativePath);
    const currentSource = await readFile(targetPath, "utf8").catch(() => "");
    if (nextSource !== currentSource) {
      await writeFile(targetPath, nextSource, "utf8");
      console.log(`[watch] Regenerated ${relativePath} from shared UI assets.`);
      changed = true;
    }
  }
  return changed;
}

async function capturePageState(page, panelId) {
  try {
    const url = page.url();
    if (!isPlaybackPageUrl(url)) {
      return null;
    }
    return await page.evaluate((id) => {
      const video = document.querySelector(".bpx-player-container video");
      const currentTime =
        video && Number.isFinite(video.currentTime) ? Number(video.currentTime.toFixed(2)) : 0;
      const wasPlaying = Boolean(video && !video.paused);
      const panelOpen = Boolean(document.getElementById(id));
      return { currentTime, wasPlaying, panelOpen };
    }, panelId);
  } catch {
    return null;
  }
}

async function restorePageState(page, rootId, panelId, state) {
  try {
    await waitForBiliSkipReady(page, rootId);
  } catch (error) {
    console.error(`[watch] BiliSkip mount wait failed after reload: ${error.message}`);
  }
  if (!state) {
    return;
  }
  try {
    if (state.currentTime > 1) {
      await page
        .waitForFunction(
          () => Boolean(document.querySelector(".bpx-player-container video")),
          null,
          {
            timeout: 10000,
          },
        )
        .catch(() => {});
      await page.evaluate(({ currentTime, wasPlaying }) => {
        const video = document.querySelector(".bpx-player-container video");
        if (!video) {
          return;
        }
        video.currentTime = currentTime;
        if (wasPlaying) {
          void video.play().catch(() => {});
        }
      }, state);
    }
    if (state.panelOpen) {
      const alreadyOpen = await page
        .evaluate((id) => Boolean(document.getElementById(id)), panelId)
        .catch(() => false);
      if (!alreadyOpen) {
        await page
          .locator(".biliskip-player-button")
          .click({ timeout: 5000 })
          .catch(() => {});
      }
    }
  } catch {
    // Best-effort state restoration during interactive development.
  }
}

export async function reloadUnpackedChromeExtension(context, extId) {
  const extPage = await context.newPage();
  let reloadedVia = "developerPrivate.reload";
  try {
    try {
      await extPage.goto(`chrome://extensions/?id=${extId}`, {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
    } catch {
      await extPage.waitForTimeout(300);
      await extPage.goto(`chrome://extensions/?id=${extId}`, {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
    }
    const result = await extPage.evaluate(async (id) => {
      if (!chrome?.developerPrivate?.reload) {
        return { supported: false };
      }
      if (chrome.developerPrivate.updateProfileConfiguration) {
        await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
      }
      const loadError = await Promise.race([
        chrome.developerPrivate.reload(id, {
          failQuietly: true,
          populateErrorForUnpacked: true,
        }),
        new Promise((resolve) => setTimeout(() => resolve({ error: "reload-timeout" }), 10000)),
      ]);
      if (loadError?.error) {
        return { supported: true, error: loadError.error };
      }
      if (chrome.developerPrivate.getExtensionInfo && chrome.management?.setEnabled) {
        const info = await chrome.developerPrivate.getExtensionInfo(id).catch(() => null);
        if (info && info.state !== "ENABLED" && !info.disableReasons?.reloading) {
          await chrome.management.setEnabled(id, true).catch(() => {});
        }
      }
      return { supported: true, error: "" };
    }, extId);

    if (!result.supported) {
      reloadedVia = "runtime.reload";
      const worker = context.serviceWorkers()[0] || null;
      if (worker) {
        await worker
          .evaluate(() => {
            setTimeout(() => chrome.runtime.reload(), 0);
          })
          .catch(() => {});
      }
    } else if (result.error) {
      throw new Error(`Extension reload error: ${result.error}`);
    }
  } finally {
    await extPage.close().catch(() => {});
  }

  await new Promise((resolve) => setTimeout(resolve, 400));
  if (context.serviceWorkers().length === 0) {
    await context.waitForEvent("serviceworker", { timeout: 10000 }).catch(() => {});
  }
  return { reloadedVia };
}

export async function reloadChromeSession(session) {
  const activePage = resolveActivePage(session);
  const savedState = activePage ? await capturePageState(activePage, session.panelId) : null;
  const { reloadedVia } = await reloadUnpackedChromeExtension(session.context, session.extId);

  const extPrefix = `chrome-extension://${session.extId}/`;
  for (const page of session.context.pages()) {
    if (!page.isClosed() && String(page.url() || "").startsWith(extPrefix)) {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
    }
  }
  const targetPage = resolveActivePage(session);
  if (targetPage) {
    await targetPage.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
    await restorePageState(targetPage, session.rootId, session.panelId, savedState);
  }
  session.lastReloadAt = new Date().toISOString();
  return { reloadedVia };
}

export async function reloadUserscriptSession(session, userscriptCode) {
  const activePage = resolveActivePage(session);
  const savedState = activePage ? await capturePageState(activePage, session.panelId) : null;
  await installUserscriptIntoTampermonkey(session.context, session.extId, userscriptCode);
  const targetPage = resolveActivePage(session);
  if (targetPage) {
    await targetPage.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
    await restorePageState(targetPage, session.rootId, session.panelId, savedState);
  }
  session.lastReloadAt = new Date().toISOString();
}

async function runWatchMode(sessions, configState) {
  const activeSessions = new Set(sessions);
  const watchers = [];
  const cookieState = { lastFingerprint: "" };
  const controlPaths = getDevControlPaths(DEV_TELEMETRY_DIR);
  let closed = false;
  let syncing = false;
  let configWatchTimer = null;
  let controlWatchTimer = null;
  let statusWriteTimer = null;
  let resolveDone = null;
  const donePromise = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const finish = () => {
    if (!closed) {
      closed = true;
      resolveDone();
    }
  };

  await mkdir(controlPaths.locksDir, { recursive: true });
  await writeFile(DEV_CONSOLE_LOG, "", "utf8").catch(() => {});

  let controlCoordinator = null;
  const writeCurrentDevStatus = () =>
    writeDevStatus(
      [...activeSessions],
      controlCoordinator ? controlCoordinator.getSnapshot() : null,
    );

  const scheduleStatusWrite = () => {
    if (closed || statusWriteTimer) {
      return;
    }
    statusWriteTimer = setTimeout(() => {
      statusWriteTimer = null;
      if (!closed) {
        void writeCurrentDevStatus();
      }
    }, 100);
  };

  for (const session of sessions) {
    attachSessionLoggers(session);
    session.context.on("close", () => {
      activeSessions.delete(session);
      console.log(`[watch] [${session.target}] Browser window closed.`);
      void writeCurrentDevStatus();
      if (activeSessions.size === 0) {
        finish();
      }
    });
  }

  const existingCookieFile = existsSync(SHARED_COOKIES_FILE)
    ? SHARED_COOKIES_FILE
    : existsSync(LEGACY_COOKIES_FILE)
      ? LEGACY_COOKIES_FILE
      : "";
  if (existingCookieFile) {
    try {
      cookieState.lastFingerprint = bilibiliCookieFingerprint(
        JSON.parse(await readFile(existingCookieFile, "utf8")),
      );
    } catch {
      // Ignore unreadable initial cookies file.
    }
  }

  const runBackgroundSync = async ({ force = false, pushToAll = true } = {}) => {
    if (syncing || (closed && !force) || activeSessions.size === 0) {
      return;
    }
    syncing = true;
    try {
      const openList = [...activeSessions];
      await saveBilibiliCookiesFromSessions(openList, { force, cookieState });
      await syncAndSaveSharedConfig(openList, configState, { force, pushToAll });
      await writeDevStatus(openList, controlCoordinator ? controlCoordinator.getSnapshot() : null);
    } finally {
      syncing = false;
    }
  };

  const applyExternalConfigChange = async () => {
    if (closed || syncing || activeSessions.size === 0) {
      return;
    }
    const next = await readSharedConfigFile();
    if (!next) {
      return;
    }
    const nextFp = configFingerprint(next);
    if (
      !nextFp ||
      nextFp === configState.lastWrittenFp ||
      nextFp === configFingerprint(configState.baseline)
    ) {
      return;
    }
    syncing = true;
    try {
      configState.baseline = next;
      const openList = [...activeSessions];
      for (const session of openList) {
        if (session.target === "chrome") {
          await applyConfigToChrome(session.context, session.extId, next).catch(() => {});
        } else {
          await applyConfigToTampermonkey(session.context, session.extId, next).catch(() => {});
        }
      }
      console.log(
        `\n[watch] External edit to ${SHARED_CONFIG_FILE} -> synced live to [${openList.map((s) => s.target).join(", ")}].`,
      );
      await appendDevLog("[watch] Synced external shared config edit to open windows.");
    } finally {
      syncing = false;
    }
  };

  let rebuildingExtension = false;
  const scheduler = createReloadScheduler({
    delayMs: 350,
    onPendingChange: () => {
      scheduleStatusWrite();
    },
    onReload: async (batch) => {
      if (closed || activeSessions.size === 0) {
        return;
      }
      const started = Date.now();
      const targetsToReload = [...activeSessions].filter((session) =>
        batch.targets.has(session.target),
      );
      if (targetsToReload.length === 0) {
        return;
      }
      console.log(
        `\n[watch] Change detected (${batch.files.slice(0, 4).join(", ")}${batch.files.length > 4 ? ", ..." : ""}) -> reloading [${targetsToReload.map((s) => s.target).join(", ")}]...`,
      );
      await runBackgroundSync({ force: false, pushToAll: false });
      if (batch.rebuildExtension) {
        rebuildingExtension = true;
        try {
          await buildExtension();
        } finally {
          rebuildingExtension = false;
        }
      }
      if (batch.rebuildUi) {
        await syncPlayerAssetsIfChanged();
      }
      let userscriptCode = "";
      if (targetsToReload.some((session) => session.target === "userscript")) {
        const built = await bundleUserscript();
        userscriptCode = built.code;
        await mkdir(path.join(ROOT, "dist"), { recursive: true });
        await writeFile(path.join(ROOT, "dist", "biliskip.user.js"), userscriptCode, "utf8");
      }
      for (const session of targetsToReload) {
        if (!activeSessions.has(session)) {
          continue;
        }
        try {
          if (session.target === "chrome") {
            const info = await reloadChromeSession(session);
            console.log(`[watch] [chrome] Hot-reloaded (${info.reloadedVia}).`);
          } else {
            await reloadUserscriptSession(session, userscriptCode);
            console.log("[watch] [userscript] Rebuilt & hot-reloaded in Tampermonkey.");
          }
        } catch (error) {
          const msg = `[watch] [${session.target}] Hot-reload failed: ${error.message}`;
          console.error(msg);
          await appendDevLog(msg);
        }
      }
      await writeCurrentDevStatus();
      console.log(`[watch] Reload finished in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
    },
    onError: (error) => {
      console.error(`[watch] Reload error: ${error.message}`);
      void appendDevLog(`[watch] Reload error: ${error.message}`);
    },
  });

  controlCoordinator = createDevControlCoordinator({
    devDir: DEV_TELEMETRY_DIR,
    scheduler,
    getActiveTargets: () => [...activeSessions].map((session) => session.target),
    onStateChange: () => {
      scheduleStatusWrite();
    },
  });
  await controlCoordinator.init();

  const scheduleControlSync = () => {
    if (closed) {
      return;
    }
    if (controlWatchTimer) {
      clearTimeout(controlWatchTimer);
    }
    controlWatchTimer = setTimeout(() => {
      controlWatchTimer = null;
      if (!closed) {
        void controlCoordinator.sync().catch((error) => {
          console.error(`[watch] Control sync error: ${error.message}`);
        });
      }
    }, 100);
  };

  for (const dirName of ["src", "extension"]) {
    const dirPath = path.join(ROOT, dirName);
    if (!existsSync(dirPath)) {
      continue;
    }
    const watcher = watch(dirPath, { recursive: true }, (_eventType, filename) => {
      if (!filename || (dirName === "extension" && rebuildingExtension)) {
        return;
      }
      const classified = classifyChangedFile(`${dirName}/${String(filename)}`);
      if (classified) {
        scheduler.schedule(classified);
        if (scheduler.isPaused()) {
          console.log(
            `[watch] Queued ${classified.file} (paused; ${scheduler.getQueuedCount()} file(s) queued).`,
          );
        }
      }
    });
    watchers.push(watcher);
  }

  const devControlWatcher = watch(DEV_TELEMETRY_DIR, (_eventType, filename) => {
    const name = String(filename || "").replaceAll("\\", "/");
    if (name === path.basename(DEV_STATUS_FILE) || name === path.basename(DEV_CONSOLE_LOG)) {
      return;
    }
    if (
      name &&
      name !== RELOAD_TRIGGER_FILENAME &&
      name !== PAUSE_LOCKS_DIRNAME &&
      !name.startsWith(`${PAUSE_LOCKS_DIRNAME}/`)
    ) {
      return;
    }
    scheduleControlSync();
  });
  devControlWatcher.on("error", () => {});
  watchers.push(devControlWatcher);

  const pauseLocksWatcher = watch(controlPaths.locksDir, (_eventType, filename) => {
    const name = String(filename || "");
    if (name && !name.endsWith(".json")) {
      return;
    }
    scheduleControlSync();
  });
  pauseLocksWatcher.on("error", () => {});
  watchers.push(pauseLocksWatcher);

  await mkdir(RUNTIME_ROOT, { recursive: true });
  const configWatcher = watch(RUNTIME_ROOT, (_eventType, filename) => {
    if (String(filename || "") !== path.basename(SHARED_CONFIG_FILE)) {
      return;
    }
    if (configWatchTimer) {
      clearTimeout(configWatchTimer);
    }
    configWatchTimer = setTimeout(() => {
      configWatchTimer = null;
      void applyExternalConfigChange();
    }, 300);
  });
  watchers.push(configWatcher);

  const syncInterval = setInterval(() => {
    void controlCoordinator.sync().catch((error) => {
      console.error(`[watch] Control sync error: ${error.message}`);
    });
    void runBackgroundSync({ force: false, pushToAll: true });
  }, 5000);
  await writeCurrentDevStatus();

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const onSigint = () => {
    console.log("\n[watch] Shutting down...");
    finish();
  };
  process.on("SIGINT", onSigint);
  rl.on("close", finish);
  rl.on("line", (line) => {
    const command = line.trim().toLowerCase();
    if (command === "q" || command === "quit" || command === "exit") {
      finish();
    } else if (command === "p" || command === "pause") {
      void controlCoordinator.toggleManualPause();
    } else if (command === "r" || command === "reload") {
      void scheduler.flushNow(
        {
          file: "manual-reload",
          rebuildUi: true,
          targets: new Set([...activeSessions].map((session) => session.target)),
        },
        { force: true },
      );
    } else if (command === "s" || command === "save") {
      void runBackgroundSync({ force: true, pushToAll: true });
    }
  });

  console.log(
    `\n[watch] 常驻热重载已开启（每 5s 自动同步登录态/配置与实时状态 -> ${DEV_STATUS_FILE}）。输入 p 暂停/恢复热重载，r 手动重载，s 立刻保存同步，q 退出...`,
  );

  try {
    await donePromise;
    await runBackgroundSync({ force: false, pushToAll: false });
  } finally {
    clearInterval(syncInterval);
    if (configWatchTimer) {
      clearTimeout(configWatchTimer);
    }
    if (controlWatchTimer) {
      clearTimeout(controlWatchTimer);
    }
    if (statusWriteTimer) {
      clearTimeout(statusWriteTimer);
    }
    process.off("SIGINT", onSigint);
    scheduler.dispose();
    for (const watcher of watchers) {
      watcher.close();
    }
    rl.close();
  }
}

async function runLoginMode(chromium, options) {
  const extPath = path.join(ROOT, "extension");
  const pos = { x: 80, y: 40, width: 1200, height: 860 };
  const { context } = await launchProfile(
    chromium,
    "chrome-ext",
    extPath,
    { ...options, dev: true, headless: false },
    pos,
  );
  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto("https://www.bilibili.com/", { waitUntil: "domcontentloaded" });
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question("已在隔离浏览器打开 B 站。扫码登录完成后按 Enter 保存共享登录态并关闭...");
    rl.close();
    const cookies = await context.cookies(["https://www.bilibili.com", "https://api.bilibili.com"]);
    await mkdir(RUNTIME_ROOT, { recursive: true });
    await writeFile(SHARED_COOKIES_FILE, `${JSON.stringify(cookies, null, 2)}\n`, "utf8");
    console.log(`Saved ${cookies.length} shared Bilibili cookies to ${SHARED_COOKIES_FILE}`);
  } finally {
    await context.close().catch(() => {});
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.replace) {
    await cleanupExistingE2eProcesses(options);
  }
  const { chromium } = await loadPlaywright();
  if (options.login) {
    await runLoginMode(chromium, options);
    return;
  }
  // Generated extension/ outputs are gitignored; always compile src/ first so fresh clones
  // and stale working copies load exactly what the TypeScript sources describe.
  const builtTargets = await buildExtension({ syncUiAssets: true });
  console.log(`[build] extension outputs ready: ${builtTargets.join(", ")}`);

  const sharedConfig = options.noConfig ? null : await readSharedConfigFile();
  const configState = { baseline: sharedConfig };
  const targets = options.target === "both" ? ["chrome", "userscript"] : [options.target];
  const sessions = [];

  if (options.dev) {
    await syncPlayerAssetsIfChanged();
    try {
      for (const [index, target] of targets.entries()) {
        const pos = { x: index * 760, y: 40, width: 740, height: 860 };
        const session = await launchDevTarget(chromium, target, options, pos, sharedConfig);
        sessions.push(session);
      }
      if (!configState.baseline) {
        const chromeSession = sessions.find((session) => session.target === "chrome");
        if (chromeSession) {
          configState.baseline = await readConfigFromChrome(
            chromeSession.context,
            chromeSession.extId,
          );
        }
      }
      console.log(
        `\n[dev] 已启动双端开发预览 [${targets.join(", ")}] | profiles=${profilesDirFor(options)} | cookies=${SHARED_COOKIES_FILE} | config=${SHARED_CONFIG_FILE}`,
      );
      if (options.watch && sessions.length > 0) {
        await runWatchMode(sessions, configState);
      } else if (sessions.length > 0) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        await rl.question("\n开发预览窗口保持打开，按 Enter 保存并关闭...");
        rl.close();
        await saveBilibiliCookiesFromSessions(sessions, { force: false });
        await syncAndSaveSharedConfig(sessions, configState, { force: false, pushToAll: false });
      }
    } finally {
      for (const session of sessions) {
        await session.context.close().catch(() => {});
      }
    }
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.join(OUTPUT_ROOT, stamp);
  await mkdir(outDir, { recursive: true });

  const needsMockServer = targets.some((target) =>
    selectScenarios({ suite: options.suite, only: options.only, target }).some(
      (scenario) =>
        scenario.suite === "local" ||
        scenario.id === "long-video-asr" ||
        scenario.id === "local-asr",
    ),
  );
  const mockServer = needsMockServer ? await startMockGatewayServer() : null;
  if (mockServer) {
    console.log(`[e2e] Started local mock LLM/ASR gateway at ${mockServer.baseUrl}`);
  }

  const reports = [];
  try {
    for (const [index, target] of targets.entries()) {
      const pos = { x: index * 760, y: 40, width: 740, height: 860 };
      const session = await runTargetVerification(
        chromium,
        target,
        options,
        outDir,
        pos,
        sharedConfig,
        mockServer,
      );
      reports.push(session.report);
      if (options.keepOpen) {
        sessions.push(session);
      } else {
        await session.context.close();
      }
    }
    const summaryPath = path.join(outDir, "report.json");
    await writeFile(summaryPath, `${JSON.stringify({ reports }, null, 2)}\n`, "utf8");
    console.log("\n=== E2E Summary ===");
    for (const item of reports) {
      const passedCount = (item.scenarios || []).filter((s) => s.status === "passed").length;
      const totalCount = (item.scenarios || []).length;
      const scenarioIds = (item.scenarios || []).map((s) => `${s.id}(${s.elapsedMs}ms)`).join(", ");
      if (item.video) {
        const sourceText = item.video.cacheSource
          ? `${item.video.cacheSource}->local-cache`
          : `${item.mode}(${item.video.subtitleSource || "no-sub"})`;
        console.log(
          `  [${item.target}] PASS | scenarios=${passedCount}/${totalCount} [${scenarioIds}] | video=${item.video.bvid} | source=${sourceText} | markers=${item.video.markerCount} | apiCalls=${item.modelRequests}`,
        );
      } else {
        console.log(
          `  [${item.target}] PASS | scenarios=${passedCount}/${totalCount} [${scenarioIds}] | apiCalls=${item.modelRequests}`,
        );
      }
    }
    console.log(`Report & screenshots: ${summaryPath}`);

    if (options.watch && sessions.length > 0) {
      await runWatchMode(sessions, configState);
    } else if (options.keepOpen && sessions.length > 0) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      await rl.question("\n测试浏览器保持打开供查看效果，查看完毕后按 Enter 关闭...");
      rl.close();
      await saveBilibiliCookiesFromSessions(sessions, { force: false });
      await syncAndSaveSharedConfig(sessions, configState, { force: false, pushToAll: false });
    }
  } finally {
    for (const session of sessions) {
      await session.context.close().catch(() => {});
    }
    if (mockServer) {
      await mockServer.close().catch(() => {});
    }
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  // Sanity check that the manifest is readable before running.
  assert.ok(JSON.parse(await readFile(path.join(ROOT, "extension/manifest.json"), "utf8")).version);
  await main();
}
