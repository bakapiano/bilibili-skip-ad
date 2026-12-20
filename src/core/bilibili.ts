import { MAX_BYTES } from "./constants.js";
import { AppError, assert, identity, normalize } from "./core.js";
import type { Fetcher, RawCueItem, VideoContext, VideoMeta } from "./types.js";

const API = "https://api.bilibili.com";
const MAX_TRACK_ATTEMPTS = 5;
const FORMATS: ReadonlyArray<readonly [string, string]> = [
  ['nP](wOFRvU.+<fjS{jn-!$D|Dz&",zT`', "=CFxYRn{.y|uVyO$uh&sikph?N.ilF/`"],
  ['Bn"q~|albg@]Go~ACgyDvKnd+)_D}^&J?', "Cu~L!xs~f^&r@'vh=q]q{eeng*sEg^kp#J"],
];

export function subtitleUrl(value: string): string {
  const url = new URL(value.startsWith("//") ? `https:${value}` : value);
  assert(
    url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash,
    "SUBTITLE",
    "字幕地址应为标准 HTTPS URL。",
  );
  if (url.hostname === "subtitle.bilibili.com") {
    const encoded = decodeURIComponent(url.pathname.slice(1));
    for (const [prefix, seed] of FORMATS) {
      const key = seed + "bilibili";
      const decoded = Array.from(encoded, (char, index) =>
        String.fromCharCode(char.charCodeAt(0) ^ key.charCodeAt(index % key.length)),
      ).join("");
      if (decoded.startsWith(prefix)) {
        const path = decoded.slice(prefix.length);
        assert(/^\/bfs\/[A-Za-z0-9_./-]+$/.test(path), "SUBTITLE", "字幕地址编码异常。");
        return `https://aisubtitle.hdslb.com${path}${url.search}`;
      }
    }
    throw new AppError("SUBTITLE", "B站字幕地址格式发生变化，需要更新适配器。");
  }
  assert(url.hostname.endsWith(".hdslb.com"), "SUBTITLE", "字幕地址应来自 B站 HTTPS 字幕域名。");
  return url.href;
}

export function protobufFields(bytes: Uint8Array): Array<[number, number, bigint | Uint8Array]> {
  let position = 0;
  function integer(): bigint {
    let value = 0n;
    for (let index = 0; index < 10; index++) {
      assert(position < bytes.length, "SUBTITLE", "字幕元数据被截断。");
      const byte = bytes[position++];
      assert(index < 9 || byte <= 1, "SUBTITLE", "字幕元数据整数溢出。");
      value |= BigInt(byte & 127) << BigInt(index * 7);
      if (byte < 128) {
        return value;
      }
    }
    throw new AppError("SUBTITLE", "字幕元数据格式异常。");
  }
  const result: Array<[number, number, bigint | Uint8Array]> = [];
  while (position < bytes.length) {
    const tag = Number(integer());
    assert(Number.isSafeInteger(tag) && tag <= 0xffffffff, "SUBTITLE", "字幕字段标记越界。");
    const number = Math.floor(tag / 8);
    const wire = tag & 7;
    assert(number > 0, "SUBTITLE", "字幕字段编号异常。");
    if (wire === 0) {
      result.push([number, wire, integer()]);
    } else {
      assert([1, 2, 5].includes(wire), "SUBTITLE", "字幕字段类型异常。");
      const length = wire === 2 ? Number(integer()) : wire === 1 ? 8 : 4;
      assert(
        Number.isSafeInteger(length) && length >= 0 && position + length <= bytes.length,
        "SUBTITLE",
        "字幕元数据长度异常。",
      );
      result.push([number, wire, bytes.slice(position, position + length)]);
      position += length;
    }
  }
  return result;
}

interface SubtitleTrack {
  lan: string;
  subtitle_url: string;
}

export function parseTracks(bytes: Uint8Array): SubtitleTrack[] {
  const decode = (value: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(value);
  const tracks: SubtitleTrack[] = [];
  for (const [field, wire, envelope] of protobufFields(bytes)) {
    if (field !== 1 || wire !== 2) {
      continue;
    }
    for (const [number, kind, payload] of protobufFields(envelope as Uint8Array)) {
      if (number !== 3 || kind !== 2) {
        continue;
      }
      const values = new Map<number, Uint8Array>(
        protobufFields(payload as Uint8Array)
          .filter(([, type]) => type === 2)
          .map(([key, , value]) => [key, value as Uint8Array]),
      );
      if (values.has(5)) {
        tracks.push({
          lan: decode(values.get(3) || new Uint8Array()),
          subtitle_url: decode(values.get(5)!),
        });
      }
    }
  }
  return tracks;
}

function languagePriority(lan: string): number {
  const language = lan.replace(/^ai-/, "").split("-")[0];
  return language === "zh" ? 0 : language === "en" ? 1 : 2;
}

function orderedTracks(...lists: unknown[]): SubtitleTrack[] {
  const unique = new Map<string, SubtitleTrack>();
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      const track = item as { lan?: unknown; subtitle_url?: unknown } | null | undefined;
      if (typeof track?.lan !== "string" || typeof track.subtitle_url !== "string") {
        continue;
      }
      const lan = track.lan.trim().toLowerCase().replaceAll("_", "-");
      if (lan.length > 64 || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(lan)) {
        continue;
      }
      const url = track.subtitle_url.trim().replace(/^\/\//, "https://");
      if (url) {
        unique.set(`${lan}:${url}`, { lan, subtitle_url: url });
      }
    }
  }
  return [...unique.values()].sort(
    (a, b) =>
      languagePriority(a.lan) - languagePriority(b.lan) ||
      Number(a.lan.startsWith("ai-")) - Number(b.lan.startsWith("ai-")),
  );
}

export async function boundedBody(
  response: Response,
  limit = MAX_BYTES,
  progress: (length: number) => void = () => {},
): Promise<Uint8Array> {
  assert(response.ok, "HTTP", `资源请求返回 HTTP ${response.status}。`);
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert(bytes.length <= limit, "TOO_LARGE", "响应超出大小限制。");
    progress(bytes.length);
    return bytes;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new AppError("TOO_LARGE", "响应超出大小限制。");
    }
    chunks.push(value);
    progress(length);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export interface PreparedMetadata {
  meta: {
    bvid: string;
    aid: number;
    title: string;
    pages?: Array<{ cid: number; part: string; duration: number }>;
  };
  video: VideoMeta;
}

export class BilibiliClient {
  fetcher: Fetcher;
  pause: (ms: number) => Promise<void>;

  constructor(
    fetcher: Fetcher = fetch,
    pause: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    // Chrome's native fetch requires Window/WorkerGlobalScope as its receiver.
    // Calling an unbound native function as this.fetcher() brands `this` as the client.
    this.fetcher = fetcher.bind(globalThis);
    this.pause = pause;
  }

  cancelledError(signal?: AbortSignal | null): AppError {
    return signal?.reason instanceof AppError
      ? signal.reason
      : new AppError("CANCELLED", "已停止广告识别，可随时重新开始。");
  }

  async wait(ms: number, signal: AbortSignal | null = null): Promise<void> {
    if (signal?.aborted) {
      throw this.cancelledError(signal);
    }
    if (!signal) {
      await this.pause(ms);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(this.cancelledError(signal));
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(this.pause(ms)).then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  mapRequestError(error: unknown, resource: string, signal: AbortSignal | null): never {
    if (signal?.aborted) {
      throw this.cancelledError(signal);
    }
    if (error instanceof AppError) {
      throw new AppError(error.code, `${resource}：${error.message}`);
    }
    const errName = (error as { name?: string })?.name;
    if (errName === "SyntaxError") {
      throw new AppError("BILI_JSON", "读取 B 站数据失败，请稍后重试");
    }
    if (errName === "TimeoutError" || errName === "AbortError") {
      throw new AppError("BILI_TIMEOUT", "读取 B 站字幕超时，请检查网络后重试");
    }
    // Keep signed CDN URLs, cookies and raw exception messages out of UI/logs.
    throw new AppError("BILI_NETWORK", "读取 B 站字幕失败，请检查网络后重试");
  }

  private parseAllowedUrl(url: string) {
    const target = new URL(url);
    const validHost =
      target.hostname === "api.bilibili.com" || target.hostname.endsWith(".hdslb.com");
    assert(
      target.protocol === "https:" &&
        !target.username &&
        !target.password &&
        !target.port &&
        validHost,
      "HOST",
      "B站请求域名异常。",
    );
    const resourceMap: Record<string, string> = {
      "/x/web-interface/view": "视频元数据接口",
      "/x/player/wbi/v2": "播放器字幕接口",
      "/x/v2/subtitle/web/view": "Protobuf 字幕接口",
    };
    const resource =
      target.hostname === "api.bilibili.com"
        ? resourceMap[target.pathname] || "B站接口"
        : "B站字幕 CDN";
    return { target, resource };
  }

  async request(
    url: string,
    json = true,
    credentials: RequestCredentials = "include",
    signal: AbortSignal | null = null,
  ): Promise<unknown> {
    if (signal?.aborted) {
      throw this.cancelledError(signal);
    }
    const { target, resource } = this.parseAllowedUrl(url);
    try {
      const timerSignal = AbortSignal.timeout(15000);
      const combinedSignal =
        signal && typeof AbortSignal.any === "function"
          ? AbortSignal.any([timerSignal, signal])
          : signal || timerSignal;
      const response = await this.fetcher(url, {
        credentials: target.hostname === "api.bilibili.com" ? credentials : "omit",
        redirect: "error",
        signal: combinedSignal,
      });
      const bytes = await boundedBody(response);
      return json ? JSON.parse(new TextDecoder().decode(bytes)) : bytes;
    } catch (error) {
      this.mapRequestError(error, resource, signal);
    }
  }

  async api(
    path: string,
    params: Record<string, string | number>,
    signal: AbortSignal | null = null,
  ): Promise<Record<string, unknown>> {
    const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const result = (await this.request(`${API}${path}?${search}`, true, "include", signal)) as {
      code?: number;
      data?: Record<string, unknown>;
    };
    assert(
      result.code === 0 && result.data,
      "BILI_API",
      `B站接口返回 ${result.code}，请稍后重试。`,
    );
    return result.data;
  }

  async metadata(input: unknown, signal: AbortSignal | null = null): Promise<PreparedMetadata> {
    const id = identity(input);
    const meta = (await this.api(
      "/x/web-interface/view",
      { bvid: id.bvid },
      signal,
    )) as PreparedMetadata["meta"];
    assert(
      meta.bvid === id.bvid && Number.isSafeInteger(meta.aid) && meta.aid > 0,
      "VIDEO",
      "视频元数据身份异常。",
    );
    const part = meta.pages?.[id.page - 1];
    assert(part, "VIDEO", "该视频分 P 已变化，请刷新页面。");
    const video: VideoMeta = {
      ...id,
      cid: part.cid,
      title: meta.title,
      part: part.part,
      duration: part.duration,
    };
    return { meta, video };
  }

  async discoverProtobufTracks(
    cid: number,
    aid: number,
    existing: SubtitleTrack[],
    progress: (stage: string, message: string) => void,
    signal: AbortSignal | null,
  ): Promise<SubtitleTrack[]> {
    let tracks = existing;
    const params = new URLSearchParams({
      oid: String(cid),
      pid: String(aid),
      type: "1",
      context_ext: '{"video_type":1}',
      cur_production_type: "0",
      preferred_language: "ai-zh",
    });
    // The public endpoint sometimes answers 200 with an empty protobuf envelope.
    // Retry that read once; model requests keep their separate one-attempt policy.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) {
        throw this.cancelledError(signal);
      }
      let discovered: SubtitleTrack[];
      try {
        const bytes = (await this.request(
          `${API}/x/v2/subtitle/web/view?${params}`,
          false,
          "include",
          signal,
        )) as Uint8Array;
        discovered = orderedTracks(parseTracks(bytes));
      } catch (error) {
        if (signal?.aborted || (error as { code?: string })?.code === "CANCELLED") {
          throw error;
        }
        // The player endpoint may already have usable English/other tracks.
        if (!tracks.length) {
          throw error;
        }
        break;
      }
      tracks = orderedTracks(tracks, discovered);
      if (discovered.length) {
        break;
      }
      if (attempt === 0) {
        progress("subtitle", "备用字幕列表暂为空，正在再核对一次…");
        await this.wait(350, signal);
      }
    }
    return tracks;
  }

  private shouldRethrowTrackError(error: unknown, signal: AbortSignal | null) {
    return (
      Boolean(signal?.aborted) ||
      (error as { code?: string })?.code === "CANCELLED" ||
      (error instanceof AppError && error.code === "VIDEO")
    );
  }

  async downloadFromTracks(
    video: VideoMeta,
    tracks: SubtitleTrack[],
    progress: (stage: string, message: string) => void,
    signal: AbortSignal | null,
  ): Promise<VideoContext> {
    let lastError: unknown;
    const attempted = new Set<string>();
    for (const track of tracks) {
      if (signal?.aborted) {
        throw this.cancelledError(signal);
      }
      if (attempted.size >= MAX_TRACK_ATTEMPTS) {
        break;
      }
      try {
        const url = subtitleUrl(track.subtitle_url);
        if (attempted.has(url)) {
          continue;
        }
        attempted.add(url);
        const raw = (await this.request(url, true, "include", signal)) as { body?: RawCueItem[] };
        return await normalize(video, raw?.body || [], `bilibili:${track.lan}`);
      } catch (error) {
        if (this.shouldRethrowTrackError(error, signal)) {
          throw error;
        }
        lastError =
          error instanceof AppError
            ? error
            : new AppError("SUBTITLE", "字幕轨道格式异常，请稍后重试。");
        progress("subtitle", "该字幕暂时不可用，正在核对其他字幕轨道…");
      }
    }
    throw lastError;
  }

  async load(
    input: unknown,
    progress: (stage: string, message: string) => void = () => {},
    prepared: PreparedMetadata | null = null,
    signal: AbortSignal | null = null,
  ): Promise<VideoContext> {
    if (signal?.aborted) {
      throw this.cancelledError(signal);
    }
    progress("video", "正在读取视频信息…");
    const { meta, video } = prepared || (await this.metadata(input, signal));
    const id = identity(input);
    assert(video.bvid === id.bvid && video.page === id.page, "VIDEO", "视频信息已变化，请刷新页面");
    progress("subtitle", "正在读取视频字幕…");
    let tracks: SubtitleTrack[] = [];
    try {
      const player = (await this.api(
        "/x/player/wbi/v2",
        { bvid: id.bvid, cid: video.cid },
        signal,
      )) as { subtitle?: { subtitles?: unknown } };
      tracks = orderedTracks(player.subtitle?.subtitles);
    } catch (error) {
      if (signal?.aborted || (error as { code?: string })?.code === "CANCELLED") {
        throw error;
      }
    }
    if (!tracks.some((track) => languagePriority(track.lan) === 0)) {
      tracks = await this.discoverProtobufTracks(video.cid, meta.aid, tracks, progress, signal);
    }
    assert(tracks.length, "NO_SUBTITLE", "未获取到字幕，请检查 B 站登录状态或开启本地转写");
    return this.downloadFromTracks(video, tracks, progress, signal);
  }
}
