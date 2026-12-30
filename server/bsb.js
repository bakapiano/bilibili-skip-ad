export const BSB_SERVER_LIST_URL =
  "https://raw.githubusercontent.com/BilibiliSponsorBlock/server_list/main/data/servers.json";

export const DEFAULT_BSB_SERVERS = Object.freeze([
  Object.freeze({
    url: "https://bsb.prts.cc",
    role: "primary",
    region: "SG",
    mode: "read-write",
    provider: "prts.cc",
    ipStack: "dual",
    label: "bsb.prts.cc (主节点 新加坡)",
  }),
  Object.freeze({
    url: "https://bsb.mugendaimewtype.com",
    role: "primary",
    region: "Global",
    mode: "read-write",
    provider: "CDN",
    ipStack: "dual",
    label: "bsb.mugendaimewtype.com (主节点 全球 CDN)",
  }),
]);

const VALID_MODES = new Set(["read-write", "upstream-first", "read-only"]);

function normalizePublicHttpsOrigin(value) {
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return "";
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    !["", "/"].includes(url.pathname) ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
    /^(?:\d+\.)+\d+$/.test(url.hostname) ||
    /\.(local|localhost|internal)$/i.test(url.hostname)
  ) {
    return "";
  }
  return url.origin;
}

function formatServerLabel(origin, role, region, mode) {
  const host = new URL(origin).hostname;
  const roleLabel = role === "primary" ? "主节点" : "镜像节点";
  const parts = [roleLabel];
  if (region) {
    parts.push(region);
  }
  if (mode === "read-only") {
    parts.push("只读");
  }
  return `${host} (${parts.join(" ")})`;
}

export function parseServerList(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set();
  const parsed = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const origin = normalizePublicHttpsOrigin(item.url);
    if (!origin || seen.has(origin)) {
      continue;
    }
    seen.add(origin);
    const role = item.role === "primary" ? "primary" : "mirror";
    const mode = VALID_MODES.has(item.mode) ? item.mode : "read-write";
    const region = typeof item.region === "string" ? item.region.trim().slice(0, 32) : "";
    const provider = typeof item.provider === "string" ? item.provider.trim().slice(0, 48) : "";
    const ipStack = typeof item.ipStack === "string" ? item.ipStack.trim().slice(0, 16) : "";
    parsed.push({
      url: origin,
      role,
      region,
      mode,
      provider,
      ipStack,
      label: formatServerLabel(origin, role, region, mode),
    });
  }
  parsed.sort((a, b) => {
    const writableDiff = Number(a.mode === "read-only") - Number(b.mode === "read-only");
    if (writableDiff !== 0) {
      return writableDiff;
    }
    const roleDiff = Number(a.role !== "primary") - Number(b.role !== "primary");
    if (roleDiff !== 0) {
      return roleDiff;
    }
    return a.url.localeCompare(b.url);
  });
  return parsed;
}

export function createBsbClient({
  fetcher = fetch,
  now = Date.now,
  listTtlMs = 3600000,
  timeoutMs = 3000,
} = {}) {
  const boundFetch = fetcher.bind(globalThis);
  let serverCache = null;

  async function getServers() {
    const time = now();
    if (serverCache && time < serverCache.expiresAt) {
      return serverCache.value;
    }
    try {
      const response = await boundFetch(BSB_SERVER_LIST_URL, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const parsed = parseServerList(await response.json());
      if (!parsed.length) {
        throw new Error("Empty server list");
      }
      const value = {
        updatedAt: new Date(time).toISOString(),
        source: "remote",
        servers: parsed,
      };
      serverCache = { value, expiresAt: time + listTtlMs };
      return value;
    } catch {
      const value = {
        updatedAt: serverCache?.value?.updatedAt || null,
        source: serverCache?.value?.source || "fallback",
        servers: serverCache?.value?.servers || [...DEFAULT_BSB_SERVERS],
      };
      serverCache = { value, expiresAt: time + Math.min(listTtlMs, 60000) };
      return value;
    }
  }

  return { getServers };
}
