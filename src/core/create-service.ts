import { BilibiliClient } from "./bilibili.js";
import { BsbClient } from "./bsb.js";
import { SharedClient } from "./providers.js";
import { TwoTierClient } from "./two-tier-client.js";
import { AnalysisService, type AnalysisServiceOptions } from "./service.js";
import type { Fetcher } from "./types.js";

export interface CreateAnalysisServiceOptions {
  db: AnalysisServiceOptions["db"];
  fetcher?: Fetcher;
  settings: AnalysisServiceOptions["settings"];
  asr?: AnalysisServiceOptions["asr"];
  sharedPermission?: (origin: string) => Promise<boolean>;
  bsbPermission?: (origin: string) => Promise<boolean>;
  gatewayPermission?: AnalysisServiceOptions["gatewayPermission"];
  notify?: AnalysisServiceOptions["notify"];
  taskLock?: AnalysisServiceOptions["taskLock"];
  keepAlive?: (() => unknown) | null;
  stream?: boolean;
  clock?: () => number;
  biliPause?: (ms: number) => Promise<void>;
}

export function createAnalysisService({
  db,
  fetcher = fetch,
  settings,
  asr,
  sharedPermission,
  bsbPermission,
  gatewayPermission,
  notify,
  taskLock,
  keepAlive = null,
  stream = true,
  clock = Date.now,
  biliPause,
}: CreateAnalysisServiceOptions): AnalysisService {
  return new AnalysisService({
    db,
    bili: new BilibiliClient(fetcher, biliPause),
    model: new TwoTierClient(fetcher, { clock, keepAlive, stream }),
    shared: new SharedClient(fetcher, sharedPermission),
    bsb: new BsbClient(fetcher, bsbPermission || sharedPermission),
    settings,
    asr,
    notify,
    taskLock,
    gatewayPermission,
  });
}
