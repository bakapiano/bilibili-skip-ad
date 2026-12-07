import React from "react";
import { Composition, registerRoot } from "remotion";
import { NicoSkipV1Cover } from "./v1-cover.js";
import { V1_COVER } from "./v1-design.js";

registerRoot(() =>
  React.createElement(Composition, {
    id: "NicoSkipV1Cover",
    component: NicoSkipV1Cover,
    width: V1_COVER.width,
    height: V1_COVER.height,
    fps: 30,
    durationInFrames: 1,
  }),
);
