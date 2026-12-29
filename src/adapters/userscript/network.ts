import { DEFAULT_CDN_URL, DEFAULT_SHARED_URL, MAX_BYTES } from "../../core/constants.js";
import { AppError, assert } from "../../core/core.js";
import { audioUrl } from "../../core/audio.js";
import { gatewayBase } from "../../core/gateway.js";
import { ASR_MAX_AUDIO_BYTES } from "../../core/asr-config.js";
import type {
  GMApi,
  GMXmlHttpRequestControl,
  GMXmlHttpRequestResponse,
} from "../../types/globals.js";

const V2_SKIP_PATH = /^\/v2\/skip\/[a-f0-9]{4}$/;
const GATEWAY_PATHS = ["/models", "/chat/completions", "/responses", "/messages"];
const ASR_API_PATHS = ["/models", "/audio/transcriptions", "/chat/completions"];
const BILI_ALLOWED_PATHS = [
  "/x/web-interface/view",
  "/x/player/wbi/v2",
  "/x/v2/subtitle/web/view",
  "/x/player/playurl",
];
const SHARED_POST_PATHS = ["/v1/candidates", "/v1/transcripts", "/v2/segments", "/v2/feedback"];
const SHARED_ALLOWED_PATHS = ["/v1/segments", ...SHARED_POST_PATHS];

export interface CustomEndpointConfig {
  base?: string;
  directoryOnly?: boolean;
  paths?: string[];
}

export type GatewayTargetConfig =
  | CustomEndpointConfig
  | { gateway?: CustomEndpointConfig | null; asrApi?: CustomEndpointConfig | null }
  | null
  | undefined;

export interface AllowedTargetInfo {
  url: URL;
  bili: boolean;
  model: boolean;
  shared: boolean;
  cdn: boolean;
  audio: boolean;
  asrApi?: boolean;
}

export interface GMFetcher {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
  dispose: () => void;
}

function unpackGatewayTargets(targetConfig: GatewayTargetConfig): {
  gateway: CustomEndpointConfig | null;
  asrApi: CustomEndpointConfig | null;
} {
  if (!targetConfig) {
    return { gateway: null, asrApi: null };
  }
  if (Object.hasOwn(targetConfig, "gateway") || Object.hasOwn(targetConfig, "asrApi")) {
    const wrapped = targetConfig as {
      gateway?: CustomEndpointConfig | null;
      asrApi?: CustomEndpointConfig | null;
    };
    return { gateway: wrapped.gateway || null, asrApi: wrapped.asrApi || null };
  }
  return { gateway: targetConfig as CustomEndpointConfig, asrApi: null };
}

function matchesCustomTarget(
  url: URL,
  config: CustomEndpointConfig | null,
  defaultPaths: readonly string[],
): boolean {
  if (!config?.base) {
    return false;
  }
  const allowed = config.directoryOnly
    ? ["/models"]
    : Array.isArray(config.paths)
      ? config.paths.filter((suffix) => defaultPaths.includes(suffix))
      : defaultPaths;
  return allowed.some((suffix) => url.href === gatewayBase(config.base as string) + suffix);
}

function isAllowedStandardPath(
  url: URL,
  flags: { bili: boolean; model: boolean; shared: boolean; cdn: boolean },
): boolean {
  if (flags.bili) {
    return BILI_ALLOWED_PATHS.includes(url.pathname);
  }
  if (flags.model) {
    return url.pathname === "/chat/completions";
  }
  if (flags.shared) {
    return (
      SHARED_ALLOWED_PATHS.includes(url.pathname) ||
      (V2_SKIP_PATH.test(url.pathname) && !url.search)
    );
  }
  if (flags.cdn) {
    return V2_SKIP_PATH.test(url.pathname) && !url.search;
  }
  return false;
}

export function allowedTarget(
  input: string,
  targetConfig: GatewayTargetConfig = null,
): AllowedTargetInfo {
  const url = new URL(input);
  const { gateway, asrApi } = unpackGatewayTargets(targetConfig);
  if (matchesCustomTarget(url, gateway, GATEWAY_PATHS)) {
    return { url, bili: false, shared: false, cdn: false, model: true, audio: false };
  }
  if (matchesCustomTarget(url, asrApi, ASR_API_PATHS)) {
    return { url, bili: false, shared: false, cdn: false, model: true, asrApi: true, audio: false };
  }
  const audio = /\.(bilivideo\.com|bilivideo\.cn)$/.test(url.hostname);
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (!url.port || audio) &&
      !url.hash,
    "HOST",
    "请求地址应为标准 HTTPS URL。",
  );
  const bili = url.hostname === "api.bilibili.com";
  const model = url.origin === "https://api.deepseek.com";
  const shared = url.origin === DEFAULT_SHARED_URL;
  const cdn = url.origin === DEFAULT_CDN_URL;
  const subtitle = url.hostname.endsWith(".hdslb.com") && url.pathname.startsWith("/bfs/");
  if (audio) {
    audioUrl(url.href);
  }
  assert(
    isAllowedStandardPath(url, { bili, model, shared, cdn }) || subtitle || audio,
    "HOST",
    "请求应发往 B站字幕、DeepSeek 或内置共享缓存接口。",
  );
  return { url, bili, model, shared, cdn, audio };
}

function buildValidatedHeaders(
  options: RequestInit,
  target: AllowedTargetInfo,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (target.audio) {
    headers.Referer = "https://www.bilibili.com/";
  }
  for (const [name, value] of new Headers(options.headers).entries()) {
    assert(
      ["accept", "content-type", "idempotency-key"].includes(name) ||
        (name === "range" && target.audio && /^bytes=\d+-\d+$/.test(value)) ||
        (name === "authorization" && (target.model || target.shared)) ||
        (["x-api-key", "anthropic-version"].includes(name) && target.model),
      "HEADERS",
      "请求头超出接口授权范围。",
    );
    headers[name] = value;
  }
  return headers;
}

function decodeResponseBytes(response: GMXmlHttpRequestResponse): Uint8Array {
  const rawBody = response.response;
  if (
    rawBody &&
    typeof rawBody === "object" &&
    "byteLength" in rawBody &&
    typeof (rawBody as ArrayBufferLike).byteLength === "number" &&
    (rawBody as ArrayBufferLike).byteLength > 0
  ) {
    return ArrayBuffer.isView(rawBody)
      ? new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
      : new Uint8Array(rawBody as ArrayBufferLike);
  }
  if (typeof rawBody === "string" && rawBody.length > 0) {
    return new TextEncoder().encode(rawBody);
  }
  if (typeof response.responseText === "string" && response.responseText.length > 0) {
    return new TextEncoder().encode(response.responseText);
  }
  return new Uint8Array(0);
}

function toFetchResponse(response: GMXmlHttpRequestResponse, url: URL, audio: boolean): Response {
  assert(
    new URL(response.finalUrl || url.href).href === url.href,
    "REDIRECT",
    "接口地址发生跳转，请核对服务配置。",
  );
  assert(response.status >= 200 && response.status <= 599, "NETWORK", "网络响应状态异常。");
  const bytes = decodeResponseBytes(response);
  assert(
    bytes.byteLength <= (audio ? ASR_MAX_AUDIO_BYTES : MAX_BYTES),
    "TOO_LARGE",
    "响应超出大小限制。",
  );
  const responseHeaders: Record<string, string> = {};
  if (typeof response.responseHeaders === "string") {
    for (const [headerName, outputName] of [
      ["content-type", "Content-Type"],
      ["content-range", "Content-Range"],
      ["content-length", "Content-Length"],
    ] as const) {
      const match = response.responseHeaders.match(
        new RegExp(`^${headerName}:\\s*([^\\r\\n]+)`, "im"),
      );
      if (match) {
        responseHeaders[outputName] = match[1].trim();
      }
    }
  }
  const body = [204, 205, 304].includes(response.status) ? null : (bytes as BodyInit);
  return new Response(body, { status: response.status, headers: responseHeaders });
}

function prepareRequestData(
  body: BodyInit | null | undefined,
  contentType?: string,
): string | Blob | ArrayBuffer | FormData | undefined {
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const part = ArrayBuffer.isView(body)
      ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      : body;
    return new Blob([part as BlobPart], { type: contentType || "application/octet-stream" });
  }
  return body as string | Blob | FormData | undefined;
}

// GM requests run in Tampermonkey's background context. Keep cookies and bearer
// credentials on separate destinations and stop redirects before they are sent.
export function createGMFetch(
  gm: GMApi,
  getGateway: () => Promise<GatewayTargetConfig> = async () => null,
): GMFetcher {
  const active = new Set<() => void>();
  let disposed = false;

  const dispatch = (
    input: string,
    options: RequestInit,
    gateway: GatewayTargetConfig,
  ): Promise<Response> => {
    if (disposed) {
      throw new DOMException("页面任务已结束，请刷新后重试。", "AbortError");
    }
    const target = allowedTarget(input, gateway);
    const method = options.method || "GET";
    const expectPost =
      (target.model && !target.url.pathname.endsWith("/models")) ||
      SHARED_POST_PATHS.includes(target.url.pathname);
    assert(method === (expectPost ? "POST" : "GET"), "METHOD", "请求方法与接口不匹配。");
    const headers = buildValidatedHeaders(options, target);

    return new Promise<Response>((resolve, reject) => {
      let request: GMXmlHttpRequestControl | undefined;
      let finished = false;
      const finish = (error: unknown, value?: Response): void => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        active.delete(cancel);
        options.signal?.removeEventListener("abort", abort);
        if (error) {
          reject(error);
        } else if (value) {
          resolve(value);
        }
      };
      const cancel = (reason: unknown = new DOMException("请求已停止。", "AbortError")): void => {
        finish(reason);
        request?.abort?.();
      };
      const abort = (): void => cancel(options.signal?.reason);
      // Chrome's GM fetch mode ignores details.timeout; use our own abort timer.
      // Model requests rely on per-protocol AbortSignal timeouts (up to 120s for reasoning models).
      const timeoutMs = target.audio ? 180000 : target.model ? 125000 : 30000;
      const timer = setTimeout(
        () => cancel(new DOMException("请求超时。", "TimeoutError")),
        timeoutMs,
      );
      if (options.signal?.aborted) {
        abort();
        return;
      }
      active.add(cancel);
      options.signal?.addEventListener("abort", abort, { once: true });
      try {
        request = gm.xmlHttpRequest({
          url: target.url.href,
          method,
          headers,
          data: prepareRequestData(options.body, headers["content-type"]),
          responseType: "arraybuffer",
          redirect: "error",
          anonymous: !(target.bili && options.credentials === "include"),
        });
        request.then(
          (response) => {
            if (finished) {
              return;
            }
            try {
              finish(null, toFetchResponse(response, target.url, target.audio));
            } catch (error) {
              finish(error);
            }
          },
          () => finish(new AppError("NETWORK", "接口连接未完成，请检查油猴网络权限后重试。")),
        );
      } catch {
        finish(new AppError("NETWORK", "油猴网络请求启动失败，请检查脚本权限。"));
      }
    });
  };

  const fetcher = ((
    input: string | URL | Request,
    options: RequestInit = {},
  ): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const target = new URL(urlStr);
    if (
      target.origin !== "https://api.deepseek.com" &&
      /\/(chat\/completions|responses|messages|models|audio\/transcriptions)$/.test(target.pathname)
    ) {
      return Promise.resolve(getGateway()).then((config) => dispatch(urlStr, options, config));
    }
    return dispatch(urlStr, options, null);
  }) as GMFetcher;

  fetcher.dispose = (): void => {
    disposed = true;
    for (const cancel of [...active]) {
      cancel();
    }
  };
  return fetcher;
}
