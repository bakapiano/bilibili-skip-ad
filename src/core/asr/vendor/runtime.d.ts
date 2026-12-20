export interface SherpaRuntime {
  HEAPU8: Uint8Array;
  getPreloadedPackage?: () => ArrayBuffer;
  wasmBinary?: Uint8Array;
}

export function createSherpa(options: {
  noInitialRun: boolean;
  wasmBinary: Uint8Array;
  getPreloadedPackage: () => ArrayBuffer;
  print: (text: unknown) => void;
  printErr: (text: unknown) => void;
}): Promise<SherpaRuntime>;
