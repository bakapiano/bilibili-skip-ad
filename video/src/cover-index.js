import React from "react";
import { Composition, registerRoot } from "remotion";
import { BiliSkipCover } from "./cover.js";
import { COVER_LAYOUT } from "./cover-layout.js";

function CoverRoot() {
  return React.createElement(Composition, {
    id: "BiliSkipCover",
    component: BiliSkipCover,
    durationInFrames: 1,
    fps: 30,
    width: COVER_LAYOUT.width,
    height: COVER_LAYOUT.height,
  });
}

registerRoot(CoverRoot);
