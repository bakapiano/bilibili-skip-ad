import { DEFAULT_SETTINGS, DEFAULT_SHARED_URL, SETTINGS_VERSION, PRICING } from "./constants.js";
import { ASR_API_PROTOCOLS, ASR_PROVIDERS, modelSource } from "./asr-config.js";
import { validatePetSettings } from "./pet-config.js";
import { validateShortcutSettings } from "./shortcuts.js";
import { selectUsagePrice } from "./pricing.js";
import { bsbOrigin, DEFAULT_BSB_SERVER, validBsbUserId } from "./bsb.js";
import {
  GATEWAY_ENDPOINTS,
  GATEWAY_PROTOCOLS,
  gatewayBase,
  gatewayConfig,
  validGatewayModel,
} from "./gateway.js";
import { AppError, assert, isNumber } from "./core.js";

export function sharedOrigin(value: unknown): string {
  if (!value) {
    return "";
  }
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    throw new AppError("SETTINGS", "共享服务地址应为 HTTPS 公开域名。");
  }
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      ["", "/"].includes(url.pathname) &&
      !url.port &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) &&
      !/^(?:\d+\.)+\d+$/.test(url.hostname) &&
      !/\.(local|localhost|internal)$/i.test(url.hostname),
    "SETTINGS",
    "请填写 HTTPS 公开域名根地址，例如 https://cache.example.com。",
  );
  return url.origin;
}

export function migrateSharedSettings(input: Record<string, unknown> = {}, version = 0) {
  if (version >= SETTINGS_VERSION || input.sharedBaseUrl) {
    return validateSettings(input);
  }
  return validateSettings({
    ...input,
    sharedBaseUrl: DEFAULT_SHARED_URL,
    sharedRead: true,
    sharedUpload: true,
  });
}

function validateGatewayAndAsrFields(settings: Record<string, unknown>) {
  assert(
    ["auto", "light", "dark"].includes(settings.theme as string),
    "SETTINGS",
    "界面外观设置异常。",
  );
  assert(
    ["deepseek", "compatible"].includes(settings.modelProvider as string),
    "SETTINGS",
    "模型来源异常。",
  );
  assert(
    GATEWAY_PROTOCOLS.includes(settings.gatewayProtocol as string),
    "SETTINGS",
    "接口协议设置异常。",
  );
  assert(
    GATEWAY_ENDPOINTS.includes(settings.gatewayEndpoint as string),
    "SETTINGS",
    "接口路径设置异常。",
  );
  assert(
    ASR_PROVIDERS.includes(settings.asrProvider as string),
    "SETTINGS",
    "语音转写方式设置异常。",
  );
  assert(
    ASR_API_PROTOCOLS.includes(settings.asrApiProtocol as string),
    "SETTINGS",
    "语音转写协议设置异常。",
  );
  assert(typeof settings.gatewayUrl === "string", "SETTINGS", "网关地址格式异常。");
  assert(typeof settings.gatewayModel === "string", "SETTINGS", "网关模型格式异常。");
  assert(typeof settings.asrApiUrl === "string", "SETTINGS", "语音转写接口地址格式异常。");
  assert(typeof settings.asrApiModel === "string", "SETTINGS", "语音转写模型格式异常。");
  try {
    if (settings.gatewayUrl) {
      settings.gatewayUrl = gatewayBase(settings.gatewayUrl);
    }
    if (settings.gatewayModel) {
      assert(validGatewayModel(settings.gatewayModel), "SETTINGS", "网关模型 ID 格式异常。");
    }
    const gateway = gatewayConfig(settings);
    if (gateway) {
      settings.gatewayUrl = gateway.base;
    }
    if (settings.asrApiUrl) {
      settings.asrApiUrl = gatewayBase(settings.asrApiUrl);
    }
    if (settings.asrApiModel) {
      assert(validGatewayModel(settings.asrApiModel), "SETTINGS", "语音转写模型 ID 格式异常。");
    }
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError(
      "SETTINGS",
      (error as { message?: string })?.message || "网关设置格式异常。",
    );
  }
}

export function validateSettings(input: Record<string, unknown> = {}): Record<string, unknown> {
  const definedInput = Object.fromEntries(
    Object.entries(input || {}).filter(([, value]) => value !== undefined),
  );
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...definedInput };
  const settings: Record<string, unknown> = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS).map((key) => [key, merged[key]]),
  );
  validateGatewayAndAsrFields(settings);
  for (const key of [
    "consent",
    "autoAnalyze",
    "autoSkip",
    "shortcutsEnabled",
    "gatewayNoKey",
    "asrApiNoKey",
    "sharedRead",
    "sharedUpload",
    "autoUpload",
    "bsbRead",
    "asrEnabled",
    "asrUpload",
    "shortVideoExempt",
  ]) {
    assert(typeof settings[key] === "boolean", "SETTINGS", "设置项类型异常。");
  }
  assert(
    isNumber(settings.confidenceThreshold) &&
      settings.confidenceThreshold >= 0.75 &&
      settings.confidenceThreshold <= 1,
    "SETTINGS",
    "自动跳过阈值应介于 0.75 和 1 之间。",
  );
  settings.sharedBaseUrl = sharedOrigin(settings.sharedBaseUrl);
  settings.bsbServerUrl = bsbOrigin(settings.bsbServerUrl || DEFAULT_BSB_SERVER);
  assert(
    settings.bsbUserId === "" || validBsbUserId(settings.bsbUserId),
    "SETTINGS",
    "空降助手用户 ID 长度需不少于 30 位且不含空格。",
  );
  assert(modelSource(settings.asrModelSource as string), "SETTINGS", "请选择内置的模型下载源。");
  assert(
    [1, 2, 4, 6, 8].includes(settings.asrConcurrency as number),
    "SETTINGS",
    "本地转写并发可选1、2、4、6、8。",
  );
  assert(
    Number.isFinite(settings.shortVideoMinutes) &&
      (settings.shortVideoMinutes as number) >= 0 &&
      (settings.shortVideoMinutes as number) <= 180,
    "SETTINGS",
    "豁免时长应为0至180分钟，可填写小数。",
  );
  assert(!settings.autoAnalyze || settings.consent, "SETTINGS", "自动分析需要先确认字幕发送授权。");
  assert(
    !(settings.sharedRead || settings.sharedUpload || settings.asrUpload) || settings.sharedBaseUrl,
    "SETTINGS",
    "共享功能需要配置公开服务域名。",
  );
  return {
    ...settings,
    shortcuts: validateShortcutSettings(settings.shortcuts, (condition, message) =>
      assert(condition, "SETTINGS", message),
    ),
    ...validatePetSettings(input, (condition, message) => assert(condition, "SETTINGS", message)),
  };
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function usageCost(raw: RawUsage | undefined, timestamp = Date.now()) {
  assert(
    raw && isNonNegInt(raw.prompt_tokens) && isNonNegInt(raw.completion_tokens),
    "USAGE",
    "API 用量格式异常。",
  );
  const promptTokens = raw.prompt_tokens;
  const output = raw.completion_tokens;
  const hit = raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? 0;
  const miss = raw.prompt_cache_miss_tokens ?? promptTokens - hit;
  assert(
    isNonNegInt(hit) && isNonNegInt(miss) && hit + miss === promptTokens,
    "USAGE",
    "API 缓存用量与总数不一致。",
  );
  const calculate = (rates: { hit: number; miss: number; output: number }) =>
    Number(((hit * rates.hit + miss * rates.miss + output * rates.output) / 1e6).toFixed(8));
  const hasCacheHit =
    raw.prompt_cache_hit_tokens !== undefined ||
    raw.prompt_tokens_details?.cached_tokens !== undefined;
  return selectUsagePrice(
    {
      promptTokens,
      outputTokens: output,
      cacheHit: hit,
      cacheMiss: miss,
      offPeakCny: calculate(PRICING.offPeak),
      peakCny: calculate(PRICING.peak),
      asOf: PRICING.asOf,
      cacheBasis: hasCacheHit ? "measured" : "all-miss-estimate",
    },
    timestamp,
  );
}

export function publicRecord(record: Record<string, unknown>, source: unknown = record.source) {
  const usage = record.usage as Record<string, unknown> | null | undefined;
  return {
    key: record.key,
    video: record.video,
    video_key: record.video_key,
    transcript_sha256: record.transcript_sha256,
    source,
    summary: record.summary,
    segments: record.segments,
    model: record.model,
    promptVersion: record.promptVersion,
    ...(record.decisionMode ? { decisionMode: record.decisionMode } : {}),
    ...(record.localOnly ? { localOnly: true } : {}),
    ...(record.skipSetId ? { skipSetId: record.skipSetId } : {}),
    ...(record.sharedSource ? { sharedSource: record.sharedSource } : {}),
    ...(record.bsbSubmitted ? { bsbSubmitted: record.bsbSubmitted } : {}),
    createdAt: record.createdAt,
    ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
    cueCount: record.cueCount,
    usage:
      usage && Object.hasOwn(usage, "costCny")
        ? usage
        : selectUsagePrice(usage, record.createdAt as number, "record-created"),
    elapsedMs: record.elapsedMs,
  };
}
