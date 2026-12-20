import { MAX_BYTES } from "./constants.js";
import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { gatewayBase, validGatewayModel } from "./gateway.js";
import {
  OPENAI_AUDIO_FORMATS,
  getCachedChatAudioIndex,
  getCachedFormatIndex,
  setCachedChatAudioIndex,
  setCachedFormatIndex,
  type AsrApiConfig,
} from "./asr-api-presets.js";
import {
  buildMultipartBody,
  bytesToBase64,
  encodeWav16kMono,
  extractChatAudioText,
  parseTranscriptionCues,
  readErrorText,
  roundTime,
  slicePcmForApi,
  type PcmChunk,
  type SimpleCue,
} from "./asr-api-audio.js";
import type { Fetcher } from "./types.js";

export { ASR_API_PROTOCOLS, ASR_PROVIDERS } from "./asr-config.js";
export {
  ASR_API_PRESETS,
  asrApiConfig,
  sortAsrModels,
  type AsrApiConfig,
} from "./asr-api-presets.js";
export {
  slicePcmForApi,
  encodeWav16kMono,
  buildMultipartBody,
  cleanTranscriptText,
  textToCues,
  parseTranscriptionCues,
} from "./asr-api-audio.js";
export { listAsrApiModels, testAsrApiConnection } from "./asr-api-probe.js";

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  if (signal && typeof AbortSignal.any === "function") {
    return AbortSignal.any([timer, signal]);
  }
  return signal || timer;
}

interface ChunkTranscribeArgs {
  chunk: PcmChunk;
  index: number;
  wav: Uint8Array;
  config: AsrApiConfig;
  apiKey: string;
  duration: number;
  fetcher: Fetcher;
  signal: AbortSignal;
  timeoutMs: number;
  formatState: { index: number };
  chatFormatState: { index: number };
}

function parseOpenAiChunkResponse(rawText: string, chunk: PcmChunk, duration: number): SimpleCue[] {
  let parsed: { segments?: Array<{ text?: string; start?: number; end?: number }>; text?: string };
  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch {
    parsed = { text: rawText };
  }
  return parseTranscriptionCues(parsed, chunk.start, chunk.end, duration);
}

async function shouldFallbackOpenAiFormat(response: Response, index: number): Promise<boolean> {
  if (
    (response.status !== 400 && response.status !== 422) ||
    index >= OPENAI_AUDIO_FORMATS.length - 1
  ) {
    return false;
  }
  const snippet = await readErrorText(response);
  return index === 0 || /response_format|format/i.test(snippet);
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
}: ChunkTranscribeArgs): Promise<SimpleCue[]> {
  let lastStatus = 0;
  const startIndex = Math.max(
    formatState?.index ?? 0,
    getCachedFormatIndex(config.base, config.model),
  );
  for (let i = startIndex; i < OPENAI_AUDIO_FORMATS.length; i++) {
    signal?.throwIfAborted();
    const responseFormat = OPENAI_AUDIO_FORMATS[i];
    const fields: Array<[string, string]> = [["model", config.model]];
    if (responseFormat) {
      fields.push(["response_format", responseFormat]);
    }
    const { body, contentType } = buildMultipartBody(fields, {
      name: "file",
      filename: `chunk-${index + 1}.wav`,
      contentType: "audio/wav",
      data: wav,
    });
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": contentType,
      ...(!config.noKey && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const response = await fetcher(`${config.base}/audio/transcriptions`, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: combineSignals(timeoutMs, signal),
      headers,
      body: body as BodyInit,
    });
    if (response.ok) {
      formatState.index = Math.max(formatState.index, i);
      setCachedFormatIndex(config.base, config.model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      return parseOpenAiChunkResponse(rawText, chunk, duration);
    }
    lastStatus = response.status;
    if (await shouldFallbackOpenAiFormat(response, i)) {
      formatState.index = Math.max(formatState.index, i + 1);
      setCachedFormatIndex(config.base, config.model, i + 1);
      continue;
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
}: ChunkTranscribeArgs): Promise<SimpleCue[]> {
  const rawBase64 = bytesToBase64(wav);
  const payloads = [`data:audio/wav;base64,${rawBase64}`, rawBase64];
  let lastStatus = 0;
  const startIndex = Math.max(
    chatFormatState?.index ?? 0,
    getCachedChatAudioIndex(config.base, config.model),
  );
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(!config.noKey && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
  for (let i = startIndex; i < payloads.length; i++) {
    signal?.throwIfAborted();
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
            content: [{ type: "input_audio", input_audio: { data: payloads[i], format: "wav" } }],
          },
        ],
        stream: false,
      }),
    });
    if (response.ok) {
      chatFormatState.index = Math.max(chatFormatState.index, i);
      setCachedChatAudioIndex(config.base, config.model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      let parsed: { choices?: Array<{ message?: { content?: unknown } }> };
      try {
        parsed = JSON.parse(rawText) as typeof parsed;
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
      chatFormatState.index = Math.max(chatFormatState.index, 1);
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

function mergeChunkCues(chunkResults: SimpleCue[][], effectiveDuration: number): SimpleCue[] {
  const cues: SimpleCue[] = [];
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
  return cues;
}

function mapTranscribeError(error: unknown, signal?: AbortSignal): never {
  if (signal?.aborted) {
    throw new AppError("ASR_CANCELLED", "API 语音转写已停止。");
  }
  if (error instanceof AppError) {
    throw error;
  }
  const errName = (error as { name?: string })?.name;
  if (errName === "TimeoutError" || errName === "AbortError") {
    throw new AppError("ASR_TIMEOUT", "API 语音转写请求超时，请检查服务负载后重试。");
  }
  throw new AppError("ASR_API_NETWORK", "API 语音转写连接失败，请检查接口地址和网络状态。");
}

function normalizeAsrApiConfig(config: AsrApiConfig, apiKey: string): AsrApiConfig {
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
  return {
    base: gatewayBase(config.base),
    model: config.model,
    protocol: config.protocol === "chat_audio" ? "chat_audio" : "openai_audio",
    noKey: Boolean(config.noKey),
  };
}

function linkAbortSignal(signal?: AbortSignal) {
  const internalAbort = new AbortController();
  const forwardAbort = () => internalAbort.abort(signal?.reason);
  if (signal?.aborted) {
    forwardAbort();
  } else if (signal) {
    signal.addEventListener("abort", forwardAbort, { once: true });
  }
  return {
    internalAbort,
    cleanup: () => signal?.removeEventListener("abort", forwardAbort),
  };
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
}: {
  pcm: Float32Array;
  sampleRate?: number;
  duration?: number;
  config: AsrApiConfig;
  apiKey?: string;
  concurrency?: number;
  fetcher?: Fetcher;
  signal?: AbortSignal;
  progress?: (message: string) => void;
  timeoutMs?: number;
}) {
  const normalizedConfig = normalizeAsrApiConfig(config, apiKey);
  const boundFetch = fetcher.bind(globalThis);
  const started = performance.now();
  if (signal?.aborted) {
    throw new AppError("ASR_CANCELLED", "API 语音转写已停止。");
  }
  progress("正在切分音频片段…");
  const chunks = slicePcmForApi(pcm, sampleRate);
  assert(chunks.length > 0, "ASR_EMPTY", "音轨转写完成，未检测到可用语音字幕。");

  const effectiveDuration =
    typeof duration === "number" && Number.isFinite(duration) && duration > 0
      ? duration
      : pcm.length / sampleRate;
  const workerCount = Math.max(1, Math.min(8, Number(concurrency) || 2, chunks.length));
  const chunkResults: SimpleCue[][] = new Array(chunks.length);
  const { internalAbort, cleanup: cleanupAbort } = linkAbortSignal(signal);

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
        const callArgs: ChunkTranscribeArgs = {
          chunk,
          index,
          wav: encodeWav16kMono(chunk.pcm, sampleRate),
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
    await Promise.all(Array.from({ length: workerCount }, () => worker())).catch((error) => {
      internalAbort.abort(error);
      throw error;
    });
  } catch (error) {
    mapTranscribeError(error, signal);
  } finally {
    cleanupAbort();
  }

  return {
    cues: mergeChunkCues(chunkResults, effectiveDuration),
    metrics: {
      provider: "api",
      protocol: normalizedConfig.protocol,
      model: normalizedConfig.model,
      chunks: chunks.length,
      elapsedMs: Math.round(performance.now() - started),
    },
  };
}
