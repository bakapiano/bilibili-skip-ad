import { ASR_MAX_SECONDS } from "../asr-config.js";
import { transcribePcmWithAsrApi, type AsrApiConfig } from "../asr-api.js";
import { AppError, assert } from "../core.js";
import { AsrModelCache } from "../asr-model.js";
import { audioBytes } from "../audio.js";
import { RecognitionPool } from "./pool.js";
import { tokenCues } from "./cues.js";
import type { Fetcher } from "../types.js";

export function vendorAssetUrl(file: string, baseUrl: string = import.meta.url): URL {
  const relativePath = baseUrl.includes("/asr/") ? `./vendor/${file}` : `./asr/vendor/${file}`;
  return new URL(relativePath, baseUrl);
}

export class AsrEngine {
  fetcher: Fetcher;
  models: AsrModelCache;
  pool: RecognitionPool;
  resources: () => Promise<{ binary: ArrayBuffer; support: ArrayBuffer }>;
  busy: boolean;
  controller: AbortController | null;

  constructor({
    fetcher = fetch,
    modelFetcher = fetcher,
    createWorker,
    resources,
  }: {
    fetcher?: Fetcher;
    modelFetcher?: Fetcher;
    createWorker?: () => Worker;
    resources?: () => Promise<{ binary: ArrayBuffer; support: ArrayBuffer }>;
  } = {}) {
    this.fetcher = fetcher.bind(globalThis);
    this.models = new AsrModelCache({ fetcher: modelFetcher });
    this.pool = new RecognitionPool(createWorker);
    this.busy = false;
    this.controller = null;
    this.resources =
      resources ||
      (async () => {
        const buffers = await Promise.all(
          ["runtime.wasm", "support.bin"].map(async (file) => {
            const response = await fetch(vendorAssetUrl(file));
            assert(response.ok, "ASR_RESOURCE", "语音运行时资源读取失败。");
            return response.arrayBuffer();
          }),
        );
        return { binary: buffers[0], support: buffers[1] };
      });
  }

  async model(progress: (message: string) => void, signal: AbortSignal, source: string) {
    return this.models.load((state) => progress(state.message), signal, source);
  }

  async decodeTrackPcm(
    video: { duration: number },
    track: { url: string; urls?: string[] },
    progress: (message: string) => void,
    signal: AbortSignal,
  ) {
    progress("正在下载当前视频音轨…");
    const bytes = await audioBytes(track, this.fetcher, signal);
    progress("正在本机解码音频…");
    const context = new OfflineAudioContext(1, 1, 16000);
    const decoded = await context.decodeAudioData(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    signal.throwIfAborted();
    assert(
      Math.abs(decoded.duration - video.duration) <= 3,
      "AUDIO_DURATION",
      "音轨时长与当前视频不符。",
    );
    const pcm = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const channelData = decoded.getChannelData(channel);
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] += channelData[i] / decoded.numberOfChannels;
      }
    }
    return { pcm, sampleRate: decoded.sampleRate || 16000 };
  }

  async runLocalPool(
    pcm: Float32Array,
    concurrency: number,
    progress: (message: string) => void,
    source: string,
    signal: AbortSignal,
  ) {
    const weights = await this.model(progress, signal, source);
    const { binary, support } = await this.resources();
    signal.throwIfAborted();
    const model = new Uint8Array(weights.length + support.byteLength);
    model.set(weights);
    model.set(new Uint8Array(support), weights.length);
    await this.pool.load(concurrency, { model: model.buffer, binary }, progress);
    signal.throwIfAborted();
    return this.pool.transcribe(pcm, 0, progress);
  }

  private bindExternalAbort(controller: AbortController, externalSignal: AbortSignal | null) {
    const forwardAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) {
      forwardAbort();
    } else if (externalSignal) {
      externalSignal.addEventListener("abort", forwardAbort, { once: true });
    }
    return () => externalSignal?.removeEventListener("abort", forwardAbort);
  }

  private mapTranscribeError(error: unknown, signal: AbortSignal, isApi: boolean): never {
    if (signal.aborted) {
      throw new AppError("ASR_CANCELLED", isApi ? "API 语音转写已停止。" : "本地语音转写已停止。");
    }
    if (error instanceof AppError) {
      throw error;
    }
    const errName = (error as { name?: string })?.name || "RuntimeError";
    throw new AppError(
      "ASR",
      isApi
        ? `API 语音转写未完成（${errName}），请检查接口地址、网络或重试。`
        : `本地语音转写未完成（${errName}），请检查网络、可用内存或降低并发后重试。`,
    );
  }

  async transcribe(
    video: { duration: number },
    track: { url: string; urls?: string[] },
    concurrency: number,
    progress: (message: string) => void = () => {},
    ...extra: [
      source?: string,
      apiOptions?: { config?: AsrApiConfig; apiKey?: string; signal?: AbortSignal | null } | null,
    ]
  ) {
    const source = extra[0] ?? "biliskip";
    const apiOptions = extra[1] ?? null;
    const isApi = Boolean(apiOptions?.config);
    assert(!this.busy, "BUSY", isApi ? "另一个视频正在语音转写。" : "另一个视频正在本地转写。");
    assert(video.duration <= ASR_MAX_SECONDS, "ASR_DURATION", "语音转写支持60分钟以内视频。");
    assert([1, 2, 4, 6, 8].includes(concurrency), "SETTINGS", "语音并发设置异常。");
    this.busy = true;
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const cleanupAbort = this.bindExternalAbort(controller, apiOptions?.signal || null);
    const started = performance.now();
    try {
      const { pcm, sampleRate } = await this.decodeTrackPcm(video, track, progress, signal);
      if (isApi) {
        return await transcribePcmWithAsrApi({
          pcm,
          sampleRate,
          duration: video.duration,
          config: apiOptions!.config!,
          apiKey: apiOptions!.apiKey || "",
          concurrency,
          fetcher: this.fetcher,
          signal,
          progress,
        });
      }
      const result = await this.runLocalPool(pcm, concurrency, progress, source, signal);
      const cues = result.segments
        .flatMap(tokenCues)
        .map((cue) => ({ from: cue.start, to: cue.end, content: cue.text }));
      assert(cues.length, "ASR_EMPTY", "音轨转写完成，未检测到可用语音字幕。");
      return {
        cues,
        metrics: { ...result.metrics, elapsedMs: Math.round(performance.now() - started) },
      };
    } catch (error) {
      this.mapTranscribeError(error, signal, isApi);
    } finally {
      cleanupAbort();
      if (!isApi) {
        this.pool.close();
      }
      this.busy = false;
      this.controller = null;
    }
  }

  close() {
    this.controller?.abort();
    this.pool.close();
  }
}
