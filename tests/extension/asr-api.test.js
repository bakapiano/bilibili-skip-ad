import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ASR_API_PRESETS,
  ASR_API_PROTOCOLS,
  ASR_PROVIDERS,
  asrApiConfig,
  buildMultipartBody,
  encodeWav16kMono,
  listAsrApiModels,
  parseTranscriptionCues,
  slicePcmForApi,
  sortAsrModels,
  testAsrApiConnection,
  textToCues,
  transcribePcmWithAsrApi,
} from "../../extension/lib/asr-api.js";
import { asrTestSamplePcm } from "../../extension/lib/asr-test-sample.js";
import { AsrEngine } from "../../extension/asr/engine.js";
import { AnalysisService } from "../../extension/lib/service.js";
import { AppError, hash, validateSettings } from "../../extension/lib/core.js";
import { publicSettings } from "../../extension/lib/messaging.js";
import { body, database, defaults, json, labels, ref, video } from "./fixtures.js";

function makeSinePcm(seconds, sampleRate = 16000, amplitude = 0.25) {
  const pcm = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return pcm;
}

test("ASR API presets, settings defaults, publicSettings and model prioritization match contract", () => {
  assert.deepEqual(ASR_PROVIDERS, ["local", "api"]);
  assert.deepEqual(ASR_API_PROTOCOLS, ["openai_audio", "chat_audio"]);
  assert.equal(ASR_API_PRESETS.length, 8);
  assert.deepEqual(
    ASR_API_PRESETS.map((p) => p.id),
    ["dashscope", "vllm", "siliconflow", "zhipu", "groq", "openai", "speaches", "whispercpp"],
  );
  for (const preset of ASR_API_PRESETS) {
    const cfg = asrApiConfig({
      asrProvider: "api",
      asrApiUrl: preset.url,
      asrApiProtocol: preset.protocol,
      asrApiModel: preset.defaultModel,
      asrApiNoKey: preset.noKey,
    });
    assert.equal(cfg.base, preset.url);
    assert.equal(cfg.protocol, preset.protocol);
    assert.equal(cfg.model, preset.defaultModel);
    assert.equal(cfg.noKey, preset.noKey);
  }

  const def = validateSettings();
  assert.equal(def.asrProvider, "local");
  assert.equal(def.asrApiUrl, "");
  assert.equal(def.asrApiProtocol, "openai_audio");
  assert.equal(def.asrApiModel, "");
  assert.equal(def.asrApiNoKey, false);
  assert.equal(publicSettings(def).asrReady, true);
  assert.equal(publicSettings(def).hasAsrApiKey, false);

  const apiUnready = validateSettings({
    asrProvider: "api",
    asrApiUrl: "192.168.1.20:8000/v1",
    asrApiModel: "Qwen/Qwen3-ASR-0.6B",
    asrApiNoKey: false,
  });
  assert.equal(apiUnready.asrApiUrl, "http://192.168.1.20:8000/v1");
  assert.equal(publicSettings({ ...apiUnready, hasAsrApiKey: false }).asrReady, false);
  assert.equal(publicSettings({ ...apiUnready, hasAsrApiKey: true }).asrReady, true);
  assert.equal(publicSettings({ ...apiUnready, asrApiNoKey: true }).asrReady, true);

  assert.deepEqual(
    sortAsrModels([
      "gpt-4.1-mini",
      "Qwen/Qwen3-ASR-0.6B",
      "deepseek-chat",
      "whisper-large-v3-turbo",
      "FunAudioLLM/SenseVoiceSmall",
      "claude-sonnet-4",
      "gpt-4o-mini-transcribe",
    ]),
    [
      "Qwen/Qwen3-ASR-0.6B",
      "whisper-large-v3-turbo",
      "FunAudioLLM/SenseVoiceSmall",
      "gpt-4o-mini-transcribe",
      "gpt-4.1-mini",
      "deepseek-chat",
      "claude-sonnet-4",
    ],
  );
});

test("encodeWav16kMono writes valid 16kHz 16-bit mono RIFF WAV and buildMultipartBody encodes binary", () => {
  const pcm = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const wav = encodeWav16kMono(pcm, 16000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (start, len) => new TextDecoder().decode(wav.subarray(start, start + len));
  assert.equal(wav.byteLength, 44 + pcm.length * 2);
  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + pcm.length * 2);
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint32(40, true), pcm.length * 2);
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(50, true), 32767);
  assert.equal(view.getInt16(52, true), -32768);

  const mp = buildMultipartBody(
    [
      ["model", "Qwen/Qwen3-ASR-0.6B"],
      ["response_format", "verbose_json"],
    ],
    { name: "file", filename: "chunk-1.wav", contentType: "audio/wav", data: wav },
  );
  assert.ok(mp.body instanceof Uint8Array);
  assert.match(mp.contentType, /^multipart\/form-data; boundary=----BiliSkipAsrBoundary/);
  const decoded = new TextDecoder().decode(mp.body);
  assert.ok(decoded.includes('name="model"\r\n\r\nQwen/Qwen3-ASR-0.6B'));
  assert.ok(decoded.includes('name="response_format"\r\n\r\nverbose_json'));
  assert.ok(decoded.includes('name="file"; filename="chunk-1.wav"\r\nContent-Type: audio/wav'));
  assert.ok(decoded.includes("RIFF"));
});

test("slicePcmForApi splits at silence valleys under 28s and skips pure silence", () => {
  // 55s total: 22s speech + 1s silence valley + 22s speech + 10s trailing silence.
  const sr = 16000;
  const pcm = new Float32Array(55 * sr);
  const toneA = makeSinePcm(22, sr, 0.25);
  const toneB = makeSinePcm(22, sr, 0.25);
  pcm.set(toneA, 0);
  pcm.set(toneB, 23 * sr);

  const chunks = slicePcmForApi(pcm, sr);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].start <= 0.1 && chunks[0].end >= 21.8 && chunks[0].end <= 23.0);
  assert.ok(chunks[1].start >= 22.8 && chunks[1].end >= 44.8 && chunks[1].end <= 45.2);
  for (const chunk of chunks) {
    assert.ok(chunk.end - chunk.start <= 28.1, "each chunk stays <= 28s");
  }

  // Pure silence returns zero chunks.
  assert.deepEqual(slicePcmForApi(new Float32Array(10 * sr), sr), []);
});

test("transcribePcmWithAsrApi handles OpenAI verbose_json, json fallback, tags, LAN HTTP and keyless mode", async () => {
  const pcm = makeSinePcm(6, 16000);

  // 1. verbose_json exact segment timestamps on keyless local vLLM
  const vllmHeaders = [];
  const verboseResult = await transcribePcmWithAsrApi({
    pcm,
    duration: 6,
    config: {
      base: "http://127.0.0.1:8000/v1",
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "openai_audio",
      noKey: true,
    },
    apiKey: "",
    fetcher: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8000/v1/audio/transcriptions");
      assert.equal(init.method, "POST");
      assert.ok(init.body instanceof Uint8Array);
      assert.match(init.headers["Content-Type"], /^multipart\/form-data; boundary=/);
      vllmHeaders.push(init.headers);
      return json({
        segments: [
          { start: 0.2, end: 2.8, text: "大家好欢迎回来。" },
          { start: 2.9, end: 5.5, text: "本期由星云快充赞助。" },
        ],
      });
    },
  });
  assert.equal(vllmHeaders[0].Authorization, undefined);
  assert.deepEqual(verboseResult.cues, [
    { from: 0.2, to: 2.8, content: "大家好欢迎回来。" },
    { from: 2.9, to: 5.5, content: "本期由星云快充赞助。" },
  ]);

  // 2. HTTP 400 on verbose_json auto-falls back to json and splits sentences proportionally
  const seenFormats = [];
  const fallbackResult = await transcribePcmWithAsrApi({
    pcm,
    duration: 6,
    config: {
      base: "http://192.168.1.50:8000/v1",
      model: "Qwen/Qwen3-ASR-0.6B",
      protocol: "openai_audio",
      noKey: false,
    },
    apiKey: "lan-secret-token",
    fetcher: async (_url, init) => {
      assert.equal(init.headers.Authorization, "Bearer lan-secret-token");
      const text = new TextDecoder().decode(init.body);
      const fmtMatch = text.match(/name="response_format"\r\n\r\n([^\r\n]+)/);
      seenFormats.push(fmtMatch ? fmtMatch[1] : "");
      if (seenFormats.length === 1) {
        return new Response('{"error":"verbose_json is not supported"}', { status: 400 });
      }
      return json({
        text: "language Chinese<asr_text><|zh|>欢迎收看本期评测。现在点击评论区领券立减！",
      });
    },
  });
  assert.deepEqual(seenFormats, ["verbose_json", "json"]);
  assert.equal(fallbackResult.cues.length, 2);
  assert.equal(fallbackResult.cues[0].content, "欢迎收看本期评测。");
  assert.equal(fallbackResult.cues[1].content, "现在点击评论区领券立减！");
  assert.ok(fallbackResult.cues[0].from < fallbackResult.cues[0].to);
  assert.ok(fallbackResult.cues[0].to <= fallbackResult.cues[1].from + 0.01);
});

test("transcribePcmWithAsrApi supports chat_audio protocol (data URI + raw base64 fallback) and abort", async () => {
  const pcm = makeSinePcm(4, 16000);
  const bodies = [];
  const result = await transcribePcmWithAsrApi({
    pcm,
    duration: 4,
    config: {
      base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen3-asr-flash",
      protocol: "chat_audio",
      noKey: false,
    },
    apiKey: "dash-key-123",
    fetcher: async (url, init) => {
      assert.equal(url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer dash-key-123");
      const parsed = JSON.parse(init.body);
      bodies.push(parsed);
      if (bodies.length === 1) {
        return new Response('{"error":"invalid base64 audio data"}', { status: 400 });
      }
      return json({
        choices: [{ message: { content: "第一句正文。第二句推广口播！" } }],
      });
    },
  });
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].messages[0].content[0].input_audio.data.startsWith("data:audio/wav;base64,"));
  assert.equal(
    bodies[1].messages[0].content[0].input_audio.data.startsWith("data:audio/wav;base64,"),
    false,
  );
  assert.equal(result.cues.length, 2);
  assert.equal(result.metrics.protocol, "chat_audio");

  // Abort cancels cleanly without leaking secrets
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    transcribePcmWithAsrApi({
      pcm,
      duration: 4,
      config: {
        base: "http://127.0.0.1:8000/v1",
        model: "Qwen/Qwen3-ASR-0.6B",
        protocol: "openai_audio",
        noKey: false,
      },
      apiKey: "secret-should-not-leak",
      signal: controller.signal,
      fetcher: async () => assert.fail("aborted request should not fetch"),
    }),
    (err) =>
      err instanceof AppError &&
      err.code === "ASR_CANCELLED" &&
      !err.message.includes("secret-should-not-leak"),
  );
});

test("listAsrApiModels prioritizes ASR models, honors keyless mode and wraps errors as AppError", async () => {
  let seenAuth = "unset";
  const listed = await listAsrApiModels(
    { base: "http://127.0.0.1:8000/v1", noKey: true, key: "" },
    null,
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8000/v1/models");
      seenAuth = init.headers.Authorization;
      return json({
        data: [
          { id: "llama-3.1-8b" },
          { id: "Qwen/Qwen3-ASR-0.6B" },
          { id: "whisper-1" },
          { id: "bad model id" },
        ],
      });
    },
    async () => true,
  );
  assert.equal(seenAuth, undefined);
  assert.deepEqual(listed, {
    models: ["Qwen/Qwen3-ASR-0.6B", "whisper-1", "llama-3.1-8b"],
  });

  await assert.rejects(
    listAsrApiModels(
      { base: "http://127.0.0.1:8000/v1", noKey: true },
      null,
      async () => json({ data: [] }),
      async () => false,
    ),
    (err) => err instanceof AppError && err.code === "HOST",
  );
  await assert.rejects(
    listAsrApiModels(
      { base: "http://127.0.0.1:8000/v1", noKey: true },
      null,
      async () => {
        throw new TypeError("ECONNREFUSED");
      },
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "ASR_API_NETWORK",
  );
});

test("AsrEngine API mode skips 239MB model download and WASM worker pool", async () => {
  const prevOffline = globalThis.OfflineAudioContext;
  const pcm = makeSinePcm(4, 16000);
  // Test-only minimal OfflineAudioContext stand-in for Node unit test.
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return {
        duration: 4,
        sampleRate: 16000,
        length: pcm.length,
        numberOfChannels: 1,
        getChannelData: () => pcm,
      };
    }
  };
  let workerCreated = 0;
  let resourceLoaded = 0;
  let modelFetched = 0;
  try {
    const engine = new AsrEngine({
      fetcher: async (url) => {
        if (String(url).includes("bilivideo.com")) {
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
        }
        assert.equal(url, "http://127.0.0.1:8000/v1/audio/transcriptions");
        return json({ text: "欢迎观看。本期赞助商是极客咖啡。" });
      },
      modelFetcher: async () => {
        modelFetched++;
        throw new Error("must not download 239MB model in API mode");
      },
      createWorker: () => {
        workerCreated++;
        throw new Error("must not spawn WASM worker in API mode");
      },
      resources: async () => {
        resourceLoaded++;
        throw new Error("must not load WASM resources in API mode");
      },
    });
    const out = await engine.transcribe(
      { bvid: ref.bvid, page: 1, cid: 1, duration: 4 },
      { url: "https://cn-test.bilivideo.com/audio.m4a", codecs: "mp4a.40.2" },
      2,
      () => {},
      "biliskip",
      {
        config: {
          base: "http://127.0.0.1:8000/v1",
          model: "Qwen/Qwen3-ASR-0.6B",
          protocol: "openai_audio",
          noKey: true,
        },
        apiKey: "",
      },
    );
    assert.equal(modelFetched, 0);
    assert.equal(workerCreated, 0);
    assert.equal(resourceLoaded, 0);
    assert.equal(out.cues.length, 2);
    assert.equal(out.metrics.provider, "api");
  } finally {
    globalThis.OfflineAudioContext = prevOffline;
  }
});

test("AnalysisService API ASR skips ensureAvailable and transcript upload, isolates cache key, and enforces permission", async () => {
  const db = database();
  let ensureCalls = 0;
  let uploadCalls = 0;
  let permAllowed = false;
  let receivedApiOptions = null;
  const settingsState = {
    ...defaults,
    asrEnabled: true,
    asrUpload: true,
    asrProvider: "api",
    asrApiUrl: "http://127.0.0.1:8000/v1",
    asrApiProtocol: "openai_audio",
    asrApiModel: "Qwen/Qwen3-ASR-0.6B",
    asrApiNoKey: true,
    asrApiKey: "",
  };
  const service = new AnalysisService({
    db,
    settings: async () => settingsState,
    gatewayPermission: async ({ base }) => {
      assert.equal(base, "http://127.0.0.1:8000/v1");
      return permAllowed;
    },
    bili: {
      metadata: async () => ({ video }),
      load: async () => {
        throw new AppError("NO_SUBTITLE", "无字幕");
      },
      fetcher: async () =>
        json({
          code: 0,
          data: {
            dash: {
              audio: [
                {
                  codecs: "mp4a.40.2",
                  bandwidth: 64000,
                  baseUrl: "https://cn-test.bilivideo.com/audio.m4a",
                },
              ],
            },
          },
        }),
    },
    asr: {
      ensureAvailable: async () => {
        ensureCalls++;
        throw new Error("ensureAvailable must not be called in API ASR mode");
      },
      transcribe: async (_video, _track, _conc, _progress, _source, apiOptions) => {
        receivedApiOptions = apiOptions;
        return { cues: body, metrics: { provider: "api" } };
      },
    },
    model: {
      analyze: async (ctx) => ({ labels: labels(ctx) }),
    },
    shared: {
      lookup: async () => null,
      uploadTranscript: async () => {
        uploadCalls++;
      },
    },
  });

  // Prepare should skip ensureAvailable and avoid mentioning 239MB model download.
  const prepared = await service.prepare(ref);
  assert.equal(ensureCalls, 0);
  assert.equal(prepared.asrRequired, true);
  assert.doesNotMatch(prepared.notice, /239MB/);
  assert.match(prepared.notice, /API 语音转写/);

  // Analyze enforces gatewayPermission before transcribing.
  await assert.rejects(service.analyze(ref), { code: "GATEWAY_PERMISSION" });

  // Grant permission -> transcribes via API, stores under api-asr cache key, skips uploadTranscript.
  permAllowed = true;
  const result = await service.analyze(ref);
  assert.equal(ensureCalls, 0);
  assert.equal(uploadCalls, 0);
  assert.equal(receivedApiOptions.config.model, "Qwen/Qwen3-ASR-0.6B");
  assert.equal(result.subtitleSource, "api-asr:openai_audio:Qwen/Qwen3-ASR-0.6B");

  const expectedKey = await hash({ video, asr: "api-asr:openai_audio:Qwen/Qwen3-ASR-0.6B" });
  const savedTranscript = await db.get("transcripts", expectedKey);
  assert.ok(savedTranscript, "transcript cached under api-asr namespace");
  assert.equal(savedTranscript.asrVersion, "api-asr:openai_audio:Qwen/Qwen3-ASR-0.6B");
});

test("parseTranscriptionCues and textToCues clamp boundaries and strip empty input", () => {
  assert.deepEqual(textToCues("   ", 0, 10, 10), []);
  const cues = parseTranscriptionCues({ text: "Hello world. Second sentence!" }, 10, 20, 18);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].from, 10);
  assert.equal(cues[1].to, 18);
});

test("transcribePcmWithAsrApi caches response_format fallback across concurrent chunks and subsequent runs", async () => {
  // Build 92s audio (4 chunks of ~22s separated by 1s silence valleys) so concurrency=2 spans multiple waves.
  const sr = 16000;
  const pcm = new Float32Array(92 * sr);
  const seg = makeSinePcm(22, sr, 0.25);
  pcm.set(seg, 0);
  pcm.set(seg, 23 * sr);
  pcm.set(seg, 46 * sr);
  pcm.set(seg, 69 * sr);

  const firstRunFormats = [];
  const config = {
    base: "http://127.0.0.1:8001/v1",
    model: "Qwen/Qwen3-ASR-0.6B-cache-test",
    protocol: "openai_audio",
    noKey: true,
  };
  const first = await transcribePcmWithAsrApi({
    pcm,
    sampleRate: sr,
    duration: 92,
    concurrency: 2,
    config,
    fetcher: async (_url, init) => {
      const text = new TextDecoder().decode(init.body);
      const match = text.match(/name="response_format"\r\n\r\n([^\r\n]+)/);
      const fmt = match ? match[1] : "";
      firstRunFormats.push(fmt);
      if (fmt === "verbose_json") {
        return new Response('{"error":"Currently do not support verbose_json"}', { status: 400 });
      }
      return json({ text: "这是一段测试字幕。" });
    },
  });
  assert.equal(first.metrics.chunks, 4);
  assert.equal(first.cues.length, 4);
  const verboseCountFirst = firstRunFormats.filter((fmt) => fmt === "verbose_json").length;
  const jsonCountFirst = firstRunFormats.filter((fmt) => fmt === "json").length;
  assert.ok(
    verboseCountFirst >= 1 && verboseCountFirst <= 2,
    `expected <= 2 initial verbose_json probes, got ${verboseCountFirst}`,
  );
  assert.equal(jsonCountFirst, 4);

  // Subsequent call for the same base+model skips verbose_json completely.
  const secondRunFormats = [];
  const second = await transcribePcmWithAsrApi({
    pcm: makeSinePcm(5, sr, 0.25),
    sampleRate: sr,
    duration: 5,
    concurrency: 2,
    config,
    fetcher: async (_url, init) => {
      const text = new TextDecoder().decode(init.body);
      const match = text.match(/name="response_format"\r\n\r\n([^\r\n]+)/);
      secondRunFormats.push(match ? match[1] : "");
      return json({ text: "第二次直接走 json。" });
    },
  });
  assert.deepEqual(secondRunFormats, ["json"]);
  assert.equal(second.cues.length, 1);
});

test("asrTestSamplePcm decodes built-in speech sample and testAsrApiConnection validates openai_audio and chat_audio", async () => {
  const samplePcm = asrTestSamplePcm();
  assert.ok(samplePcm instanceof Float32Array);
  assert.ok(samplePcm.length >= 16000 && samplePcm.length <= 32000);
  let maxAbs = 0;
  for (let i = 0; i < samplePcm.length; i++) {
    assert.ok(Number.isFinite(samplePcm[i]));
    maxAbs = Math.max(maxAbs, Math.abs(samplePcm[i]));
  }
  assert.ok(maxAbs > 0.05 && maxAbs <= 1.0);

  // 1. OpenAI Audio: verbose_json 400 -> json fallback + caches format + cleans ASR tags
  const seenFormats = [];
  const vllmRes = await testAsrApiConnection(
    {
      base: "http://127.0.0.1:8001/v1",
      protocol: "openai_audio",
      model: "Qwen/Qwen3-ASR-0.6B-probe-test",
      key: "",
      noKey: true,
    },
    null,
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8001/v1/audio/transcriptions");
      assert.equal(init.headers.Authorization, undefined);
      assert.ok(init.body instanceof Uint8Array);
      const bodyText = new TextDecoder().decode(init.body);
      assert.ok(bodyText.includes("RIFF"));
      const fmtMatch = bodyText.match(/name="response_format"\r\n\r\n([^\r\n]+)/);
      const fmt = fmtMatch ? fmtMatch[1] : "";
      seenFormats.push(fmt);
      if (fmt === "verbose_json") {
        return new Response('{"error":"Currently do not support verbose_json"}', { status: 400 });
      }
      return json({ text: "language Chinese<asr_text>搓了一个小插件。" });
    },
    async () => true,
  );
  assert.deepEqual(seenFormats, ["verbose_json", "json"]);
  assert.equal(vllmRes.ok, true);
  assert.equal(vllmRes.protocol, "openai_audio");
  assert.equal(vllmRes.responseFormat, "json");
  assert.equal(vllmRes.text, "搓了一个小插件。");
  assert.equal(vllmRes.detail, "转写结果：搓了一个小插件。");

  // 2. Empty transcription text fails clearly so non-ASR models are rejected
  await assert.rejects(
    testAsrApiConnection(
      {
        base: "http://127.0.0.1:8001/v1",
        protocol: "openai_audio",
        model: "Qwen/Qwen3-ASR-0.6B-probe-test",
        noKey: true,
      },
      null,
      async () => json({ text: "   " }),
      async () => true,
    ),
    (err) => err instanceof AppError && err.code === "ASR_API_OUTPUT",
  );

  // 3. Chat Audio protocol with saved secret key
  const chatRes = await testAsrApiConnection(
    {
      base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      protocol: "chat_audio",
      model: "qwen3-asr-flash-probe-test",
      key: "",
      noKey: false,
    },
    { base: "https://dashscope.aliyuncs.com/compatible-mode/v1", key: "dash-saved-key" },
    async (url, init) => {
      assert.equal(url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer dash-saved-key");
      const parsed = JSON.parse(init.body);
      assert.ok(
        parsed.messages[0].content[0].input_audio.data.startsWith("data:audio/wav;base64,"),
      );
      return json({ choices: [{ message: { content: "搓了一个小插件。" } }] });
    },
    async () => true,
  );
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.protocol, "chat_audio");
  assert.equal(chatRes.text, "搓了一个小插件。");
  assert.equal(chatRes.detail, "转写结果：搓了一个小插件。");

  // 4. HTTP 401 never leaks key
  await assert.rejects(
    testAsrApiConnection(
      {
        base: "https://api.openai.com/v1",
        protocol: "openai_audio",
        model: "gpt-4o-mini-transcribe",
        key: "sk-asr-secret-never-leak",
        noKey: false,
      },
      null,
      async () => new Response('{"error":"Invalid API key"}', { status: 401 }),
      async () => true,
    ),
    (err) =>
      err instanceof AppError &&
      err.code === "KEY" &&
      !err.message.includes("sk-asr-secret-never-leak"),
  );
});

test("Chat Audio falls back to raw_b64 on vLLM 'Incorrect padding' 400 and caches raw_b64 for subsequent calls", async () => {
  const probePayloads = [];
  const config = {
    base: "http://127.0.0.1:8001/v1",
    protocol: "chat_audio",
    model: "Qwen/Qwen3-ASR-0.6B-chat-padding-test",
    key: "",
    noKey: true,
  };
  const firstProbe = await testAsrApiConnection(
    config,
    null,
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8001/v1/chat/completions");
      const body = JSON.parse(init.body);
      const data = body.messages[0].content[0].input_audio.data;
      const isDataUri = data.startsWith("data:audio/wav;base64,");
      probePayloads.push(isDataUri ? "data_uri" : "raw_b64");
      if (isDataUri) {
        return new Response(
          '{"error":{"message":"Incorrect padding","type":"BadRequestError","code":400}}',
          { status: 400 },
        );
      }
      return json({
        choices: [{ message: { content: "language Chinese<asr_text>搓了一个小插件。" } }],
      });
    },
    async () => true,
  );
  assert.deepEqual(probePayloads, ["data_uri", "raw_b64"]);
  assert.equal(firstProbe.ok, true);
  assert.equal(firstProbe.protocol, "chat_audio");
  assert.equal(firstProbe.text, "搓了一个小插件。");
  assert.equal(firstProbe.detail, "转写结果：搓了一个小插件。");

  // Second testAsrApiConnection + multi-chunk transcribePcmWithAsrApi go straight to raw_b64 with zero 400s.
  const secondPayloads = [];
  const secondProbe = await testAsrApiConnection(
    config,
    null,
    async (_url, init) => {
      const data = JSON.parse(init.body).messages[0].content[0].input_audio.data;
      secondPayloads.push(data.startsWith("data:audio/wav;base64,") ? "data_uri" : "raw_b64");
      return json({
        choices: [{ message: { content: "language Chinese<asr_text>搓了一个小插件。" } }],
      });
    },
    async () => true,
  );
  assert.deepEqual(secondPayloads, ["raw_b64"]);
  assert.equal(secondProbe.text, "搓了一个小插件。");

  const chunkPayloads = [];
  const sr = 16000;
  const pcm = new Float32Array(46 * sr);
  pcm.set(makeSinePcm(22, sr, 0.25), 0);
  pcm.set(makeSinePcm(22, sr, 0.25), 23 * sr);
  const transcribed = await transcribePcmWithAsrApi({
    pcm,
    sampleRate: sr,
    duration: 46,
    concurrency: 2,
    config,
    fetcher: async (_url, init) => {
      const data = JSON.parse(init.body).messages[0].content[0].input_audio.data;
      chunkPayloads.push(data.startsWith("data:audio/wav;base64,") ? "data_uri" : "raw_b64");
      return json({
        choices: [{ message: { content: "language Chinese<asr_text>第二段人声字幕。" } }],
      });
    },
  });
  assert.deepEqual(chunkPayloads, ["raw_b64", "raw_b64"]);
  assert.equal(transcribed.cues.length, 2);
  assert.equal(transcribed.cues[0].content, "第二段人声字幕。");
});
