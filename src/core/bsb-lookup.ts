import { boundedBody } from "./bilibili.js";
import type { AnyRecord, Fetcher, VideoContext } from "./types.js";

const BSB_LOOKUP_TIMEOUT_MS = 6000;
const BSB_HEDGE_DELAY_MS = 1500;

export type BsbLookupOutcome = { settled: boolean; value: AnyRecord | null };

async function fetchBsbLookupFromNode(
  fetcher: Fetcher,
  base: string,
  prefix4: string,
  video: VideoContext["video"],
  parseSegments: (rawBody: unknown, video: VideoContext["video"]) => AnyRecord[],
): Promise<BsbLookupOutcome> {
  try {
    const response = await fetcher(
      `${base}/api/skipSegments/${prefix4}?category=sponsor&actionType=skip`,
      {
        headers: { Accept: "application/json" },
        credentials: "omit",
        redirect: "follow",
        signal: AbortSignal.timeout(BSB_LOOKUP_TIMEOUT_MS),
      },
    );
    if (response.url && new URL(response.url).protocol !== "https:") {
      return { settled: false, value: null };
    }
    if (response.status === 404) {
      return { settled: true, value: null };
    }
    if (!response.ok) {
      return { settled: response.status < 500, value: null };
    }
    const rawBody = JSON.parse(new TextDecoder().decode(await boundedBody(response, 512 * 1024)));
    const segments = parseSegments(rawBody, video);
    if (!segments.length) {
      return { settled: true, value: null };
    }
    return {
      settled: true,
      value: {
        schemaVersion: 2,
        skipSetId: null,
        sharedSource: "bsb-live",
        sourceVersion: "bsb-api-v1",
        model: "bsb-community",
        priority: 100,
        tsha: null,
        summary: "空降助手社区实时赞助标记",
        segments,
      },
    };
  } catch {
    return { settled: false, value: null };
  }
}

function waitForSettledNode(
  task: Promise<BsbLookupOutcome>,
  onSettled: (res: BsbLookupOutcome) => void,
): void {
  void task.then(onSettled, () => onSettled({ settled: false, value: null }));
}

export async function lookupWithHedge(
  fetcher: Fetcher,
  candidates: string[],
  prefix4: string,
  video: VideoContext["video"],
  parseSegments: (rawBody: unknown, video: VideoContext["video"]) => AnyRecord[],
): Promise<AnyRecord | null> {
  if (candidates.length === 1) {
    const single = await fetchBsbLookupFromNode(
      fetcher,
      candidates[0],
      prefix4,
      video,
      parseSegments,
    );
    return single.settled ? single.value : null;
  }
  return new Promise<AnyRecord | null>((resolve) => {
    let finished = false;
    let remaining = 2;
    let backupStarted = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: AnyRecord | null) => {
      if (finished) {
        return;
      }
      finished = true;
      if (hedgeTimer !== null) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      resolve(value);
    };
    const handleResult = (res: BsbLookupOutcome) => {
      if (finished) {
        return;
      }
      if (res.settled) {
        finish(res.value);
        return;
      }
      remaining -= 1;
      if (!backupStarted) {
        startBackup();
      } else if (remaining <= 0) {
        finish(null);
      }
    };
    const startBackup = () => {
      if (finished || backupStarted) {
        return;
      }
      backupStarted = true;
      if (hedgeTimer !== null) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      waitForSettledNode(
        fetchBsbLookupFromNode(fetcher, candidates[1], prefix4, video, parseSegments),
        handleResult,
      );
    };
    hedgeTimer = setTimeout(startBackup, BSB_HEDGE_DELAY_MS);
    waitForSettledNode(
      fetchBsbLookupFromNode(fetcher, candidates[0], prefix4, video, parseSegments),
      handleResult,
    );
  });
}
