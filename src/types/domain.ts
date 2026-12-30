export interface VideoRef {
  bvid: string;
  page: number;
  cid?: number;
  aid?: number;
  title?: string;
  duration?: number;
  route?: string;
}

export interface AdSegment {
  start: number;
  end: number;
  brand?: string;
  reason?: string;
  confidence?: number;
  manual?: boolean;
  evidenceIds?: number[];
  decision?: string;
}

export interface UsageSnapshot {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  estimatedCny?: {
    offPeak: number;
    peak: number;
  };
}

export interface VideoRecord {
  key?: string;
  createdAt?: number;
  video: VideoRef;
  source: string;
  cueCount?: number;
  model?: string;
  promptVersion?: string;
  decisionMode?: string;
  elapsedMs?: number;
  summary?: string;
  transcriptSha256?: string;
  usage?: UsageSnapshot | null;
  segments: AdSegment[];
  manual?: boolean;
  uploaded?: boolean;
  sharedSource?: string;
  bsbSubmitted?: {
    fingerprint: string;
    serverUrl: string;
    submittedAt: number;
    count: number;
  };
}

export type ThemePreference = "auto" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type ModelProvider = "deepseek" | "compatible";
export type GatewayProtocol = "openai" | "anthropic" | "gemini";
export type AsrProvider = "local" | "api";
export type AsrApiProtocol = "openai_audio" | "gemini_audio" | "dashscope_asr";

export interface Settings {
  theme: ThemePreference;
  modelProvider: ModelProvider;
  gatewayUrl: string;
  gatewayModel: string;
  gatewayProtocol: GatewayProtocol;
  gatewayNoKey: boolean;
  gatewayEndpoint: string;
  consent: boolean;
  autoAnalyze: boolean;
  autoSkip: boolean;
  shortcutsEnabled?: boolean;
  shortcuts?: Record<string, string>;
  asrEnabled: boolean;
  asrProvider: AsrProvider;
  asrApiUrl: string;
  asrApiProtocol: AsrApiProtocol;
  asrApiModel: string;
  asrApiNoKey: boolean;
  asrUpload: boolean;
  asrModelSource: string;
  asrConcurrency: number;
  shortVideoExempt: boolean;
  shortVideoMinutes: number;
  confidenceThreshold: number;
  sharedBaseUrl: string;
  sharedRead: boolean;
  sharedUpload: boolean;
  autoUpload: boolean;
  bsbRead: boolean;
  bsbServerUrl: string;
  bsbUserId: string;
  petEnabled: boolean;
  petCharacter: string;
  petScale: number;
  petVoice: boolean;
  petVolume: number;
  petDialogues?: Record<string, { title?: string; detail?: string }>;
  apiKey?: string;
  sharedToken?: string;
  localOnly?: boolean;
  promptVersion?: string;
  modelReady?: boolean;
  hasGatewayKey?: boolean;
  hasAsrApiKey?: boolean;
  [key: string]: unknown;
}

export interface PublicSettings extends Omit<Settings, "apiKey" | "sharedToken"> {
  hasKey: boolean;
  modelReady: boolean;
  hasGatewayKey: boolean;
  hasAsrApiKey: boolean;
  asrReady: boolean;
  hasSharedToken: boolean;
  model: string;
  promptVersion: string;
  buildVersion: string;
}

export interface DiagnosticEntry {
  time: number;
  type: string;
  route: string;
  detail: string;
}

export interface PlayerSnapshot {
  ready: boolean;
  canSkip: boolean;
  canUndo: boolean;
  currentTime?: number;
  duration?: number;
  activeSegmentIndex?: number;
  paused?: boolean;
}

export interface PanelState {
  video: VideoRef | null;
  recordToken?: string;
  subtitleSource?: string;
  record: VideoRecord | null;
  settings: PublicSettings;
  player: PlayerSnapshot;
  message: string;
  errorCode?: string;
  metrics?: {
    apiCalls: number;
    cacheHits: number;
  };
  stage: string;
  busy: boolean;
  progress?: {
    stage?: string;
    detail?: string;
    ratio?: number;
  } | null;
  manualMark?: {
    active: boolean;
    start?: number | null;
  };
  editing?: boolean;
  diagnostics?: DiagnosticEntry[];
}

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: {
    code?: string;
    message: string;
  };
}

export interface RuntimeMessage {
  type: string;
  [key: string]: unknown;
}

export interface GatewayProbeResult {
  ok?: boolean;
  elapsedMs?: number;
  detail?: string;
  models?: string[];
}

export interface AsrProbeResult {
  ok?: boolean;
  elapsedMs?: number;
  detail?: string;
  text?: string;
  models?: string[];
}

export interface AsrModelCacheStatus {
  cached: boolean;
  bytes?: number;
  version?: string;
  source?: string;
}

export interface AsrModelCacheAdapter {
  status: () => Promise<AsrModelCacheStatus>;
  download?: (
    sourceId?: string,
    onProgress?: (progress: { loaded: number; total: number; file?: string }) => void,
  ) => Promise<void>;
  clear?: () => Promise<void>;
}

export interface CacheStats {
  count: number;
  bytes?: number;
}

export interface CacheListing {
  records: VideoRecord[];
  stats: CacheStats;
}

export interface SettingsSavePayload {
  settings?: Partial<Settings>;
  apiKey?: string;
  clearApiKey?: boolean;
  gatewayKey?: string;
  gatewayBase?: string;
  clearGatewayKey?: boolean;
  asrApiKey?: string;
  asrApiBase?: string;
  clearAsrApiKey?: boolean;
  sharedToken?: string;
  clearSharedToken?: boolean;
}

export interface SettingsAdapter {
  mode: "page" | "drawer";
  version: string;
  brandIconSrc?: string;
  brandIconHtml?: string;
  onBack?: () => void;
  onThemeResolved?: (theme: ResolvedTheme) => void;
  loadSettings: () => Promise<PublicSettings>;
  saveSettings: (payload: SettingsSavePayload) => Promise<PublicSettings>;
  authorizeGateway?: (base: string) => Promise<boolean>;
  authorizeAsrGateway?: (base: string) => Promise<boolean>;
  authorizeShared?: (origin: string) => Promise<boolean>;
  authorizeBsb?: (origin: string) => Promise<boolean>;
  checkBsbPermission?: (origin: string) => Promise<boolean>;
  listBsbServers?: () => Promise<unknown>;
  listGatewayModels?: (draft: Record<string, unknown>) => Promise<string[]>;
  listAsrModels?: (draft: Record<string, unknown>) => Promise<string[]>;
  testGateway?: (draft: Record<string, unknown>) => Promise<GatewayProbeResult>;
  testAsrApi?: (draft: Record<string, unknown>) => Promise<AsrProbeResult>;
  configureDeepSeekKey?: () => Promise<void>;
  clearDeepSeekKey?: () => Promise<void>;
  modelCache?: AsrModelCacheAdapter;
  beforeModelDownload?: (sourceId?: string) => Promise<void>;
  asrAvailability?: () => { available: boolean; reason?: string };
  loadCache?: () => Promise<CacheListing>;
  deleteCacheRecord?: (key: string) => Promise<void>;
  clearCache?: () => Promise<void>;
}

export interface SettingsAppHandle {
  reload: () => Promise<void>;
  destroy: () => void;
}

export interface PanelAdapter {
  root: Document | ShadowRoot;
  background: (message: RuntimeMessage) => Promise<unknown>;
  command: (
    tabId: number | undefined,
    data: Record<string, unknown>,
  ) => Promise<RuntimeResponse> | RuntimeResponse;
  openOptions: () => void | Promise<void>;
  authorizeGateway?: (gatewayUrl: string | string[]) => Promise<boolean>;
  authorizeBsb?: (origin: string) => Promise<boolean>;
}
