import { ASR_MODEL, allowedModelDownload, modelDownloadTarget } from "../../core/asr-config.js";
import { AppError, assert } from "../../core/core.js";
import type { GMApi, GMXmlHttpRequestControl } from "../../types/globals.js";

export interface ModelFetchOptions extends RequestInit {
  signal?: AbortSignal | null;
  onDownloadProgress?: (loaded: number) => void;
}

export function createModelFetch(
  gm: GMApi,
): (input: string | URL | Request, options?: ModelFetchOptions) => Promise<Response> {
  return (input: string | URL | Request, options: ModelFetchOptions = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const source = modelDownloadTarget(url);
    assert(source, "HOST", "模型地址应匹配内置下载源快照。");
    return new Promise<Response>((resolve, reject) => {
      let request: GMXmlHttpRequestControl | undefined;
      let finished = false;
      const finish = (error: unknown, response?: Response): void => {
        if (finished) {
          return;
        }
        finished = true;
        options.signal?.removeEventListener("abort", abort);
        if (error) {
          reject(error);
        } else if (response) {
          resolve(response);
        }
      };
      const abort = (): void => {
        finish(new AppError("ASR_CANCELLED", "模型下载已停止。"));
        request?.abort?.();
      };
      if (options.signal?.aborted) {
        abort();
        return;
      }
      options.signal?.addEventListener("abort", abort, { once: true });
      try {
        request = gm.xmlHttpRequest({
          url,
          method: "GET",
          anonymous: true,
          responseType: "arraybuffer",
          redirect: source.allowRedirect ? "follow" : "error",
          onprogress: (event) => {
            if (finished) {
              return;
            }
            if (event.loaded > ASR_MODEL.bytes) {
              finish(new AppError("TOO_LARGE", "模型文件超过预期体积。"));
              request?.abort?.();
              return;
            }
            options.onDownloadProgress?.(event.loaded);
          },
        });
        request.then(
          (response) => {
            if (finished) {
              return;
            }
            try {
              assert(
                allowedModelDownload(response.finalUrl || url, source),
                "HOST",
                "模型下载跳转域名异常。",
              );
              const body = response.response as ArrayBuffer;
              assert(body.byteLength <= ASR_MODEL.bytes, "TOO_LARGE", "模型文件超过预期体积。");
              finish(null, new Response(body, { status: response.status }));
            } catch (error) {
              finish(error);
            }
          },
          () => finish(new AppError("ASR_MODEL", "模型下载失败，请检查网络后重试。")),
        );
      } catch {
        finish(new AppError("ASR_MODEL", "模型请求启动失败，请检查油猴网络权限。"));
      }
    });
  };
}
