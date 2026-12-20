import { DEFAULT_SETTINGS } from "./constants.js";
import { AppError, assert, validateSettings } from "./core.js";
import { TWO_TIER_PROMPT_VERSION } from "./two-tier.js";
import { gatewayConfig, gatewayKeyFor, gatewaySecret, gatewayNamespace } from "./gateway.js";
import { asrApiConfig } from "./asr-api.js";
import type { AnyRecord } from "./types.js";

interface StoredChromeSecrets {
  settings?: AnyRecord;
  deepseekKey?: string;
  gatewaySecret?: { base?: string; key?: string } | null;
  asrApiSecret?: { base?: string; key?: string } | null;
  sharedToken?: string;
  sharedTokenOrigin?: string;
}

function resolveChromeModelSecrets(settings: AnyRecord, data: StoredChromeSecrets) {
  const gateway = gatewayConfig(settings);
  const savedGatewayKey = gateway ? gatewayKeyFor(data.gatewaySecret, { base: gateway.base }) : "";
  const gatewayReady = Boolean(gateway?.model && (gateway.noKey || savedGatewayKey));
  const isCompatible = settings.modelProvider === "compatible";
  const modelReady = isCompatible ? gatewayReady : Boolean(data.deepseekKey);
  const compatKey = gatewayReady && !gateway?.noKey ? savedGatewayKey : "";
  const apiKey = isCompatible ? compatKey : data.deepseekKey || "";
  return { savedGatewayKey, modelReady, apiKey };
}

export function buildFullChromeSettings(data: StoredChromeSecrets): AnyRecord {
  const settings = validateSettings(data.settings || DEFAULT_SETTINGS);
  const { savedGatewayKey, modelReady, apiKey } = resolveChromeModelSecrets(settings, data);
  const asrApi = asrApiConfig(settings);
  const savedAsrApiKey = asrApi ? gatewayKeyFor(data.asrApiSecret, { base: asrApi.base }) : "";
  const asrApiKey = asrApi && !asrApi.noKey ? savedAsrApiKey : "";
  return {
    ...settings,
    promptVersion: TWO_TIER_PROMPT_VERSION,
    apiKey,
    modelReady,
    hasGatewayKey: Boolean(savedGatewayKey),
    asrApiKey,
    hasAsrApiKey: Boolean(savedAsrApiKey),
    consent: modelReady,
    autoAnalyze: Boolean(modelReady && settings.autoAnalyze),
    sharedToken: data.sharedTokenOrigin === settings.sharedBaseUrl ? data.sharedToken || "" : "",
  };
}

function wrapSecretUpdate(
  base: string,
  incoming: unknown,
  previous: { base?: string; key?: string } | null | undefined,
  fallbackMessage: string,
) {
  try {
    return gatewaySecret(base, incoming, previous);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", (error as { message?: string })?.message || fallbackMessage);
  }
}

export async function applyChromeSecretChanges(
  message: AnyRecord,
  current: AnyRecord,
  settings: AnyRecord,
  changes: AnyRecord,
  getLocal: (keys: string | string[]) => Promise<StoredChromeSecrets>,
) {
  const gateway = gatewayConfig(settings);
  if (message.gatewayKey !== undefined) {
    assert(gateway, "SETTINGS", "请先选择兼容网关。");
    const prev = await getLocal("gatewaySecret");
    changes.gatewaySecret = wrapSecretUpdate(
      gateway.base,
      message.gatewayKey,
      prev.gatewaySecret,
      "网关 Key 格式异常。",
    );
  }
  if (message.clearGatewayKey === true) {
    assert(
      gateway &&
        message.gatewayBase === gateway.base &&
        gatewayConfig(current)?.base === gateway.base,
      "SETTINGS",
      "网关地址已变化，请刷新后重试。",
    );
    changes.gatewaySecret = null;
    settings.autoAnalyze = false;
  }
  const asrApi = asrApiConfig(settings);
  if (message.asrApiKey !== undefined) {
    assert(asrApi, "SETTINGS", "请先填写语音转写接口地址。");
    const prev = await getLocal(["asrApiSecret"]);
    changes.asrApiSecret = wrapSecretUpdate(
      asrApi.base,
      message.asrApiKey,
      prev.asrApiSecret,
      "语音转写 API Key 格式异常。",
    );
  }
  if (message.clearAsrApiKey === true) {
    assert(
      asrApi && message.asrApiBase === asrApi.base && asrApiConfig(current)?.base === asrApi.base,
      "SETTINGS",
      "语音转写接口地址已变化，请刷新后重试。",
    );
    changes.asrApiSecret = null;
  }
  applyTokenAndKeyChanges(message, settings, changes, Boolean(gateway));
}

function applyTokenAndKeyChanges(
  message: AnyRecord,
  settings: AnyRecord,
  changes: AnyRecord,
  hasGateway: boolean,
) {
  for (const [field, incoming] of [
    ["deepseekKey", message.apiKey],
    ["sharedToken", message.sharedToken],
  ] as const) {
    if (incoming !== undefined && incoming !== "") {
      assert(
        typeof incoming === "string" &&
          incoming.length >= 8 &&
          incoming.length <= 2048 &&
          !/\s/.test(incoming),
        "KEY",
        "密钥格式异常。",
      );
      changes[field] = incoming;
      if (field === "sharedToken") {
        changes.sharedTokenOrigin = settings.sharedBaseUrl;
      }
    }
  }
  if (message.clearKey === true) {
    changes.deepseekKey = "";
    if (!hasGateway) {
      settings.autoAnalyze = false;
    }
  }
  if (message.clearSharedToken === true) {
    changes.sharedToken = "";
    changes.sharedTokenOrigin = "";
  }
}

export function prepareSettingsSave(current: AnyRecord, incoming: AnyRecord) {
  const settings = validateSettings({ ...current, ...incoming });
  const gateway = gatewayConfig(settings);
  if (gatewayNamespace(gateway) !== gatewayNamespace(gatewayConfig(current))) {
    settings.consent = false;
    settings.autoAnalyze = false;
  }
  return settings;
}
