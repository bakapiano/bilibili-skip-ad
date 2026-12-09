import { DEFAULT_CDN_URL, DEFAULT_SHARED_URL, MAX_BYTES } from "../extension/lib/constants.js";
import { AppError, assert } from "../extension/lib/core.js";
import { audioUrl } from "../extension/lib/audio.js";
import { gatewayBase } from "../extension/lib/gateway.js";
import { ASR_MAX_AUDIO_BYTES } from "../extension/lib/asr-config.js";

const V2_SKIP_PATH = /^\/v2\/skip\/[a-f0-9]{4}$/;
const GATEWAY_PATHS = ["/models", "/chat/completions", "/responses", "/messages"];
const ASR_API_PATHS = ["/models", "/audio/transcriptions", "/chat/completions"];

function unpackGatewayTargets(targetConfig) {
  if (!targetConfig) {
    return { gateway: null, asrApi: null };
  }
  if (Object.hasOwn(targetConfig, "gateway") || Object.hasOwn(targetConfig, "asrApi")) {
    return { gateway: targetConfig.gateway || null, asrApi: targetConfig.asrApi || null };
  }
  return { gateway: targetConfig, asrApi: null };
}

export function allowedTarget(input, targetConfig = null) {
  const url = new URL(input);
  const { gateway, asrApi } = unpackGatewayTargets(targetConfig);
  if (gateway?.base) {
    const allowed = gateway.directoryOnly
      ? ["/models"]
      : Array.isArray(gateway.paths)
        ? gateway.paths.filter((suffix) => GATEWAY_PATHS.includes(suffix))
        : GATEWAY_PATHS;
    if (allowed.some((suffix) => url.href === gatewayBase(gateway.base) + suffix)) {
      return { url, bili: false, shared: false, cdn: false, model: true, audio: false };
    }
  }
  if (asrApi?.base) {
    const allowed = asrApi.directoryOnly
      ? ["/models"]
      : Array.isArray(asrApi.paths)
        ? asrApi.paths.filter((suffix) => ASR_API_PATHS.includes(suffix))
        : ASR_API_PATHS;
    if (allowed.some((suffix) => url.href === gatewayBase(asrApi.base) + suffix)) {
      return {
        url,
        bili: false,
        shared: false,
        cdn: false,
        model: true,
        asrApi: true,
        audio: false,
      };
    }
  }
  assert(
    url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash,
    "HOST",
    "请求地址应为标准 HTTPS URL。",
  );
  const bili = url.hostname === "api.bilibili.com";
  const model = url.origin === "https://api.deepseek.com";
  const shared = url.origin === DEFAULT_SHARED_URL;
  const cdn = url.origin === DEFAULT_CDN_URL;
  const subtitle = url.hostname.endsWith(".hdslb.com") && url.pathname.startsWith("/bfs/");
  const audio = /\.(bilivideo\.com|bilivideo\.cn)$/.test(url.hostname);
  if (audio) {
    audioUrl(url.href);
  }
  assert(
    (bili &&
      [
        "/x/web-interface/view",
        "/x/player/wbi/v2",
        "/x/v2/subtitle/web/view",
        "/x/player/playurl",
      ].includes(url.pathname)) ||
      (model && url.pathname === "/chat/completions") ||
      (shared &&
        ([
          "/v1/segments",
          "/v1/candidates",
          "/v1/transcripts",
          "/v2/segments",
          "/v2/feedback",
        ].includes(url.pathname) ||
          (V2_SKIP_PATH.test(url.pathname) && !url.search))) ||
      (cdn && V2_SKIP_PATH.test(url.pathname) && !url.search) ||
      subtitle ||
      audio,
    "HOST",
    "请求应发往 B站字幕、DeepSeek 或内置共享缓存接口。",
  );
  return { url, bili, model, shared, cdn, audio };
}

// GM requests run in Tampermonkey's background context. Keep cookies and bearer
// credentials on separate destinations and stop redirects before they are sent.
export function createGMFetch(gm, getGateway = async () => null) {
  const active = new Set();
  let disposed = false;
  const dispatch = (input, options, gateway) => {
    if (disposed) {
      throw new DOMException("页面任务已结束，请刷新后重试。", "AbortError");
    }
    const { url, bili, model, shared, audio } = allowedTarget(input, gateway);
    const method = options.method || "GET";
    assert(
      method ===
        ((model && !url.pathname.endsWith("/models")) ||
        ["/v1/candidates", "/v1/transcripts", "/v2/segments", "/v2/feedback"].includes(url.pathname)
          ? "POST"
          : "GET"),
      "METHOD",
      "请求方法与接口不匹配。",
    );
    const headers = {};
    if (audio) {
      headers.Referer = "https://www.bilibili.com/";
    }
    for (const [name, value] of new Headers(options.headers).entries()) {
      assert(
        ["accept", "content-type", "idempotency-key"].includes(name) ||
          (name === "authorization" && (model || shared)) ||
          (["x-api-key", "anthropic-version"].includes(name) && model),
        "HEADERS",
        "请求头超出接口授权范围。",
      );
      headers[name] = value;
    }
    return new Promise((resolve, reject) => {
      let request;
      let finished = false;
      const finish = (error, value) => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        active.delete(cancel);
        options.signal?.removeEventListener("abort", abort);
        if (error) {
          reject(error);
        } else {
          resolve(value);
        }
      };
      const cancel = (reason = new DOMException("请求已停止。", "AbortError")) => {
        finish(reason);
        request?.abort();
      };
      const abort = () => cancel(options.signal.reason);
      // Chrome's GM fetch mode ignores details.timeout; use our own abort timer.
      // Model requests rely on per-protocol AbortSignal timeouts (up to 120s for reasoning models).
      const timer = setTimeout(
        () => cancel(new DOMException("请求超时。", "TimeoutError")),
        audio ? 180000 : model ? 125000 : 30000,
      );
      if (options.signal?.aborted) {
        abort();
        return;
      }
      active.add(cancel);
      options.signal?.addEventListener("abort", abort, { once: true });
      const requestData =
        options.body instanceof ArrayBuffer || ArrayBuffer.isView(options.body)
          ? new Blob([options.body], {
              type: headers["content-type"] || "application/octet-stream",
            })
          : options.body;
      try {
        request = gm.xmlHttpRequest({
          url: url.href,
          method,
          headers,
          data: requestData,
          responseType: "arraybuffer",
          redirect: "error",
          anonymous: !(bili && options.credentials === "include"),
        });
        request.then(
          (response) => {
            if (finished) {
              return;
            }
            try {
              assert(
                new URL(response.finalUrl || url.href).href === url.href,
                "REDIRECT",
                "接口地址发生跳转，请核对服务配置。",
              );
              assert(
                response.status >= 200 && response.status <= 599,
                "NETWORK",
                "网络响应状态异常。",
              );
              const rawBody = response.response;
              let bytes;
              if (rawBody && typeof rawBody.byteLength === "number" && rawBody.byteLength > 0) {
                bytes = ArrayBuffer.isView(rawBody)
                  ? new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
                  : new Uint8Array(rawBody);
              } else if (typeof rawBody === "string" && rawBody.length > 0) {
                bytes = new TextEncoder().encode(rawBody);
              } else if (
                typeof response.responseText === "string" &&
                response.responseText.length > 0
              ) {
                bytes = new TextEncoder().encode(response.responseText);
              } else {
                bytes = new Uint8Array(0);
              }
              assert(
                bytes.byteLength <= (audio ? ASR_MAX_AUDIO_BYTES : MAX_BYTES),
                "TOO_LARGE",
                "响应超出大小限制。",
              );
              const responseHeaders = {};
              if (typeof response.responseHeaders === "string") {
                const match = response.responseHeaders.match(/^content-type:\s*([^\r\n]+)/im);
                if (match) {
                  responseHeaders["Content-Type"] = match[1].trim();
                }
              }
              finish(
                null,
                new Response([204, 205, 304].includes(response.status) ? null : bytes, {
                  status: response.status,
                  headers: responseHeaders,
                }),
              );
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
  const fetcher = (input, options = {}) => {
    const target = new URL(input);
    if (
      target.origin !== "https://api.deepseek.com" &&
      /\/(chat\/completions|responses|messages|models|audio\/transcriptions)$/.test(target.pathname)
    ) {
      return Promise.resolve(getGateway()).then((config) => dispatch(input, options, config));
    }
    return dispatch(input, options, null);
  };
  fetcher.dispose = () => {
    disposed = true;
    for (const cancel of [...active]) {
      cancel();
    }
  };
  return fetcher;
}
