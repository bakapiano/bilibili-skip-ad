import { GATEWAY_PRESETS, gatewayBase } from "../../../../extension/lib/gateway.js";
import type { SettingsModel, TestResultState } from "../../types";

export const MANUAL_MODEL_VALUE = "__manual__";
export const IDLE_TEST_RESULT: TestResultState = Object.freeze({ status: "idle", text: "" });

export function tryNormalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return gatewayBase(trimmed);
  } catch {
    return "";
  }
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

export function resolveActivePresetId(
  customActive: boolean,
  urlInput: string,
  protocol: "openai" | "anthropic",
): string {
  if (customActive) {
    return "";
  }
  const normalized = tryNormalizeUrl(urlInput);
  if (!normalized) {
    return "";
  }
  const matched = GATEWAY_PRESETS.find(
    (preset) => preset.url === normalized && preset.protocol === protocol,
  );
  return matched ? matched.id : "";
}

export function resolveSelectedGatewayModel(choice: string, modelInput: string): string {
  if (choice === MANUAL_MODEL_VALUE) {
    return modelInput.trim();
  }
  return (choice || modelInput).trim();
}

export function resolveDetectedEndpoint(
  protocol: "openai" | "anthropic",
  endpoints: Record<string, string>,
  model: string,
): string {
  const ep = endpoints[model];
  if (protocol === "openai" && (ep === "chat" || ep === "responses")) {
    return ep;
  }
  return "";
}

export function buildKeyStatusText(params: {
  ready: boolean;
  providerDraft: "deepseek" | "compatible";
  settings: SettingsModel;
  compatibleSelected: boolean;
  gatewayNoKeyDraft: boolean;
}): string {
  const { ready, providerDraft, settings, compatibleSelected, gatewayNoKeyDraft } = params;
  if (!ready) {
    return "";
  }
  const activeProvider = settings.modelProvider || "deepseek";
  if (providerDraft !== activeProvider) {
    if (!compatibleSelected) {
      return "DeepSeek Key 保存在本机专属存储";
    }
    return gatewayNoKeyDraft ? "填写接口地址并选择模型即可使用" : "填写接口地址和 Key，再选择模型";
  }
  if (settings.hasKey) {
    if (!compatibleSelected) {
      return "DeepSeek Key 已配置";
    }
    return settings.gatewayNoKey ? "免 Key 自定义接口与模型已就绪" : "自定义接口 Key 与模型已就绪";
  }
  if (compatibleSelected && gatewayNoKeyDraft) {
    return "免 Key 模式，请选择模型";
  }
  if (compatibleSelected && settings.hasGatewayKey) {
    return "接口 Key 已保存，请选择模型";
  }
  return settings.localOnly
    ? "未配置模型 Key，当前仅读取本地记录"
    : "免 Key 模式，配置模型 Key 后可自行识别";
}
