import { asrApiScenario } from "./asr-api.mjs";
import { bsbCommunityScenario } from "./bsb-community.mjs";
import { collectionStressScenario } from "./collection-stress.mjs";
import { llmGatewayScenario } from "./llm-gateway.mjs";
import { localAsrScenario } from "./local-asr.mjs";
import { longVideoAsrScenario } from "./long-video-asr.mjs";
import { manualMarkScenario } from "./manual-mark.mjs";
import { noSubtitleSharedScenario } from "./no-subtitle-shared.mjs";
import { playbackUrlsScenario } from "./playback-urls.mjs";
import { playerShortcutsScenario } from "./player-shortcuts.mjs";
import { settingsPresetsScenario } from "./settings-presets.mjs";
import { spaAutoplayScenario } from "./spa-autoplay.mjs";

export const PLAYER_SKIP_SCENARIO = Object.freeze({
  id: "player-skip",
  title: "真实 B 站视频页标记、面板、自动跳过与刷新本地缓存",
  suite: "player",
  targets: ["chrome", "userscript"],
});

export const LOCAL_SCENARIOS = Object.freeze([
  settingsPresetsScenario,
  llmGatewayScenario,
  asrApiScenario,
  spaAutoplayScenario,
]);

export const PLAYER_SCENARIOS = Object.freeze([
  PLAYER_SKIP_SCENARIO,
  playbackUrlsScenario,
  manualMarkScenario,
  playerShortcutsScenario,
  longVideoAsrScenario,
  localAsrScenario,
  collectionStressScenario,
  bsbCommunityScenario,
  noSubtitleSharedScenario,
]);

export const ALL_SCENARIOS = Object.freeze([...LOCAL_SCENARIOS, ...PLAYER_SCENARIOS]);

export const SCENARIO_IDS = Object.freeze(ALL_SCENARIOS.map((item) => item.id));

export function selectScenarios({ suite = "all", only = [], target = "chrome" } = {}) {
  const validIds = new Set(SCENARIO_IDS);
  for (const id of only) {
    if (!validIds.has(id)) {
      throw new Error(`Unknown scenario "${id}" in --only. Available: ${SCENARIO_IDS.join(", ")}`);
    }
  }
  const onlySet = only.length > 0 ? new Set(only) : null;
  return ALL_SCENARIOS.filter((scenario) => {
    if (!scenario.targets.includes(target)) {
      return false;
    }
    if (onlySet) {
      return onlySet.has(scenario.id);
    }
    if (suite === "all") {
      return true;
    }
    return scenario.suite === suite;
  });
}
