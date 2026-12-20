export const ASR_VERSION = "sensevoice-int8-1.12.20-vad-04-12-cues-v2";
export const ASR_PROVIDERS = Object.freeze(["local", "api"]);
export const ASR_API_PROTOCOLS = Object.freeze(["openai_audio", "chat_audio"]);
const ASR_MODEL_PATH =
  "/models/sensevoice-small-int8/c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51.onnx";

export interface AsrModelDescriptor {
  url: string;
  cdnUrl?: string;
  legacyUrl?: string;
  fallbackUrls?: readonly string[];
  bytes: number;
  sha256: string;
}

export const ASR_MODEL: AsrModelDescriptor = Object.freeze({
  url: `https://biliskipad.bakapiano.com${ASR_MODEL_PATH}`,
  cdnUrl: `https://cdn.biliskipad.bakapiano.com${ASR_MODEL_PATH}`,
  // Read-only key for migrating a previously downloaded browser cache.
  legacyUrl:
    "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
  bytes: 239233841,
  sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
});
const HF_MIRROR_URL = ASR_MODEL.legacyUrl!.replace(
  "https://huggingface.co/",
  "https://hf-mirror.com/",
);
export const ASR_MAX_AUDIO_BYTES = 64 * 1024 * 1024;
export const ASR_MODEL_SOURCES = Object.freeze([
  {
    id: "biliskip",
    label: "BiliSkip 本站",
    url: ASR_MODEL.cdnUrl!,
    fallbackUrls: Object.freeze([HF_MIRROR_URL, ASR_MODEL.url]),
    origins: [] as string[],
  },
  {
    id: "hf-mirror",
    label: "HF-Mirror 镜像",
    url: HF_MIRROR_URL,
    origins: ["https://hf-mirror.com/*", "https://*.hf.co/*", "https://*.huggingface.co/*"],
  },
  {
    id: "huggingface",
    label: "Hugging Face 原站",
    url: ASR_MODEL.legacyUrl!,
    origins: ["https://huggingface.co/*", "https://*.hf.co/*", "https://*.huggingface.co/*"],
  },
]);

export function modelSource(id: string) {
  return ASR_MODEL_SOURCES.find((source) => source.id === id);
}

export interface ModelDownloadCandidate {
  id: string;
  label: string;
  url: string;
  allowRedirect: boolean;
  fallbackUrls?: readonly string[];
}

export function modelDownloadCandidates(
  sourceId: string,
  model: AsrModelDescriptor = ASR_MODEL,
): ModelDownloadCandidate[] | null {
  const selected = modelSource(sourceId);
  if (!selected) {
    return null;
  }
  if (model === ASR_MODEL) {
    if (selected.id === "biliskip") {
      return [
        {
          id: "biliskip",
          label: "BiliSkip 加速节点",
          url: ASR_MODEL.cdnUrl!,
          allowRedirect: false,
        },
        { id: "hf-mirror", label: "HF-Mirror 镜像", url: HF_MIRROR_URL, allowRedirect: true },
        { id: "biliskip", label: "BiliSkip 源站", url: ASR_MODEL.url, allowRedirect: false },
      ];
    }
    return [{ id: selected.id, label: selected.label, url: selected.url, allowRedirect: true }];
  }
  if (selected.id === "biliskip" && model.cdnUrl) {
    const extras = (model.fallbackUrls || []).map((url) => ({
      id: "hf-mirror",
      label: "备用镜像",
      url,
      allowRedirect: true,
    }));
    return [
      { id: "biliskip", label: "BiliSkip 加速节点", url: model.cdnUrl, allowRedirect: false },
      ...extras,
      { id: "biliskip", label: "BiliSkip 源站", url: model.url, allowRedirect: false },
    ];
  }
  return [
    {
      id: selected.id,
      label: selected.label,
      url: model.url,
      allowRedirect: selected.id !== "biliskip",
    },
  ];
}

export function modelDownloadTarget(url: string) {
  if (url === ASR_MODEL.cdnUrl || url === ASR_MODEL.url) {
    return { id: "biliskip", url, allowRedirect: false };
  }
  const matched = ASR_MODEL_SOURCES.find((item) => item.id !== "biliskip" && item.url === url);
  if (matched) {
    return { id: matched.id, url: matched.url, allowRedirect: true };
  }
  return null;
}

export function allowedModelDownload(
  value: string,
  source: { id: string; url: string; fallbackUrls?: readonly string[]; allowRedirect?: boolean },
): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) {
      return false;
    }
    if (url.href === source.url || source.fallbackUrls?.includes(url.href)) {
      return true;
    }
    const allowHf =
      typeof source.allowRedirect === "boolean" ? source.allowRedirect : source.id !== "biliskip";
    return allowHf && (url.hostname.endsWith(".hf.co") || url.hostname.endsWith(".huggingface.co"));
  } catch {
    return false;
  }
}

export const ASR_MAX_SECONDS = 3600;

export function exemptVideo(
  video: { duration: number },
  settings: { shortVideoExempt?: boolean; shortVideoMinutes?: number },
): boolean {
  return Boolean(
    settings.shortVideoExempt && video.duration < (settings.shortVideoMinutes || 0) * 60,
  );
}
