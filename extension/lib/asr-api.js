import { MAX_BYTES } from "./constants.js";
import { ASR_API_PROTOCOLS, ASR_PROVIDERS } from "./asr-config.js";
import { asrTestSamplePcm } from "./asr-test-sample.js";
import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { gatewayBase, gatewaySecret, validGatewayModel } from "./gateway.js";

export { ASR_API_PROTOCOLS, ASR_PROVIDERS };

export const ASR_API_PRESETS = Object.freeze([
  {
    id: "dashscope",
    label: "阿里百炼",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "chat_audio",
    defaultModel: "qwen3-asr-flash",
    noKey: false,
  },
  {
    id: "vllm",
    label: "本地 vLLM",
    url: "http://127.0.0.1:8000/v1",
    protocol: "openai_audio",
    defaultModel: "Qwen/Qwen3-ASR-0.6B",
    noKey: true,
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    url: "https://api.siliconflow.cn/v1",
    protocol: "openai_audio",
    defaultModel: "FunAudioLLM/SenseVoiceSmall",
    noKey: false,
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    url: "https://open.bigmodel.cn/api/paas/v4",
    protocol: "openai_audio",
    defaultModel: "glm-asr-2512",
    noKey: false,
  },
  {
    id: "groq",
    label: "Groq",
    url: "https://api.groq.com/openai/v1",
    protocol: "openai_audio",
    defaultModel: "whisper-large-v3-turbo",
    noKey: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    protocol: "openai_audio",
    defaultModel: "gpt-4o-mini-transcribe",
    noKey: false,
  },
  {
    id: "speaches",
    label: "Speaches",
    url: "http://127.0.0.1:8000/v1",
    protocol: "openai_audio",
    defaultModel: "Systran/faster-whisper-large-v3",
    noKey: true,
  },
  {
    id: "whispercpp",
    label: "whisper.cpp",
    url: "http://127.0.0.1:8080/v1",
    protocol: "openai_audio",
    defaultModel: "whisper-1",
    noKey: true,
  },
]);

const ASR_MODEL_PATTERN = /asr|whisper|sensevoice|transcribe|audio|speech|stt/i;

export function asrApiConfig(settings) {
  if (settings?.asrProvider !== "api" || !settings.asrApiUrl) {
    return null;
  }
  const base = gatewayBase(settings.asrApiUrl);
  const model = settings.asrApiModel || "";
  if (model !== "" && !validGatewayModel(model)) {
    throw new Error("请填写有效的语音转写模型 ID。");
  }
  const protocol = settings.asrApiProtocol === "chat_audio" ? "chat_audio" : "openai_audio";
  const noKey = Boolean(settings.asrApiNoKey);
  return { base, model, protocol, noKey };
}

export function sortAsrModels(models) {
  if (!Array.isArray(models)) {
    return [];
  }
  const prioritized = [];
  const rest = [];
  for (const id of models) {
    if (ASR_MODEL_PATTERN.test(String(id))) {
      prioritized.push(id);
    } else {
      rest.push(id);
    }
  }
  return [...prioritized, ...rest];
}

export async function listAsrApiModels(draft, previousSecret, fetcher, hasPermission) {
  let base;
  try {
    base = gatewayBase(draft?.base);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", error?.message || "请填写语音转写接口 Base URL。");
  }
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    try {
      ({ key } = gatewaySecret(base, draft?.key || "", previousSecret));
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("SETTINGS", error?.message || "语音转写 API Key 格式异常。");
    }
    assert(key, "KEY", "请为这个语音转写接口填写 API Key。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该语音转写接口的站点权限。");
  const headers = { Accept: "application/json" };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  let response;
  try {
    response = await fetcher(`${base}/models`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers,
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError("TIMEOUT", "获取语音模型列表超时，请确认服务已启动且网络可达。");
    }
    throw new AppError(
      "ASR_API_NETWORK",
      "无法连接到语音转写接口地址，请确认服务已启动或检查地址。",
    );
  }
  assert(
    response.ok,
    "ASR_API_HTTP",
    `语音模型目录返回 HTTP ${response.status}，请检查地址和 Key。`,
  );
  let list;
  try {
    list = JSON.parse(new TextDecoder().decode(await boundedBody(response, MAX_BYTES)));
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("ASR_API_MODELS", "语音转写接口返回的模型目录不是有效的 JSON。");
  }
  assert(Array.isArray(list?.data), "ASR_API_MODELS", "语音转写接口未返回兼容的模型目录。");
  const seen = new Set();
  const models = [];
  for (const item of list.data) {
    const id = item?.id;
    if (!validGatewayModel(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    models.push(id);
  }
  return { models: sortAsrModels(models) };
}

function roundTime(value) {
  return Math.round(value * 1000) / 1000;
}

export function slicePcmForApi(
  pcm,
  sampleRate = 16000,
  {
    minChunkSec = 20,
    targetChunkSec = 25,
    maxChunkSec = 28,
    silenceRmsThreshold = 0.008,
    frameMs = 100,
  } = {},
) {
  if (!pcm || !pcm.length || sampleRate <= 0) {
    return [];
  }
  const frameSamples = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.ceil(pcm.length / frameSamples);
  const frameRms = new Float32Array(frameCount);
  let globalMaxAbs = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSamples;
    const end = Math.min(pcm.length, start + frameSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const sample = pcm[i];
      const abs = Math.abs(sample);
      if (abs > globalMaxAbs) {
        globalMaxAbs = abs;
      }
      sumSq += sample * sample;
    }
    frameRms[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }

  // Pure silence audio produces zero chunks.
  if (globalMaxAbs <= 1e-5) {
    return [];
  }

  const minFrames = Math.max(1, Math.round((minChunkSec * 1000) / frameMs));
  const maxFrames = Math.max(minFrames, Math.round((maxChunkSec * 1000) / frameMs));
  const targetFrames = Math.max(
    minFrames,
    Math.min(maxFrames, Math.round((targetChunkSec * 1000) / frameMs)),
  );
  const minSpeechFrames = Math.max(1, Math.round(250 / frameMs));
  const chunks = [];
  let cursor = 0;

  while (cursor < frameCount) {
    while (cursor < frameCount && frameRms[cursor] < silenceRmsThreshold) {
      cursor++;
    }
    if (cursor >= frameCount) {
      break;
    }
    const startFrame = cursor;
    let splitFrame;
    if (frameCount - startFrame <= maxFrames) {
      splitFrame = frameCount;
    } else {
      const searchStart = startFrame + minFrames;
      const searchEnd = Math.min(frameCount, startFrame + maxFrames);
      let bestFrame = Math.min(searchEnd, startFrame + targetFrames);
      let bestRms = Infinity;
      for (let f = searchStart; f < searchEnd; f++) {
        if (frameRms[f] < bestRms) {
          bestRms = frameRms[f];
          bestFrame = f;
        }
      }
      splitFrame = bestFrame + 1;
    }

    let trimmedEnd = splitFrame;
    while (trimmedEnd > startFrame && frameRms[trimmedEnd - 1] < silenceRmsThreshold) {
      trimmedEnd--;
    }

    let peakRms = 0;
    for (let f = startFrame; f < trimmedEnd; f++) {
      if (frameRms[f] > peakRms) {
        peakRms = frameRms[f];
      }
    }

    if (trimmedEnd - startFrame >= minSpeechFrames && peakRms >= silenceRmsThreshold * 0.8) {
      const startSample = startFrame * frameSamples;
      const endSample = Math.min(pcm.length, trimmedEnd * frameSamples);
      chunks.push({
        start: roundTime(startSample / sampleRate),
        end: roundTime(endSample / sampleRate),
        pcm: pcm.subarray(startSample, endSample),
      });
    }
    cursor = Math.max(splitFrame, startFrame + 1);
  }

  // Fallback for very quiet but non-zero audio so faint speech is never silently discarded.
  if (!chunks.length && globalMaxAbs > 1e-4) {
    const stepSamples = Math.max(1, Math.round(targetChunkSec * sampleRate));
    for (let offset = 0; offset < pcm.length; offset += stepSamples) {
      const endSample = Math.min(pcm.length, offset + stepSamples);
      if ((endSample - offset) / sampleRate >= 0.25) {
        chunks.push({
          start: roundTime(offset / sampleRate),
          end: roundTime(endSample / sampleRate),
          pcm: pcm.subarray(offset, endSample),
        });
      }
    }
  }

  return chunks;
}

export function encodeWav16kMono(pcm, sampleRate = 16000) {
  const numSamples = pcm.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return bytes;
}

export function buildMultipartBody(fields = [], file = null) {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);
  const suffix = Array.from(randomBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const boundary = `----BiliSkipAsrBoundary${suffix}`;
  const encoder = new TextEncoder();
  const parts = [];

  for (const [name, value] of fields) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    const safeName = String(name).replace(/[\r\n"]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${String(value)}\r\n`,
      ),
    );
  }

  if (file) {
    const safeField = String(file.name || "file").replace(/[\r\n"]/g, "");
    const safeFilename = String(file.filename || "chunk.wav").replace(/[\r\n"]/g, "");
    const safeType = String(file.contentType || "audio/wav").replace(/[\r\n]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r\nContent-Type: ${safeType}\r\n\r\n`,
      ),
    );
    parts.push(file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data));
    parts.push(encoder.encode("\r\n"));
  }

  parts.push(encoder.encode(`--${boundary}--\r\n`));

  let totalLength = 0;
  for (const part of parts) {
    totalLength += part.byteLength;
  }
  const body = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of parts) {
    body.set(part, cursor);
    cursor += part.byteLength;
  }

  return {
    body,
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  const segments = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    segments.push(String.fromCharCode(...slice));
  }
  return btoa(segments.join(""));
}

export function cleanTranscriptText(raw) {
  let text = String(raw || "").trim();
  const asrTagMatch = text.match(/^language\s+[^<]{1,40}<asr_text>([\s\S]*)$/i);
  if (asrTagMatch) {
    text = asrTagMatch[1];
  }
  text = text
    .replace(/<\/?asr_text>/gi, "")
    .replace(/<\|[^|>]{1,32}\|>/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  return text;
}

function splitSentences(text) {
  const cleaned = cleanTranscriptText(text);
  if (!cleaned) {
    return [];
  }
  const primary = [];
  let buffer = "";
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "\n") {
      if (buffer.trim()) {
        primary.push(buffer.trim());
      }
      buffer = "";
      continue;
    }
    buffer += ch;
    const isSentenceEnd = /[。！？!?；;]/.test(ch);
    const isAsciiPeriodEnd =
      ch === "." && (i === cleaned.length - 1 || /\s/.test(cleaned[i + 1])) && buffer.length >= 8;
    if (isSentenceEnd || isAsciiPeriodEnd) {
      if (buffer.trim()) {
        primary.push(buffer.trim());
      }
      buffer = "";
    }
  }
  if (buffer.trim()) {
    primary.push(buffer.trim());
  }

  const pieces = [];
  for (const sentence of primary) {
    if (sentence.length <= 48) {
      pieces.push(sentence);
      continue;
    }
    const subParts = sentence.split(/(?<=[，,、])/);
    let current = "";
    for (const part of subParts) {
      if (current && current.length + part.length > 44) {
        pieces.push(current.trim());
        current = part;
      } else {
        current += part;
      }
    }
    if (current.trim()) {
      pieces.push(current.trim());
    }
  }
  return pieces.filter(Boolean);
}

export function textToCues(text, chunkStart, chunkEnd, videoDuration = chunkEnd) {
  const start = Math.max(0, Number(chunkStart) || 0);
  const limit = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : chunkEnd;
  const end = Math.min(limit, Math.max(start + 0.05, Number(chunkEnd) || start + 0.05));
  const sentences = splitSentences(text);
  if (!sentences.length) {
    return [];
  }
  const weights = sentences.map((s) => Math.max(1, s.replace(/\s+/g, "").length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const span = Math.max(0.05, end - start);
  const cues = [];
  let accumulated = 0;

  for (let i = 0; i < sentences.length; i++) {
    const from = roundTime(start + (span * accumulated) / totalWeight);
    accumulated += weights[i];
    const rawTo = i === sentences.length - 1 ? end : start + (span * accumulated) / totalWeight;
    const to = roundTime(Math.min(limit, Math.max(from + 0.01, rawTo)));
    if (to > from) {
      cues.push({ from, to, content: sentences[i] });
    }
  }
  return cues;
}

export function parseTranscriptionCues(payload, chunkStart, chunkEnd, videoDuration = chunkEnd) {
  const limit = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : chunkEnd;
  if (Array.isArray(payload?.segments) && payload.segments.length) {
    const cues = [];
    for (const seg of payload.segments) {
      const content = cleanTranscriptText(seg?.text);
      const relStart = Number(seg?.start);
      const relEnd = Number(seg?.end);
      if (!content || !Number.isFinite(relStart) || !Number.isFinite(relEnd)) {
        continue;
      }
      const from = roundTime(Math.max(0, Math.min(limit - 0.01, chunkStart + relStart)));
      const to = roundTime(Math.min(limit, Math.max(from + 0.05, chunkStart + relEnd)));
      if (to > from) {
        cues.push({ from, to, content });
      }
    }
    if (cues.length) {
      return cues;
    }
  }
  return textToCues(payload?.text || "", chunkStart, chunkEnd, limit);
}

function combineSignals(timeoutMs, signal) {
  const timer = AbortSignal.timeout(timeoutMs);
  if (signal && typeof AbortSignal.any === "function") {
    return AbortSignal.any([timer, signal]);
  }
  return signal || timer;
}

async function readErrorText(response, timeoutMs = 3000) {
  let timer;
  try {
    const readTask = (async () => {
      const reader = response.body?.getReader();
      if (!reader) {
        return new TextDecoder().decode(
          new Uint8Array(await response.arrayBuffer()).slice(0, 16384),
        );
      }
      const chunks = [];
      let total = 0;
      while (total < 16384) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
      await reader.cancel().catch(() => {});
      const out = new Uint8Array(Math.min(total, 16384));
      let offset = 0;
      for (const chunk of chunks) {
        const take = Math.min(chunk.byteLength, out.byteLength - offset);
        out.set(chunk.subarray(0, take), offset);
        offset += take;
        if (offset >= out.byteLength) {
          break;
        }
      }
      return new TextDecoder().decode(out);
    })();
    return await Promise.race([
      readTask,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(""), timeoutMs);
      }),
    ]);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function extractChatAudioText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

const OPENAI_AUDIO_FORMATS = ["verbose_json", "json", ""];
const CHAT_AUDIO_FORMAT_COUNT = 2;
const MAX_FORMAT_CACHE_ENTRIES = 64;
const openAiFormatCache = new Map();
const chatAudioFormatCache = new Map();

function formatCacheKey(base, model) {
  return `${base}\0${model}`;
}

function getCachedIndex(cache, base, model, maxIndex) {
  const key = formatCacheKey(base, model);
  if (!cache.has(key)) {
    return 0;
  }
  const index = cache.get(key);
  // Refresh recency for simple LRU eviction.
  cache.delete(key);
  cache.set(key, index);
  return Math.max(0, Math.min(maxIndex, index));
}

function setCachedIndex(cache, base, model, index, maxIndex) {
  const key = formatCacheKey(base, model);
  const clamped = Math.max(0, Math.min(maxIndex, index));
  cache.delete(key);
  cache.set(key, clamped);
  while (cache.size > MAX_FORMAT_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function getCachedFormatIndex(base, model) {
  return getCachedIndex(openAiFormatCache, base, model, OPENAI_AUDIO_FORMATS.length - 1);
}

function setCachedFormatIndex(base, model, index) {
  setCachedIndex(openAiFormatCache, base, model, index, OPENAI_AUDIO_FORMATS.length - 1);
}

function getCachedChatAudioIndex(base, model) {
  return getCachedIndex(chatAudioFormatCache, base, model, CHAT_AUDIO_FORMAT_COUNT - 1);
}

function setCachedChatAudioIndex(base, model, index) {
  setCachedIndex(chatAudioFormatCache, base, model, index, CHAT_AUDIO_FORMAT_COUNT - 1);
}

async function transcribeChunkOpenAiAudio({
  chunk,
  index,
  wav,
  config,
  apiKey,
  duration,
  fetcher,
  signal,
  timeoutMs,
  formatState,
}) {
  let lastStatus = 0;
  const startIndex = Math.max(
    formatState?.index ?? 0,
    getCachedFormatIndex(config.base, config.model),
  );

  for (let i = startIndex; i < OPENAI_AUDIO_FORMATS.length; i++) {
    signal?.throwIfAborted();
    const responseFormat = OPENAI_AUDIO_FORMATS[i];
    const fields = [["model", config.model]];
    if (responseFormat) {
      fields.push(["response_format", responseFormat]);
    }
    const { body, contentType } = buildMultipartBody(fields, {
      name: "file",
      filename: `chunk-${index + 1}.wav`,
      contentType: "audio/wav",
      data: wav,
    });
    const headers = {
      Accept: "application/json",
      "Content-Type": contentType,
    };
    if (!config.noKey && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const response = await fetcher(`${config.base}/audio/transcriptions`, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: combineSignals(timeoutMs, signal),
      headers,
      body,
    });
    if (response.ok) {
      if (formatState && i > formatState.index) {
        formatState.index = i;
      }
      setCachedFormatIndex(config.base, config.model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { text: rawText };
      }
      return parseTranscriptionCues(parsed, chunk.start, chunk.end, duration);
    }
    lastStatus = response.status;
    if (
      (response.status === 400 || response.status === 422) &&
      i < OPENAI_AUDIO_FORMATS.length - 1
    ) {
      const snippet = await readErrorText(response);
      if (i === 0 || /response_format|format/i.test(snippet)) {
        const nextIndex = i + 1;
        if (formatState && nextIndex > formatState.index) {
          formatState.index = nextIndex;
        }
        setCachedFormatIndex(config.base, config.model, nextIndex);
        continue;
      }
    }
    break;
  }

  throw new AppError(
    "ASR_API_HTTP",
    `语音转写接口返回 HTTP ${lastStatus}，请检查地址、Key 和模型名。`,
  );
}

async function transcribeChunkChatAudio({
  chunk,
  wav,
  config,
  apiKey,
  duration,
  fetcher,
  signal,
  timeoutMs,
  chatFormatState,
}) {
  const rawBase64 = bytesToBase64(wav);
  const payloads = [`data:audio/wav;base64,${rawBase64}`, rawBase64];
  let lastStatus = 0;
  const startIndex = Math.max(
    chatFormatState?.index ?? 0,
    getCachedChatAudioIndex(config.base, config.model),
  );

  for (let i = startIndex; i < payloads.length; i++) {
    signal?.throwIfAborted();
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (!config.noKey && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const response = await fetcher(`${config.base}/chat/completions`, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: combineSignals(timeoutMs, signal),
      headers,
      body: JSON.stringify({
        model: config.model,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: {
                  data: payloads[i],
                  format: "wav",
                },
              },
            ],
          },
        ],
        stream: false,
      }),
    });
    if (response.ok) {
      if (chatFormatState && i > chatFormatState.index) {
        chatFormatState.index = i;
      }
      setCachedChatAudioIndex(config.base, config.model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new AppError("ASR_API_OUTPUT", "语音转写接口返回的 JSON 格式异常。");
      }
      return parseTranscriptionCues(
        { text: extractChatAudioText(parsed) },
        chunk.start,
        chunk.end,
        duration,
      );
    }
    lastStatus = response.status;
    if ((response.status === 400 || response.status === 422) && i === 0) {
      await readErrorText(response);
      if (chatFormatState && 1 > chatFormatState.index) {
        chatFormatState.index = 1;
      }
      setCachedChatAudioIndex(config.base, config.model, 1);
      continue;
    }
    break;
  }

  throw new AppError(
    "ASR_API_HTTP",
    `语音转写接口返回 HTTP ${lastStatus}，请检查地址、Key 和模型名。`,
  );
}

export async function transcribePcmWithAsrApi({
  pcm,
  sampleRate = 16000,
  duration,
  config,
  apiKey = "",
  concurrency = 2,
  fetcher = fetch,
  signal,
  progress = () => {},
  timeoutMs = 90000,
}) {
  assert(
    config && config.base && validGatewayModel(config.model),
    "SETTINGS",
    "语音转写配置不完整。",
  );
  if (!config.noKey) {
    assert(
      typeof apiKey === "string" && apiKey.trim().length > 0 && !/\s/.test(apiKey),
      "KEY",
      "请先在设置中填写语音转写 API Key。",
    );
  }
  const normalizedBase = gatewayBase(config.base);
  const normalizedConfig = {
    base: normalizedBase,
    model: config.model,
    protocol: config.protocol === "chat_audio" ? "chat_audio" : "openai_audio",
    noKey: Boolean(config.noKey),
  };
  const boundFetch = fetcher.bind(globalThis);
  const started = performance.now();

  if (signal?.aborted) {
    throw new AppError("ASR_CANCELLED", "API 语音转写已停止。");
  }
  progress("正在切分音频片段…");
  const chunks = slicePcmForApi(pcm, sampleRate);
  assert(chunks.length > 0, "ASR_EMPTY", "音轨转写完成，未检测到可用语音字幕。");

  const effectiveDuration =
    Number.isFinite(duration) && duration > 0 ? duration : pcm.length / sampleRate;
  const workerCount = Math.max(1, Math.min(8, Number(concurrency) || 2, chunks.length));
  const chunkResults = new Array(chunks.length);
  const internalAbort = new AbortController();
  const forwardAbort = () => internalAbort.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      forwardAbort();
    } else {
      signal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  let nextIndex = 0;
  let completed = 0;
  const formatState = {
    index: getCachedFormatIndex(normalizedConfig.base, normalizedConfig.model),
  };
  const chatFormatState = {
    index: getCachedChatAudioIndex(normalizedConfig.base, normalizedConfig.model),
  };
  progress(`正在通过 API 转写（第 0/${chunks.length} 段）…`);

  try {
    const worker = async () => {
      while (nextIndex < chunks.length) {
        const index = nextIndex++;
        internalAbort.signal.throwIfAborted();
        const chunk = chunks[index];
        const wav = encodeWav16kMono(chunk.pcm, sampleRate);
        const callArgs = {
          chunk,
          index,
          wav,
          config: normalizedConfig,
          apiKey,
          duration: effectiveDuration,
          fetcher: boundFetch,
          signal: internalAbort.signal,
          timeoutMs,
          formatState,
          chatFormatState,
        };
        chunkResults[index] =
          normalizedConfig.protocol === "chat_audio"
            ? await transcribeChunkChatAudio(callArgs)
            : await transcribeChunkOpenAiAudio(callArgs);
        completed++;
        progress(`正在通过 API 转写（第 ${completed}/${chunks.length} 段）…`);
      }
    };

    const workers = Array.from({ length: workerCount }, () => worker());
    await Promise.all(workers).catch((error) => {
      internalAbort.abort(error);
      throw error;
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new AppError("ASR_CANCELLED", "API 语音转写已停止。");
    }
    if (error instanceof AppError) {
      throw error;
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError("ASR_TIMEOUT", "API 语音转写请求超时，请检查服务负载后重试。");
    }
    throw new AppError("ASR_API_NETWORK", "API 语音转写连接失败，请检查接口地址和网络状态。");
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
  }

  const cues = [];
  let prevFrom = 0;
  for (const list of chunkResults) {
    for (const cue of list || []) {
      const from = roundTime(Math.max(prevFrom, cue.from));
      const to = roundTime(Math.min(effectiveDuration, Math.max(from + 0.01, cue.to)));
      if (cue.content && to > from) {
        cues.push({ from, to, content: cue.content });
        prevFrom = from;
      }
    }
  }
  assert(cues.length > 0, "ASR_EMPTY", "音轨转写完成，未检测到可用语音字幕。");

  return {
    cues,
    metrics: {
      provider: "api",
      protocol: normalizedConfig.protocol,
      model: normalizedConfig.model,
      chunks: chunks.length,
      elapsedMs: Math.round(performance.now() - started),
    },
  };
}

function makeTestProbeWav() {
  return encodeWav16kMono(asrTestSamplePcm(), 16000);
}

function formatProbeTranscript(rawText) {
  const cleaned = cleanTranscriptText(rawText);
  assert(
    cleaned.length > 0,
    "ASR_API_OUTPUT",
    "语音转写接口返回空文本，请确认所选模型支持语音识别。",
  );
  const clipped = cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned;
  return { text: clipped, detail: `转写结果：${clipped}` };
}

function extractOpenAiAudioProbeText(parsed) {
  if (Array.isArray(parsed?.segments) && parsed.segments.length > 0) {
    const joined = parsed.segments
      .map((seg) => cleanTranscriptText(seg?.text))
      .filter(Boolean)
      .join(" ");
    if (joined) {
      return joined;
    }
  }
  return typeof parsed?.text === "string" ? parsed.text : "";
}

export async function testAsrApiConnection(draft, previousSecret, fetcher, hasPermission) {
  const get = fetcher.bind(globalThis);
  const started = performance.now();
  let base;
  try {
    base = gatewayBase(draft?.base);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", error?.message || "请填写语音转写接口 Base URL。");
  }
  const model = String(draft?.model || "").trim();
  assert(validGatewayModel(model), "SETTINGS", "请先选择或填写有效的转写模型名。");
  const protocol = draft?.protocol === "chat_audio" ? "chat_audio" : "openai_audio";
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    try {
      ({ key } = gatewaySecret(
        base,
        typeof draft?.key === "string" ? draft.key.trim() : "",
        previousSecret,
      ));
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("SETTINGS", error?.message || "语音转写 API Key 格式异常。");
    }
    assert(key, "KEY", "请为这个语音转写接口填写 API Key，或开启免 Key 模式。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该语音转写接口的站点权限。");

  const wav = makeTestProbeWav();

  if (protocol === "chat_audio") {
    const rawBase64 = bytesToBase64(wav);
    const payloads = [`data:audio/wav;base64,${rawBase64}`, rawBase64];
    const startIndex = getCachedChatAudioIndex(base, model);
    let lastStatus = 0;
    for (let i = startIndex; i < payloads.length; i++) {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
      };
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }
      let response;
      try {
        response = await get(`${base}/chat/completions`, {
          method: "POST",
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers,
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "input_audio",
                    input_audio: {
                      data: payloads[i],
                      format: "wav",
                    },
                  },
                ],
              },
            ],
            stream: false,
          }),
        });
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (error?.name === "TimeoutError" || error?.name === "AbortError") {
          throw new AppError("TIMEOUT", "语音转写接口测试超时，请确认服务已启动且网络可达。");
        }
        throw new AppError(
          "ASR_API_NETWORK",
          "无法连接到语音转写接口地址，请确认服务已启动或检查地址。",
        );
      }
      if (response.ok) {
        setCachedChatAudioIndex(base, model, i);
        let parsed;
        try {
          parsed = JSON.parse(new TextDecoder().decode(await boundedBody(response, MAX_BYTES)));
        } catch (error) {
          if (error instanceof AppError) {
            throw error;
          }
          throw new AppError("ASR_API_OUTPUT", "语音转写接口返回的 JSON 格式异常。");
        }
        assert(
          Array.isArray(parsed?.choices) && parsed.choices.length > 0,
          "ASR_API_OUTPUT",
          "语音转写接口返回了不兼容的响应格式。",
        );
        const { text, detail } = formatProbeTranscript(extractChatAudioText(parsed));
        return {
          ok: true,
          elapsedMs: Math.max(1, Math.round(performance.now() - started)),
          model,
          protocol,
          text,
          detail,
        };
      }
      lastStatus = response.status;
      if ((response.status === 400 || response.status === 422) && i === 0) {
        await readErrorText(response);
        setCachedChatAudioIndex(base, model, 1);
        continue;
      }
      break;
    }
    if (lastStatus === 401 || lastStatus === 403) {
      throw new AppError("KEY", `语音转写接口认证失败（HTTP ${lastStatus}），请检查 API Key。`);
    }
    throw new AppError(
      "ASR_API_HTTP",
      `语音转写接口返回 HTTP ${lastStatus}，请检查地址、Key 和模型名。`,
    );
  }

  const startIndex = getCachedFormatIndex(base, model);
  let lastStatus = 0;
  for (let i = startIndex; i < OPENAI_AUDIO_FORMATS.length; i++) {
    const responseFormat = OPENAI_AUDIO_FORMATS[i];
    const fields = [["model", model]];
    if (responseFormat) {
      fields.push(["response_format", responseFormat]);
    }
    const { body, contentType } = buildMultipartBody(fields, {
      name: "file",
      filename: "probe.wav",
      contentType: "audio/wav",
      data: wav,
    });
    const headers = {
      Accept: "application/json",
      "Content-Type": contentType,
    };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    let response;
    try {
      response = await get(`${base}/audio/transcriptions`, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers,
        body,
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new AppError("TIMEOUT", "语音转写接口测试超时，请确认服务已启动且网络可达。");
      }
      throw new AppError(
        "ASR_API_NETWORK",
        "无法连接到语音转写接口地址，请确认服务已启动或检查地址。",
      );
    }
    if (response.ok) {
      setCachedFormatIndex(base, model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      let extractedText = rawText;
      if (responseFormat) {
        let parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch (error) {
          if (error instanceof AppError) {
            throw error;
          }
          throw new AppError("ASR_API_OUTPUT", "语音转写接口返回的 JSON 格式异常。");
        }
        assert(
          parsed &&
            typeof parsed === "object" &&
            (typeof parsed.text === "string" || Array.isArray(parsed.segments)),
          "ASR_API_OUTPUT",
          "语音转写接口返回了不兼容的响应格式。",
        );
        extractedText = extractOpenAiAudioProbeText(parsed);
      } else {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object") {
            extractedText = extractOpenAiAudioProbeText(parsed);
          }
        } catch {
          // Plain-text default response format is allowed when response_format is omitted.
        }
      }
      const { text, detail } = formatProbeTranscript(extractedText);
      return {
        ok: true,
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        model,
        protocol,
        responseFormat: responseFormat || "default",
        text,
        detail,
      };
    }
    lastStatus = response.status;
    if (
      (response.status === 400 || response.status === 422) &&
      i < OPENAI_AUDIO_FORMATS.length - 1
    ) {
      const snippet = await readErrorText(response);
      if (i === 0 || /response_format|format/i.test(snippet)) {
        setCachedFormatIndex(base, model, i + 1);
        continue;
      }
    }
    break;
  }
  if (lastStatus === 401 || lastStatus === 403) {
    throw new AppError("KEY", `语音转写接口认证失败（HTTP ${lastStatus}），请检查 API Key。`);
  }
  throw new AppError(
    "ASR_API_HTTP",
    `语音转写接口返回 HTTP ${lastStatus}，请检查地址、Key 和模型名。`,
  );
}
