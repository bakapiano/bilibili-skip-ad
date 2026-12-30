import type { PlayerCoreApi, PlayerRecord, PlayerSegment } from "../../player/types";
import type { PanelAdapter } from "../../types/domain";

export type { PlayerCoreApi, PlayerRecord, PlayerSegment };

export interface PanelSettings {
  theme?: string;
  hasKey?: boolean;
  consent?: boolean;
  sharedRead?: boolean;
  sharedUpload?: boolean;
  autoUpload?: boolean;
  bsbRead?: boolean;
  bsbServerUrl?: string;
  autoSkip?: boolean;
  localOnly?: boolean;
  confidenceThreshold?: number;
  asrEnabled?: boolean;
  asrProvider?: string;
  asrApiUrl?: string;
  gatewayUrl?: string;
}

export interface PanelPlayer {
  ready?: boolean;
  canSkip?: boolean;
  canUndo?: boolean;
  currentTime?: number;
  duration?: number;
  pendingMarkStart?: number | null;
  editingActive?: boolean;
  editingMode?: boolean;
  editingExitSeq?: number;
  activeSegment?: { index: number } | null;
}

/** Public controller snapshot returned by `BILISKIP_CONTROL` commands. */
export interface PanelSnap {
  video?: { route?: string; bvid?: string } | null;
  videoTitle?: string;
  record?: PlayerRecord | null;
  recordToken?: string;
  subtitleSource?: string;
  settings?: PanelSettings;
  stage?: string;
  errorCode?: string;
  message?: string;
  warning?: string;
  busy?: boolean;
  analyzing?: boolean;
  awaitMedia?: boolean;
  exempt?: boolean;
  asrRequired?: boolean;
  editingActive?: boolean;
  editingMode?: boolean;
  editingExitSeq?: number;
  pendingMarkStart?: number | null;
  metrics?: { apiCalls: number; cacheHits: number };
  player?: PanelPlayer;
}

export interface ActiveInfo {
  tabId?: number;
  video?: { bvid?: string } | null;
  settings?: PanelSettings;
}

export interface PanelMountAdapter extends PanelAdapter {
  /** Optional inline SVG markup for the header logo (Shadow DOM drawers). */
  brandIconHtml?: string;
  /** Optional explicit container for the Preact panel skeleton. */
  mountNode?: HTMLElement | null;
}

export interface IndexedEl {
  index: number;
  el: HTMLElement;
}

export interface QueuedEdit {
  index: number;
  start: number;
  end: number;
  brand?: string;
}

export type EditableControl = HTMLInputElement | HTMLButtonElement;

export const ACTION_NAMES = [
  "analyze",
  "refresh",
  "online",
  "toggle",
  "skip",
  "undo",
  "upload",
] as const;

// Inline SVG paths for panel actions (fill-based 16x16 icons).
export const ICONS: Readonly<Record<string, string>> = {
  refresh: "M13.5 8a5.5 5.5 0 1 1-1.4-3.7l.9-.9V7H9.4l1.5-1.5A4 4 0 1 0 12 8h1.5z",
  info: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm-.75 3.1h1.5v1.4h-1.5V4.6zm0 2.5h1.5v4.3h-1.5V7.1z",
  play: "M4.5 3.2 12.8 8l-8.3 4.8V3.2z",
  jump: "M3 3.5 8.8 8 3 12.5v-9zm7.8 0h1.7v9h-1.7v-9z",
  sliders:
    "M2 4.5h5v1.5H2V4.5zm7-1h1.5v3.5H9V3.5zm2.5 1H14V6h-2.5V4.5zM2 10h2.5v1.5H2V10zm4-1H7.5v3.5H6V9zm2.5 1H14v1.5H8.5V10z",
  dismiss:
    "M9.7 13.4c-.4.4-1.1.3-1.4-.2L6.8 10H3.4c-.9 0-1.5-.8-1.3-1.7l1-4.2C3.3 3.4 3.9 3 4.6 3h5.9v7.2l-.8 3.2zM11.7 3H14v7h-2.3V3z",
  restore: "M6.5 4.5 3 8l3.5 3.5V9.2c2.8 0 4.6.9 5.9 2.8-.4-2.8-2.1-5.2-5.9-5.6V4.5z",
  plus: "M7.25 3h1.5v4.25H13v1.5H8.75V13h-1.5V8.75H3v-1.5h4.25V3z",
  check: "M6.4 11.7 3.2 8.5l1.1-1.1 2.1 2.1 5.3-5.3 1.1 1.1-6.4 6.4z",
  trash:
    "M5.5 2.5h5l.5 1H14V5H2V3.5h3l.5-1zM3.5 6h9l-.7 7.6a1 1 0 0 1-1 .9H5.2a1 1 0 0 1-1-.9L3.5 6z",
};
