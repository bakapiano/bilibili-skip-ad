import { AbsoluteFill, Img, staticFile } from "remotion";
import { V1_COVER, V1_FONT_FAMILY, V1_PALETTE, h, useV1Font } from "./v1-design.js";

const BLUE = V1_PALETTE.blue;
const NAVY = V1_PALETTE.lightInk;

export function NicoSkipV1Cover() {
  useV1Font();
  const { title, logo } = V1_COVER;

  return h(
    AbsoluteFill,
    {
      style: {
        background: V1_PALETTE.lightBg,
        color: NAVY,
        fontFamily: V1_FONT_FAMILY,
        overflow: "hidden",
      },
    },
    // Soft concentric circles framing the right-hand logo (matching video/src/cover.js)
    h("div", {
      style: {
        position: "absolute",
        width: 1100,
        height: 1100,
        borderRadius: "50%",
        background: "#e0f0fc",
        left: 872,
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
        left: 987,
        top: 105,
      },
    }),
    // Minimalist left title block strictly inside the centered 4:3 safe crop
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: title.x,
          top: title.y,
          width: title.width,
          height: title.height,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
        },
      },
      // Line 1: [AI] blue badge + 自动识别并跳过
      h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: 20,
          },
        },
        h(
          "span",
          {
            style: {
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 122,
              height: 110,
              paddingBottom: 5,
              background: BLUE,
              borderRadius: 20,
              color: "#ffffff",
              fontSize: 80,
              fontWeight: 850,
              letterSpacing: -4,
              flex: "none",
            },
          },
          V1_COVER.badgeText,
        ),
        h(
          "span",
          {
            style: {
              fontSize: 102,
              fontWeight: 860,
              letterSpacing: -4,
              lineHeight: 1.18,
              color: NAVY,
              whiteSpace: "nowrap",
            },
          },
          V1_COVER.titleLine1,
        ),
      ),
      // Line 2: NicoNico 上视频恰饭片段 + tilted warm highlighter underline
      h(
        "div",
        {
          style: {
            position: "relative",
            marginTop: 28,
            alignSelf: "flex-start",
          },
        },
        h("div", {
          style: {
            position: "absolute",
            left: 2,
            right: -4,
            bottom: -10,
            height: 19,
            background: "#ffd56e",
            transform: "rotate(-0.8deg)",
            borderRadius: 8,
          },
        }),
        h(
          "div",
          {
            style: {
              position: "relative",
              fontSize: 78,
              fontWeight: 880,
              letterSpacing: -2.4,
              lineHeight: 1.22,
              color: NAVY,
              whiteSpace: "nowrap",
            },
          },
          V1_COVER.titleLine2,
        ),
      ),
      // Line 3: 的浏览器插件 + subtle 1.0 blue tag
      h(
        "div",
        {
          style: {
            marginTop: 32,
            display: "flex",
            alignItems: "center",
            gap: 20,
          },
        },
        h(
          "span",
          {
            style: {
              fontSize: 72,
              fontWeight: 820,
              letterSpacing: -2,
              lineHeight: 1.2,
              color: "#224d6c",
              whiteSpace: "nowrap",
            },
          },
          V1_COVER.titleLine3,
        ),
        h(
          "span",
          {
            style: {
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "6px 20px",
              borderRadius: 14,
              background: "#e0f2fe",
              border: `2.5px solid ${BLUE}`,
              color: BLUE,
              fontSize: 40,
              fontWeight: 850,
              letterSpacing: -0.5,
              fontVariantNumeric: "tabular-nums",
            },
          },
          V1_COVER.versionTag,
        ),
      ),
    ),
    // Original project blue logo prominently centered on the right
    h(Img, {
      src: staticFile("images/logo.svg"),
      style: {
        position: "absolute",
        left: logo.x,
        top: logo.y,
        width: logo.width,
        height: logo.height,
        filter: "drop-shadow(0 24px 25px #2d6c9510)",
      },
    }),
  );
}
