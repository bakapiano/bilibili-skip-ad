import { ASR_ASSETS, type AsrAsset } from "./asr-assets.js";
import { AppError, assert } from "../../core/core.js";
import { boundedBody } from "../../core/bilibili.js";
import type { GMApi } from "../../types/globals.js";
import type { AsrAvailabilityState } from "./asr-settings.js";

function decodeBase64Resource(url: string, maxBytes: number): Uint8Array {
  const separator = url.indexOf(",");
  assert(
    separator > 4 && separator <= 256 && /;base64$/i.test(url.slice(0, separator)),
    "ASR_RESOURCE",
    "语音资源数据格式异常。",
  );
  const encoded = url.slice(separator + 1);
  assert(
    encoded.length <= Math.ceil(maxBytes / 3) * 4,
    "ASR_RESOURCE_SIZE",
    "语音资源超过固定大小。",
  );
  try {
    const raw = atob(encoded);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index++) {
      bytes[index] = raw.charCodeAt(index);
    }
    return bytes;
  } catch {
    throw new AppError("ASR_RESOURCE", "语音资源解码失败，请重新安装脚本资源。");
  }
}

async function fetchBlobResource(
  url: string,
  maxBytes: number,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  // Runtime requests are restricted to the manager's local blob. Never fall back to HTTP.
  assert(
    url.startsWith("blob:") && url.length < 2048,
    "ASR_RESOURCE_URL",
    "语音运行时须来自油猴预加载的本地资源。",
  );
  const response = await fetcher.call(globalThis, url, {
    credentials: "omit",
    redirect: "error",
    signal: signal || AbortSignal.timeout(10000),
  });
  return boundedBody(response, maxBytes);
}

export async function readAsrResource(
  gm: GMApi,
  asset: AsrAsset,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  assert(
    typeof gm.getResourceUrl === "function",
    "ASR_RESOURCE",
    "请安装新版脚本并允许油猴读取预加载资源。",
  );
  let url: string;
  try {
    url = await gm.getResourceUrl(asset.name);
  } catch {
    throw new AppError("ASR_RESOURCE", "油猴预加载资源读取失败，请重新安装脚本及其资源。");
  }
  signal?.throwIfAborted();
  assert(
    typeof url === "string",
    "ASR_RESOURCE",
    "油猴语音资源尚未准备完成，请更新脚本资源后重试。",
  );
  const bytes = url.startsWith("data:")
    ? decodeBase64Resource(url, asset.bytes)
    : await fetchBlobResource(url, asset.bytes, fetcher, signal);
  signal?.throwIfAborted();
  assert(bytes.length === asset.bytes, "ASR_RESOURCE_SIZE", "语音资源长度与固定版本不一致。");
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  const hash = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  signal?.throwIfAborted();
  assert(
    hash === asset.sha256,
    "ASR_RESOURCE_HASH",
    "语音资源SHA-256校验失败，请重新安装脚本资源。",
  );
  return bytes.buffer as ArrayBuffer;
}

export interface AsrResourceBuffers {
  binary: ArrayBuffer;
  support: ArrayBuffer;
}

export async function loadAsrResources(
  gm: GMApi,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<AsrResourceBuffers> {
  const entries = await Promise.all(
    ASR_ASSETS.map(async (asset): Promise<[string, ArrayBuffer]> => [
      asset.key,
      await readAsrResource(gm, asset, fetcher, signal),
    ]),
  );
  return Object.fromEntries(entries) as unknown as AsrResourceBuffers;
}

function formatResourceErrorReason(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ASR_RESOURCE_TIMEOUT") {
    return "资源读取超时";
  }
  if (code === "ASR_RESOURCE_HASH" || code === "ASR_RESOURCE_SIZE") {
    return "资源完整性校验失败";
  }
  return "资源读取失败";
}

// Keep dependency failures local to this page. Saved settings and transcript caches remain valid.
export class AsrResourceGate {
  readonly loader: (signal: AbortSignal) => Promise<AsrResourceBuffers>;
  readonly timeoutMs: number;
  readonly listeners: Set<(state: AsrAvailabilityState) => void>;
  state: AsrAvailabilityState;
  pending: Promise<AsrResourceBuffers> | null = null;
  buffers: AsrResourceBuffers | null = null;
  error: AppError | null = null;

  constructor(
    loader: (signal: AbortSignal) => Promise<AsrResourceBuffers>,
    { timeoutMs = 10000 }: { timeoutMs?: number } = {},
  ) {
    this.loader = loader;
    this.timeoutMs = timeoutMs;
    this.listeners = new Set();
    this.state = {
      status: "unchecked",
      message: "本地转写首次使用前会校验 WASM 和 VAD/词表资源。",
    };
  }

  subscribe(listener: (state: AsrAvailabilityState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  update(status: string, message: string): void {
    this.state = { status, message };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private async runLoad(): Promise<AsrResourceBuffers> {
    this.update("checking", "正在校验油猴预加载的 WASM 和 VAD/词表资源…");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AppError("ASR_RESOURCE_TIMEOUT", "语音资源读取超时。"));
          controller.abort();
        }, this.timeoutMs);
      });
      this.buffers = await Promise.race([
        Promise.resolve().then(() => this.loader(controller.signal)),
        timeout,
      ]);
      this.error = null;
      this.update("ready", "WASM 和 VAD/词表资源已通过校验，本地转写可用。");
      return this.buffers;
    } catch (error) {
      controller.abort();
      this.buffers = null;
      const reason = formatResourceErrorReason(error);
      this.error = new AppError(
        "ASR_UNAVAILABLE",
        `本地转写已在当前页面暂停（${reason}）。字幕识别与已有缓存继续可用。请在油猴中更新脚本资源，再到设置点击「重新检查资源」。`,
      );
      this.update("unavailable", this.error.message);
      throw this.error;
    } finally {
      clearTimeout(timer);
    }
  }

  async load({ retry = false }: { retry?: boolean } = {}): Promise<AsrResourceBuffers> {
    if (this.pending) {
      return this.pending;
    }
    if (this.error && !retry) {
      throw this.error;
    }
    if (this.buffers && !retry) {
      return this.buffers;
    }
    this.pending = this.runLoad().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
}
