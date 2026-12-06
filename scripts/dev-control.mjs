import crypto from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const DEFAULT_DEV_DIR = path.join(ROOT, ".tmp", "dev");
export const DEFAULT_TTL_SECONDS = 1800;
export const PAUSE_LOCKS_DIRNAME = "pause-locks";
export const RELOAD_TRIGGER_FILENAME = "reload-trigger.json";
export const STATUS_FILENAME = "status.json";

export function getDevControlPaths(devDir = DEFAULT_DEV_DIR) {
  return {
    devDir,
    locksDir: path.join(devDir, PAUSE_LOCKS_DIRNAME),
    triggerFile: path.join(devDir, RELOAD_TRIGGER_FILENAME),
    statusFile: path.join(devDir, STATUS_FILENAME),
  };
}

export function sanitizeOwnerName(owner = "default") {
  const raw = String(owner ?? "").trim();
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+|\.+$/g, "");
  return cleaned || "default";
}

export function isLockExpired(lock, now = Date.now()) {
  if (!lock || typeof lock !== "object") {
    return true;
  }
  const expiresAt = lock.expiresAt;
  const expiryMs =
    typeof expiresAt === "number"
      ? expiresAt
      : typeof expiresAt === "string"
        ? Date.parse(expiresAt)
        : Number.NaN;
  if (!Number.isFinite(expiryMs)) {
    return true;
  }
  return expiryMs <= now;
}

async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  const tempFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tempFile, serialized, "utf8");
    await rename(tempFile, filePath);
  } catch {
    await rm(tempFile, { force: true }).catch(() => {});
    await writeFile(filePath, serialized, "utf8");
  }
}

export async function readActivePauseLocks({
  devDir = DEFAULT_DEV_DIR,
  now = Date.now(),
  prune = true,
} = {}) {
  const { locksDir } = getDevControlPaths(devDir);
  let entries;
  try {
    entries = await readdir(locksDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const active = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      continue;
    }
    const filePath = path.join(locksDir, entry.name);
    let parsed;
    try {
      parsed = JSON.parse(await readFile(filePath, "utf8"));
    } catch {
      if (prune) {
        await rm(filePath, { force: true }).catch(() => {});
      }
      continue;
    }
    if (isLockExpired(parsed, now)) {
      if (prune) {
        await rm(filePath, { force: true }).catch(() => {});
      }
      continue;
    }
    const fallbackOwner = entry.name.slice(0, -".json".length);
    active.push({
      owner: sanitizeOwnerName(parsed.owner || fallbackOwner),
      pid: Number.isInteger(parsed.pid) ? parsed.pid : null,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
      expiresAt:
        typeof parsed.expiresAt === "string"
          ? parsed.expiresAt
          : new Date(parsed.expiresAt).toISOString(),
      file: filePath,
    });
  }

  active.sort((a, b) => a.owner.localeCompare(b.owner));
  return active;
}

export async function acquirePauseLock({
  devDir = DEFAULT_DEV_DIR,
  owner = "default",
  ttlSeconds = DEFAULT_TTL_SECONDS,
  reason = "",
  pid = process.pid,
  now = Date.now(),
} = {}) {
  const ttl = Number(ttlSeconds);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new Error(`Invalid TTL seconds: ${ttlSeconds}. Must be a positive number.`);
  }
  const safeOwner = sanitizeOwnerName(owner);
  const { locksDir } = getDevControlPaths(devDir);
  const lockFile = path.join(locksDir, `${safeOwner}.json`);
  const record = {
    owner: safeOwner,
    pid,
    reason: String(reason || ""),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 1000).toISOString(),
  };
  await writeJsonAtomic(lockFile, record);
  const activeLocks = await readActivePauseLocks({ devDir, now, prune: true });
  return {
    lock: record,
    file: lockFile,
    activeLocks,
    paused: activeLocks.length > 0,
  };
}

export async function releasePauseLock({
  devDir = DEFAULT_DEV_DIR,
  owner = "default",
  all = false,
  now = Date.now(),
} = {}) {
  const { locksDir } = getDevControlPaths(devDir);
  const removedOwners = [];

  if (all) {
    let entries = [];
    try {
      entries = await readdir(locksDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const filePath = path.join(locksDir, entry.name);
      await rm(filePath, { force: true });
      removedOwners.push(entry.name.slice(0, -".json".length));
    }
    removedOwners.sort((a, b) => a.localeCompare(b));
  } else {
    const safeOwner = sanitizeOwnerName(owner);
    const lockFile = path.join(locksDir, `${safeOwner}.json`);
    let existed;
    try {
      await readFile(lockFile, "utf8");
      existed = true;
    } catch {
      existed = false;
    }
    await rm(lockFile, { force: true });
    if (existed) {
      removedOwners.push(safeOwner);
    }
  }

  const activeLocks = await readActivePauseLocks({ devDir, now, prune: true });
  return {
    removed: removedOwners.length > 0,
    removedOwners,
    activeLocks,
    paused: activeLocks.length > 0,
  };
}

export async function writeReloadTrigger({
  devDir = DEFAULT_DEV_DIR,
  reason = "",
  now = Date.now(),
  id = "",
} = {}) {
  const { triggerFile } = getDevControlPaths(devDir);
  const trigger = {
    id: String(id || `${now}-${crypto.randomBytes(4).toString("hex")}`),
    requestedAt: new Date(now).toISOString(),
    reason: String(reason || ""),
  };
  await writeJsonAtomic(triggerFile, trigger);
  return { trigger, file: triggerFile };
}

export async function readReloadTrigger({ devDir = DEFAULT_DEV_DIR } = {}) {
  const { triggerFile } = getDevControlPaths(devDir);
  try {
    const parsed = JSON.parse(await readFile(triggerFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string" || !parsed.id) {
      return null;
    }
    return {
      id: parsed.id,
      requestedAt: typeof parsed.requestedAt === "string" ? parsed.requestedAt : null,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
    };
  } catch {
    return null;
  }
}

export async function triggerDevReload({
  devDir = DEFAULT_DEV_DIR,
  owner = "default",
  all = false,
  reason = "",
  now = Date.now(),
  id = "",
} = {}) {
  const releaseResult = await releasePauseLock({ devDir, owner, all, now });
  if (releaseResult.activeLocks.length > 0) {
    return {
      ...releaseResult,
      triggered: false,
      trigger: null,
    };
  }
  const { trigger, file } = await writeReloadTrigger({ devDir, reason, now, id });
  return {
    ...releaseResult,
    triggered: true,
    trigger,
    triggerFile: file,
  };
}

export async function readDevStatusFile({ devDir = DEFAULT_DEV_DIR } = {}) {
  const { statusFile } = getDevControlPaths(devDir);
  try {
    const parsed = JSON.parse(await readFile(statusFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function getDevControlStatus({
  devDir = DEFAULT_DEV_DIR,
  now = Date.now(),
  prune = true,
} = {}) {
  const activeLocks = await readActivePauseLocks({ devDir, now, prune });
  const status = await readDevStatusFile({ devDir });
  const trigger = await readReloadTrigger({ devDir });
  const manualPaused =
    status && typeof status.manualPaused === "boolean"
      ? status.manualPaused
      : Boolean(
          status?.reloadPaused &&
          Array.isArray(status?.pauseOwners) &&
          status.pauseOwners.includes("manual"),
        );
  const pauseOwners = activeLocks.map((lock) => lock.owner);
  if (manualPaused && !pauseOwners.includes("manual")) {
    pauseOwners.push("manual");
  }
  return {
    paused: activeLocks.length > 0 || manualPaused,
    lockPaused: activeLocks.length > 0,
    manualPaused,
    pauseOwners,
    activeLocks,
    queuedFiles: Number(status?.queuedFiles || 0),
    status,
    trigger,
  };
}

export function parseControlArgs(argv) {
  const args = Array.isArray(argv) ? [...argv] : [];
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    return { command: "help" };
  }
  const command = args.shift();
  if (!["pause", "resume", "reload", "status"].includes(command)) {
    throw new Error(`Unknown command: ${command}. Use pause, resume, reload, or status.`);
  }
  const options = {
    command,
    owner: "default",
    ttlSeconds: DEFAULT_TTL_SECONDS,
    reason: "",
    all: false,
    json: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      return { command: "help" };
    }
    if (arg === "--all") {
      options.all = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg.startsWith("--owner=")) {
      options.owner = arg.slice("--owner=".length);
    } else if (arg === "--owner") {
      index += 1;
      if (index >= args.length) {
        throw new Error("Missing value for --owner.");
      }
      options.owner = args[index];
    } else if (arg.startsWith("--ttl=")) {
      options.ttlSeconds = Number(arg.slice("--ttl=".length));
    } else if (arg === "--ttl") {
      index += 1;
      if (index >= args.length) {
        throw new Error("Missing value for --ttl.");
      }
      options.ttlSeconds = Number(args[index]);
    } else if (arg.startsWith("--reason=")) {
      options.reason = arg.slice("--reason=".length);
    } else if (arg === "--reason") {
      index += 1;
      if (index >= args.length) {
        throw new Error("Missing value for --reason.");
      }
      options.reason = args[index];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (command === "pause") {
    if (!Number.isFinite(options.ttlSeconds) || options.ttlSeconds <= 0) {
      throw new Error(`Invalid --ttl value: ${options.ttlSeconds}. Must be a positive number.`);
    }
  }

  return options;
}

function usageText() {
  return [
    "BiliSkip dev hot-reload controller",
    "",
    "Usage:",
    '  node scripts/dev-control.mjs pause [--owner=default] [--ttl=1800] [--reason="..."]',
    "  node scripts/dev-control.mjs resume [--owner=default | --all]",
    '  node scripts/dev-control.mjs reload [--owner=default | --all] [--reason="..."]',
    "  node scripts/dev-control.mjs status [--json]",
  ].join("\n");
}

export async function runDevControlCli(
  argv,
  { devDir = DEFAULT_DEV_DIR, now = Date.now(), log = console.log } = {},
) {
  const options = parseControlArgs(argv);
  if (options.command === "help") {
    log(usageText());
    return { command: "help" };
  }

  if (options.command === "pause") {
    const result = await acquirePauseLock({
      devDir,
      owner: options.owner,
      ttlSeconds: options.ttlSeconds,
      reason: options.reason,
      now,
    });
    if (options.json) {
      log(JSON.stringify(result, null, 2));
    } else {
      const owners = result.activeLocks.map((item) => item.owner).join(", ");
      const reasonPart = result.lock.reason ? ` | reason=${result.lock.reason}` : "";
      log(
        `[dev-control] Paused hot-reload (owner=${result.lock.owner} | expiresAt=${result.lock.expiresAt}${reasonPart} | activeLocks=[${owners}]).`,
      );
    }
    return result;
  }

  if (options.command === "resume") {
    const result = await releasePauseLock({
      devDir,
      owner: options.owner,
      all: options.all,
      now,
    });
    if (options.json) {
      log(JSON.stringify(result, null, 2));
    } else if (result.activeLocks.length > 0) {
      const remaining = result.activeLocks.map((item) => item.owner).join(", ");
      const releasedLabel =
        result.removedOwners.length > 0 ? result.removedOwners.join(", ") : "none";
      log(
        `[dev-control] Released lock(s): ${releasedLabel}. Still paused by active lock(s): [${remaining}].`,
      );
    } else {
      const releasedLabel =
        result.removedOwners.length > 0 ? result.removedOwners.join(", ") : "none";
      log(
        `[dev-control] Released lock(s): ${releasedLabel}. No active locks remain; hot-reload resumed.`,
      );
    }
    return result;
  }

  if (options.command === "reload") {
    const result = await triggerDevReload({
      devDir,
      owner: options.owner,
      all: options.all,
      reason: options.reason,
      now,
    });
    if (options.json) {
      log(JSON.stringify(result, null, 2));
    } else if (result.triggered) {
      const releasedLabel =
        result.removedOwners.length > 0 ? result.removedOwners.join(", ") : "none";
      const reasonPart = result.trigger.reason ? ` | reason=${result.trigger.reason}` : "";
      log(
        `[dev-control] Released lock(s): ${releasedLabel}. Reload triggered (id=${result.trigger.id}${reasonPart}).`,
      );
    } else {
      const remaining = result.activeLocks.map((item) => item.owner).join(", ");
      const releasedLabel =
        result.removedOwners.length > 0 ? result.removedOwners.join(", ") : "none";
      log(
        `[dev-control] Released lock(s): ${releasedLabel}. Reload NOT triggered because active lock(s) remain: [${remaining}].`,
      );
    }
    return result;
  }

  const state = await getDevControlStatus({ devDir, now, prune: true });
  if (options.json) {
    log(JSON.stringify(state, null, 2));
  } else {
    const modeLabel = state.paused ? "PAUSED" : "ACTIVE";
    const ownersText = state.pauseOwners.length > 0 ? state.pauseOwners.join(", ") : "none";
    const watcherPid = state.status?.pid ?? "-";
    const updatedAt = state.status?.updatedAt || "-";
    log(
      `[dev-control] status=${modeLabel} | pauseOwners=[${ownersText}] | queuedFiles=${state.queuedFiles} | watcherPid=${watcherPid} | statusUpdatedAt=${updatedAt}`,
    );
    for (const lock of state.activeLocks) {
      const reasonPart = lock.reason ? ` | reason=${lock.reason}` : "";
      log(`  - lock owner=${lock.owner} | expiresAt=${lock.expiresAt}${reasonPart}`);
    }
  }
  return state;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    await runDevControlCli(process.argv.slice(2));
  } catch (error) {
    console.error(`[dev-control] ${error.message}`);
    process.exit(1);
  }
}
