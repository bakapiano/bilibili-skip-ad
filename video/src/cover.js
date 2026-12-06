import React, { useEffect, useState } from "react";
import { AbsoluteFill, Img, cancelRender, continueRender, delayRender, staticFile } from "remotion";
import { COVER_LAYOUT } from "./cover-layout.js";

const h = React.createElement;
const BLUE = "#079ed1";
const NAVY = "#153b55";

function useCoverFont() {
  const [handle] = useState(() => delayRender("Load cover typography"));
  useEffect(() => {
    const font = new FontFace("BiliSkip Cover", `url(${staticFile("fonts/NotoSansSC-VF.ttf")})`, {
      weight: "100 900",
    });
    font.load().then((loaded) => {
      document.fonts.add(loaded);
      continueRender(handle);
    }, cancelRender);
  }, [handle]);
}

export function BiliSkipCover() {
  useCoverFont();
  return h(
    AbsoluteFill,
    {
      style: {
        background: "#f3f8ff",
        color: NAVY,
        fontFamily: "BiliSkip Cover, sans-serif",
        overflow: "hidden",
      },
    },
    h("div", {
      style: {
        position: "absolute",
        width: 1100,
        height: 1100,
        borderRadius: "50%",
        background: "#e0f0fc",
        left: 895,
        top: -10,
      },
    }),
    h("div", {
      style: {
        position: "absolute",
        width: 870,
        height: 870,
        border: "2px solid #c9e5f6",
        borderRadius: "50%",
        left: 1010,
        top: 105,
      },
    }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: COVER_LAYOUT.title.x,
          top: COVER_LAYOUT.title.y,
          width: COVER_LAYOUT.title.width,
          height: COVER_LAYOUT.title.height,
        },
      },
      h(
        "div",
        {
          style: {
            position: "absolute",
            top: 0,
            left: 0,
            display: "flex",
            alignItems: "center",
            gap: 24,
          },
        },
        h(
          "span",
          {
            style: {
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 154,
              height: 140,
              paddingBottom: 7,
              background: BLUE,
              borderRadius: 22,
              color: "#fff",
              fontSize: 103,
              fontWeight: 850,
              letterSpacing: -6,
            },
          },
          "AI",
        ),
        h(
          "span",
          { style: { fontSize: 132, fontWeight: 850, letterSpacing: -5, lineHeight: 1.25 } },
          "自动跳过",
        ),
      ),
      h("div", {
        style: {
          position: "absolute",
          left: 8,
          top: 345,
          width: 780,
          height: 21,
          background: "#ffd56e",
          transform: "rotate(-0.9deg)",
          borderRadius: 8,
        },
      }),
      h(
        "div",
        {
          style: {
            position: "absolute",
            left: -4,
            top: 180,
            fontSize: 141,
            fontWeight: 850,
            letterSpacing: -6,
            lineHeight: 1.25,
            whiteSpace: "nowrap",
          },
        },
        "B站恰饭片段",
      ),
    ),
    h(Img, {
      src: staticFile("images/logo.svg"),
      style: {
        position: "absolute",
        left: COVER_LAYOUT.logo.x,
        top: COVER_LAYOUT.logo.y,
        width: COVER_LAYOUT.logo.width,
        height: COVER_LAYOUT.logo.height,
        filter: "drop-shadow(0 24px 25px #2d6c9510)",
      },
    }),
  );
}
