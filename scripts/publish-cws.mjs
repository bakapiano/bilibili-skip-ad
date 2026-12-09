import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_API_BASE = "https://chromewebstore.googleapis.com";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const CWS_OAUTH_SCOPE = "https://www.googleapis.com/auth/chromewebstore";
const DEFAULT_SA_PATH = ".runtime/chrome-webstore-service-account.json";
const ALLOWED_PUBLISH_TYPES = new Set(["DEFAULT_PUBLISH", "STAGED_PUBLISH"]);
const ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseNonNegativeInt(raw, flagName) {
  if (!/^\d+$/.test(String(raw))) {
    throw new Error(`${flagName} must be a non-negative integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${flagName} must be a non-negative safe integer.`);
  }
  return value;
}

export function redactText(text, secrets = []) {
  let output = String(text || "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      output = output.replaceAll(secret, "[REDACTED]");
    }
  }
  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  output = output.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
  );
  return output;
}

export function extractRevisionVersion(revisionStatus) {
  const channels = revisionStatus?.distributionChannels;
  if (!Array.isArray(channels)) {
    return "";
  }
  for (const channel of channels) {
    if (typeof channel?.crxVersion === "string" && channel.crxVersion.trim()) {
      return channel.crxVersion.trim();
    }
  }
  return "";
}

export function sanitizeStatus(rawStatus) {
  const published = rawStatus?.publishedItemRevisionStatus || null;
  const submitted = rawStatus?.submittedItemRevisionStatus || null;
  return {
    publishedState: published?.state || "",
    publishedVersion: extractRevisionVersion(published),
    submittedState: submitted?.state || "",
    submittedVersion: extractRevisionVersion(submitted),
    lastAsyncUploadState: rawStatus?.lastAsyncUploadState || "",
    takenDown: Boolean(rawStatus?.takenDown),
    warned: Boolean(rawStatus?.warned),
  };
}

export function isRetryablePublishError(status, body) {
  if (status === 429 || (status >= 500 && status < 600)) {
    return true;
  }
  if (status !== 400) {
    return false;
  }
  const errorStatus = typeof body?.error?.status === "string" ? body.error.status : "";
  const message =
    typeof body?.error?.message === "string"
      ? body.error.message
      : typeof body === "string"
        ? body
        : "";
  if (!errorStatus && !message) {
    return true;
  }
  return (
    errorStatus === "INVALID_ARGUMENT" ||
    errorStatus === "FAILED_PRECONDITION" ||
    /does not meet the requirements|invalid_argument|failed_precondition|in progress|try again|not ready|draft/i.test(
      message,
    )
  );
}

export function formatErrorSummary(status, body, secrets = []) {
  const errorStatus = typeof body?.error?.status === "string" ? body.error.status : "";
  const errorMessage =
    typeof body?.error?.message === "string"
      ? body.error.message
      : typeof body === "string"
        ? body.slice(0, 400)
        : "";
  const parts = [`HTTP ${status}`];
  if (errorStatus) {
    parts.push(errorStatus);
  }
  if (errorMessage) {
    parts.push(errorMessage);
  }
  return redactText(parts.join(": "), secrets);
}

export function parseArgs(argv, env = process.env) {
  const options = {
    publisherId: env.CWS_PUBLISHER_ID || "",
    itemId: env.CWS_ITEM_ID || "",
    saPath: env.CWS_SERVICE_ACCOUNT_PATH || DEFAULT_SA_PATH,
    zipPath: "",
    publishOnly: false,
    targetVersion: "",
    cancelPending: false,
    settleMs: 5000,
    publishRetries: 4,
    retryDelayMs: 5000,
    pollIntervalMs: 3000,
    maxUploadPolls: 20,
    publishType: "DEFAULT_PUBLISH",
    help: false,
  };

  const valueFlags = new Map([
    ["--publisher-id", "publisherId"],
    ["--item-id", "itemId"],
    ["--sa", "saPath"],
    ["--zip", "zipPath"],
    ["--target-version", "targetVersion"],
    ["--settle-ms", "settleMs"],
    ["--publish-retries", "publishRetries"],
    ["--retry-delay-ms", "retryDelayMs"],
    ["--poll-interval-ms", "pollIntervalMs"],
    ["--max-upload-polls", "maxUploadPolls"],
    ["--publish-type", "publishType"],
  ]);

  const numericKeys = new Set([
    "settleMs",
    "publishRetries",
    "retryDelayMs",
    "pollIntervalMs",
    "maxUploadPolls",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--publish-only") {
      options.publishOnly = true;
      continue;
    }
    if (arg === "--cancel-pending") {
      options.cancelPending = true;
      continue;
    }
    const eqIndex = arg.indexOf("=");
    const flag = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg;
    const key = valueFlags.get(flag);
    if (!key) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    let rawValue;
    if (eqIndex >= 0) {
      rawValue = arg.slice(eqIndex + 1);
    } else {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}`);
      }
      rawValue = argv[i + 1];
      i += 1;
    }
    options[key] = numericKeys.has(key) ? parseNonNegativeInt(rawValue, flag) : rawValue.trim();
  }

  if (options.help) {
    return options;
  }

  if (!ID_PATTERN.test(options.publisherId)) {
    throw new Error("Missing or invalid --publisher-id (or CWS_PUBLISHER_ID).");
  }
  if (!ID_PATTERN.test(options.itemId)) {
    throw new Error("Missing or invalid --item-id (or CWS_ITEM_ID).");
  }
  if (!options.saPath) {
    throw new Error("Missing --sa (or CWS_SERVICE_ACCOUNT_PATH).");
  }
  if (options.publishOnly && options.zipPath) {
    throw new Error("Cannot combine --publish-only with --zip.");
  }
  if (!options.publishOnly && !options.zipPath) {
    throw new Error("Provide either --zip <path> or --publish-only.");
  }
  if (!ALLOWED_PUBLISH_TYPES.has(options.publishType)) {
    throw new Error(`Unsupported --publish-type: ${options.publishType}`);
  }
  if (options.maxUploadPolls < 1) {
    throw new Error("--max-upload-polls must be at least 1.");
  }

  return options;
}

export function createServiceAccountJwt(
  serviceAccount,
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  if (!serviceAccount?.client_email || !serviceAccount?.private_key) {
    throw new Error("Service account JSON is missing required authentication fields.");
  }
  const audience = serviceAccount.token_uri || DEFAULT_TOKEN_URI;
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: CWS_OAUTH_SCOPE,
      aud: audience,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(serviceAccount.private_key));
  return `${signingInput}.${signature}`;
}

export async function fetchAccessToken(
  serviceAccount,
  { fetcher = fetch, now = () => Date.now() } = {},
) {
  const tokenUri = serviceAccount?.token_uri || DEFAULT_TOKEN_URI;
  const jwt = createServiceAccountJwt(serviceAccount, Math.floor(now() / 1000));
  const secrets = [serviceAccount?.private_key, serviceAccount?.client_email, jwt];
  const response = await fetcher(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }).toString(),
  });
  const body = await readResponseBody(response);
  if (!response.ok || typeof body?.access_token !== "string" || !body.access_token) {
    throw new Error(
      `OAuth token exchange failed (${formatErrorSummary(response.status, body, secrets)}).`,
    );
  }
  return body.access_token;
}

async function readResponseBody(response) {
  const text = await response.text();
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function publishToChromeWebStore(options, deps = {}) {
  const {
    publisherId,
    itemId,
    saPath = DEFAULT_SA_PATH,
    zipPath = "",
    publishOnly = false,
    targetVersion = "",
    cancelPending = false,
    settleMs = 5000,
    publishRetries = 4,
    retryDelayMs = 5000,
    pollIntervalMs = 3000,
    maxUploadPolls = 20,
    publishType = "DEFAULT_PUBLISH",
    apiBase = DEFAULT_API_BASE,
  } = options;

  const fetcher = (deps.fetcher || fetch).bind(globalThis);
  const sleep = deps.sleep || defaultSleep;
  const log = deps.log || ((line) => console.log(line));
  const now = deps.now || (() => Date.now());
  const readFileFn = deps.readFile || readFile;

  const secrets = [];
  let accessToken = deps.accessToken || "";
  if (!accessToken) {
    const serviceAccount =
      deps.serviceAccount || JSON.parse(await readFileFn(path.resolve(saPath), "utf8"));
    if (serviceAccount?.private_key) {
      secrets.push(serviceAccount.private_key);
    }
    if (serviceAccount?.client_email) {
      secrets.push(serviceAccount.client_email);
    }
    accessToken = await fetchAccessToken(serviceAccount, { fetcher, now });
  }
  secrets.push(accessToken);

  const safeLog = (message) => log(redactText(message, secrets));
  const itemResource = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(itemId)}`;

  const requestJson = async (url, { method = "GET", body, contentType } = {}) => {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    };
    if (contentType) {
      headers["Content-Type"] = contentType;
    }
    const response = await fetcher(url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    const parsed = await readResponseBody(response);
    return { ok: response.ok, status: response.status, body: parsed };
  };

  const fetchStatus = async () => {
    const res = await requestJson(`${apiBase}/v2/${itemResource}:fetchStatus`);
    if (!res.ok) {
      throw new Error(
        `CWS fetchStatus failed (${formatErrorSummary(res.status, res.body, secrets)}).`,
      );
    }
    return sanitizeStatus(res.body);
  };

  // 1. Pre-flight status check
  const initialStatus = await fetchStatus();
  safeLog(`[cws] preflight status: ${JSON.stringify(initialStatus)}`);

  if (targetVersion) {
    if (
      initialStatus.submittedState === "PENDING_REVIEW" &&
      initialStatus.submittedVersion === targetVersion
    ) {
      safeLog(`[cws] version ${targetVersion} is already PENDING_REVIEW; skipping.`);
      return {
        ok: true,
        skipped: true,
        reason: "ALREADY_PENDING_REVIEW",
        uploaded: false,
        publishAttempts: 0,
        status: initialStatus,
      };
    }
    if (
      initialStatus.publishedState === "PUBLISHED" &&
      initialStatus.publishedVersion === targetVersion
    ) {
      safeLog(`[cws] version ${targetVersion} is already PUBLISHED; skipping.`);
      return {
        ok: true,
        skipped: true,
        reason: "ALREADY_PUBLISHED",
        uploaded: false,
        publishAttempts: 0,
        status: initialStatus,
      };
    }
  }

  let uploadState = "";
  let crxVersion = "";

  // 2. Upload new ZIP unless --publish-only
  if (!publishOnly) {
    if (cancelPending && initialStatus.submittedState === "PENDING_REVIEW") {
      safeLog("[cws] cancelling existing PENDING_REVIEW submission before upload...");
      const cancelRes = await requestJson(`${apiBase}/v2/${itemResource}:cancelSubmission`, {
        method: "POST",
        contentType: "application/json",
        body: "{}",
      });
      if (!cancelRes.ok) {
        throw new Error(
          `CWS cancelSubmission failed (${formatErrorSummary(cancelRes.status, cancelRes.body, secrets)}).`,
        );
      }
      safeLog("[cws] previous pending submission cancelled.");
    }

    const zipBuffer = deps.zipBuffer || (await readFileFn(path.resolve(zipPath)));
    safeLog(`[cws] uploading package (${zipBuffer.byteLength} bytes)...`);
    const uploadRes = await requestJson(`${apiBase}/upload/v2/${itemResource}:upload`, {
      method: "POST",
      contentType: "application/zip",
      body: zipBuffer,
    });
    if (!uploadRes.ok) {
      throw new Error(
        `CWS upload failed (${formatErrorSummary(uploadRes.status, uploadRes.body, secrets)}).`,
      );
    }

    uploadState = uploadRes.body?.uploadState || "";
    crxVersion = uploadRes.body?.crxVersion || "";
    safeLog(
      `[cws] upload response: uploadState=${uploadState || "UNKNOWN"} crxVersion=${crxVersion || "unknown"}`,
    );

    if (targetVersion && crxVersion && crxVersion !== targetVersion) {
      throw new Error(
        `Uploaded crxVersion (${crxVersion}) does not match --target-version (${targetVersion}).`,
      );
    }

    if (uploadState === "IN_PROGRESS") {
      let polledState = "IN_PROGRESS";
      for (let poll = 1; poll <= maxUploadPolls; poll += 1) {
        if (pollIntervalMs > 0) {
          await sleep(pollIntervalMs);
        }
        const pollStatus = await fetchStatus();
        polledState = pollStatus.lastAsyncUploadState || "";
        safeLog(`[cws] upload poll ${poll}/${maxUploadPolls}: lastAsyncUploadState=${polledState}`);
        if (polledState !== "IN_PROGRESS") {
          break;
        }
      }
      uploadState = polledState;
    }

    if (uploadState !== "SUCCEEDED") {
      throw new Error(
        `CWS upload did not succeed (final uploadState=${uploadState || "UNKNOWN"}).`,
      );
    }

    if (settleMs > 0) {
      safeLog(`[cws] waiting ${settleMs}ms for draft to settle before publish...`);
      await sleep(settleMs);
    }
  }

  // 3. Publish with incremental backoff retries on transient 400/429/5xx
  let publishResult = null;
  let publishAttempts = 0;

  for (let attempt = 0; attempt <= publishRetries; attempt += 1) {
    publishAttempts = attempt + 1;
    const publishRes = await requestJson(`${apiBase}/v2/${itemResource}:publish`, {
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ publishType }),
    });
    if (publishRes.ok) {
      publishResult = {
        state: publishRes.body?.state || "",
      };
      safeLog(
        `[cws] publish succeeded on attempt ${publishAttempts}: state=${publishResult.state || "UNKNOWN"}`,
      );
      break;
    }

    const errorSummary = formatErrorSummary(publishRes.status, publishRes.body, secrets);
    const canRetry =
      attempt < publishRetries && isRetryablePublishError(publishRes.status, publishRes.body);
    if (!canRetry) {
      throw new Error(`CWS publish failed after ${publishAttempts} attempt(s) (${errorSummary}).`);
    }
    const waitMs = retryDelayMs * (attempt + 1);
    safeLog(
      `[cws] publish attempt ${publishAttempts}/${publishRetries + 1} returned retryable error (${errorSummary}); retrying in ${waitMs}ms...`,
    );
    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }

  // 4. Final status verification
  const finalStatus = await fetchStatus();
  safeLog(`[cws] final status: ${JSON.stringify(finalStatus)}`);

  return {
    ok: true,
    skipped: false,
    uploaded: !publishOnly,
    uploadState,
    crxVersion,
    publishAttempts,
    publishResult,
    status: finalStatus,
  };
}

function usageText() {
  return [
    "Usage: node scripts/publish-cws.mjs [options]",
    "",
    "Options:",
    "  --publisher-id <id>       CWS Publisher ID (or CWS_PUBLISHER_ID)",
    "  --item-id <id>            CWS Item ID (or CWS_ITEM_ID)",
    `  --sa <path>               Service Account JSON path (default: ${DEFAULT_SA_PATH})`,
    "  --zip <path>              Extension ZIP archive to upload (mutually exclusive with --publish-only)",
    "  --publish-only            Skip upload and publish existing draft",
    "  --target-version <ver>    Verify version and exit idempotently if already PENDING_REVIEW/PUBLISHED",
    "  --cancel-pending          Cancel existing PENDING_REVIEW submission before uploading",
    "  --settle-ms <ms>          Wait after upload SUCCEEDED before publish (default: 5000)",
    "  --publish-retries <n>     Retries on retryable :publish 400/429/5xx (default: 4)",
    "  --retry-delay-ms <ms>     Base backoff delay in ms; linear 1x/2x/3x... (default: 5000)",
    "  --publish-type <type>     DEFAULT_PUBLISH | STAGED_PUBLISH (default: DEFAULT_PUBLISH)",
    "  -h, --help                Show help",
  ].join("\n");
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env);
  if (options.help) {
    console.log(usageText());
    return;
  }
  await publishToChromeWebStore(options);
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((error) => {
    console.error(`[cws] ERROR: ${redactText(error?.message || String(error))}`);
    process.exitCode = 1;
  });
}
