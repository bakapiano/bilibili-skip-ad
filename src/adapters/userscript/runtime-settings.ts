import { DEFAULT_SHARED_URL } from "../../core/constants.js";
import { generateBsbUserId } from "../../core/bsb.js";
import { AppError, assert, validateSettings } from "../../core/core.js";
import { TWO_TIER_PROMPT_VERSION } from "../../core/two-tier.js";
import { asrApiConfig } from "../../core/asr-api.js";
import {
  gatewayConfig,
  gatewayKeyFor,
  gatewayNamespace,
  gatewaySecret,
} from "../../core/gateway.js";
import type { Settings } from "../../types/domain.js";
import type { GMApi } from "../../types/globals.js";

export const SETTINGS_KEY = "biliskip:v1:settings";
export const KEY_NAME = "biliskip:v1:deepseekKey";

export interface AsrSaveOptions {
  asrApiKey?: string;
  clearAsrApiBase?: string;
}

export interface PersistSettingsInput {
  gm: GMApi;
  gatewayPermission: (target: { base: string }) => Promise<boolean>;
  current: Settings;
  patch: Partial<Settings>;
  gatewayKey?: string;
  clearBase?: string;
  asrOptions?: AsrSaveOptions;
}

export async function loadRuntimeSettings(gm: GMApi): Promise<Settings> {
  const rawSaved = await gm.getValue<Record<string, unknown>>(SETTINGS_KEY, {});
  const settings = validateSettings(rawSaved) as Settings;
  if (!settings.bsbUserId) {
    settings.bsbUserId = generateBsbUserId();
    await gm.setValue(SETTINGS_KEY, { ...rawSaved, bsbUserId: settings.bsbUserId });
  }
  assert(settings.sharedBaseUrl === DEFAULT_SHARED_URL, "SETTINGS", "本版使用内置线上共享服务。");
  const gateway = gatewayConfig(settings);
  const savedGatewayKey = gateway
    ? gatewayKeyFor(await gm.getValue("biliskip:v1:gatewaySecret", null), { base: gateway.base })
    : "";
  const gatewayReady = Boolean(gateway && gateway.model && (gateway.noKey || savedGatewayKey));
  const asrApi = asrApiConfig(settings);
  const savedAsrApiKey = asrApi
    ? gatewayKeyFor(await gm.getValue("biliskip:v1:asrApiSecret", null), { base: asrApi.base })
    : "";
  const asrApiKey = asrApi && !asrApi.noKey ? savedAsrApiKey : "";
  const deepseekKey = await gm.getValue<string>(KEY_NAME, "");
  const modelReady = settings.modelProvider === "compatible" ? gatewayReady : Boolean(deepseekKey);
  const apiKey =
    settings.modelProvider === "compatible"
      ? gatewayReady && !gateway?.noKey
        ? savedGatewayKey
        : ""
      : deepseekKey;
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
    sharedToken: "",
  };
}

async function storeGatewaySecret(
  gm: GMApi,
  storageKey: string,
  base: string,
  key: string,
  fallbackMessage: string,
): Promise<void> {
  let secret: unknown;
  try {
    secret = gatewaySecret(base, key, await gm.getValue(storageKey, null));
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", (error as { message?: string })?.message || fallbackMessage);
  }
  await gm.setValue(storageKey, secret);
}

async function applyGatewayChanges(input: PersistSettingsInput, settings: Settings): Promise<void> {
  const { gm, gatewayPermission, current, gatewayKey, clearBase } = input;
  const gateway = gatewayConfig(settings);
  if (gateway) {
    assert(await gatewayPermission(gateway), "HOST", "网关地址须为合法的 HTTP 或 HTTPS Base URL。");
  }
  if (gatewayNamespace(gateway) !== gatewayNamespace(gatewayConfig(current))) {
    settings.consent = false;
    settings.autoAnalyze = false;
  }
  if (gatewayKey !== undefined && gateway) {
    await storeGatewaySecret(
      gm,
      "biliskip:v1:gatewaySecret",
      gateway.base,
      gatewayKey,
      "网关 Key 格式异常。",
    );
  }
  if (clearBase !== undefined) {
    assert(
      gateway && clearBase === gateway.base && gatewayConfig(current)?.base === clearBase,
      "SETTINGS",
      "网关地址已变化。",
    );
    await gm.setValue("biliskip:v1:gatewaySecret", null);
    settings.autoAnalyze = false;
  }
}

async function applyAsrApiChanges(input: PersistSettingsInput, settings: Settings): Promise<void> {
  const { gm, gatewayPermission, current, asrOptions = {} } = input;
  const asrApi = asrApiConfig(settings);
  if (asrApi) {
    assert(
      await gatewayPermission(asrApi),
      "HOST",
      "语音转写接口地址须为合法的 HTTP 或 HTTPS Base URL。",
    );
  }
  if (asrOptions.asrApiKey !== undefined) {
    assert(asrApi, "SETTINGS", "请先填写语音转写接口地址。");
    await storeGatewaySecret(
      gm,
      "biliskip:v1:asrApiSecret",
      asrApi.base,
      asrOptions.asrApiKey,
      "语音转写 API Key 格式异常。",
    );
  }
  if (asrOptions.clearAsrApiBase !== undefined) {
    assert(
      asrApi &&
        asrOptions.clearAsrApiBase === asrApi.base &&
        asrApiConfig(current)?.base === asrOptions.clearAsrApiBase,
      "SETTINGS",
      "语音转写接口地址已变化。",
    );
    await gm.setValue("biliskip:v1:asrApiSecret", null);
  }
}

export async function persistRuntimeSettings(input: PersistSettingsInput): Promise<void> {
  const settings = validateSettings({ ...input.current, ...input.patch }) as Settings;
  await applyGatewayChanges(input, settings);
  await applyAsrApiChanges(input, settings);
  assert(settings.sharedBaseUrl === DEFAULT_SHARED_URL, "SETTINGS", "本版使用内置线上共享服务。");
  await input.gm.setValue(SETTINGS_KEY, settings);
}
