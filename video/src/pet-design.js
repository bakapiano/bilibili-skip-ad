import React, { useEffect, useState } from "react";
import { AbsoluteFill, Img, cancelRender, continueRender, delayRender, staticFile } from "remotion";

export const h = React.createElement;
export const PET_COLORS = {
  blue: "#079ed1",
  navy: "#233452",
  muted: "#7690a7",
  border: "#7298ca",
  gold: "#ffc954",
};
export const PET_COVER = {
  width: 1920,
  height: 1080,
  safeCrop: { x: 240, y: 0, width: 1440, height: 1080 },
  bubble: { x: 435, y: 65, width: 1050, height: 400 },
  portrait: { x: 430, y: 505, width: 480, height: 480 },
  logo: { x: 1010, y: 505, width: 480, height: 480 },
  logoInsideBubble: false,
  title: "帮你跳过恰饭片段的好模型",
};
export function usePetFont() {
  const [handle] = useState(() => delayRender("Load shared Chinese typography"));
  useEffect(() => {
    const font = new FontFace("BiliSkip Pet", `url(${staticFile("fonts/NotoSansSC-VF.ttf")})`, {
      weight: "100 900",
    });
    font.load().then((loaded) => {
      document.fonts.add(loaded);
      continueRender(handle);
    }, cancelRender);
  }, [handle]);
}
export const petText = (text, style = {}) => h("div", { style }, text);
export function PetBackdrop({ children }) {
  return h(
    AbsoluteFill,
    {
      style: {
        background: "#f0f7fc",
        color: PET_COLORS.navy,
        fontFamily: "BiliSkip Pet, sans-serif",
        overflow: "hidden",
      },
    },
    h("div", {
      style: {
        position: "absolute",
        width: 1450,
        height: 1450,
        borderRadius: "50%",
        left: 1100,
        top: 90,
        background: "#dfedf9",
      },
    }),
    h("div", {
      style: {
        position: "absolute",
        width: 1180,
        height: 1180,
        borderRadius: "50%",
        left: -720,
        top: -670,
        background: "#e6f1fb",
      },
    }),
    children,
  );
}
export function PetPortrait({ x, y, size, style = {} }) {
  return h(Img, {
    src: staticFile("pet-0.2/images/character.png"),
    style: {
      position: "absolute",
      left: x,
      top: y,
      width: size,
      height: size,
      objectFit: "contain",
      filter: "drop-shadow(0 16px 14px #426a8718)",
      ...style,
    },
  });
}
export function ThoughtBubble({
  x,
  y,
  width,
  height,
  first,
  second,
  firstSize = 70,
  secondSize = 102,
  opacity = 1,
  scale = 1,
  showLogo = true,
}) {
  return h(
    "div",
    {
      style: {
        position: "absolute",
        left: x,
        top: y,
        width,
        height,
        opacity,
        transform: `scale(${scale})`,
        transformOrigin: "50% 90%",
      },
    },
    h(
      "svg",
      {
        width: "100%",
        height: "100%",
        viewBox: "0 0 300 160",
        preserveAspectRatio: "none",
        style: { overflow: "visible", filter: "drop-shadow(0 8px 12px #53759a20)" },
      },
      h("path", {
        d: "M285 80C287 118 230 146 153 145C132 159 107 156 98 143C47 135 13 113 13 81C13 42 74 13 150 13C225 13 284 40 285 80Z",
        fill: "white",
        stroke: PET_COLORS.border,
        strokeWidth: 1.6,
      }),
    ),
    showLogo
      ? h(Img, {
          src: staticFile("pet-0.2/images/logo.svg"),
          style: {
            position: "absolute",
            left: "calc(50% - 43px)",
            top: height * 0.13,
            width: 86,
            height: 86,
          },
        })
      : null,
    petText(first, {
      position: "absolute",
      top: height * (showLogo ? 0.36 : 0.23),
      left: "8%",
      width: "84%",
      textAlign: "center",
      fontSize: firstSize,
      fontWeight: 760,
      lineHeight: 1.25,
      whiteSpace: "nowrap",
      letterSpacing: -2,
    }),
    petText(second, {
      position: "absolute",
      top: height * (showLogo ? 0.56 : 0.48),
      left: "8%",
      width: "84%",
      textAlign: "center",
      fontSize: secondSize,
      fontWeight: 850,
      color: PET_COLORS.blue,
      lineHeight: 1.25,
      whiteSpace: "nowrap",
      letterSpacing: -3,
    }),
  );
}
export function ThoughtDot({ x, y, width, opacity = 1, scale = 1 }) {
  return h("div", {
    style: {
      position: "absolute",
      left: x,
      top: y,
      width,
      height: width * 0.64,
      borderRadius: "50%",
      border: "3px solid #7298ca",
      background: "white",
      boxShadow: "0 4px 8px #53759a1a",
      opacity,
      transform: `scale(${scale})`,
    },
  });
}
export function BiliSkipPetCover() {
  usePetFont();
  const { bubble, portrait, logo } = PET_COVER;
  return h(
    PetBackdrop,
    null,
    h(ThoughtBubble, { ...bubble, first: "帮你跳过恰饭片段的", second: "好模型", showLogo: false }),
    h(ThoughtDot, { x: 730, y: 445, width: 43 }),
    h(ThoughtDot, { x: 695, y: 491, width: 24 }),
    h(PetPortrait, { x: portrait.x, y: portrait.y, size: portrait.width }),
    h(Img, {
      src: staticFile("pet-0.2/images/logo.svg"),
      style: {
        position: "absolute",
        left: logo.x,
        top: logo.y,
        width: logo.width,
        height: logo.height,
        objectFit: "contain",
        filter: "drop-shadow(0 16px 14px #426a8718)",
      },
    }),
  );
}
