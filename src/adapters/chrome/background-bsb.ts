import { bsbOrigin, DEFAULT_BSB_SERVER, generateBsbUserId } from "../../core/bsb.js";
import { submitRecordToBsb } from "../../core/bsb-submit.js";
import { validateSettings } from "../../core/core.js";
import type { AnalysisService } from "../../core/service.js";
import type { AnyRecord } from "../../core/types.js";

export async function ensureChromeBsbUserId(rawStoredSettings: AnyRecord): Promise<string> {
  if (typeof rawStoredSettings.bsbUserId === "string" && rawStoredSettings.bsbUserId) {
    return rawStoredSettings.bsbUserId;
  }
  const bsbUserId = generateBsbUserId();
  const sanitized = validateSettings({ ...rawStoredSettings, bsbUserId });
  await chrome.storage.local.set({ settings: sanitized });
  return bsbUserId;
}

export async function handleCheckBsbPermission(message: AnyRecord, settings: AnyRecord) {
  const origin = bsbOrigin(message.origin || settings.bsbServerUrl || DEFAULT_BSB_SERVER);
  const granted = origin ? await chrome.permissions.contains({ origins: [`${origin}/*`] }) : false;
  return { origin, granted };
}

export async function handleListBsbServers(service: AnalysisService, settings: AnyRecord) {
  const directory = service.bsb?.listServers
    ? await service.bsb.listServers(settings)
    : { source: "fallback", servers: [] };
  const currentOrigin = bsbOrigin(settings.bsbServerUrl || DEFAULT_BSB_SERVER);
  const granted = currentOrigin
    ? await chrome.permissions.contains({ origins: [`${currentOrigin}/*`] })
    : false;
  return {
    ...(directory as AnyRecord),
    currentOrigin,
    granted,
  };
}

export async function handleSubmitBsb(
  service: AnalysisService,
  ref: { bvid: string; page: number },
  message: AnyRecord,
) {
  return submitRecordToBsb(service, ref, {
    key: message.key,
    segments: message.segments,
  });
}
