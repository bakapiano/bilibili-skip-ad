import workerSource from "biliskip:asr-worker";
import { AsrEngine } from "../../core/asr/engine.js";
import { createModelFetch } from "./model-fetch.js";
import { AsrResourceGate, loadAsrResources } from "./asr-resources.js";
import type { GMApi } from "../../types/globals.js";
import type { GMFetcher } from "./network.js";

export interface UserscriptAsrEngine extends AsrEngine {
  availability: AsrResourceGate;
  ensureAvailable: () => Promise<void>;
}

export function userscriptAsr(gm: GMApi, fetcher: GMFetcher): UserscriptAsrEngine {
  const availability = new AsrResourceGate((signal) => loadAsrResources(gm, fetch, signal));
  const engine = new AsrEngine({
    fetcher,
    createWorker: () => {
      const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
      const worker = new Worker(url, { type: "module" });
      URL.revokeObjectURL(url);
      return worker;
    },
    resources: () => availability.load(),
    modelFetcher: createModelFetch(gm),
  }) as UserscriptAsrEngine;
  engine.availability = availability;
  engine.ensureAvailable = async () => {
    await availability.load();
  };
  return engine;
}
