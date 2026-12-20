import { ASR_API_PRESETS } from "../../../../extension/lib/asr-api.js";
import type { SettingsModel } from "../../types";
import { tryNormalizeUrl } from "./gateway-helpers";

export function resolveActiveAsrPresetId(params: {
  customActive: boolean;
  urlInput: string;
  protocol: "openai_audio" | "chat_audio";
  modelInput: string;
  selectedPresetId: string;
}): string {
  const { customActive, urlInput, protocol, modelInput, selectedPresetId } = params;
  if (customActive) {
    return "";
  }
  const normalized = tryNormalizeUrl(urlInput);
  if (!normalized) {
    return "";
  }
  const matches = ASR_API_PRESETS.filter(
    (preset) => preset.url === normalized && preset.protocol === protocol,
  );
  if (matches.length <= 1) {
    return matches[0]?.id || "";
  }
  const cleanModel = modelInput.trim();
  return (
    matches.find((preset) => preset.defaultModel === cleanModel)?.id ||
    matches.find((preset) => preset.id === selectedPresetId)?.id ||
    matches[0].id
  );
}

export function buildAsrApiStatusText(params: {
  ready: boolean;
  settings: SettingsModel;
  urlInput: string;
  modelInput: string;
  noKeyDraft: boolean;
}): string {
  const { ready, settings, urlInput, modelInput, noKeyDraft } = params;
  if (!ready) {
    return "";
  }
  const hasModel = Boolean(modelInput.trim());
  const hasUrl = Boolean(urlInput.trim());
  if (settings.asrProvider === "api" && settings.asrReady) {
    return settings.asrApiNoKey ? "免 Key 转写接口与模型已就绪" : "转写接口 Key 与模型已就绪";
  }
  if (hasUrl && noKeyDraft && !hasModel) {
    return "免 Key 模式，请选择或填写转写模型";
  }
  if (hasUrl && settings.hasAsrApiKey && !hasModel) {
    return "转写接口 Key 已保存，请选择或填写转写模型";
  }
  if (hasUrl && !noKeyDraft && !settings.hasAsrApiKey) {
    return "请填写转写接口 Key 或开启无需 API Key";
  }
  return "选择快捷预设或填写转写接口地址与模型名";
}
