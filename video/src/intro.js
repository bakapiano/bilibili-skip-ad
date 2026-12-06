import React, { useEffect, useState } from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  continueRender,
  delayRender,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import timeline from "../timeline.json";
import capture from "../public/capture.json";

const h = React.createElement;
const BLUE = "#079ed1";
const NAVY = "#193b52";
const MUTED = "#6c8597";
const GOLD = "#f6a817";
const FONT = "BiliSkip Noto, sans-serif";
const text = (content, style = {}) => h("div", { style }, content);
const image = (file, style = {}) => h(Img, { src: staticFile(`images/${file}`), style });

function useFont() {
  const [handle] = useState(() => delayRender("Load tracked Noto Sans SC font"));
  useEffect(() => {
    const font = new FontFace("BiliSkip Noto", `url(${staticFile("fonts/NotoSansSC-VF.ttf")})`, {
      weight: "100 900",
    });
    font
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        continueRender(handle);
      })
      .catch((error) => {
        throw error;
      });
  }, [handle]);
}

function Shell({ number, title, children }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rise = spring({ frame, fps, config: { damping: 24, stiffness: 120 } });
  return h(
    AbsoluteFill,
    { style: { color: NAVY, background: "#f2f7fb", fontFamily: FONT, padding: "56px 80px" } },
    h("div", {
      style: {
        position: "absolute",
        inset: 0,
        backgroundImage: "radial-gradient(#cbdce5 1px, transparent 1px)",
        backgroundSize: "32px 32px",
        opacity: 0.24,
      },
    }),
    h(
      "header",
      {
        style: {
          height: 64,
          display: "flex",
          alignItems: "center",
          gap: 18,
          borderBottom: "1px solid #d5e4ed",
          paddingBottom: 20,
        },
      },
      image("logo.svg", { width: 40, height: 40 }),
      text("BiliSkip", { fontSize: 26, fontWeight: 750, letterSpacing: -1 }),
      text("/", { color: "#a7bccb", margin: "0 8px" }),
      text(title, { fontSize: 25, color: MUTED }),
      text(`${String(number).padStart(2, "0")} / 08`, {
        marginLeft: "auto",
        color: "#7e98aa",
        fontSize: 18,
        letterSpacing: 3,
      }),
    ),
    h(
      "div",
      {
        style: {
          transform: `translateY(${(1 - rise) * 22}px)`,
          opacity: Math.min(1, frame / 8),
          position: "absolute",
          top: 154,
          left: 80,
          right: 80,
          bottom: 142,
        },
      },
      children,
    ),
    text("字幕识别 · 本地缓存 · 按需跳过", {
      position: "absolute",
      bottom: 108,
      left: 80,
      fontSize: 17,
      color: "#89a0b0",
    }),
    text(timeline.voice, {
      position: "absolute",
      bottom: 108,
      right: 80,
      fontSize: 17,
      color: "#89a0b0",
    }),
  );
}

function BrowserCard({ children, label, style = {} }) {
  return h(
    "div",
    {
      style: {
        overflow: "hidden",
        borderRadius: 18,
        border: "1px solid #cbdfe9",
        background: "#fff",
        boxShadow: "0 20px 65px #234f681c",
        ...style,
      },
    },
    h(
      "div",
      {
        style: {
          height: 39,
          borderBottom: "1px solid #e4edf3",
          background: "#fbfdff",
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "0 17px",
        },
      },
      ...["#dd6e69", "#dfbe67", "#80b5a4"].map((color) =>
        h("span", {
          key: color,
          style: { width: 8, height: 8, borderRadius: "50%", background: color },
        }),
      ),
      text(label, { fontSize: 14, color: "#8ba0af", marginLeft: 15 }),
    ),
    children,
  );
}

function Pill({ children, gold = false, style = {} }) {
  return h(
    "div",
    {
      style: {
        display: "inline-flex",
        alignItems: "center",
        background: gold ? "#fff3d6" : "#e0f2fa",
        color: gold ? "#9b670f" : "#127eaa",
        padding: "10px 18px",
        borderRadius: 9,
        fontSize: 23,
        fontWeight: 550,
        ...style,
      },
    },
    children,
  );
}

function SideCopy({ eyebrow, title, details = [] }) {
  return h(
    "div",
    { style: { position: "absolute", left: 0, top: 36, width: 370 } },
    text(eyebrow, {
      color: BLUE,
      fontSize: 19,
      letterSpacing: 2,
      marginBottom: 20,
      fontWeight: 600,
    }),
    text(title, {
      fontSize: 50,
      fontWeight: 730,
      lineHeight: 1.35,
      whiteSpace: "pre-line",
      letterSpacing: -1.5,
    }),
    ...details.map((item, index) =>
      h(
        "div",
        {
          key: item,
          style: {
            display: "flex",
            alignItems: "flex-start",
            gap: 12,
            marginTop: index === 0 ? 34 : 22,
            color: MUTED,
            fontSize: 23,
            lineHeight: 1.65,
          },
        },
        h("span", {
          style: {
            width: 6,
            height: 6,
            marginTop: 17,
            borderRadius: "50%",
            background: BLUE,
            flex: "none",
          },
        }),
        item,
      ),
    ),
  );
}

function Intro() {
  const frame = useCurrentFrame();
  const float = interpolate(frame, [0, 140], [0, -8], { extrapolateRight: "clamp" });
  return h(
    Shell,
    { number: 1, title: "B站恰饭片段，按需跳过" },
    h(
      "div",
      { style: { position: "absolute", left: 15, top: 33, width: 620 } },
      image("logo.svg", {
        width: 132,
        height: 132,
        marginBottom: 36,
        transform: `translateY(${float}px)`,
      }),
      text("BiliSkip", { fontSize: 112, fontWeight: 800, letterSpacing: -7, lineHeight: 1.1 }),
      text("视频继续，广告跳过。", {
        fontSize: 42,
        color: "#55778c",
        marginTop: 22,
        letterSpacing: -1,
      }),
      h(Pill, { style: { marginTop: 39 } }, "DeepSeek + 视频字幕"),
      text("Chrome 扩展 0.1.10  /  油猴脚本", { marginTop: 28, color: MUTED, fontSize: 21 }),
    ),
    h(
      BrowserCard,
      {
        label: "biliskipad.bakapiano.com",
        style: { position: "absolute", left: 670, top: 20, width: 1090, height: 667 },
      },
      image("website.png", { width: "100%", display: "block" }),
    ),
  );
}

function Install() {
  return h(
    Shell,
    { number: 2, title: "选择习惯的安装方式" },
    h(SideCopy, {
      eyebrow: "INSTALL",
      title: "油猴 / Chrome\n都可以",
      details: ["官网提供安装指引", "Greasy Fork 一键安装", "Chrome 商店 / ZIP"],
    }),
    h(
      BrowserCard,
      {
        label: "官网 · 安装方式",
        style: { position: "absolute", left: 410, top: 10, width: 1350, height: 670 },
      },
      image("install.png", {
        width: "100%",
        height: 628,
        objectFit: "contain",
        objectPosition: "top",
      }),
    ),
  );
}

function Settings() {
  const frame = useCurrentFrame();
  const badge = frame < 130 ? "个人 API Key · 字幕授权" : "Switch 即时保存 · 分区导航";
  return h(
    Shell,
    { number: 3, title: "设置一次，按需自动分析" },
    h(SideCopy, {
      eyebrow: "YOUR SETTINGS",
      title: "填 Key\n开自动分析",
      details: ["先确认字幕发送授权", "设置修改自动保存", "左侧快速定位分区"],
    }),
    h(
      BrowserCard,
      {
        label: "BiliSkip · 扩展设置",
        style: { position: "absolute", left: 410, top: 0, width: 1350, height: 685 },
      },
      image("settings.png", { width: "100%", display: "block" }),
    ),
    h(
      Pill,
      { style: { position: "absolute", left: 960, bottom: 10, boxShadow: "0 8px 20px #153b5215" } },
      badge,
    ),
  );
}

function Demo({ duration }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const videoStart = 70;
  const available = (duration - videoStart - 8) / fps;
  const speed = Math.max(1, capture.clip.duration / available);
  return h(
    Shell,
    { number: 4, title: "原生播放器 · 真实跳转" },
    h(
      BrowserCard,
      { label: "BV1Lmd2BAEad · 实机画面，原视频静音", style: { width: 1760, height: 689 } },
      frame < videoStart
        ? image("player-panel.png", {
            width: "100%",
            height: 648,
            objectFit: "contain",
            background: "#edf4fa",
          })
        : h(
            Sequence,
            { from: videoStart, layout: "none" },
            h(OffthreadVideo, {
              src: staticFile("clips/player-demo.webm"),
              muted: true,
              playbackRate: speed,
              style: { width: "100%", height: 648, objectFit: "contain", background: "#edf4fa" },
            }),
          ),
    ),
    h(
      Pill,
      { gold: true, style: { position: "absolute", right: 25, top: 51, fontSize: 21 } },
      frame < videoStart ? "点击小电视 → 右侧面板" : "02:05.97 → 02:55.75",
    ),
    text(frame < videoStart ? "" : `连续录屏 · ${speed.toFixed(2)}× 回放`, {
      position: "absolute",
      left: 24,
      bottom: 18,
      fontSize: 16,
      background: "#fffE",
      padding: "6px 11px",
      borderRadius: 6,
      color: MUTED,
    }),
  );
}

function Cost() {
  return h(
    Shell,
    { number: 5, title: "已有结果，直接复用" },
    text("共享缓存命中", { position: "absolute", left: 70, top: 40, color: MUTED, fontSize: 32 }),
    text("¥0", {
      position: "absolute",
      left: 55,
      top: 84,
      fontSize: 225,
      color: BLUE,
      fontWeight: 800,
      letterSpacing: -14,
      lineHeight: 1.2,
    }),
    text("本轮 DeepSeek 请求：0 次", {
      position: "absolute",
      left: 70,
      top: 377,
      fontSize: 28,
      color: NAVY,
    }),
    h(Pill, { style: { position: "absolute", left: 70, top: 445 } }, "没填 Key，也能用共享结果"),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 810,
          top: 40,
          width: 900,
          padding: "40px 45px",
          borderRadius: 20,
          border: "1px solid #d6e4ed",
          background: "#fff",
        },
      },
      text("新识别 · 历史样例", { fontSize: 24, color: MUTED }),
      text("8分46秒 / 214句字幕", { fontSize: 36, marginTop: 22, fontWeight: 650 }),
      text("≈ ¥0.0008–0.0015", {
        fontSize: 59,
        letterSpacing: -2,
        color: NAVY,
        fontWeight: 720,
        marginTop: 26,
      }),
      text("一轮 DeepSeek Flash，含输入缓存命中", { fontSize: 23, color: MUTED, marginTop: 18 }),
      h("div", { style: { height: 1, background: "#e5edf3", margin: "28px 0" } }),
      text("2026-10-02 实测 · 2,865 输入 / 131 输出 tokens", { fontSize: 18, color: MUTED }),
      text("按 2026-09-29 价格快照估算；实际账单以服务商为准", {
        fontSize: 17,
        color: "#8c9ca9",
        marginTop: 10,
      }),
    ),
    text("每一份共享结果，都让下一个人少做一次识别。", {
      position: "absolute",
      bottom: 14,
      left: 70,
      fontSize: 28,
      color: "#638497",
    }),
  );
}

function Asr() {
  return h(
    Shell,
    { number: 6, title: "字幕缺失时，还有本地转写" },
    h(SideCopy, {
      eyebrow: "ON YOUR DEVICE",
      title: "音频转字幕\n在本机完成",
      details: ["按需开启 SenseVoice", "首次下载约 239MB", "CPU 并发可调"],
    }),
    h(
      BrowserCard,
      {
        label: "BiliSkip · 本地语音转写",
        style: { position: "absolute", left: 455, top: 0, width: 1260, height: 600 },
      },
      image("asr.png", { width: "100%", height: 559, objectFit: "contain", objectPosition: "top" }),
    ),
    text("完整转写字幕上传有独立开关，可在设置中调整。", {
      position: "absolute",
      left: 475,
      bottom: 25,
      fontSize: 22,
      color: MUTED,
    }),
  );
}

const references = [
  ["小电视空降助手", "hanydd / BilibiliSponsorBlock", "播放器交互与社区标记"],
  ["bilijump-ai", "qingmeng1 / bilijump-ai", "字幕与 AI 跳广告流程"],
  ["biliadskip", "chemhunter / biliadskip", "浏览器端识别思路"],
  ["bilibili-ai-subtitle", "ccBilly-aipm / bilibili-ai-subtitle", "字幕获取与处理"],
];

function References() {
  const frame = useCurrentFrame();
  return h(
    Shell,
    { number: 7, title: "感谢开源社区" },
    text("调研参考", { fontSize: 46, fontWeight: 740, marginBottom: 28, letterSpacing: -1 }),
    h(
      "div",
      { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 22 } },
      ...references.map(([name, repo, note], index) =>
        h(
          "div",
          {
            key: repo,
            style: {
              background: "#fff",
              border: "1px solid #dbe7f0",
              borderRadius: 15,
              padding: "30px 34px",
              opacity: interpolate(frame, [index * 7, index * 7 + 10], [0, 1], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              }),
            },
          },
          text(name, { fontSize: 32, fontWeight: 700, color: NAVY }),
          text(repo, { fontSize: 21, color: "#1985b0", marginTop: 12 }),
          text(note, { fontSize: 21, color: MUTED, marginTop: 18 }),
        ),
      ),
    ),
    text("项目及参考链接放在视频简介中。", { fontSize: 22, color: MUTED, marginTop: 30 }),
  );
}

function Outro() {
  return h(
    Shell,
    { number: 8, title: "欢迎来试试" },
    h(
      "div",
      {
        style: {
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          paddingTop: 4,
        },
      },
      image("logo.svg", { width: 132, height: 132 }),
      text("BiliSkip", { fontSize: 90, letterSpacing: -5, fontWeight: 800, marginTop: 14 }),
      text("biliskipad.bakapiano.com", {
        color: BLUE,
        fontSize: 43,
        marginTop: 21,
        fontWeight: 550,
      }),
      text("github.com/bakapiano/bilibili-skip-ad", { color: MUTED, fontSize: 29, marginTop: 18 }),
      h(
        "div",
        { style: { display: "flex", gap: 15, marginTop: 35 } },
        h(Pill, null, "安装试用"),
        h(Pill, null, "Issue / PR"),
        h(Pill, { gold: true }, "MIT"),
      ),
    ),
  );
}

const scenes = {
  intro: Intro,
  install: Install,
  settings: Settings,
  demo: Demo,
  cost: Cost,
  asr: Asr,
  references: References,
  outro: Outro,
};

export function BiliSkipIntro() {
  useFont();
  const frame = useCurrentFrame();
  const allCaptions = timeline.segments.flatMap((segment) => segment.captions);
  const caption = allCaptions.find(
    (line) => frame >= line.from && frame < line.from + line.durationInFrames,
  );
  return h(
    AbsoluteFill,
    { style: { background: "#f2f7fb", fontFamily: FONT } },
    ...timeline.segments.map((segment, index) => {
      const from = index === 0 ? 0 : segment.from;
      const to = timeline.segments[index + 1]?.from ?? timeline.durationInFrames;
      return h(
        Sequence,
        { key: segment.id, from, durationInFrames: to - from },
        h(scenes[segment.scene], { duration: to - from }),
      );
    }),
    h(Audio, { src: staticFile("audio/narration.wav"), volume: 1 }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          height: 86,
          background: NAVY,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#fff",
          fontSize: 34,
          fontWeight: 500,
          letterSpacing: 0.3,
        },
      },
      caption?.text || "",
    ),
    h("div", {
      style: {
        position: "absolute",
        bottom: 0,
        left: 0,
        height: 4,
        width: `${(frame / (timeline.durationInFrames - 1)) * 100}%`,
        background: GOLD,
      },
    }),
  );
}
