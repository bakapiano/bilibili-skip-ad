import React from "react";
import { Composition, registerRoot } from "remotion";
import { BiliSkipIntro } from "./intro.js";
import timeline from "../timeline.json";

function Root() {
  return React.createElement(Composition, {
    id: "BiliSkipIntro",
    component: BiliSkipIntro,
    durationInFrames: timeline.durationInFrames,
    fps: timeline.fps,
    width: timeline.width,
    height: timeline.height,
  });
}

registerRoot(Root);
