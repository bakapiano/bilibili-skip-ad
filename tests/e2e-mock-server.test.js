import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildMultipartBody,
  encodeWav16kMono,
  listAsrApiModels,
  testAsrApiConnection,
} from "../extension/lib/asr-api.js";
import { listGatewayModels, testGatewayConnection } from "../extension/lib/gateway-probe.js";
import {
  isValidWavBuffer,
  MOCK_ASR_TEXT,
  parseMultipartFormData,
  startMockGatewayServer,
} from "../scripts/e2e/mock-gateway-server.mjs";

const allowAll = async () => true;

test("mock gateway serves CORS preflight, models list, and ASR model prioritization", async (t) => {
  const mock = await startMockGatewayServer();
  t.after(() => mock.close());

  const preflight = await fetch(`${mock.baseUrl}/chat/completions`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-headers"), /anthropic-version/i);
  assert.equal(mock.requests.length, 0);

  const llmCatalog = await listGatewayModels(
    { base: mock.baseUrl, protocol: "openai", noKey: true },
    null,
    fetch,
    allowAll,
  );
  assert.deepEqual(llmCatalog.models, [
    "mock-chat-model",
    "mock-responses-only",
    "mock-invalid-json",
    "Qwen/Qwen3-ASR-0.6B",
    "whisper-large-v3-turbo",
  ]);
  assert.equal(llmCatalog.endpoints["mock-chat-model"], "chat");
  assert.equal(llmCatalog.endpoints["mock-responses-only"], "responses");

  const asrCatalog = await listAsrApiModels(
    { base: mock.baseUrl, noKey: true },
    null,
    fetch,
    allowAll,
  );
  assert.deepEqual(asrCatalog.models.slice(0, 2), [
    "Qwen/Qwen3-ASR-0.6B",
    "whisper-large-v3-turbo",
  ]);
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].kind, "models");
  assert.equal(mock.requests[0].hasAuth, false);
});

test("mock gateway passes real testGatewayConnection for OpenAI Chat, Chat->Responses fallback, Anthropic, and invalid JSON", async (t) => {
  const mock = await startMockGatewayServer();
  t.after(() => mock.close());

  // 1) OpenAI Chat
  const chatResult = await testGatewayConnection(
    {
      provider: "compatible",
      base: mock.baseUrl,
      model: "mock-chat-model",
      protocol: "openai",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(chatResult.ok, true);
  assert.equal(chatResult.endpoint, "chat");
  assert.equal(chatResult.segmentCount, 1);
  assert.equal(chatResult.brand, "星云快充");
  assert.equal(chatResult.detail, "识别出 1 段示例广告（星云快充）");
  assert.equal(mock.requests.at(-1).kind, "chat_llm");
  assert.equal(mock.requests.at(-1).hasAuth, false);
  assert.ok(
    typeof mock.requests.at(-1).userText === "string" && mock.requests.at(-1).userText.length > 20,
  );

  // 2) Chat 400 -> automatic fallback to /v1/responses
  mock.reset();
  const fallbackResult = await testGatewayConnection(
    {
      provider: "compatible",
      base: mock.baseUrl,
      model: "mock-responses-only",
      protocol: "openai",
      endpoint: "",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackResult.endpoint, "responses");
  assert.equal(fallbackResult.detail, "识别出 1 段示例广告（星云快充）");
  assert.deepEqual(
    mock.requests.map((r) => [r.path, r.kind, r.status]),
    [
      ["/v1/chat/completions", "chat_llm", 400],
      ["/v1/responses", "responses_llm", 200],
    ],
  );

  // 3) Anthropic /v1/messages (requires anthropic-version header)
  mock.reset();
  const anthropicResult = await testGatewayConnection(
    {
      provider: "compatible",
      base: mock.baseUrl,
      model: "mock-chat-model",
      protocol: "anthropic",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(anthropicResult.ok, true);
  assert.equal(anthropicResult.endpoint, "messages");
  assert.equal(anthropicResult.detail, "识别出 1 段示例广告（星云快充）");
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].path, "/v1/messages");
  assert.equal(mock.requests[0].kind, "anthropic_llm");
  assert.equal(mock.requests[0].headers["anthropic-version"], "2023-06-01");

  // Missing anthropic-version header directly returns 400
  const missingVersion = await fetch(`${mock.baseUrl}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "mock-chat-model", messages: [] }),
  });
  assert.equal(missingVersion.status, 400);

  // 4) mock-invalid-json rejected cleanly by parseFirstPass on OpenAI & Anthropic
  for (const protocol of ["openai", "anthropic"]) {
    await assert.rejects(
      () =>
        testGatewayConnection(
          {
            provider: "compatible",
            base: mock.baseUrl,
            model: "mock-invalid-json",
            protocol,
            noKey: true,
          },
          null,
          fetch,
          allowAll,
        ),
      { code: "OUTPUT" },
    );
  }
});

test("mock gateway validates WAV headers and exercises OpenAI Audio & Chat Audio fallback + format cache", async (t) => {
  const mock = await startMockGatewayServer();
  t.after(() => mock.close());

  // 1) OpenAI Audio: first call tries verbose_json (400) -> json (200) with valid WAV
  const openAiFirst = await testAsrApiConnection(
    {
      base: mock.baseUrl,
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "openai_audio",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(openAiFirst.ok, true);
  assert.equal(openAiFirst.text, MOCK_ASR_TEXT);
  assert.deepEqual(
    mock.requests.map((r) => [r.kind, r.responseFormat, r.status, r.wavValid, r.hasAuth]),
    [
      ["openai_audio", "verbose_json", 400, true, false],
      ["openai_audio", "json", 200, true, false],
    ],
  );
  assert.ok(mock.requests[0].wavBytes > 44);
  assert.equal(mock.requests[1].wavBytes, mock.requests[0].wavBytes);

  // Second call hits cached format index -> zero 400s
  mock.reset();
  const openAiSecond = await testAsrApiConnection(
    {
      base: mock.baseUrl,
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "openai_audio",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(openAiSecond.ok, true);
  assert.equal(openAiSecond.text, MOCK_ASR_TEXT);
  assert.deepEqual(
    mock.requests.map((r) => [r.kind, r.responseFormat, r.status, r.wavValid]),
    [["openai_audio", "json", 200, true]],
  );

  // 2) Chat Audio: first call tries data_uri (400 "Incorrect padding") -> raw_b64 (200) with valid WAV
  mock.reset();
  const chatAudioFirst = await testAsrApiConnection(
    {
      base: mock.baseUrl,
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "chat_audio",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(chatAudioFirst.ok, true);
  assert.equal(chatAudioFirst.text, MOCK_ASR_TEXT);
  assert.deepEqual(
    mock.requests.map((r) => [r.kind, r.payloadMode, r.status, r.wavValid, r.hasAuth]),
    [
      ["chat_audio", "data_uri", 400, null, false],
      ["chat_audio", "raw_b64", 200, true, false],
    ],
  );

  // Second call hits cached chatAudioFormatCache -> zero 400s
  mock.reset();
  const chatAudioSecond = await testAsrApiConnection(
    {
      base: mock.baseUrl,
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "chat_audio",
      noKey: true,
    },
    null,
    fetch,
    allowAll,
  );
  assert.equal(chatAudioSecond.ok, true);
  assert.equal(chatAudioSecond.text, MOCK_ASR_TEXT);
  assert.deepEqual(
    mock.requests.map((r) => [r.kind, r.payloadMode, r.status, r.wavValid]),
    [["chat_audio", "raw_b64", 200, true]],
  );
});

test("mock gateway rejects corrupted WAV payloads and supports setBehavior / reset overrides", async (t) => {
  const mock = await startMockGatewayServer();
  t.after(() => mock.close());

  // Binary-safe multipart parser preserves non-UTF8 bytes inside WAV PCM samples
  const pcm = new Float32Array([0.5, -0.5, 0.99, -0.99, 0.25, -0.75]);
  const wavBytes = encodeWav16kMono(pcm, 16000);
  const { body, contentType } = buildMultipartBody(
    [
      ["model", "whisper-large-v3-turbo"],
      ["response_format", "json"],
    ],
    { name: "file", filename: "test.wav", contentType: "audio/wav", data: wavBytes },
  );
  const parsed = parseMultipartFormData(Buffer.from(body), contentType);
  assert.equal(parsed.fields.model, "whisper-large-v3-turbo");
  assert.equal(parsed.fields.response_format, "json");
  assert.equal(isValidWavBuffer(parsed.files.file.data), true);
  assert.deepEqual(parsed.files.file.data, Buffer.from(wavBytes));

  // Corrupted WAV in multipart returns 400 and records wavValid: false
  const badMultipart = buildMultipartBody(
    [
      ["model", "whisper-large-v3-turbo"],
      ["response_format", "json"],
    ],
    {
      name: "file",
      filename: "bad.wav",
      contentType: "audio/wav",
      data: new TextEncoder().encode("NOT_A_WAV_HEADER_DATA"),
    },
  );
  const badUpload = await fetch(`${mock.baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { "Content-Type": badMultipart.contentType },
    body: badMultipart.body,
  });
  assert.equal(badUpload.status, 400);
  assert.equal(mock.requests.at(-1).wavValid, false);
  assert.equal(mock.requests.at(-1).wavBytes, "NOT_A_WAV_HEADER_DATA".length);

  // Corrupted WAV in raw_b64 Chat Audio returns 400 and records wavValid: false
  const badChatAudio = await fetch(`${mock.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-key" },
    body: JSON.stringify({
      model: "Qwen/Qwen3-ASR-0.6B",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "input_audio",
              input_audio: {
                data: Buffer.from("not-a-wav").toString("base64"),
                format: "wav",
              },
            },
          ],
        },
      ],
    }),
  });
  assert.equal(badChatAudio.status, 400);
  assert.equal(mock.requests.at(-1).wavValid, false);
  assert.equal(mock.requests.at(-1).hasAuth, true);

  // setBehavior overrides status & reset clears both overrides and request history
  mock.setBehavior({ forceStatus: 503 });
  const forced = await fetch(`${mock.baseUrl}/models`);
  assert.equal(forced.status, 503);
  assert.ok(mock.requests.length > 0);

  mock.reset();
  assert.equal(mock.requests.length, 0);
  const recovered = await fetch(`${mock.baseUrl}/models`);
  assert.equal(recovered.status, 200);
});
