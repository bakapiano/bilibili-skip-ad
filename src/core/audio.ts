import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { ASR_MAX_AUDIO_BYTES } from "./asr-config.js";
import type { Fetcher } from "./types.js";

// Bilibili CDNs reject full-file GET (HTTP 567 on Tencent COSOV, HTTP 403 on Akamai)
// and Akamai also rejects open-ended `bytes=0-` or overly large single ranges.
export const AUDIO_RANGE_CHUNK_BYTES = 16 * 1024 * 1024;
const CONTENT_RANGE_RE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number;
}

export function parseContentRange(header: string | null | undefined): ParsedContentRange | null {
  if (typeof header !== "string") {
    return null;
  }
  const match = header.trim().match(CONTENT_RANGE_RE);
  if (!match) {
    return null;
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}

export function audioUrl(value: string): string {
  const url = new URL(value);
  const isBiliMedia = /\.(?:bilivideo\.com|bilivideo\.cn)$/.test(url.hostname);
  const isHdslb = url.hostname.endsWith(".hdslb.com");
  const validPort = !url.port || (isBiliMedia && /^[1-9]\d{0,4}$/.test(url.port));
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      validPort &&
      !url.hash &&
      (isBiliMedia || isHdslb),
    "AUDIO_HOST",
    "音轨应来自B站HTTPS媒体域名。",
  );
  return url.href;
}

interface DashAudioTrack {
  codecs?: string;
  bandwidth: number;
  baseUrl?: string;
  base_url?: string;
  backupUrl?: string[];
  backup_url?: string[];
}

function collectValidTrackUrls(track: DashAudioTrack): string[] {
  const rawUrls = [
    track.baseUrl || track.base_url,
    ...(track.backupUrl || track.backup_url || []),
  ].filter((item): item is string => typeof item === "string");
  const standardUrls: string[] = [];
  const customPortUrls: string[] = [];
  for (const candidate of rawUrls) {
    try {
      const normalized = audioUrl(candidate);
      const targetList = new URL(normalized).port ? customPortUrls : standardUrls;
      if (!standardUrls.includes(normalized) && !customPortUrls.includes(normalized)) {
        targetList.push(normalized);
      }
    } catch {
      // Try remaining HTTPS CDN candidates (including Bilibili MCDN nodes).
    }
  }
  return [...standardUrls, ...customPortUrls];
}

export async function audioTrack(
  video: { bvid: string; cid: number | string },
  fetcher: Fetcher = fetch,
): Promise<{ url: string; urls: string[]; codec?: string }> {
  const get = fetcher.bind(globalThis);
  const response = await get(
    `https://api.bilibili.com/x/player/playurl?${new URLSearchParams({
      bvid: video.bvid,
      cid: String(video.cid),
      fnval: "16",
      qn: "16",
      fnver: "0",
    })}`,
    { credentials: "include", redirect: "error", signal: AbortSignal.timeout(15000) },
  );
  const payload = JSON.parse(new TextDecoder().decode(await boundedBody(response))) as {
    code?: number;
    data?: { dash?: { audio?: DashAudioTrack[] } };
  };
  const tracks = payload.data?.dash?.audio;
  assert(payload.code === 0 && Array.isArray(tracks), "AUDIO", "当前播放权限下未取得可用音轨。");
  const aacTracks = [...tracks]
    .filter((item) => /mp4a/.test(item.codecs || ""))
    .sort((a, b) => a.bandwidth - b.bandwidth);
  assert(aacTracks.length > 0, "AUDIO", "当前视频缺少浏览器可解码的AAC音轨。");
  for (const track of aacTracks) {
    const validUrls = collectValidTrackUrls(track);
    if (validUrls.length) {
      return { url: validUrls[0], urls: validUrls, codec: track.codecs };
    }
  }
  throw new AppError("AUDIO_HOST", "当前音轨缺少标准HTTPS下载地址。");
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1 && chunks[0].byteLength === totalLength) {
    return chunks[0];
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function readPartialChunk(
  response: Response,
  offset: number,
  expectedMax: number,
  knownTotal: number | null,
  received: number,
): Promise<{ chunk: Uint8Array; nextOffset: number; total: number | null; done: boolean }> {
  const remainingLimit = ASR_MAX_AUDIO_BYTES - received;
  assert(remainingLimit > 0, "TOO_LARGE", "响应超出大小限制。");
  const range = parseContentRange(response.headers.get("content-range"));
  if (range) {
    assert(range.start === offset, "AUDIO", "音轨分段起始偏移异常。");
    assert(range.total <= ASR_MAX_AUDIO_BYTES, "TOO_LARGE", "响应超出大小限制。");
    assert(
      knownTotal === null || range.total === knownTotal,
      "AUDIO",
      "音轨总大小在下载中发生变化。",
    );
    const chunk = await boundedBody(response, Math.min(expectedMax, remainingLimit));
    assert(chunk.byteLength === range.end - range.start + 1, "AUDIO", "音轨分段长度与响应头不符。");
    const nextOffset = range.end + 1;
    return { chunk, nextOffset, total: range.total, done: nextOffset >= range.total };
  }
  const chunk = await boundedBody(response, Math.min(expectedMax, remainingLimit));
  const nextOffset = offset + chunk.byteLength;
  return {
    chunk,
    nextOffset,
    total: knownTotal,
    done: chunk.byteLength === 0 || chunk.byteLength < expectedMax,
  };
}

async function downloadAudioRange(
  url: string,
  fetcher: Fetcher,
  signal: AbortSignal,
  chunkBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let received = 0;
  let total: number | null = null;
  for (;;) {
    const end =
      total !== null ? Math.min(total - 1, offset + chunkBytes - 1) : offset + chunkBytes - 1;
    const expectedMax = end - offset + 1;
    const response = await fetcher.call(globalThis, url, {
      credentials: "omit",
      redirect: "error",
      headers: { Range: `bytes=${offset}-${end}` },
      signal,
    });
    if (response.status === 200) {
      assert(offset === 0, "AUDIO", "音轨分段响应异常。");
      return boundedBody(response, ASR_MAX_AUDIO_BYTES);
    }
    if (response.status !== 206) {
      await boundedBody(response, ASR_MAX_AUDIO_BYTES);
    }
    const step = await readPartialChunk(response, offset, expectedMax, total, received);
    if (step.chunk.byteLength > 0) {
      chunks.push(step.chunk);
      received += step.chunk.byteLength;
    }
    offset = step.nextOffset;
    total = step.total;
    if (step.done) {
      break;
    }
  }
  assert(received > 0 && (total === null || received === total), "AUDIO", "音轨下载不完整。");
  return concatChunks(chunks, received);
}

export async function audioBytes(
  track: { url: string; urls?: string[] },
  fetcher: Fetcher = fetch,
  signal?: AbortSignal,
  options: { chunkBytes?: number } = {},
): Promise<Uint8Array> {
  const rawChunkBytes = options.chunkBytes ?? AUDIO_RANGE_CHUNK_BYTES;
  const chunkBytes = Math.max(1, Math.min(AUDIO_RANGE_CHUNK_BYTES, Math.floor(rawChunkBytes)));
  const candidates = [...new Set([track.url, ...(track.urls || [])].filter(Boolean))].map(audioUrl);
  assert(candidates.length > 0, "AUDIO_HOST", "当前音轨缺少标准HTTPS下载地址。");
  const combinedSignal = AbortSignal.any([
    AbortSignal.timeout(180000),
    ...(signal ? [signal] : []),
  ]);
  let lastError: unknown;
  for (const url of candidates) {
    try {
      return await downloadAudioRange(url, fetcher, combinedSignal, chunkBytes);
    } catch (error) {
      lastError = error;
      if (signal?.aborted || (error as { code?: string })?.code === "TOO_LARGE") {
        throw error;
      }
    }
  }
  throw lastError;
}
