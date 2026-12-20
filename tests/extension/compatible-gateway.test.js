import assert from "node:assert/strict";
import { test } from "node:test";
import {
  gatewayBase,
  gatewayConfig,
  gatewaySecret,
  gatewayKeyFor,
  gatewayNamespace,
  gatewayRequest,
  isHttpGateway,
} from "../../extension/lib/gateway.js";
import { listGatewayModels, testGatewayConnection } from "../../extension/lib/gateway-probe.js";
import { gatewayHostPattern } from "../../extension/lib/gateway.js";
import { DeepSeekClient, SharedClient } from "../../extension/lib/providers.js";
import { TwoTierClient } from "../../extension/lib/two-tier-client.js";
import { AnalysisService } from "../../extension/lib/service.js";
import { allowedTarget } from "../userscript/src-modules.js";
import { context, defaults, json, database, ref, v2Bucket } from "./fixtures.js";

const settings = {
  ...defaults,
  modelProvider: "compatible",
  gatewayUrl: "http://127.0.0.1:7863/v1/",
  gatewayModel: "cn:deepseek-v4.1-flash",
};
const config = gatewayConfig(settings);
test("gateway secrets are bound to the exact normalized base and never reused for another destination", () => {
  assert.equal(config.base, "http://127.0.0.1:7863/v1");
  assert.equal(gatewayBase("api.openai.com/v1"), "https://api.openai.com/v1");
  assert.equal(gatewayBase("api.example.com/v1"), "https://api.example.com/v1");
  assert.equal(gatewayBase("127.0.0.1.evil.test/v1"), "https://127.0.0.1.evil.test/v1");
  assert.equal(gatewayBase("localhost:7863/v1"), "http://localhost:7863/v1");
  assert.equal(gatewayBase("https://localhost:7863/v1"), "https://localhost:7863/v1");
  assert.equal(gatewayBase("[::1]:3000/v1"), "http://[::1]:3000/v1");
  assert.equal(gatewayBase("http://192.168.1.10:3000/v1/"), "http://192.168.1.10:3000/v1");
  assert.equal(gatewayBase("192.168.1.10:3000/v1"), "http://192.168.1.10:3000/v1");
  assert.equal(gatewayBase("10.0.0.5:3000/v1"), "http://10.0.0.5:3000/v1");
  assert.equal(gatewayBase("172.16.0.2:3000/v1"), "http://172.16.0.2:3000/v1");
  assert.equal(gatewayBase("100.64.0.1:3000/v1"), "http://100.64.0.1:3000/v1");
  assert.equal(gatewayBase("169.254.1.2:3000/v1"), "http://169.254.1.2:3000/v1");
  assert.equal(gatewayBase("nas.local:3000/v1"), "http://nas.local:3000/v1");
  assert.equal(gatewayBase("newapi.lan:3000/v1"), "http://newapi.lan:3000/v1");
  assert.equal(gatewayBase("llm.internal:3000/v1"), "http://llm.internal:3000/v1");
  assert.equal(gatewayBase("nas:3000/v1"), "http://nas:3000/v1");
  assert.equal(gatewayBase("http://api.example.com:3000/v1"), "http://api.example.com:3000/v1");
  assert.equal(gatewayBase("https://192.168.1.10:3000/v1"), "https://192.168.1.10:3000/v1");
  assert.equal(gatewayBase("172.32.0.1:3000/v1"), "https://172.32.0.1:3000/v1");
  assert.equal(isHttpGateway("http://192.168.1.10:3000/v1"), true);
  assert.equal(isHttpGateway("192.168.1.10:3000/v1"), true);
  assert.equal(isHttpGateway("https://api.openai.com/v1"), false);
  assert.equal(isHttpGateway("api.openai.com/v1"), false);
  assert.equal(gatewayHostPattern(config.base), "http://127.0.0.1/*");
  assert.equal(gatewayHostPattern("http://192.168.1.10:3000/v1"), "http://192.168.1.10/*");
  for (const url of [
    "ftp://192.168.1.10/v1",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://name:pw@example.org/v1",
    "http://name:pw@192.168.1.10:3000/v1",
    "https://example.org/v1?key=x",
    "http://192.168.1.10:3000/v1#frag",
    "https://example.org/v1/chat/completions",
  ]) {
    assert.throws(() => gatewayBase(url), `expected gatewayBase to reject ${url}`);
  }
  const secret = gatewaySecret(config.base, "fixture-key", null);
  assert.equal(gatewayKeyFor(secret, config), "fixture-key");
  assert.equal(gatewaySecret(config.base + "/other", "", secret).key, "");
  assert.notEqual(gatewayNamespace(config), gatewayNamespace({ ...config, model: "other" }));
  assert.throws(() => allowedTarget(config.base + "/models"));
  assert.equal(allowedTarget(config.base + "/models", config).model, true);
  assert.throws(() => allowedTarget(config.base + "/admin", config));
});
test("saved gateway test only sends a Bearer GET and honors permission before network", async () => {
  // Synthetic endpoint; the key and data never leave the test process.
  let calls = 0;
  const mock = async (url, init) => {
    calls++;
    assert.equal(url, config.base + "/models");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer " + settings.apiKey);
    assert.equal(init.body, undefined);
    return json({
      data: [{ id: config.model }, { id: config.model }, { id: "bad id" }, { id: "another-model" }],
    });
  };
  const draft = { base: "127.0.0.1:7863/v1", key: "" };
  const saved = { base: config.base, key: settings.apiKey };
  await assert.rejects(listGatewayModels(draft, saved, mock, () => false));
  await assert.rejects(
    listGatewayModels({ ...draft, base: "localhost:7878/v1" }, saved, mock, () => true),
  );
  assert.deepEqual(await listGatewayModels(draft, saved, mock, () => true), {
    models: [config.model, "another-model"],
    endpoints: { [config.model]: "chat", "another-model": "chat" },
  });
  assert.equal(calls, 1);
});

test("gatewayNoKey allows model listing, inference and autoAnalyze without any auth header", async () => {
  const ctx = await context();
  const db = database();
  const noKeySettings = {
    ...defaults,
    apiKey: "",
    consent: true,
    autoAnalyze: true,
    modelProvider: "compatible",
    gatewayUrl: "http://127.0.0.1:11434/v1",
    gatewayModel: "qwen2.5:14b",
    gatewayProtocol: "openai",
    gatewayNoKey: true,
  };
  const listHeaders = [];
  const listed = await listGatewayModels(
    { base: noKeySettings.gatewayUrl, key: "", protocol: "openai", noKey: true },
    null,
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/v1/models");
      listHeaders.push(init.headers);
      return json({ data: [{ id: "qwen2.5:14b" }] });
    },
    () => true,
  );
  assert.deepEqual(listed, { models: ["qwen2.5:14b"], endpoints: { "qwen2.5:14b": "chat" } });
  assert.equal(listHeaders[0].Authorization, undefined);

  for (const Client of [DeepSeekClient, TwoTierClient]) {
    const reqHeaders = [];
    const client = new Client(async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
      reqHeaders.push(init.headers);
      return json({
        choices: [{ finish_reason: "stop", message: { content: '{"topic":"正文","blocks":[]}' } }],
      });
    });
    const service = new AnalysisService({
      db: database(),
      model: client,
      shared: {},
      bili: { load: async () => ctx },
      settings: async () => ({ ...noKeySettings }),
      gatewayPermission: async () => true,
    });
    const res = await service.analyze(ref, { automatic: true });
    assert.equal(res.record.model, "qwen2.5:14b");
    assert.equal(reqHeaders[0].Authorization, undefined);
    assert.equal(reqHeaders[0]["x-api-key"], undefined);
  }
  await db.clearRecords?.();
});

test("OpenAI gateway detects supported_endpoints and auto-falls back from /chat/completions to /responses", async () => {
  const ctx = await context();
  const listed = await listGatewayModels(
    { base: "https://api.openai.com/v1", key: "sk-test", protocol: "openai", noKey: false },
    null,
    async () =>
      json({
        data: [
          { id: "gpt-5-codex", supported_endpoints: ["/v1/responses"] },
          { id: "gpt-4.1-mini", supported_endpoints: ["/v1/chat/completions", "/v1/responses"] },
        ],
      }),
    () => true,
  );
  assert.deepEqual(listed.endpoints, { "gpt-5-codex": "responses", "gpt-4.1-mini": "chat" });

  // 1. Direct endpoint="responses" goes straight to POST /responses.
  const directUrls = [];
  const directClient = new TwoTierClient(async (url, init) => {
    directUrls.push(url);
    const body = JSON.parse(init.body);
    assert.equal(body.model, "gpt-5-codex");
    assert.ok(typeof body.instructions === "string" && body.instructions.length > 0);
    assert.ok(typeof body.input === "string" && body.input.length > 0);
    assert.deepEqual(body.text, { format: { type: "json_object" } });
    return json({
      status: "completed",
      output_text: '{"topic":"正文","blocks":[]}',
      usage: { input_tokens: 300, output_tokens: 25 },
    });
  });
  const directRes = await directClient.analyze(ctx, "sk-test", {
    gateway: {
      base: "https://api.openai.com/v1",
      model: "gpt-5-codex",
      protocol: "openai",
      noKey: false,
      endpoint: "responses",
    },
  });
  assert.deepEqual(directUrls, ["https://api.openai.com/v1/responses"]);
  assert.equal(directRes.usage.promptTokens, 300);
  assert.equal(directRes.usage.outputTokens, 25);

  // 2. Fallback from /chat/completions 404 unsupported_api_for_model -> /responses (nested output array).
  for (const Client of [DeepSeekClient, TwoTierClient]) {
    const urls = [];
    const fallbackClient = new Client(async (url) => {
      urls.push(url);
      if (url.endsWith("/chat/completions")) {
        return json(
          { error: { code: "unsupported_api_for_model", message: "Use /v1/responses instead" } },
          { status: 404 },
        );
      }
      return json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: '{"topic":"正文","blocks":[]}' }],
          },
        ],
        usage: { input_tokens: 180, output_tokens: 18 },
      });
    });
    const res = await fallbackClient.analyze(ctx, "sk-test", {
      gateway: {
        base: "https://api.openai.com/v1",
        model: "gpt-5-codex",
        protocol: "openai",
        noKey: false,
        endpoint: "",
      },
    });
    assert.deepEqual(urls, [
      "https://api.openai.com/v1/chat/completions",
      "https://api.openai.com/v1/responses",
    ]);
    assert.equal(res.usage.promptTokens, 180);
    assert.equal(res.usage.outputTokens, 18);
  }
});

test("Anthropic Messages protocol lists models and runs inference with x-api-key and anthropic-version", async () => {
  const ctx = await context();
  const listHeaders = [];
  const listed = await listGatewayModels(
    { base: "https://api.anthropic.com/v1", key: "ant-key", protocol: "anthropic", noKey: false },
    null,
    async (url, init) => {
      assert.equal(url, "https://api.anthropic.com/v1/models");
      listHeaders.push(init.headers);
      return json({ data: [{ id: "claude-sonnet-4-20250514" }] });
    },
    () => true,
  );
  assert.deepEqual(listed, { models: ["claude-sonnet-4-20250514"], endpoints: {} });
  assert.equal(listHeaders[0]["anthropic-version"], "2023-06-01");
  assert.equal(listHeaders[0]["x-api-key"], "ant-key");
  assert.equal(listHeaders[0].Authorization, undefined);

  for (const Client of [DeepSeekClient, TwoTierClient]) {
    const calls = [];
    const client = new Client(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: '```json\n{"topic":"正文","blocks":[]}\n```' }],
        usage: { input_tokens: 210, output_tokens: 15 },
      });
    });
    const res = await client.analyze(ctx, "ant-key", {
      gateway: {
        base: "https://api.anthropic.com/v1",
        model: "claude-sonnet-4-20250514",
        protocol: "anthropic",
        noKey: false,
        endpoint: "",
      },
    });
    assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
    assert.equal(calls[0].headers["x-api-key"], "ant-key");
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.ok(typeof calls[0].body.system === "string" && calls[0].body.system.length > 0);
    assert.equal(calls[0].body.messages[0].role, "user");
    assert.equal(res.segments.length, 0);
    assert.equal(res.usage.promptTokens, 210);
    assert.equal(res.usage.outputTokens, 15);
  }
});
test("both clients accept compatible JSON without inventing Yuan costs or requiring usage", async () => {
  const ctx = await context();
  for (const Client of [DeepSeekClient, TwoTierClient]) {
    const client = new Client(async (url, init) => {
      assert.equal(url, config.base + "/chat/completions");
      const request = JSON.parse(init.body);
      assert.equal(request.model, config.model);
      assert.equal(request.stream, false);
      assert.deepEqual(request.thinking, { type: "disabled" });
      assert.equal(init.redirect, "error");
      return json({
        choices: [{ finish_reason: "stop", message: { content: '{"topic":"正文","blocks":[]}' } }],
      });
    });
    const result = await client.analyze(ctx, "fixture", { gateway: config });
    assert.deepEqual(result.segments, []);
    assert.equal(result.model, config.model);
    assert.equal(result.usage, null);
  }
  const openai = { base: "https://api.openai.com/v1", model: "fixture-model" };
  const request = gatewayRequest(
    { thinking: { type: "enabled" }, temperature: 0, max_tokens: 8192 },
    openai,
    true,
  );
  assert.equal(request.thinking, undefined);
  assert.equal(request.temperature, undefined);
  assert.equal(request.max_tokens, undefined);
  assert.equal(request.max_completion_tokens, 8192);
  assert.equal(request.reasoning_effort, "high");
});
test("gateway cache isolates local keys by model and URL while reading and uploading sanitized v2 shared cache", async () => {
  const ctx = await context();
  const db = database();
  let calls = 0;
  const prefs = {
    ...settings,
    apiKey: "sk-private-gateway-secret",
    sharedRead: true,
    sharedUpload: true,
    autoUpload: true,
  };
  const uploads = [];
  let lookupHit = null;
  const shared = new SharedClient(
    async (url, init) => {
      const pathname = new URL(url).pathname;
      if (pathname.startsWith("/v2/skip/")) {
        return json(await v2Bucket(ctx, lookupHit ? [lookupHit] : []));
      }
      assert.equal(pathname, "/v2/segments");
      assert.equal(new URL(url).origin, prefs.sharedBaseUrl);
      assert.equal(init.body.includes("127.0.0.1"), false, "gatewayUrl never uploaded");
      assert.equal(
        init.body.includes("sk-private-gateway-secret"),
        false,
        "gatewayKey never uploaded",
      );
      uploads.push(JSON.parse(init.body));
      return json({
        schema_version: 2,
        status: "accepted",
        id: 200 + uploads.length,
        prefix: "0000",
        priority: 20,
        created: true,
      });
    },
    async () => true,
  );
  const model = new DeepSeekClient(async () => {
    calls++;
    return json({
      choices: [{ finish_reason: "stop", message: { content: '{"topic":"正文","blocks":[]}' } }],
      usage: { prompt_tokens: 120, completion_tokens: 10, credit: 0.03 },
    });
  });
  const service = new AnalysisService({
    db,
    model,
    shared,
    bili: { load: async () => ctx },
    settings: async () => prefs,
    gatewayPermission: async () => true,
  });
  const one = await service.analyze(ref);
  assert.equal(one.record.usage.credit, 0.03);
  assert.equal(one.record.usage.costCny, null);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].source, "custom");
  assert.equal(uploads[0].model, settings.gatewayModel);
  assert.equal((await service.analyze(ref)).record.key, one.record.key);
  prefs.gatewayModel = "another-model";
  assert.notEqual((await service.analyze(ref)).record.key, one.record.key);
  prefs.gatewayUrl = "http://localhost:9000/v1";
  assert.notEqual((await service.analyze(ref)).record.key, one.record.key);
  assert.equal(calls, 3);
  assert.equal(
    uploads.length,
    2,
    "distinct model uploads once; same model on new URL deduplicates",
  );

  // Compatible gateway reads shared cache before invoking model on a fresh DB.
  const db2 = database();
  let modelCallsOnHit = 0;
  lookupHit = {
    id: 301,
    cid: ctx.video.cid,
    duration: ctx.video.duration,
    source: "custom",
    source_version: "ad-cues-v6-json",
    model: "gpt-4.1-mini",
    priority: 20,
    tsha: ctx.transcript_sha256,
    summary: "共享命中",
    s: [[10, 20, "测试品牌", "广告口播"]],
  };
  const service2 = new AnalysisService({
    db: db2,
    model: {
      analyze: async () => {
        modelCallsOnHit++;
        return assert.fail("should hit shared cache before calling gateway");
      },
    },
    shared,
    bili: { load: async () => ctx },
    settings: async () => prefs,
    gatewayPermission: async () => true,
  });
  const hit = await service2.analyze(ref);
  assert.equal(hit.record.source, "shared");
  assert.equal(hit.record.decisionMode, "confirmed");
  assert.equal(hit.record.skipSetId, 301);
  assert.equal(modelCallsOnHit, 0);
});

test("AnalysisService automatically retries once when gateway model or key changes mid-flight", async () => {
  const db = database();
  const ctx = await context();
  const prefs = {
    modelProvider: "compatible",
    gatewayUrl: "http://127.0.0.1:7863/v1",
    gatewayModel: "model-old",
    apiKey: "sk-old",
    consent: true,
    sharedRead: false,
    sharedUpload: false,
    autoUpload: false,
  };
  const usedModels = [];
  let switched = false;
  const model = {
    tracksRequests: true,
    async analyze(_context, apiKey, { gateway, onGatewayRequest }) {
      if (!switched) {
        switched = true;
        prefs.gatewayModel = "model-new";
        prefs.apiKey = "sk-new";
      }
      await onGatewayRequest();
      usedModels.push(`${gateway.model}:${apiKey}`);
      return {
        labels: {
          video_key: ctx.video_key,
          transcript_sha256: ctx.transcript_sha256,
          summary: "正文",
          segments: [],
        },
        segments: [],
        summary: "正文",
        usage: { provider: "compatible", credit: null, costCny: null },
        elapsedMs: 20,
        model: gateway.model,
      };
    },
  };
  const service = new AnalysisService({
    db,
    model,
    shared: {},
    bili: { load: async () => ctx },
    settings: async () => ({ ...prefs }),
    gatewayPermission: async () => true,
  });
  const res = await service.analyze(ref);
  assert.equal(res.record.model, "model-new");
  assert.deepEqual(usedModels, ["model-new:sk-new"]);
});

test("Responses gateway handles SSE streaming, stream-required retry, fenced JSON, and review reasoning fallback", async () => {
  const ctx = await context();
  const sseBody = [
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"```json\\n{\\"topic\\":\\"正文\\","}',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"\\"blocks\\":[]}\\n```"}',
    'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[],"usage":{"input_tokens":512,"output_tokens":64}}}',
    "data: [DONE]",
  ].join("\n\n");

  // 1. Auto-retry with stream:true when /responses rejects stream:false, then parse SSE.
  const seenStreams = [];
  const sseClient = new TwoTierClient(async (url, init) => {
    assert.equal(url, "http://127.0.0.1:4141/v1/responses");
    const body = JSON.parse(init.body);
    seenStreams.push(body.stream);
    if (!body.stream) {
      return json({ error: { message: "Stream must be set to true" } }, { status: 400 });
    }
    return new Response(sseBody, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  const sseRes = await sseClient.analyze(ctx, "", {
    gateway: {
      base: "http://127.0.0.1:4141/v1",
      model: "grok-4.6",
      protocol: "openai",
      noKey: true,
      endpoint: "responses",
    },
  });
  assert.deepEqual(seenStreams, [false, true]);
  assert.deepEqual(sseRes.segments, []);
  assert.equal(sseRes.usage.promptTokens, 512);
  assert.equal(sseRes.usage.outputTokens, 64);

  // 2. Omitted status + fenced JSON in sync /responses + review fallback stripping unsupported reasoning.
  const reviewBodies = [];
  let callIndex = 0;
  const fallbackClient = new TwoTierClient(async (_url, init) => {
    const body = JSON.parse(init.body);
    callIndex++;
    if (callIndex === 1) {
      return json({
        output: [
          {
            type: "output_text",
            text: '```json\n{"topic":"正文","blocks":[{"start":2,"end":3,"type":"review","subject":"测试","reason":"疑似"}]}\n```',
          },
        ],
      });
    }
    reviewBodies.push(body);
    if (body.reasoning) {
      return json(
        { error: { message: "reasoning.effort is not supported by this model" } },
        { status: 400 },
      );
    }
    return json({
      status: "completed",
      output_text: '{"decisions":[{"candidate_id":1,"is_ad":true}]}',
    });
  });
  const fbRes = await fallbackClient.analyze(ctx, "", {
    gateway: {
      base: "http://127.0.0.1:4141/v1",
      model: "grok-4.6",
      protocol: "openai",
      noKey: true,
      endpoint: "responses",
    },
  });
  assert.equal(fbRes.segments.length, 1);
  assert.equal(reviewBodies.length, 2);
  assert.deepEqual(reviewBodies[0].reasoning, { effort: "high" });
  assert.equal(reviewBodies[1].reasoning, undefined);
});

test("AnalysisService.abort cancels an in-flight gateway request and releases the model lock", async () => {
  const ctx = await context();
  const db = database();
  let capturedSignal = null;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const model = new TwoTierClient((_url, init) => {
    capturedSignal = init.signal;
    startedResolve();
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  });
  const service = new AnalysisService({
    db,
    model,
    shared: {},
    bili: { load: async () => ctx },
    settings: async () => ({
      ...defaults,
      apiKey: "",
      consent: true,
      modelProvider: "compatible",
      gatewayUrl: "http://127.0.0.1:4141/v1",
      gatewayModel: "grok-4.6",
      gatewayProtocol: "openai",
      gatewayNoKey: true,
      gatewayEndpoint: "responses",
    }),
    gatewayPermission: async () => true,
  });
  const pending = service.analyze(ref);
  await started;
  assert.equal(service.resources.has("model"), true);
  assert.equal(service.abort(ref), true);
  await assert.rejects(pending, { code: "CANCELLED" });
  assert.equal(capturedSignal.aborted, true);
  assert.equal(service.resources.has("model"), false);
  assert.equal(service.inflight.size, 0);
  const job = await db.get("jobs", service.route(ref));
  assert.equal(job.status, "cancelled");
});

test("gateway validation and model probe wrap failures as AppError so safeError preserves clear guidance", async () => {
  const { AppError, safeError, validateSettings } = await import("../../extension/lib/core.js");
  for (const badUrl of [
    "not a valid url",
    "http://127.0.0.1:abc/v1",
    "ftp://192.168.1.10/v1",
    "http://user:pass@192.168.1.10:3000/v1",
  ]) {
    let caught;
    try {
      validateSettings({ modelProvider: "compatible", gatewayUrl: badUrl });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof AppError, `expected AppError for ${badUrl}`);
    assert.equal(caught.code, "SETTINGS");
    assert.equal(safeError(caught).code, "SETTINGS");
    assert.doesNotMatch(safeError(caught).message, /操作暂未完成/);
  }
  // Undefined partial fields must not clobber defaults.
  const partial = validateSettings({
    modelProvider: "compatible",
    gatewayUrl: "http://127.0.0.1:11434/v1",
    gatewayProtocol: undefined,
    gatewayEndpoint: undefined,
    gatewayNoKey: true,
  });
  assert.equal(partial.gatewayProtocol, "openai");
  assert.equal(partial.gatewayEndpoint, "");

  // listGatewayModels wraps invalid base, network error, timeout, and invalid JSON as AppError.
  await assert.rejects(
    listGatewayModels(
      { base: "", protocol: "openai", noKey: true, key: "" },
      null,
      async () => json({ data: [] }),
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "SETTINGS",
  );
  await assert.rejects(
    listGatewayModels(
      { base: "http://127.0.0.1:11434/v1", protocol: "openai", noKey: true, key: "" },
      null,
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "GATEWAY_NETWORK",
  );
  await assert.rejects(
    listGatewayModels(
      { base: "http://127.0.0.1:11434/v1", protocol: "openai", noKey: true, key: "" },
      null,
      async () => {
        throw new DOMException("Timed out", "TimeoutError");
      },
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "TIMEOUT",
  );
  await assert.rejects(
    listGatewayModels(
      { base: "http://127.0.0.1:11434/v1", protocol: "openai", noKey: true, key: "" },
      null,
      async () => new Response("<html>502</html>", { status: 200 }),
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "GATEWAY_MODELS",
  );
});

test("testGatewayConnection runs real ad-detection prompt across DeepSeek, OpenAI Responses fallback, Anthropic and keyless modes", async () => {
  const { AppError } = await import("../../extension/lib/core.js");
  const validAdJson = JSON.stringify({
    topic: "显示器色域科普",
    blocks: [{ start: 2, end: 3, type: "ad", subject: "星云快充", reason: "口播赞助商及领券" }],
  });

  // 1. DeepSeek official with saved key
  const dsCalls = [];
  const dsRes = await testGatewayConnection(
    { provider: "deepseek", key: "" },
    { deepseekKey: "sk-deepseek-saved-secret" },
    async (url, init) => {
      dsCalls.push({ url, init });
      const body = JSON.parse(init.body);
      assert.equal(url, "https://api.deepseek.com/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer sk-deepseek-saved-secret");
      assert.equal(body.model, "deepseek-chat");
      assert.equal(body.response_format?.type, "json_object");
      assert.match(body.messages[1].content, /星云快充/);
      return json({
        choices: [{ finish_reason: "stop", message: { content: validAdJson } }],
      });
    },
    async () => true,
  );
  assert.equal(dsCalls.length, 1);
  assert.equal(dsRes.ok, true);
  assert.equal(dsRes.model, "deepseek-chat");
  assert.equal(dsRes.endpoint, "chat");
  assert.equal(dsRes.segmentCount, 1);
  assert.equal(dsRes.brand, "星云快充");
  assert.equal(dsRes.detail, "识别出 1 段示例广告（星云快充）");

  // 2. DeepSeek 401 never leaks key
  await assert.rejects(
    testGatewayConnection(
      { provider: "deepseek", key: "sk-leaked-check-value" },
      {},
      async () => new Response('{"error":"Unauthorized"}', { status: 401 }),
      async () => true,
    ),
    (err) =>
      err instanceof AppError &&
      err.code === "KEY" &&
      !err.message.includes("sk-leaked-check-value"),
  );

  // 3. Invalid non-JSON model output triggers OUTPUT error so incompatible models fail clearly
  await assert.rejects(
    testGatewayConnection(
      { provider: "deepseek", key: "sk-deepseek-saved-secret" },
      {},
      async () => json({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] }),
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "OUTPUT",
  );

  // 4. Compatible OpenAI /chat/completions 404 -> automatic /responses fallback
  const fallbackUrls = [];
  const respRes = await testGatewayConnection(
    {
      provider: "compatible",
      base: "https://api.openai.com/v1",
      protocol: "openai",
      model: "gpt-5-codex",
      key: "sk-compat-key",
      noKey: false,
      endpoint: "",
    },
    {},
    async (url) => {
      fallbackUrls.push(url);
      if (url.endsWith("/chat/completions")) {
        return json(
          { error: { code: "unsupported_api_for_model", message: "Use /v1/responses instead" } },
          { status: 404 },
        );
      }
      return json({ status: "completed", output_text: validAdJson });
    },
    async () => true,
  );
  assert.deepEqual(fallbackUrls, [
    "https://api.openai.com/v1/chat/completions",
    "https://api.openai.com/v1/responses",
  ]);
  assert.equal(respRes.ok, true);
  assert.equal(respRes.endpoint, "responses");
  assert.equal(respRes.segmentCount, 1);
  assert.equal(respRes.brand, "星云快充");

  // 5. Anthropic Messages protocol
  const antRes = await testGatewayConnection(
    {
      provider: "compatible",
      base: "https://api.anthropic.com/v1",
      protocol: "anthropic",
      model: "claude-sonnet-4-20250514",
      key: "ant-test-key",
      noKey: false,
    },
    {},
    async (url, init) => {
      assert.equal(url, "https://api.anthropic.com/v1/messages");
      assert.equal(init.headers["x-api-key"], "ant-test-key");
      assert.equal(init.headers["anthropic-version"], "2023-06-01");
      return json({ stop_reason: "end_turn", content: [{ type: "text", text: validAdJson }] });
    },
    async () => true,
  );
  assert.equal(antRes.ok, true);
  assert.equal(antRes.endpoint, "messages");

  // 6. Keyless local Ollama (no Authorization header)
  const ollamaRes = await testGatewayConnection(
    {
      provider: "compatible",
      base: "http://127.0.0.1:11434/v1",
      protocol: "openai",
      model: "qwen2.5:14b",
      key: "",
      noKey: true,
    },
    {},
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
      assert.equal(init.headers.Authorization, undefined);
      return json({ choices: [{ finish_reason: "stop", message: { content: validAdJson } }] });
    },
    async () => true,
  );
  assert.equal(ollamaRes.ok, true);
  assert.equal(ollamaRes.endpoint, "chat");
  assert.equal(ollamaRes.segmentCount, 1);
});
