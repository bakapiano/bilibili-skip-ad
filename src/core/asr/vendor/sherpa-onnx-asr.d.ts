import type { SherpaRuntime } from "./runtime.js";

export interface OfflineStream {
  acceptWaveform(sampleRate: number, samples: Float32Array): void;
  free(): void;
}

export interface RecognitionResult {
  text?: string;
  tokens?: string[];
  timestamps?: number[];
  durations?: number[];
  lang?: string;
}

export class OfflineRecognizer {
  handle: unknown;
  constructor(config: Record<string, unknown>, runtime: SherpaRuntime);
  createStream(): OfflineStream;
  decode(stream: OfflineStream): void;
  getResult(stream: OfflineStream): RecognitionResult;
}
