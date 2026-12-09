import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  createServiceAccountJwt,
  isRetryablePublishError,
  parseArgs,
  publishToChromeWebStore,
} from "../scripts/publish-cws.mjs";

const TEST_PUBLISHER_ID = "pub-test-0000-1111";
const TEST_ITEM_ID = "itemtest000000000000000000000000";
const TEST_TOKEN = "ya29.synthetic-access-token-must-never-appear-in-logs";

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeBaseOptions(overrides = {}) {
  return {
    publisherId: TEST_PUBLISHER_ID,
    itemId: TEST_ITEM_ID,
    zipPath: "dist/mock.zip",
    settleMs: 5000,
    publishRetries: 4,
    retryDelayMs: 5000,
    pollIntervalMs: 3000,
    maxUploadPolls: 5,
    publishType: "DEFAULT_PUBLISH",
    ...overrides,
  };
}

test("parseArgs validates required options, env fallbacks, and mutual exclusivity", () => {
  const parsed = parseArgs(
    [
      "--zip=dist/app.zip",
      "--target-version",
      "1.1.0",
      "--cancel-pending",
      "--settle-ms=2500",
      "--publish-retries",
      "3",
      "--retry-delay-ms=4000",
    ],
    {
      CWS_PUBLISHER_ID: TEST_PUBLISHER_ID,
      CWS_ITEM_ID: TEST_ITEM_ID,
      CWS_SERVICE_ACCOUNT_PATH: ".runtime/custom-sa.json",
    },
  );
  assert.equal(parsed.publisherId, TEST_PUBLISHER_ID);
  assert.equal(parsed.itemId, TEST_ITEM_ID);
  assert.equal(parsed.saPath, ".runtime/custom-sa.json");
  assert.equal(parsed.zipPath, "dist/app.zip");
  assert.equal(parsed.publishOnly, false);
  assert.equal(parsed.targetVersion, "1.1.0");
  assert.equal(parsed.cancelPending, true);
  assert.equal(parsed.settleMs, 2500);
  assert.equal(parsed.publishRetries, 3);
  assert.equal(parsed.retryDelayMs, 4000);

  assert.throws(() =>
    parseArgs(["--publish-only", "--zip", "a.zip"], {
      CWS_PUBLISHER_ID: TEST_PUBLISHER_ID,
      CWS_ITEM_ID: TEST_ITEM_ID,
    }),
  );
  assert.throws(() =>
    parseArgs([], {
      CWS_PUBLISHER_ID: TEST_PUBLISHER_ID,
      CWS_ITEM_ID: TEST_ITEM_ID,
    }),
  );
  assert.throws(() => parseArgs(["--publish-only"], {}));
});

test("isRetryablePublishError classifies transient 400/429/5xx vs permanent auth errors", () => {
  assert.equal(
    isRetryablePublishError(400, {
      error: {
        status: "INVALID_ARGUMENT",
        message: "Your submission does not meet the requirements to be published in the store.",
      },
    }),
    true,
  );
  assert.equal(isRetryablePublishError(429, { error: { message: "Rate limited" } }), true);
  assert.equal(isRetryablePublishError(503, { error: { message: "Unavailable" } }), true);
  assert.equal(isRetryablePublishError(401, { error: { message: "Unauthorized" } }), false);
  assert.equal(isRetryablePublishError(403, { error: { message: "Forbidden" } }), false);
  assert.equal(isRetryablePublishError(404, { error: { message: "Not found" } }), false);
});

test("synchronous upload SUCCEEDED waits settleMs and retries :publish after two 400 responses", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const serviceAccount = {
    client_email: "synthetic-bot@example.invalid",
    private_key: privateKey,
    token_uri: "https://oauth2.googleapis.com/token",
  };
  const jwt = createServiceAccountJwt(serviceAccount, 1700000000);
  assert.equal(jwt.split(".").length, 3);

  const calls = [];
  const sleeps = [];
  const logs = [];
  let publishCount = 0;
  let fetchStatusCount = 0;

  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers });
    if (url === serviceAccount.token_uri) {
      return jsonResponse(200, {
        access_token: TEST_TOKEN,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (url.endsWith(":fetchStatus")) {
      fetchStatusCount += 1;
      if (fetchStatusCount === 1) {
        return jsonResponse(200, {
          publicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A",
          publishedItemRevisionStatus: {
            state: "PUBLISHED",
            distributionChannels: [{ crxVersion: "1.0.1", deployPercentage: 100 }],
          },
        });
      }
      return jsonResponse(200, {
        publishedItemRevisionStatus: {
          state: "PUBLISHED",
          distributionChannels: [{ crxVersion: "1.0.1", deployPercentage: 100 }],
        },
        submittedItemRevisionStatus: {
          state: "PENDING_REVIEW",
          distributionChannels: [{ crxVersion: "1.1.0", deployPercentage: 100 }],
        },
        lastAsyncUploadState: "SUCCEEDED",
      });
    }
    if (url.endsWith(":upload")) {
      return jsonResponse(200, { crxVersion: "1.1.0", uploadState: "SUCCEEDED" });
    }
    if (url.endsWith(":publish")) {
      publishCount += 1;
      if (publishCount <= 2) {
        return jsonResponse(400, {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: "Your submission does not meet the requirements to be published in the store.",
          },
        });
      }
      return jsonResponse(200, { state: "PENDING_REVIEW" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await publishToChromeWebStore(makeBaseOptions({ targetVersion: "1.1.0" }), {
    serviceAccount,
    zipBuffer: Buffer.from("PK\x03\x04mockzip"),
    fetcher: mockFetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (line) => logs.push(line),
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, false);
  assert.equal(result.uploaded, true);
  assert.equal(result.uploadState, "SUCCEEDED");
  assert.equal(result.crxVersion, "1.1.0");
  assert.equal(result.publishAttempts, 3);
  assert.equal(result.publishResult.state, "PENDING_REVIEW");
  assert.equal(result.status.submittedState, "PENDING_REVIEW");
  assert.equal(result.status.submittedVersion, "1.1.0");
  // Settle wait (5000) + retry 1 (5000) + retry 2 (10000)
  assert.deepEqual(sleeps, [5000, 5000, 10000]);

  const joinedLogs = logs.join("\n");
  assert.equal(joinedLogs.includes(TEST_TOKEN), false);
  assert.equal(joinedLogs.includes(privateKey), false);
  assert.equal(joinedLogs.includes("PRIVATE KEY"), false);
  assert.equal(joinedLogs.includes(serviceAccount.client_email), false);
  assert.equal(joinedLogs.includes("MIIBIjAN"), false);
});

test("IN_PROGRESS upload polls fetchStatus until SUCCEEDED before settling and publishing", async () => {
  const sleeps = [];
  let statusPoll = 0;

  const mockFetch = async (url) => {
    if (url.endsWith(":fetchStatus")) {
      statusPoll += 1;
      if (statusPoll === 1) {
        return jsonResponse(200, {
          publishedItemRevisionStatus: {
            state: "PUBLISHED",
            distributionChannels: [{ crxVersion: "1.0.1" }],
          },
        });
      }
      if (statusPoll === 2) {
        return jsonResponse(200, { lastAsyncUploadState: "IN_PROGRESS" });
      }
      if (statusPoll === 3) {
        return jsonResponse(200, { lastAsyncUploadState: "SUCCEEDED" });
      }
      return jsonResponse(200, {
        submittedItemRevisionStatus: {
          state: "PENDING_REVIEW",
          distributionChannels: [{ crxVersion: "1.1.0" }],
        },
        lastAsyncUploadState: "SUCCEEDED",
      });
    }
    if (url.endsWith(":upload")) {
      return jsonResponse(200, { crxVersion: "1.1.0", uploadState: "IN_PROGRESS" });
    }
    if (url.endsWith(":publish")) {
      return jsonResponse(200, { state: "PENDING_REVIEW" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await publishToChromeWebStore(
    makeBaseOptions({ settleMs: 4000, pollIntervalMs: 1500 }),
    {
      accessToken: TEST_TOKEN,
      zipBuffer: Buffer.from("PK\x03\x04mockzip"),
      fetcher: mockFetch,
      sleep: async (ms) => sleeps.push(ms),
      log: () => {},
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.uploadState, "SUCCEEDED");
  assert.equal(result.publishAttempts, 1);
  // 2 upload polls (1500ms each) + settle wait (4000ms)
  assert.deepEqual(sleeps, [1500, 1500, 4000]);
});

test("--publish-only skips upload and publishes existing draft directly", async () => {
  const urls = [];
  const sleeps = [];

  const mockFetch = async (url) => {
    urls.push(url);
    if (url.endsWith(":fetchStatus")) {
      return jsonResponse(200, {
        publishedItemRevisionStatus: {
          state: "PUBLISHED",
          distributionChannels: [{ crxVersion: "1.0.1" }],
        },
        submittedItemRevisionStatus:
          urls.length > 1
            ? { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "1.1.0" }] }
            : undefined,
      });
    }
    if (url.endsWith(":publish")) {
      return jsonResponse(200, { state: "PENDING_REVIEW" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await publishToChromeWebStore(
    makeBaseOptions({ zipPath: "", publishOnly: true, targetVersion: "1.1.0" }),
    {
      accessToken: TEST_TOKEN,
      fetcher: mockFetch,
      sleep: async (ms) => sleeps.push(ms),
      log: () => {},
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.uploaded, false);
  assert.equal(result.publishAttempts, 1);
  assert.equal(
    urls.some((u) => u.endsWith(":upload")),
    false,
  );
  assert.deepEqual(sleeps, []);
});

test("target version already PENDING_REVIEW exits idempotently without uploading or publishing", async () => {
  const urls = [];

  const mockFetch = async (url) => {
    urls.push(url);
    if (url.endsWith(":fetchStatus")) {
      return jsonResponse(200, {
        submittedItemRevisionStatus: {
          state: "PENDING_REVIEW",
          distributionChannels: [{ crxVersion: "1.1.0" }],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await publishToChromeWebStore(makeBaseOptions({ targetVersion: "1.1.0" }), {
    accessToken: TEST_TOKEN,
    zipBuffer: Buffer.from("PK\x03\x04mockzip"),
    fetcher: mockFetch,
    sleep: async () => {},
    log: () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "ALREADY_PENDING_REVIEW");
  assert.equal(result.publishAttempts, 0);
  assert.equal(urls.length, 1);
});

test("permanent HTTP 400 exhausts publish retries and throws sanitized error without leaking tokens", async () => {
  const sleeps = [];
  const logs = [];

  const mockFetch = async (url) => {
    if (url.endsWith(":fetchStatus")) {
      return jsonResponse(200, {
        publishedItemRevisionStatus: {
          state: "PUBLISHED",
          distributionChannels: [{ crxVersion: "1.0.1" }],
        },
      });
    }
    if (url.endsWith(":publish")) {
      return jsonResponse(400, {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          message: `Your submission does not meet the requirements. Bearer ${TEST_TOKEN}`,
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  await assert.rejects(
    () =>
      publishToChromeWebStore(
        makeBaseOptions({
          zipPath: "",
          publishOnly: true,
          publishRetries: 3,
          retryDelayMs: 5000,
        }),
        {
          accessToken: TEST_TOKEN,
          fetcher: mockFetch,
          sleep: async (ms) => sleeps.push(ms),
          log: (line) => logs.push(line),
        },
      ),
    (error) => {
      assert.match(error.message, /CWS publish failed after 4 attempt\(s\)/);
      assert.match(error.message, /HTTP 400: INVALID_ARGUMENT/);
      assert.equal(error.message.includes(TEST_TOKEN), false);
      return true;
    },
  );

  // 3 linear backoff retries: 5s, 10s, 15s
  assert.deepEqual(sleeps, [5000, 10000, 15000]);
  assert.equal(logs.join("\n").includes(TEST_TOKEN), false);
});

test("--cancel-pending cancels older pending submission before upload, and ALREADY_PUBLISHED skips", async () => {
  const actions = [];
  const mockFetch = async (url) => {
    if (url.endsWith(":fetchStatus")) {
      actions.push("fetchStatus");
      return jsonResponse(200, {
        publishedItemRevisionStatus: {
          state: "PUBLISHED",
          distributionChannels: [{ crxVersion: "1.0.1" }],
        },
        submittedItemRevisionStatus:
          actions.length === 1
            ? { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "1.0.2" }] }
            : { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "1.1.0" }] },
      });
    }
    if (url.endsWith(":cancelSubmission")) {
      actions.push("cancelSubmission");
      return jsonResponse(200, {});
    }
    if (url.endsWith(":upload")) {
      actions.push("upload");
      return jsonResponse(200, { crxVersion: "1.1.0", uploadState: "SUCCEEDED" });
    }
    if (url.endsWith(":publish")) {
      actions.push("publish");
      return jsonResponse(200, { state: "PENDING_REVIEW" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await publishToChromeWebStore(
    makeBaseOptions({ targetVersion: "1.1.0", cancelPending: true, settleMs: 0 }),
    {
      accessToken: TEST_TOKEN,
      zipBuffer: Buffer.from("PK\x03\x04mockzip"),
      fetcher: mockFetch,
      sleep: async () => {},
      log: () => {},
    },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(actions, [
    "fetchStatus",
    "cancelSubmission",
    "upload",
    "publish",
    "fetchStatus",
  ]);

  const publishedSkip = await publishToChromeWebStore(makeBaseOptions({ targetVersion: "1.0.1" }), {
    accessToken: TEST_TOKEN,
    zipBuffer: Buffer.from("PK\x03\x04mockzip"),
    fetcher: async () =>
      jsonResponse(200, {
        publishedItemRevisionStatus: {
          state: "PUBLISHED",
          distributionChannels: [{ crxVersion: "1.0.1" }],
        },
      }),
    sleep: async () => {},
    log: () => {},
  });
  assert.equal(publishedSkip.ok, true);
  assert.equal(publishedSkip.skipped, true);
  assert.equal(publishedSkip.reason, "ALREADY_PUBLISHED");
});
