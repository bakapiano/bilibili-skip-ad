import { AppError, assert } from "./core.js";

interface PendingAsrTask {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  progress: (text: string) => void;
}

export class OffscreenAsr {
  pending: Map<string, PendingAsrTask>;
  readyWaiters: Set<() => void>;
  pingTimeoutMs: number;
  pingInitialDelayMs: number;
  pingMaxDelayMs: number;
  creating: Promise<void> | null;
  starting: boolean;

  constructor({
    pingTimeoutMs = 3000,
    pingInitialDelayMs = 50,
    pingMaxDelayMs = 100,
  }: {
    pingTimeoutMs?: number;
    pingInitialDelayMs?: number;
    pingMaxDelayMs?: number;
  } = {}) {
    this.pending = new Map();
    this.readyWaiters = new Set();
    this.pingTimeoutMs = pingTimeoutMs;
    this.pingInitialDelayMs = pingInitialDelayMs;
    this.pingMaxDelayMs = pingMaxDelayMs;
    this.creating = null;
    this.starting = false;
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.url !== chrome.runtime.getURL("offscreen.html")
      ) {
        return;
      }
      if (message?.type === "ASR_READY") {
        for (const notify of [...this.readyWaiters]) {
          notify();
        }
        return;
      }
      if (message?.type !== "ASR_EVENT") {
        return;
      }
      const task = this.pending.get(message.id);
      if (!task) {
        return;
      }
      if (message.progress) {
        task.progress(message.progress);
      }
      if (message.done) {
        clearTimeout(task.timer);
        this.pending.delete(message.id);
        if (message.error) {
          task.reject(new AppError("ASR", message.error));
        } else {
          task.resolve(message.result);
        }
      }
    });
  }

  async pingOffscreen(): Promise<boolean> {
    try {
      const response = await chrome.runtime.sendMessage({ type: "ASR_PING" });
      return response?.ok === true;
    } catch {
      return false;
    }
  }

  async waitForOffscreenReady(): Promise<void> {
    const deadline = Date.now() + this.pingTimeoutMs;
    let delay = this.pingInitialDelayMs;
    let readySignaled = false;
    let wake: (() => void) | null = null;
    const onReady = () => {
      readySignaled = true;
      wake?.();
    };
    this.readyWaiters.add(onReady);
    try {
      while (true) {
        if (await this.pingOffscreen()) {
          return;
        }
        if (readySignaled) {
          readySignaled = false;
          if (await this.pingOffscreen()) {
            return;
          }
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new AppError("ASR", "语音后台启动失败，请重新加载扩展。");
        }
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            wake = null;
            resolve();
          };
          const timer = setTimeout(finish, Math.min(delay, remaining));
          wake = finish;
        });
        delay = Math.min(this.pingMaxDelayMs, Math.round(delay * 1.5));
      }
    } finally {
      this.readyWaiters.delete(onReady);
    }
  }

  async ensure(): Promise<void> {
    if (!this.creating) {
      this.creating = (async () => {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: [1801],
          addRules: [
            {
              id: 1801,
              priority: 1,
              action: {
                type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
                requestHeaders: [
                  {
                    header: "Referer",
                    operation: "set" as chrome.declarativeNetRequest.HeaderOperation,
                    value: "https://www.bilibili.com/",
                  },
                ],
              },
              condition: {
                requestDomains: ["bilivideo.com", "bilivideo.cn", "hdslb.com"],
                initiatorDomains: [chrome.runtime.id],
                resourceTypes: ["xmlhttprequest" as chrome.declarativeNetRequest.ResourceType],
              },
            },
          ],
        });
        const contexts = await chrome.runtime.getContexts({
          contextTypes: ["OFFSCREEN_DOCUMENT" as chrome.runtime.ContextType],
          documentUrls: [chrome.runtime.getURL("offscreen.html")],
        });
        if (!contexts.length) {
          await chrome.offscreen.createDocument({
            url: "offscreen.html",
            reasons: ["WORKERS", "BLOBS"] as chrome.offscreen.Reason[],
            justification: "本地音频解码与CPU语音识别Worker池",
          });
        }
        await this.waitForOffscreenReady();
      })().finally(() => {
        this.creating = null;
      });
    }
    return this.creating;
  }

  async transcribe(
    video: unknown,
    track: unknown,
    concurrency: number,
    progress: (text: string) => void,
    ...extra: [
      source?: string,
      apiOptions?: { config?: unknown; apiKey?: string; signal?: AbortSignal | null } | null,
    ]
  ) {
    const source = extra[0] ?? "biliskip";
    const apiOptions = extra[1] ?? null;
    assert(!this.pending.size && !this.starting, "BUSY", "语音转写正在处理另一个视频。");
    this.starting = true;
    try {
      await this.ensure();
    } finally {
      this.starting = false;
    }
    const id = crypto.randomUUID();
    const signal = apiOptions?.signal || null;
    const wireApiOptions = apiOptions?.config
      ? { config: apiOptions.config, apiKey: apiOptions.apiKey || "" }
      : null;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        const task = this.pending.get(id);
        if (!task) {
          return;
        }
        clearTimeout(task.timer);
        this.pending.delete(id);
        cleanup();
        chrome.runtime.sendMessage({ type: "ASR_CANCEL", id }).catch(() => {});
        reject(
          new AppError(
            "ASR_CANCELLED",
            wireApiOptions ? "API 语音转写已停止。" : "本地语音转写已停止。",
          ),
        );
      };
      if (signal?.aborted) {
        reject(
          new AppError(
            "ASR_CANCELLED",
            wireApiOptions ? "API 语音转写已停止。" : "本地语音转写已停止。",
          ),
        );
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new AppError("ASR_TIMEOUT", "语音转写超过20分钟，请降低并发后重试。"));
        chrome.runtime.sendMessage({ type: "ASR_CANCEL", id }).catch(() => {});
      }, 1200000);
      this.pending.set(id, {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timer,
        progress,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      chrome.runtime
        .sendMessage({
          type: "ASR_RUN",
          id,
          video,
          track,
          concurrency,
          source,
          ...(wireApiOptions ? { apiOptions: wireApiOptions } : {}),
        })
        .catch(() => {
          clearTimeout(timer);
          this.pending.delete(id);
          cleanup();
          reject(new AppError("ASR", "语音后台启动失败，请重新加载扩展。"));
        });
    });
  }
}
