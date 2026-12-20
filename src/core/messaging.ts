import { DEFAULT_SETTINGS, MODEL, PROMPT_VERSION, BUILD_VERSION } from "./constants.js";
import { assert, identity, fromUrl, isPlaybackPageUrl } from "./core.js";
import { TWO_TIER_PROMPT_VERSION } from "./two-tier.js";

export function publicSettings(settings: Record<string, unknown>) {
  const modelReady = Boolean(settings.modelReady ?? settings.apiKey);
  const hasAsrApiKey = Boolean(settings.hasAsrApiKey);
  const asrReady =
    settings.asrProvider === "api"
      ? Boolean(
          settings.asrApiUrl && settings.asrApiModel && (settings.asrApiNoKey || hasAsrApiKey),
        )
      : true;
  return {
    ...Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key) => [key, settings[key]])),
    hasKey: modelReady,
    modelReady,
    hasGatewayKey: Boolean(settings.hasGatewayKey),
    hasAsrApiKey,
    asrReady,
    hasSharedToken: Boolean(settings.sharedToken),
    model: settings.modelProvider === "compatible" ? settings.gatewayModel : MODEL,
    promptVersion:
      settings.promptVersion || (settings.localOnly ? TWO_TIER_PROMPT_VERSION : PROMPT_VERSION),
    ...(settings.localOnly
      ? {
          localOnly: true,
          sharedRead: false,
          sharedUpload: false,
          autoUpload: false,
          asrUpload: false,
        }
      : {}),
    buildVersion: BUILD_VERSION,
  };
}

export function trustedUI(
  sender: { id?: string; url?: string },
  runtime: { id: string; getURL: (path: string) => string },
): boolean {
  const base = runtime.getURL("");
  return (
    sender.id === runtime.id &&
    typeof sender.url === "string" &&
    ["options.html", "popup.html"].some((path) => sender.url!.split(/[?#]/)[0] === base + path)
  );
}

export function verifyPageSource(
  sender: { id?: string; frameId?: number; tab?: { id?: number }; url?: string },
  runtimeId: string,
): void {
  assert(
    sender.id === runtimeId &&
      sender.frameId === 0 &&
      Number.isInteger(sender.tab?.id) &&
      isPlaybackPageUrl(sender.url || ""),
    "SENDER",
    "页面请求来源异常。",
  );
}

export function verifyPage(
  sender: { id?: string; frameId?: number; tab?: { id?: number }; url?: string },
  input: unknown,
  runtimeId: string,
  currentUrl = sender.url,
) {
  verifyPageSource(sender, runtimeId);
  const actual = fromUrl(currentUrl || "");
  const requested = identity(input);
  assert(
    actual && actual.bvid === requested.bvid && actual.page === requested.page,
    "SENDER",
    "视频页面已经切换，请等待新页面就绪。",
  );
  return requested;
}
