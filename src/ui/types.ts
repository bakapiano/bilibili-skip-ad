export type ThemePref = "auto" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type SettingsTabId = "general" | "model" | "shared" | "asr" | "cache" | "pet";

export interface SettingsModel {
  theme?: ThemePref;
  modelProvider?: "deepseek" | "compatible";
  gatewayUrl?: string;
  gatewayModel?: string;
  gatewayProtocol?: "openai" | "anthropic";
  gatewayNoKey?: boolean;
  gatewayEndpoint?: string;
  consent?: boolean;
  autoAnalyze?: boolean;
  autoSkip?: boolean;
  shortcutsEnabled?: boolean;
  shortcuts?: Record<string, string>;
  asrEnabled?: boolean;
  asrProvider?: "local" | "api";
  asrApiUrl?: string;
  asrApiProtocol?: "openai_audio" | "chat_audio";
  asrApiModel?: string;
  asrApiNoKey?: boolean;
  asrUpload?: boolean;
  asrModelSource?: string;
  asrConcurrency?: number;
  shortVideoExempt?: boolean;
  shortVideoMinutes?: number;
  confidenceThreshold?: number;
  sharedBaseUrl?: string;
  sharedRead?: boolean;
  sharedUpload?: boolean;
  autoUpload?: boolean;
  bsbRead?: boolean;
  bsbServerUrl?: string;
  bsbUserId?: string;
  hasKey?: boolean;
  hasGatewayKey?: boolean;
  hasAsrApiKey?: boolean;
  hasSharedToken?: boolean;
  asrReady?: boolean;
  localOnly?: boolean;
  [key: string]: unknown;
}

export interface TestResultState {
  status: "idle" | "testing" | "ok" | "error";
  text: string;
}

export interface ToastItem {
  id: number;
  text: string;
  error: boolean;
}

export interface SaveUiState {
  text: string;
  state: "idle" | "saving" | "saved" | "error";
  error: boolean;
  hasFailed: boolean;
}

export interface CacheRecordItem {
  key: string;
  model?: string;
  video: {
    bvid: string;
    page: number;
    title: string;
    duration?: number;
  };
  segments: Array<{ start: number; end: number; brand?: string; dismissed?: boolean }>;
}

export interface CacheStatsModel {
  records?: number;
  cacheHits?: number;
  apiCalls?: number;
  pendingUploads?: number;
}

export interface CacheEventItem {
  time?: number;
  type?: string;
  route?: string;
  code?: string;
  model?: string;
  elapsedMs?: number;
  [key: string]: unknown;
}

export interface CacheDataState {
  records: CacheRecordItem[];
  stats: CacheStatsModel;
  events: CacheEventItem[];
}

export interface AsrAvailabilityAdapter {
  state?: { status: string; message: string };
  check?: () => Promise<{ status: string; message: string }>;
  load?: (options?: { retry?: boolean }) => Promise<unknown>;
  subscribe?: (listener: () => void) => () => void;
}

export interface SettingsUiAdapter {
  mode?: "page" | "drawer";
  version?: string;
  brandIconSrc?: string;
  brandIconHtml?: string;
  toastDurations?: { info?: number; error?: number };
  onBack?: () => void;
  onThemeResolved?: (resolved: ResolvedTheme, pref: ThemePref) => void;
  loadSettings: () => Promise<SettingsModel>;
  saveSettings: (payload: Record<string, unknown>) => Promise<SettingsModel>;
  authorizeGateway?: (base: string) => Promise<boolean>;
  authorizeAsrGateway?: (base: string) => Promise<boolean>;
  authorizeShared?: (origin: string) => Promise<boolean>;
  authorizeBsb?: (origin: string) => Promise<boolean>;
  checkBsbPermission?: (origin: string) => Promise<boolean>;
  listBsbServers?: () => Promise<unknown>;
  listGatewayModels?: (draft: Record<string, unknown>) => Promise<{
    models?: string[];
    endpoints?: Record<string, string>;
  }>;
  listAsrModels?: (draft: Record<string, unknown>) => Promise<{ models?: string[] }>;
  testGateway?: (draft: Record<string, unknown>) => Promise<{
    elapsedMs?: number;
    detail?: string;
    endpoint?: string;
  }>;
  testAsrApi?: (draft: Record<string, unknown>) => Promise<{
    elapsedMs?: number;
    detail?: string;
    text?: string;
  }>;
  configureDeepSeekKey?: () => Promise<void>;
  clearDeepSeekKey?: () => Promise<void>;
  modelCache?: {
    status: () => Promise<{ cached: boolean }>;
    download: (
      onProgress?: (progress: { loaded: number; total: number; message?: string }) => void,
      signal?: AbortSignal,
      sourceId?: string,
    ) => Promise<void>;
    remove?: () => Promise<void>;
  };
  beforeModelDownload?: (sourceId: string) => Promise<void>;
  asrAvailability?: AsrAvailabilityAdapter;
  loadCache?: () => Promise<{
    records?: CacheRecordItem[];
    stats?: CacheStatsModel;
    events?: CacheEventItem[];
  }>;
  loadDiagnostics?: () => Promise<unknown>;
  deleteCacheRecord?: (key: string) => Promise<void>;
  clearCache?: () => Promise<void>;
}

export type NavSectionId = SettingsTabId;
