import { BilibiliClient } from "./bilibili.js";
import { SharedClient } from "./providers.js";
import { TwoTierClient } from "./two-tier-client.js";
import { AnalysisService } from "./service.js";
function createAnalysisService({
  db,
  fetcher = fetch,
  settings,
  asr,
  sharedPermission,
  gatewayPermission,
  notify,
  taskLock,
  keepAlive = null,
  stream = true,
  clock = Date.now,
  biliPause
}) {
  return new AnalysisService({
    db,
    bili: new BilibiliClient(fetcher, biliPause),
    model: new TwoTierClient(fetcher, { clock, keepAlive, stream }),
    shared: new SharedClient(fetcher, sharedPermission),
    settings,
    asr,
    notify,
    taskLock,
    gatewayPermission
  });
}
export {
  createAnalysisService
};
