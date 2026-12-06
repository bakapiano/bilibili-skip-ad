import React from "react";
import { Composition, registerRoot } from "remotion";
import { BiliSkipPetIntro } from "./pet-intro.js";
import timeline from "../pet-0.2/timeline.json";

registerRoot(() =>
  React.createElement(Composition, {
    id: "BiliSkipPetIntro",
    component: BiliSkipPetIntro,
    width: timeline.width,
    height: timeline.height,
    fps: timeline.fps,
    durationInFrames: timeline.durationInFrames,
  }),
);
