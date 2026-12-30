import type {
  BiliSkipPlayerAssetsMap,
  BiliSkipPlayerPanelHandle,
  BiliSkipPlayerPanelOptions,
} from "../types/globals.js";
import type { PublicSettings, RuntimeMessage, RuntimeResponse } from "../types/domain.js";

export interface PlayerVideoRef {
  bvid: string;
  page: number;
  route: string;
}

export interface PlayerSegment {
  start: number;
  end: number;
  brand?: string;
  reason?: string;
  confidence?: number;
  manual?: boolean;
  dismissed?: boolean;
  edited?: boolean;
  decisionSource?: string;
  evidenceIds?: number[];
  decision?: string;
}

export interface PlayerRecordVideo {
  bvid: string;
  page: number;
  duration: number;
  cid?: number;
  aid?: number;
  title?: string;
  route?: string;
}

export interface PlayerRecord {
  key?: string;
  createdAt?: number;
  updatedAt?: number;
  video: PlayerRecordVideo;
  source: string;
  cueCount?: number;
  model?: string;
  promptVersion?: string;
  decisionMode?: string;
  elapsedMs?: number;
  summary?: string;
  transcriptSha256?: string;
  usage?: ControllerUsage | null;
  segments: PlayerSegment[];
  manual?: boolean;
  uploaded?: boolean;
  localOnly?: boolean;
  sharedSource?: string;
  bsbSubmitted?: {
    fingerprint: string;
    serverUrl: string;
    submittedAt: number;
    count: number;
  };
}

export interface NetDurationInfo {
  total: number;
  skipped: number;
  net: number;
}

export interface PlayerCoreApi {
  av2bv: (value: bigint | number | string) => string | null;
  isPlaybackPage: (value: string) => boolean;
  parse: (value: string) => PlayerVideoRef | null;
  stamp: (value: number) => string;
  formatClock: (seconds: number) => string;
  formatClockPrecise: (seconds: number) => string;
  parseClockInput: (raw: string | number) => number | null;
  matches: (
    record: PlayerRecord | null | undefined,
    ref: PlayerVideoRef | null | undefined,
    duration: number,
  ) => boolean;
  at: (segments: PlayerSegment[], time: number, ignored?: Set<number>) => PlayerSegment | undefined;
  automatic: (
    record: PlayerRecord | null | undefined,
    segment: PlayerSegment | null | undefined,
    threshold: number,
  ) => boolean;
  netDuration: (
    record: PlayerRecord | null | undefined,
    threshold: number,
  ) => NetDurationInfo | null;
  decisionLabel: (segment: PlayerSegment) => string;
  sourceLabel: (source: string) => string;
  subtitleLabel: (source: unknown) => string;
}

export interface TimelineInstance {
  clear: () => void;
  sync: (
    record: PlayerRecord | null,
    video: HTMLVideoElement | null,
    segments?: PlayerSegment[],
    netInfo?: NetDurationInfo | null,
    pendingStart?: number | null,
  ) => void;
}

export interface TimelineConstructor {
  new (doc?: Document): TimelineInstance;
}

export interface LastSkipInfo {
  id: number;
  automatic: boolean;
  index: number;
  indices?: number[];
  skippedAt?: number;
  brand: string;
  start: number;
  end: number;
  from: number;
  to: number;
  seconds: number;
  route: string;
}

export interface ActiveSegmentInfo {
  index: number;
  start: number;
  end: number;
  brand: string;
  automatic: boolean;
  ignored: boolean;
}

export interface ControllerUsage {
  offPeakCny?: number;
  peakCny?: number;
  costCny?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ControllerJob {
  id?: string;
  status?: string;
  stage?: string;
  message?: string;
  usage?: ControllerUsage | null;
}

export interface ControllerSettings extends Partial<PublicSettings> {
  autoSkip: boolean;
  autoAnalyze: boolean;
  shortcutsEnabled?: boolean;
  shortcuts?: Record<string, string>;
  confidenceThreshold: number;
  hasKey: boolean;
  consent: boolean;
  shortVideoExempt?: boolean;
  shortVideoMinutes?: number;
  sharedRead?: boolean;
  sharedUpload?: boolean;
  bsbRead?: boolean;
  bsbServerUrl?: string;
  bsbUserId?: string;
  asrEnabled?: boolean;
  buildVersion?: string;
  petEnabled?: boolean;
  petMirror?: boolean;
  petImage?: string;
  petAudio?: string;
  petSound?: boolean;
  petVolume?: number;
  petPanelLabel?: string;
  petDialogues?: Record<string, { title?: string; detail?: string }>;
}

export interface ControllerError {
  code?: string;
  message: string;
}

export interface ControllerMetrics {
  apiCalls: number;
  cacheHits: number;
}

export interface ControllerPageState {
  record?: PlayerRecord | null;
  video?: { title?: string; bvid?: string; page?: number; route?: string } | null;
  settings?: ControllerSettings;
  error?: ControllerError | null;
  warning?: string;
  notice?: string;
  cueCount?: number;
  exempt?: boolean;
  asrRequired?: boolean;
  subtitleSource?: string;
  metrics?: ControllerMetrics | null;
  job?: ControllerJob | null;
}

export interface ControllerDiagnostic {
  time: number;
  type: string;
  route: string;
  detail: Record<string, unknown>;
}

export interface ControllerPlayerState {
  ready: boolean;
  canSkip: boolean;
  canUndo: boolean;
  lastSkip: LastSkipInfo | null;
  activeSegment: ActiveSegmentInfo | null;
  currentTime: number;
  duration: number;
  paused: boolean;
  pendingMarkStart: number | null;
  editingActive: boolean;
  editingMode: boolean;
  editingExitSeq: number;
}

export interface ControllerSnapshot extends Omit<ControllerPageState, "video" | "settings"> {
  activityId: number;
  video: PlayerVideoRef | null;
  videoTitle: string;
  settings: ControllerSettings;
  settingsReady: boolean;
  stage: string;
  errorCode: string;
  message: string;
  busy: boolean;
  analyzing: boolean;
  uploading: boolean;
  awaitMedia: boolean;
  recordToken: string;
  pendingMarkStart: number | null;
  editingActive: boolean;
  editingMode: boolean;
  editingExitSeq: number;
  diagnostics: ControllerDiagnostic[];
  player: ControllerPlayerState;
}

export interface AwaitMediaSnapshot {
  duration: number;
  currentTime: number;
  routeTimeAtSwitch: number;
  emptied: boolean;
  progressed: boolean;
}

export interface SeekIntent {
  video: HTMLVideoElement;
  target: number;
  kind: string;
  route: string;
}

export interface MutationQueueItem {
  action: string;
  index?: number;
  start?: number;
  end?: number;
  brand?: string;
  fromPlayer: boolean;
  fallbackKey: string;
  duration: number;
  previousRecord: PlayerRecord | null | undefined;
  previousStage: string;
  previousError: ControllerError | null | undefined;
  previousErrorCode: string;
}

export interface PlayerError extends Error {
  code?: string;
}

export interface PetDialogueEntry {
  label?: string;
  title: string;
  tokens?: string[];
}

export interface PetAssets {
  enabled: boolean;
  image: string;
  css: string;
  bubble: string;
  panelIcon: string;
  dialogues: Record<string, PetDialogueEntry>;
  sounds: string[];
  soundName: string;
  audioMaxSeconds: number;
}

export interface PetStateCard {
  key: string;
  scene: string;
  values: Record<string, string>;
  mood: string;
  persistent: boolean;
  visible: boolean;
  title: string;
}

export interface PetStateInput {
  video?: { route?: string } | null;
  activityId?: number;
  busy?: boolean;
  analyzing?: boolean;
  stage?: string;
  message?: string;
  exempt?: boolean;
  settingsReady?: boolean;
  settings?: ControllerSettings;
  job?: ControllerJob | null;
  record?: { key?: string; source?: string; usage?: ControllerUsage | null } | null;
  player?: {
    lastSkip?: LastSkipInfo | null;
  };
}

export type PetStateProjector = (state: PetStateInput) => PetStateCard;

export type ContentTransportRequest = (payload: RuntimeMessage) => Promise<RuntimeResponse>;
export type ContentTransportSubscribe = (listener: (data: RuntimeMessage) => void) => () => void;

export function getPlayerCore(): PlayerCoreApi {
  return globalThis.BiliSkipPlayer as unknown as PlayerCoreApi;
}

export function getTimelineConstructor(): TimelineConstructor {
  return globalThis.BiliSkipTimeline as unknown as TimelineConstructor;
}

export function getPlayerAssets(): BiliSkipPlayerAssetsMap {
  return globalThis.BiliSkipPlayerAssets as BiliSkipPlayerAssetsMap;
}

export function getPetAssets(): PetAssets {
  return globalThis.BiliSkipPetAssets as unknown as PetAssets;
}

export function createPetStateProjector(): PetStateProjector {
  const factory = globalThis.BiliSkipPetState as unknown as () => PetStateProjector;
  return factory();
}

export type { BiliSkipPlayerPanelHandle, BiliSkipPlayerPanelOptions };
