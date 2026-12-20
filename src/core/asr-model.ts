import {
  ASR_MODEL,
  allowedModelDownload,
  modelDownloadCandidates,
  type AsrModelDescriptor,
  type ModelDownloadCandidate,
} from "./asr-config.js";
import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";

export const ASR_CACHE_NAME = "biliskip-asr-model-v1";

type ModelFetcher = (
  url: string,
  init?: RequestInit & {
    modelSource?: string;
    onDownloadProgress?: (loaded: number) => void;
  },
) => Promise<Response>;

type ModelProgress = (state: {
  stage: string;
  loaded: number;
  total: number;
  message: string;
}) => void;

export class AsrModelCache {
  fetcher: ModelFetcher;
  storage: CacheStorage | undefined;
  locks: LockManager | undefined;
  model: AsrModelDescriptor;

  constructor({
    fetcher = fetch as unknown as ModelFetcher,
    storage = globalThis.caches,
    locks = globalThis.navigator?.locks,
    model = ASR_MODEL,
  }: {
    fetcher?: ModelFetcher;
    storage?: CacheStorage;
    locks?: LockManager;
    model?: AsrModelDescriptor;
  } = {}) {
    this.fetcher = fetcher.bind(globalThis);
    this.storage = storage;
    this.locks = locks;
    this.model = model;
  }

  async cachedResponse(cache: Cache): Promise<{ response: Response | null; key: string }> {
    const keys = [this.model.url, this.model.cdnUrl, this.model.legacyUrl].filter(
      (k): k is string => Boolean(k),
    );
    for (const key of keys) {
      const response = await cache.match(key);
      if (response) {
        return { response, key };
      }
    }
    return { response: null, key: this.model.url };
  }

  async status() {
    assert(this.storage, "ASR_STORAGE", "浏览器模型缓存暂不可用，请检查站点存储设置。");
    const cache = await this.storage.open(ASR_CACHE_NAME);
    const { response } = await this.cachedResponse(cache);
    return { cached: Boolean(response), bytes: this.model.bytes };
  }

  async load(progress: ModelProgress = () => {}, signal?: AbortSignal, sourceId = "biliskip") {
    assert(this.storage, "ASR_STORAGE", "浏览器模型缓存暂不可用，请检查站点存储设置。");
    assert(this.locks?.request, "ASR_LOCK", "请使用具备Web Locks的现代浏览器管理模型缓存。");
    signal?.throwIfAborted();
    return this.locks.request(
      `biliskip:asr-model:${this.model.sha256}`,
      { ifAvailable: true },
      async (lock) => {
        assert(lock, "BUSY", "另一个页面正在准备语音模型，请完成后点击检查缓存。");
        const controller = new AbortController();
        const abort = () => controller.abort(signal?.reason);
        const timer = setTimeout(() => controller.abort(), 900000);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          signal?.throwIfAborted();
          return await this.read(progress, controller.signal, sourceId);
        } catch (error) {
          if (controller.signal.aborted || signal?.aborted) {
            throw new AppError("ASR_CANCELLED", "模型下载已停止，可再次点击下载重试。");
          }
          if (error instanceof AppError) {
            throw error;
          }
          throw new AppError("ASR_MODEL", "语音模型准备失败，请检查网络和浏览器可用存储后重试。");
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        }
      },
    );
  }

  async verifyBytes(
    bytes: Uint8Array,
    notify: (stage: string, loaded: number, message: string) => void,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    notify("verify", bytes.length, "正在校验模型 SHA-256…");
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)),
      (value) => value.toString(16).padStart(2, "0"),
    ).join("");
    if (bytes.length !== this.model.bytes || digest !== this.model.sha256) {
      throw new AppError("ASR_HASH", "模型校验失败，异常缓存已移除，请重新下载。");
    }
  }

  async downloadFromCandidates(
    candidates: ModelDownloadCandidate[],
    notify: (stage: string, loaded: number, message: string) => void,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    let lastError: unknown;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      let lastPercent = -1;
      const downloadProgress = (loaded: number) => {
        const percent = Math.min(100, Math.floor((loaded / this.model.bytes) * 100));
        if (percent > lastPercent) {
          lastPercent = percent;
          notify(
            "download",
            loaded,
            `模型下载 ${percent}%（${(loaded / 1000000).toFixed(1)}/${(this.model.bytes / 1000000).toFixed(1)} MB）`,
          );
        }
      };
      notify(
        "download",
        0,
        index === 0
          ? `正在从${candidate.label}下载语音模型…`
          : `正在切换至${candidate.label}下载语音模型…`,
      );
      try {
        const response = await this.fetcher(candidate.url, {
          credentials: "omit",
          redirect: candidate.allowRedirect ? "follow" : "error",
          modelSource: candidate.id,
          signal,
          onDownloadProgress: downloadProgress,
        });
        assert(
          !response.url || allowedModelDownload(response.url, candidate),
          "ASR_HOST",
          "模型地址应匹配内置下载地址。",
        );
        const downloaded = await boundedBody(response, this.model.bytes, (loaded) => {
          signal.throwIfAborted();
          downloadProgress(loaded);
        });
        await this.verifyBytes(downloaded, notify, signal);
        return downloaded;
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        lastError = error;
        if (index === candidates.length - 1) {
          throw lastError;
        }
      }
    }
    throw lastError;
  }

  async read(progress: ModelProgress, signal: AbortSignal, sourceId: string): Promise<Uint8Array> {
    const candidates = modelDownloadCandidates(sourceId, this.model);
    assert(candidates?.length, "ASR_SOURCE", "请选择内置模型下载源。");
    const cache = await this.storage!.open(ASR_CACHE_NAME);
    const cached = await this.cachedResponse(cache);
    const hit = Boolean(cached.response);
    const notify = (stage: string, loaded: number, message: string) =>
      progress({ stage, loaded, total: this.model.bytes, message });
    let bytes: Uint8Array;
    if (hit) {
      notify("read", 0, "正在读取本机模型缓存…");
      try {
        bytes = await boundedBody(cached.response!, this.model.bytes, () => {
          signal.throwIfAborted();
        });
        await this.verifyBytes(bytes, notify, signal);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === "TOO_LARGE" || code === "ASR_HASH") {
          await cache.delete(cached.key);
        }
        throw error;
      }
    } else {
      bytes = await this.downloadFromCandidates(candidates, notify, signal);
    }
    signal.throwIfAborted();
    if (!hit || cached.key !== this.model.url) {
      notify("save", bytes.length, "正在保存本机模型缓存…");
      await cache.put(
        this.model.url,
        new Response(bytes as BodyInit, {
          headers: {
            "Content-Length": String(bytes.length),
            "Content-Type": "application/octet-stream",
          },
        }),
      );
      if (hit && cached.key !== this.model.url) {
        await cache.delete(cached.key);
      }
    }
    notify("ready", bytes.length, "模型已缓存并通过校验，可以开始本地转写。");
    return bytes;
  }

  async download(progress?: ModelProgress, signal?: AbortSignal, sourceId?: string) {
    await this.load(progress, signal, sourceId);
    return this.status();
  }
}
