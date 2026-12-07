import React from "react";
import { Composition, registerRoot } from "remotion";
import { NicoSkipV1Intro } from "./v1-intro.js";
import timeline from "../v1.0/timeline.json";

registerRoot(() =>
  React.createElement(Composition, {
    id: "NicoSkipV1Intro",
    component: NicoSkipV1Intro,
    width: timeline.width,
    height: timeline.height,
    fps: timeline.fps,
    durationInFrames: timeline.durationInFrames,
  }),
);
