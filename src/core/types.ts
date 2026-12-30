export type Fetcher = typeof fetch;

export interface CueItem {
  id: number;
  from: number;
  to: number;
  content: string;
}

export interface RawCueItem {
  from?: number;
  to?: number;
  content?: string;
}

export interface VideoMeta {
  bvid: string;
  page: number;
  cid: number;
  title: string;
  part: string;
  duration: number;
}

export interface VideoContext {
  version?: number;
  video: VideoMeta;
  cues: CueItem[];
  source: string;
  video_key: string;
  transcript_sha256: string;
  exempt?: boolean;
  asrRequired?: boolean;
  notice?: string;
  preloadedShared?: { record: Record<string, unknown> | null; warning: string };
  asrUploadWarning?: string;
}

export interface SegmentItem {
  start: number;
  end: number;
  brand: string;
  reason: string;
  confidence?: number;
  decisionSource?: string;
  manual?: boolean;
  dismissed?: boolean;
  edited?: boolean;
}

export interface RawLabelSegment {
  start_id: number;
  end_id: number;
  brand: string;
  reason: string;
  confidence?: number;
  evidence_ids?: number[];
  decisionSource?: string;
}

export interface LabelsPayload {
  video_key: string;
  transcript_sha256: string;
  summary: string;
  segments: RawLabelSegment[];
}

export interface UsageRecord {
  provider?: string;
  promptTokens?: number | null;
  outputTokens?: number | null;
  cacheHit?: number;
  cacheMiss?: number;
  offPeakCny?: number;
  peakCny?: number;
  costCny?: number | null;
  credit?: number | null;
  pricingPeriod?: string | null;
  pricedAt?: number | null;
  pricingTimeBasis?: string;
  apiCalls?: number;
  unknownUsageCalls?: number;
  [key: string]: unknown;
}

export interface AnyRecord {
  [key: string]: unknown;
}

export interface StoreAdapter {
  open?: () => Promise<unknown>;
  get: (store: string, key: string) => Promise<unknown>;
  put: (store: string, value: unknown) => Promise<unknown>;
  remove: (store: string, key: string) => Promise<unknown>;
  all: (store: string) => Promise<AnyRecord[]>;
  log: (event: AnyRecord) => Promise<unknown>;
  stats: () => Promise<AnyRecord>;
  clearRecords: () => Promise<unknown>;
  recoverJobs?: () => Promise<unknown>;
}

export interface BiliAdapter {
  fetcher?: Fetcher;
  metadata?(
    input: unknown,
    signal?: AbortSignal | null,
  ): Promise<{ meta?: unknown; video: VideoContext["video"] }>;
  load(
    input: unknown,
    progress?: (stage: string, message: string) => void,
    prepared?: unknown,
    signal?: AbortSignal | null,
  ): Promise<VideoContext>;
  pause?(ms: number): Promise<void>;
}

export interface ModelAdapter {
  decisionMode?: string;
  localOnly?: boolean;
  promptVersion?: string;
  tracksRequests?: boolean;
  stream?: boolean;
  analyze(context: VideoContext, key: string, options?: AnyRecord): Promise<unknown>;
}

export interface SharedAdapter {
  lookup?(context: VideoContext, settings: AnyRecord): Promise<unknown>;
  candidate?(record: AnyRecord): Promise<unknown>;
  upload?(candidate: unknown, settings: AnyRecord): Promise<unknown>;
  feedback?(skipSetId: number, settings: AnyRecord): Promise<unknown>;
  transcript?(context: VideoContext): Promise<unknown>;
  uploadTranscript?(
    candidate: unknown,
    settings: AnyRecord,
    stillEnabled?: () => Promise<boolean>,
  ): Promise<unknown>;
}

export interface BsbAdapter {
  listServers?(settings: AnyRecord): Promise<unknown>;
  lookup?(context: VideoContext, settings: AnyRecord): Promise<AnyRecord | null>;
  submitSegments?(
    input: {
      bvid: string;
      cid: number;
      duration: number;
      segments: Array<{ start: number; end: number; category?: string }>;
    },
    settings: AnyRecord,
  ): Promise<{ serverUrl: string; count: number; uuids: string[]; fingerprint: string }>;
}

export interface AsrAdapter {
  ensureAvailable?(): Promise<unknown>;
  transcribe(...args: unknown[]): Promise<unknown>;
}

export interface AnalysisServiceOptions {
  db: StoreAdapter;
  bili: BiliAdapter;
  model: ModelAdapter;
  shared?: SharedAdapter;
  bsb?: BsbAdapter;
  settings: () => Promise<AnyRecord>;
  asr?: AsrAdapter | null;
  notify?: (route: string, payload: AnyRecord) => void;
  taskLock?: <T>(name: string, task: () => Promise<T>, signal?: AbortSignal | null) => Promise<T>;
  gatewayPermission?: (target: { base: string }) => Promise<boolean>;
}
