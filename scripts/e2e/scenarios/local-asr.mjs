import { longVideoAsrScenario } from "./long-video-asr.mjs";

export const localAsrScenario = {
  id: "local-asr",
  title: "无字幕视频本地离线 SenseVoice WASM 转写全链路（Chrome Offscreen / 油猴 SRI Worker）",
  suite: "player",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    return longVideoAsrScenario.run({
      ...ctx,
      options: {
        ...ctx.options,
        asrMode: "local",
      },
    });
  },
};
