import React from "react";
import { Composition, registerRoot } from "remotion";
import { BiliSkipPetCover, PET_COVER } from "./pet-design.js";

registerRoot(() =>
  React.createElement(Composition, {
    id: "BiliSkipPetCover",
    component: BiliSkipPetCover,
    width: PET_COVER.width,
    height: PET_COVER.height,
    fps: 30,
    durationInFrames: 1,
  }),
);
