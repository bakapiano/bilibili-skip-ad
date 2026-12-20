import { gatewayBase, validGatewayModel } from "./gateway.js";

export interface AsrApiConfig {
  base: string;
  model: string;
  protocol: "openai_audio" | "chat_audio";
  noKey: boolean;
}

export const ASR_API_PRESETS = Object.freeze([
  {
    id: "dashscope",
    label: "阿里百炼",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "chat_audio",
    defaultModel: "qwen3-asr-flash",
    noKey: false,
  },
  {
    id: "vllm",
    label: "本地 vLLM",
    url: "http://127.0.0.1:8000/v1",
    protocol: "openai_audio",
    defaultModel: "Qwen/Qwen3-ASR-0.6B",
    noKey: true,
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    url: "https://api.siliconflow.cn/v1",
    protocol: "openai_audio",
    defaultModel: "FunAudioLLM/SenseVoiceSmall",
    noKey: false,
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    url: "https://open.bigmodel.cn/api/paas/v4",
    protocol: "openai_audio",
    defaultModel: "glm-asr-2512",
    noKey: false,
  },
  {
    id: "groq",
    label: "Groq",
    url: "https://api.groq.com/openai/v1",
    protocol: "openai_audio",
    defaultModel: "whisper-large-v3-turbo",
    noKey: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    protocol: "openai_audio",
    defaultModel: "gpt-4o-mini-transcribe",
    noKey: false,
  },
  {
    id: "speaches",
    label: "Speaches",
    url: "http://127.0.0.1:8000/v1",
    protocol: "openai_audio",
    defaultModel: "Systran/faster-whisper-large-v3",
    noKey: true,
  },
  {
    id: "whispercpp",
    label: "whisper.cpp",
    url: "http://127.0.0.1:8080/v1",
    protocol: "openai_audio",
    defaultModel: "whisper-1",
    noKey: true,
  },
]);

const ASR_MODEL_PATTERN = /asr|whisper|sensevoice|transcribe|audio|speech|stt/i;

export function asrApiConfig(
  settings: Record<string, unknown> | null | undefined,
): AsrApiConfig | null {
  if (settings?.asrProvider !== "api" || !settings.asrApiUrl) {
    return null;
  }
  const base = gatewayBase(settings.asrApiUrl);
  const model = (settings.asrApiModel as string) || "";
  if (model !== "" && !validGatewayModel(model)) {
    throw new Error("请填写有效的语音转写模型 ID。");
  }
  const protocol = settings.asrApiProtocol === "chat_audio" ? "chat_audio" : "openai_audio";
  const noKey = Boolean(settings.asrApiNoKey);
  return { base, model, protocol, noKey };
}

export function sortAsrModels(models: string[]): string[] {
  if (!Array.isArray(models)) {
    return [];
  }
  const prioritized: string[] = [];
  const rest: string[] = [];
  for (const id of models) {
    if (ASR_MODEL_PATTERN.test(String(id))) {
      prioritized.push(id);
    } else {
      rest.push(id);
    }
  }
  return [...prioritized, ...rest];
}

export const OPENAI_AUDIO_FORMATS = ["verbose_json", "json", ""] as const;
const CHAT_AUDIO_FORMAT_COUNT = 2;
const MAX_FORMAT_CACHE_ENTRIES = 64;
const openAiFormatCache = new Map<string, number>();
const chatAudioFormatCache = new Map<string, number>();

function formatCacheKey(base: string, model: string): string {
  return `${base}\0${model}`;
}

function getCachedIndex(
  cache: Map<string, number>,
  base: string,
  model: string,
  maxIndex: number,
): number {
  const key = formatCacheKey(base, model);
  if (!cache.has(key)) {
    return 0;
  }
  const index = cache.get(key)!;
  // Refresh recency for simple LRU eviction.
  cache.delete(key);
  cache.set(key, index);
  return Math.max(0, Math.min(maxIndex, index));
}

function setCachedIndex(
  cache: Map<string, number>,
  base: string,
  model: string,
  index: number,
  maxIndex: number,
): void {
  const key = formatCacheKey(base, model);
  const clamped = Math.max(0, Math.min(maxIndex, index));
  cache.delete(key);
  cache.set(key, clamped);
  while (cache.size > MAX_FORMAT_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
}

export function getCachedFormatIndex(base: string, model: string): number {
  return getCachedIndex(openAiFormatCache, base, model, OPENAI_AUDIO_FORMATS.length - 1);
}

export function setCachedFormatIndex(base: string, model: string, index: number): void {
  setCachedIndex(openAiFormatCache, base, model, index, OPENAI_AUDIO_FORMATS.length - 1);
}

export function getCachedChatAudioIndex(base: string, model: string): number {
  return getCachedIndex(chatAudioFormatCache, base, model, CHAT_AUDIO_FORMAT_COUNT - 1);
}

export function setCachedChatAudioIndex(base: string, model: string, index: number): void {
  setCachedIndex(chatAudioFormatCache, base, model, index, CHAT_AUDIO_FORMAT_COUNT - 1);
}

export async function readErrorText(response: Response, timeoutMs = 3000): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const readTask = (async () => {
      const reader = response.body?.getReader();
      if (!reader) {
        return new TextDecoder().decode(
          new Uint8Array(await response.arrayBuffer()).slice(0, 16384),
        );
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < 16384) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
      await reader.cancel().catch(() => {});
      const out = new Uint8Array(Math.min(total, 16384));
      let offset = 0;
      for (const chunk of chunks) {
        const take = Math.min(chunk.byteLength, out.byteLength - offset);
        out.set(chunk.subarray(0, take), offset);
        offset += take;
        if (offset >= out.byteLength) {
          break;
        }
      }
      return new TextDecoder().decode(out);
    })();
    return await Promise.race([
      readTask,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(""), timeoutMs);
      }),
    ]);
  } catch {
    return "";
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
