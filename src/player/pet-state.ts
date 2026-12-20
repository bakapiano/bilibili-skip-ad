// Presentation only: a completion is billable here only after observing its live job.
import {
  getPetAssets,
  type ControllerUsage,
  type PetStateCard,
  type PetStateInput,
} from "./types.js";

interface CardSpec {
  scene: string;
  key?: string;
  values?: Record<string, string>;
  mood?: string;
  persistent?: boolean;
}

type RawCard = Omit<PetStateCard, "title">;

function usageValues(usage: ControllerUsage | null | undefined): Record<string, string> | null {
  return usage && Number.isFinite(usage.costCny) && (usage.costCny as number) >= 0
    ? { cost: (usage.costCny as number).toFixed(8).replace(/0+$/, "").replace(/\.$/, "") }
    : null;
}

function buildCard(route: string, activityId: number | undefined, spec: CardSpec): RawCard {
  return {
    key: `${route}:${activityId ?? ""}:${spec.key ?? spec.scene}`,
    scene: spec.scene,
    values: spec.values ?? {},
    mood: spec.mood ?? "idle",
    persistent: spec.persistent ?? false,
    visible: Boolean(route),
  };
}

function formatCard(state: PetStateInput, value: RawCard): PetStateCard {
  const defaults = getPetAssets().dialogues[value.scene];
  const custom = state.settings?.petDialogues?.[value.scene] || {};
  const title = (custom.title ?? defaults.title).replace(
    /\{(seconds|cost)\}/g,
    (_, token: string) => value.values[token] ?? "",
  );
  return { ...value, title };
}

function isValidAutoSkip(
  skip: NonNullable<PetStateInput["player"]>["lastSkip"],
  route: string,
): skip is NonNullable<NonNullable<PetStateInput["player"]>["lastSkip"]> {
  return Boolean(
    skip &&
    skip.automatic === true &&
    skip.route === route &&
    Number.isSafeInteger(skip.id) &&
    skip.id > 0 &&
    Number.isFinite(skip.seconds) &&
    skip.seconds > 0,
  );
}

function projectIdleOrRecord(
  state: PetStateInput,
  makeCard: (spec: CardSpec) => RawCard,
): PetStateCard {
  if (state.exempt) {
    return formatCard(state, makeCard({ scene: "exempt" }));
  }
  if (state.record && ["local-cache", "shared"].includes(state.record.source || "")) {
    return {
      ...makeCard({
        scene: "cache",
        key: `cache:${state.record.key}:${state.record.source}`,
        mood: "done",
      }),
      title: "",
    };
  }
  if (state.record) {
    return formatCard(state, makeCard({ scene: "record", key: `record:${state.record.key}` }));
  }
  return formatCard(state, makeCard({ scene: "idle" }));
}

function projectBusyCard(
  state: PetStateInput,
  makeCard: (spec: CardSpec) => RawCard,
): PetStateCard {
  const stage = state.job?.status === "running" ? state.job.stage : state.stage;
  const isAsr = String(stage).startsWith("asr") || /转写|音频/.test(state.message || "");
  return formatCard(
    state,
    makeCard({
      scene: isAsr ? "asr" : state.analyzing ? "analyzing" : "loading",
      key: `busy:${stage}`,
      mood: "working",
      persistent: true,
    }),
  );
}

class PetStateMachine {
  private route = "";
  private activityId: number | undefined;
  private lastSkipId: number | undefined;
  private skipCard: RawCard | null = null;
  private wasBusy = false;
  private readonly liveJobs = new Set<string>();

  private trackJob(state: PetStateInput): void {
    const job = state.job;
    if (!job?.id || job.status !== "running") {
      return;
    }
    this.liveJobs.add(job.id);
    if (this.liveJobs.size > 50) {
      const oldest = this.liveJobs.values().next().value;
      if (oldest !== undefined) {
        this.liveJobs.delete(oldest);
      }
    }
  }

  private updateSkipCard(
    state: PetStateInput,
    taskStarted: boolean,
    makeCard: (spec: CardSpec) => RawCard,
  ): void {
    const skip = state.player?.lastSkip;
    const newSkip = skip?.id !== this.lastSkipId;
    if (newSkip) {
      this.lastSkipId = skip?.id;
      this.skipCard = null;
      if (isValidAutoSkip(skip, this.route)) {
        const seconds = Math.max(0.1, skip.seconds).toFixed(1).replace(/\.0$/, "");
        this.skipCard = makeCard({
          scene: "skip",
          key: `skip:${skip.id}`,
          values: { seconds },
          mood: "done",
        });
      }
    }
    // Cache application can skip before the same task's finally block clears busy.
    if (!skip || state.exempt || state.stage === "error" || (taskStarted && !newSkip)) {
      this.skipCard = null;
    }
  }

  private projectJobCard(
    state: PetStateInput,
    makeCard: (spec: CardSpec) => RawCard,
  ): PetStateCard | null {
    const job = state.job;
    const live = Boolean(job?.id && this.liveJobs.has(job.id));
    if (state.stage === "error" || (live && job?.status === "error")) {
      return formatCard(
        state,
        makeCard({ scene: "error", key: `error:${job?.id || state.message}`, mood: "error" }),
      );
    }
    if (live && job?.status === "done" && job.stage === "done") {
      const values = usageValues(job.usage);
      return formatCard(
        state,
        makeCard({
          scene: values ? "done" : "doneUnknown",
          key: `done:${job.id}`,
          values: values || {},
          mood: "done",
        }),
      );
    }
    return null;
  }

  project = (state: PetStateInput): PetStateCard => {
    const taskStarted = Boolean(state.busy) && !this.wasBusy;
    this.wasBusy = Boolean(state.busy);
    const next = state.video?.route || "";
    if (next !== this.route || state.activityId !== this.activityId) {
      this.route = next;
      this.activityId = state.activityId;
      this.liveJobs.clear();
      // Mounting, refreshing or changing videos starts from the current playback state.
      this.lastSkipId = state.player?.lastSkip?.id;
      this.skipCard = null;
    }
    const makeCard = (spec: CardSpec): RawCard => buildCard(this.route, this.activityId, spec);
    this.trackJob(state);
    this.updateSkipCard(state, taskStarted, makeCard);
    if (this.skipCard) {
      return formatCard(state, this.skipCard);
    }
    const jobCard = this.projectJobCard(state, makeCard);
    if (jobCard) {
      return jobCard;
    }
    if (state.busy) {
      return projectBusyCard(state, makeCard);
    }
    return projectIdleOrRecord(state, makeCard);
  };
}

globalThis.BiliSkipPetState = (() => new PetStateMachine().project) as unknown as Record<
  string,
  unknown
>;
