import { AsrEngine } from "../../core/asr/engine.js";

const engine = new AsrEngine();
let active: string | null = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("background.js")) {
    return false;
  }
  if (message?.type === "ASR_PING") {
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === "ASR_CANCEL" && message.id === active) {
    engine.close();
    return false;
  }
  if (message?.type !== "ASR_RUN") {
    return false;
  }
  const send = (data: Record<string, unknown>) =>
    chrome.runtime.sendMessage({ type: "ASR_EVENT", id: message.id, ...data }).catch(() => {});
  if (active) {
    void send({ done: true, error: "另一个本地转写任务仍在运行，请完成后重试。" });
    return false;
  }
  active = message.id as string;
  let latest = message.apiOptions?.config ? "正在通过 API 转写…" : "正在本地转写…";
  const heartbeat = setInterval(() => void send({ progress: latest }), 10000);
  engine
    .transcribe(
      message.video,
      message.track,
      message.concurrency,
      (progress) => {
        latest = progress;
        void send({ progress });
      },
      message.source,
      message.apiOptions || null,
    )
    .then(
      (result) => send({ done: true, result }),
      (error: { message?: string }) => send({ done: true, error: error.message }),
    )
    .finally(() => {
      clearInterval(heartbeat);
      active = null;
    });
  return false;
});

chrome.runtime.sendMessage({ type: "ASR_READY" }).catch(() => {});
