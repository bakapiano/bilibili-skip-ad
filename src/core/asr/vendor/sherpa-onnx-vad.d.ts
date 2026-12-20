import type { SherpaRuntime } from "./runtime.js";

export interface VadPart {
  start: number;
  samples: Float32Array;
}

export class Vad {
  handle: unknown;
  constructor(config: Record<string, unknown>, runtime: SherpaRuntime);
  reset(): void;
  isEmpty(): boolean;
  front(): VadPart;
  pop(): void;
  acceptWaveform(samples: Float32Array): void;
  flush(): void;
}
