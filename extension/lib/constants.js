import { DEFAULT_PET_SETTINGS } from "./pet-config.js";
const MODEL = "deepseek-flash";
const BUILD_VERSION = "1.2.2";
const SETTINGS_VERSION = 2;
const DEFAULT_SHARED_URL = "https://biliskipad.bakapiano.com";
const DEFAULT_CDN_URL = "https://cdn.biliskipad.bakapiano.com";
const PROMPT_VERSION = "ad-cues-v6-json";
const SCHEMA_VERSION = 1;
const MAX_BYTES = 4 * 1024 * 1024;
const BILIBILI_PAGE_MATCHES = Object.freeze([
  "https://www.bilibili.com/video/*",
  "https://www.bilibili.com/s/video/*",
  "https://www.bilibili.com/list/*",
  "https://www.bilibili.com/medialist/play/*",
  "https://www.bilibili.com/festival/*",
  "https://www.bilibili.com/watchlater/*"
]);
const DEFAULT_SETTINGS = Object.freeze({
  ...DEFAULT_PET_SETTINGS,
  theme: "auto",
  modelProvider: "deepseek",
  gatewayUrl: "",
  gatewayModel: "",
  gatewayProtocol: "openai",
  gatewayNoKey: false,
  gatewayEndpoint: "",
  consent: false,
  autoAnalyze: false,
  autoSkip: false,
  asrEnabled: false,
  asrProvider: "local",
  asrApiUrl: "",
  asrApiProtocol: "openai_audio",
  asrApiModel: "",
  asrApiNoKey: false,
  asrUpload: true,
  asrModelSource: "biliskip",
  asrConcurrency: 2,
  shortVideoExempt: false,
  shortVideoMinutes: 3,
  confidenceThreshold: 0.9,
  sharedBaseUrl: DEFAULT_SHARED_URL,
  sharedRead: true,
  sharedUpload: true,
  autoUpload: true
});
const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["video_key", "transcript_sha256", "summary", "segments"],
  properties: {
    video_key: { type: "string" },
    transcript_sha256: { type: "string" },
    summary: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start_id", "end_id", "brand", "confidence", "reason", "evidence_ids"],
        properties: {
          start_id: { type: "integer", minimum: 1 },
          end_id: { type: "integer", minimum: 1 },
          brand: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          reason: { type: "string" },
          evidence_ids: { type: "array", minItems: 0, items: { type: "integer", minimum: 1 } }
        }
      }
    }
  }
};
import { INSTRUCTIONS } from "./ad-instructions.js";
const PRICING = Object.freeze({
  asOf: "2026-10-08",
  currency: "CNY",
  offPeak: { hit: 0.02, miss: 1, output: 4 },
  peak: { hit: 0.04, miss: 2, output: 8 }
});
export {
  BILIBILI_PAGE_MATCHES,
  BUILD_VERSION,
  DEFAULT_CDN_URL,
  DEFAULT_SETTINGS,
  DEFAULT_SHARED_URL,
  INSTRUCTIONS,
  LABEL_SCHEMA,
  MAX_BYTES,
  MODEL,
  PRICING,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  SETTINGS_VERSION
};
