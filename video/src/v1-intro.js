import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import timeline from "../v1.0/timeline.json";
import capture from "../v1.0/capture.json";
import {
  NicoBrowserFrame,
  NicoSkipMark,
  ProviderLogoSvg,
  SceneCanvas,
  TopBar,
  V1_PALETTE,
  h,
  useV1Font,
} from "./v1-design.js";

const SPRING_FAST = { damping: 18, stiffness: 150, mass: 0.75 };

function easeIn(frame, fps, delay = 0) {
  return spring({ frame: Math.max(0, frame - delay), fps, config: SPRING_FAST });
}

function resolveClip(key, fallback) {
  const entry = capture?.clips?.[key];
  if (typeof entry === "string") {
    return entry;
  }
  if (entry?.mp4) {
    return entry.mp4;
  }
  if (entry?.file) {
    return entry.file;
  }
  return fallback;
}

function resolveImage(key, fallback) {
  const entry = capture?.images?.[key];
  if (typeof entry === "string") {
    return entry;
  }
  if (entry?.file) {
    return entry.file;
  }
  return fallback;
}

// Scene 1: Hook (Light Paper) — long-video sponsor interruption + manual scrubbing frustration
function HookScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = easeIn(frame, fps, 0);
  const cardEnter = easeIn(frame, fps, 10);

  // Playhead enters sponsor block, then user drags back and forth looking for the end
  const playhead = interpolate(
    frame,
    [0, 36, 65, 92, 118, 150, 190],
    [19, 34, 49, 41, 56, 47, 63],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const inSponsor = playhead >= 31 && playhead <= 62;
  const cursorOffsetX = (playhead / 100) * 1540;

  return h(
    SceneCanvas,
    { dark: false },
    h(TopBar, { sectionLabel: "长视频观看痛点", dark: false }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 88,
          right: 88,
          top: 132,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 18}px)`,
        },
      },
      h(
        "div",
        {
          style: {
            fontSize: 66,
            fontWeight: 880,
            letterSpacing: -2.2,
            lineHeight: 1.18,
            color: V1_PALETTE.lightInk,
          },
        },
        "看 N站 长视频最烦什么？",
      ),
      h(
        "div",
        {
          style: {
            marginTop: 14,
            fontSize: 32,
            fontWeight: 560,
            color: V1_PALETTE.lightMuted,
          },
        },
        "正听到关键地方，UP 主话锋一转开始念推广，只能手伸过去一点点试探拖进度条",
      ),
    ),

    // Clean Niconico-style player mock showing frustrated manual scrubbing over sponsor block
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 88,
          right: 88,
          top: 336,
          height: 560,
          borderRadius: 18,
          border: `1.5px solid ${V1_PALETTE.lightLine}`,
          background: "#101d2b",
          boxShadow: "0 24px 60px rgba(21, 59, 85, 0.16)",
          padding: "36px 52px 44px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          opacity: cardEnter,
          transform: `translateY(${(1 - cardEnter) * 26}px)`,
        },
      },
      // Top mini bar inside diagram
      h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          },
        },
        h(
          "div",
          {
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: 10,
              padding: "6px 14px",
              borderRadius: 8,
              background: "#172738",
              border: "1px solid #263c52",
              fontSize: 18,
              color: "#95b4ca",
              fontFamily: "ui-monospace, Consolas, monospace",
            },
          },
          "nicovideo.jp/watch/sm43928107",
        ),
        h(
          "div",
          {
            style: {
              padding: "8px 18px",
              borderRadius: 8,
              background: inSponsor ? "rgba(245, 158, 11, 0.16)" : "rgba(148, 163, 184, 0.12)",
              border: `1px solid ${inSponsor ? "rgba(251, 191, 36, 0.45)" : "rgba(148, 163, 184, 0.25)"}`,
              color: inSponsor ? "#fde68a" : "#cbd5e1",
              fontSize: 22,
              fontWeight: 700,
            },
          },
          inSponsor ? "还在念推广… 继续往后拖" : "正片内容播放中",
        ),
      ),

      // Mid center status readout
      h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 28,
          },
        },
        h(
          "div",
          {
            style: {
              padding: "20px 34px",
              borderRadius: 14,
              background: "#162637",
              border: "1px solid #263c52",
              textAlign: "center",
            },
          },
          h(
            "div",
            {
              style: {
                fontSize: 20,
                color: "#8e9caf",
                fontWeight: 600,
                marginBottom: 6,
              },
            },
            "手工盲拖",
          ),
          h(
            "div",
            {
              style: {
                fontSize: 44,
                fontWeight: 820,
                color: inSponsor ? V1_PALETTE.amberBright : "#f1f4f8",
                fontVariantNumeric: "tabular-nums",
              },
            },
            inSponsor ? "拖多了又要倒回去" : "正听到关键处",
          ),
        ),
      ),

      // Scrubber track with sponsor zone and animated dragging cursor
      h(
        "div",
        { style: { position: "relative", paddingTop: 52 } },
        // Floating time bubble following manual drag
        h(
          "div",
          {
            style: {
              position: "absolute",
              left: Math.max(40, Math.min(1400, cursorOffsetX - 72)),
              top: 0,
              padding: "6px 16px",
              borderRadius: 8,
              background: inSponsor ? V1_PALETTE.amber : "#334155",
              color: inSponsor ? "#11161f" : "#f8fafc",
              fontSize: 20,
              fontWeight: 780,
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
            },
          },
          inSponsor ? "推广段落 试探拖拽" : "02:18",
        ),
        // Progress track
        h(
          "div",
          {
            style: {
              position: "relative",
              height: 18,
              borderRadius: 9,
              background: "#23374b",
              overflow: "hidden",
            },
          },
          h("div", {
            style: {
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: `${playhead}%`,
              background: V1_PALETTE.blue,
            },
          }),
          h("div", {
            style: {
              position: "absolute",
              left: "31%",
              width: "31%",
              top: 0,
              bottom: 0,
              background: "rgba(245, 158, 11, 0.45)",
              borderLeft: "2px solid #fbbf24",
              borderRight: "2px solid #fbbf24",
            },
          }),
        ),
        // Knob
        h("div", {
          style: {
            position: "absolute",
            left: `calc(${playhead}% - 14px)`,
            top: 47,
            width: 28,
            height: 28,
            borderRadius: "50%",
            background: "#ffffff",
            border: "4px solid #38bdf8",
            boxShadow: "0 4px 14px rgba(0,0,0,0.45)",
          },
        }),
        h(
          "div",
          {
            style: {
              display: "flex",
              justifyContent: "space-between",
              marginTop: 18,
              fontSize: 19,
              color: "#8e9caf",
              fontFamily: "ui-monospace, Consolas, monospace",
            },
          },
          h("span", null, "00:00"),
          h("span", { style: { color: "#fbbf24", fontWeight: 650 } }, "推广段落未知边界"),
          h("span", null, "13:26"),
        ),
      ),
    ),
  );
}

// Scene 2: Demo (Dark Charcoal) — Real 1.0 player footage inside Niconico-style browser window
function DemoScene({ durationInFrames }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = easeIn(frame, fps, 0);

  const playerClip = resolveClip("playerMp4", "v1.0/clips/player-demo.mp4");
  const clipDuration = Number(capture?.clips?.playerMp4?.duration || 10.767);
  const sceneSeconds = durationInFrames / fps;
  const playbackRate = Math.min(1, Math.max(0.75, clipDuration / Math.max(1, sceneSeconds)));

  const autoSkipRaw =
    capture?.playerEvents?.find((event) => event.kind === "automatic-skip")?.clipTime ?? 3.99;
  const manualSeekRaw =
    capture?.playerEvents?.find((event) => event.kind === "manual-seek-stay")?.clipTime ?? 7.293;
  const skipAtSec = autoSkipRaw / playbackRate;
  const manualAtSec = manualSeekRaw / playbackRate;
  const sec = frame / fps;

  let phaseTag = "金色进度条精准标记推广段";
  let phaseTone = V1_PALETTE.amberBright;
  if (sec >= manualAtSec) {
    phaseTag = "手动拖回推广段 停留不乱弹";
    phaseTone = V1_PALETTE.emerald;
  } else if (sec >= skipAtSec) {
    phaseTag = "到点自动跳过 底部弹出单行提示条";
    phaseTone = V1_PALETTE.blueBright;
  }

  // Highlight pulse along the bottom player bar & floating skip notice during auto-skip window
  const skipPulse =
    sec >= skipAtSec - 0.1 && sec <= Math.min(manualAtSec - 0.15, skipAtSec + 3.2)
      ? interpolate(
          sec,
          [
            skipAtSec - 0.1,
            skipAtSec + 0.25,
            Math.min(manualAtSec - 0.45, skipAtSec + 2.85),
            Math.min(manualAtSec - 0.15, skipAtSec + 3.2),
          ],
          [0, 1, 1, 0],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 0;

  return h(
    SceneCanvas,
    { dark: true },
    h(TopBar, { sectionLabel: "实机演示 自动跳过与回拖保护", dark: true }),
    // Compact single-line status strip above the big player frame
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 130,
          right: 130,
          top: 108,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: enter,
        },
      },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: 14 } },
        h(
          "span",
          {
            style: {
              fontSize: 32,
              fontWeight: 820,
              letterSpacing: -0.8,
              color: V1_PALETTE.darkInk,
            },
          },
          "1.0 实机播放器演示",
        ),
        h(
          "span",
          {
            style: {
              fontSize: 18,
              fontWeight: 650,
              padding: "4px 12px",
              borderRadius: 6,
              background: V1_PALETTE.darkSubtle,
              border: `1px solid ${V1_PALETTE.darkLine}`,
              color: V1_PALETTE.darkMuted,
            },
          },
          "全程免 Key 实时命中缓存",
        ),
      ),
      h(
        "div",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            padding: "7px 16px",
            borderRadius: 8,
            background: "#13202e",
            border: `1.5px solid ${phaseTone}`,
            fontSize: 20,
            fontWeight: 720,
            color: phaseTone,
          },
        },
        h("span", {
          style: {
            width: 9,
            height: 9,
            borderRadius: "50%",
            background: phaseTone,
          },
        }),
        phaseTag,
      ),
    ),

    // Exact 1600:720 aspect-matched Niconico-style browser window showcasing real player + panel
    h(
      NicoBrowserFrame,
      {
        x: 130,
        y: 164,
        width: 1660,
        height: 791,
        url: "nicovideo.jp/watch/sm43928107",
        dark: true,
      },
      h(OffthreadVideo, {
        src: staticFile(playerClip),
        muted: true,
        playbackRate,
        style: {
          width: "100%",
          height: "100%",
          objectFit: "cover",
          background: "#0f1115",
          display: "block",
        },
      }),
      // Local blue highlight bracket over the player progress bar & compact skip notice
      skipPulse > 0.01
        ? h("div", {
            style: {
              position: "absolute",
              left: 17,
              width: 1218,
              bottom: 28,
              height: 136,
              borderRadius: 10,
              border: `2.5px solid rgba(56, 189, 248, ${0.9 * skipPulse})`,
              boxShadow: `inset 0 0 0 1px rgba(56, 189, 248, ${0.28 * skipPulse})`,
              pointerEvents: "none",
            },
          })
        : null,
    ),
  );
}

// Scene 3: Keyless Cache (Light Paper) — 200k+ community history + shared cache + CDN
function CacheScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = easeIn(frame, fps, 0);

  const cards = [
    {
      step: "01",
      title: "社区历史记录",
      metric: "20 万+",
      desc: "内置海量社区历史标注，热门老视频装上即命中",
      accent: V1_PALETTE.blue,
      delay: 8,
    },
    {
      step: "02",
      title: "自有共享缓存",
      metric: "持续增量更新",
      desc: "新识别结果脱敏上传共享，热门新片实时同步",
      accent: V1_PALETTE.blueDeep,
      delay: 16,
    },
    {
      step: "03",
      title: "CDN 前缀分发",
      metric: "免 Key 秒出",
      desc: "前缀哈希就近读取，零 API 费用，打开视频直接标出进度条",
      accent: V1_PALETTE.emerald,
      delay: 24,
    },
  ];

  const barReveal = easeIn(frame, fps, 34);

  return h(
    SceneCanvas,
    { dark: false },
    h(TopBar, { sectionLabel: "免 Key 开箱即用", dark: false }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 88,
          right: 88,
          top: 128,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 16}px)`,
        },
      },
      h(
        "div",
        {
          style: {
            fontSize: 64,
            fontWeight: 880,
            letterSpacing: -2,
            color: V1_PALETTE.lightInk,
          },
        },
        "1.0 最大变化 真的不用折腾 Key 了",
      ),
      h(
        "div",
        {
          style: {
            marginTop: 12,
            fontSize: 28,
            fontWeight: 540,
            color: V1_PALETTE.lightMuted,
          },
        },
        "二十多万条社区历史记录叠加自有共享缓存，热门视频装好即跳过，一分钱不用花",
      ),
    ),

    // Crisp 3-column architectural flow (1px hairlines, zero neon)
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 88,
          right: 88,
          top: 318,
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 28,
        },
      },
      ...cards.map((item) => {
        const p = easeIn(frame, fps, item.delay);
        return h(
          "div",
          {
            key: item.step,
            style: {
              background: V1_PALETTE.lightSurface,
              border: `1.5px solid ${V1_PALETTE.lightLine}`,
              borderTop: `5px solid ${item.accent}`,
              borderRadius: 14,
              padding: "30px 30px 32px",
              boxShadow: "0 12px 32px rgba(17, 22, 31, 0.05)",
              opacity: p,
              transform: `translateY(${(1 - p) * 24}px)`,
            },
          },
          h(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 16,
              },
            },
            h(
              "span",
              {
                style: {
                  fontSize: 22,
                  fontWeight: 720,
                  color: V1_PALETTE.lightMuted,
                },
              },
              item.title,
            ),
            h(
              "span",
              {
                style: {
                  fontSize: 17,
                  fontWeight: 700,
                  color: item.accent,
                  fontFamily: "ui-monospace, Consolas, monospace",
                },
              },
              item.step,
            ),
          ),
          h(
            "div",
            {
              style: {
                fontSize: 52,
                fontWeight: 900,
                letterSpacing: -1.6,
                color: V1_PALETTE.lightInk,
                fontVariantNumeric: "tabular-nums",
                marginBottom: 14,
              },
            },
            item.metric,
          ),
          h(
            "div",
            {
              style: {
                fontSize: 23,
                lineHeight: 1.5,
                color: V1_PALETTE.lightMuted,
              },
            },
            item.desc,
          ),
        );
      }),
    ),

    // Bottom clean instant-hit status strip
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 88,
          right: 88,
          top: 690,
          height: 204,
          borderRadius: 16,
          background: "#101d2b",
          border: "1.5px solid #243b52",
          padding: "28px 40px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          opacity: barReveal,
          transform: `translateY(${(1 - barReveal) * 20}px)`,
        },
      },
      h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          },
        },
        h(
          "div",
          {
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: 12,
              fontSize: 24,
              fontWeight: 750,
              color: "#f1f4f8",
            },
          },
          h(
            "span",
            {
              style: {
                padding: "4px 12px",
                borderRadius: 6,
                background: "rgba(56, 189, 248, 0.18)",
                color: "#38bdf8",
                fontSize: 18,
                fontWeight: 750,
              },
            },
            "已命中",
          ),
          "CDN 命中共享缓存",
        ),
        h(
          "div",
          {
            style: {
              fontSize: 21,
              color: "#94a3b8",
              fontFamily: "ui-monospace, Consolas, monospace",
            },
          },
          "API Key 未配置   模型调用 0 次   耗时 < 100ms",
        ),
      ),
      h(
        "div",
        {
          style: {
            position: "relative",
            height: 22,
            borderRadius: 11,
            background: "#2a3342",
            overflow: "hidden",
          },
        },
        h("div", {
          style: {
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: "22%",
            background: "#38bdf8",
          },
        }),
        h("div", {
          style: {
            position: "absolute",
            left: "24%",
            width: `${26 * barReveal}%`,
            top: 0,
            bottom: 0,
            background: V1_PALETTE.amber,
          },
        }),
        h("div", {
          style: {
            position: "absolute",
            left: "68%",
            width: `${14 * barReveal}%`,
            top: 0,
            bottom: 0,
            background: V1_PALETTE.amber,
          },
        }),
      ),
      h(
        "div",
        {
          style: {
            display: "flex",
            justifyContent: "space-between",
            fontSize: 19,
            color: "#94a3b8",
          },
        },
        h("span", null, "打开视频即绘制金色推广区间"),
        h("span", { style: { color: V1_PALETTE.blueBright, fontWeight: 650 } }, "装上就能直接跳"),
      ),
    ),
  );
}

// Scene 4: Models & New 1.0 Settings (Dark Charcoal) — Real settings recording + provider brand pills
const MODEL_PILLS = [
  { id: "openai", label: "OpenAI" },
  { id: "claude", label: "Claude" },
  { id: "zhipu", label: "智谱 GLM" },
  { id: "kimi", label: "Kimi" },
  { id: "minimax", label: "MiniMax" },
  { id: "siliconflow", label: "硅基流动" },
  { id: "volcengine", label: "火山方舟" },
  { id: "ollama", label: "Ollama" },
  { id: "custom", label: "自定义反代" },
];

function ModelsScene({ durationInFrames }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = easeIn(frame, fps, 0);
  const settingsClip = resolveClip("settingsMp4", "v1.0/clips/settings-demo.mp4");
  const clipDuration = Number(capture?.clips?.settingsMp4?.duration || 13.4);
  const sceneSeconds = durationInFrames / fps;
  const playbackRate = Math.min(1, Math.max(0.75, clipDuration / Math.max(1, sceneSeconds)));

  return h(
    SceneCanvas,
    { dark: true },
    h(TopBar, { sectionLabel: "全新 1.0 设置页与多模型预设", dark: true }),

    // Left concise narrative + brand logo grid
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 72,
          top: 130,
          width: 560,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 18}px)`,
        },
      },
      h(
        "div",
        {
          style: {
            fontSize: 54,
            fontWeight: 880,
            letterSpacing: -1.8,
            lineHeight: 1.2,
            color: V1_PALETTE.darkInk,
          },
        },
        "不再绑死一家模型",
      ),
      h(
        "div",
        {
          style: {
            marginTop: 14,
            fontSize: 25,
            lineHeight: 1.55,
            color: V1_PALETTE.darkMuted,
          },
        },
        "刚发的新视频按需调模型识别，常用服务商点一下预设就能切，连免 Key 模式也直接给了开关",
      ),
      h(
        "div",
        {
          style: {
            marginTop: 28,
            display: "flex",
            flexWrap: "wrap",
            gap: 11,
          },
        },
        ...MODEL_PILLS.map((item, idx) => {
          const p = easeIn(frame, fps, 10 + idx * 3);
          return h(
            "div",
            {
              key: item.id,
              style: {
                display: "inline-flex",
                alignItems: "center",
                gap: 9,
                padding: "9px 15px",
                borderRadius: 999,
                background: V1_PALETTE.darkSurface,
                border: `1.5px solid ${V1_PALETTE.darkLine}`,
                fontSize: 20,
                fontWeight: 650,
                color: V1_PALETTE.darkInk,
                opacity: p,
                transform: `translateY(${(1 - p) * 10}px)`,
              },
            },
            h(ProviderLogoSvg, { id: item.id, size: 20, dark: true }),
            item.label,
          );
        }),
      ),
      h(
        "div",
        {
          style: {
            marginTop: 32,
            paddingTop: 22,
            borderTop: `1px solid ${V1_PALETTE.darkLine}`,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            fontSize: 21,
            color: V1_PALETTE.darkMuted,
          },
        },
        h("div", null, "OpenAI 兼容与 Anthropic 协议自动适配"),
        h("div", null, "本地 Ollama 或自定义反代支持免 Key 开关"),
        h("div", null, "浅色与深色外观同步应用于面板与设置页"),
      ),
    ),

    // Right hero: exact 16:9 (1184x666) real 1.0 settings recording
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 664,
          top: 174,
          width: 1184,
          height: 706,
          borderRadius: 16,
          border: `1.5px solid ${V1_PALETTE.darkLine}`,
          background: "#141518",
          boxShadow: "0 28px 68px rgba(0, 0, 0, 0.55)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        },
      },
      h(
        "div",
        {
          style: {
            height: 40,
            flex: "none",
            background: "#142231",
            borderBottom: `1px solid ${V1_PALETTE.darkLine}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 16px",
            fontSize: 15,
            color: V1_PALETTE.darkMuted,
          },
        },
        h("span", { style: { fontWeight: 650 } }, "NicoSkip 1.0 设置页实机录屏"),
        h("span", { style: { color: V1_PALETTE.cobaltBright } }, "预设切换与双主题"),
      ),
      h(
        "div",
        { style: { flex: 1, minHeight: 0, position: "relative", background: "#141518" } },
        h(OffthreadVideo, {
          src: staticFile(settingsClip),
          muted: true,
          playbackRate,
          style: {
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          },
        }),
      ),
    ),
  );
}

// Scene 5: Outro (Light Paper) — Offline Local ASR + Chrome/Userscript Open Source CTA + crisp dual-theme stills
function OutroScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = easeIn(frame, fps, 0);
  const lightImg = resolveImage("settingsLight", "v1.0/images/settings-light.png");
  const darkImg = resolveImage("settingsDark", "v1.0/images/settings-dark.png");

  const highlights = [
    {
      label: "本地离线转写",
      detail: "无字幕视频本机解码转写，音频全程不离开电脑",
    },
    {
      label: "双端同步更新",
      detail: "Chrome 扩展与油猴脚本 1.0 正式版同步上线",
    },
    {
      label: "完全开源免费",
      detail: "项目地址放评论区置顶，遇到需求欢迎直接提",
    },
  ];

  return h(
    SceneCanvas,
    { dark: false },
    h(TopBar, { sectionLabel: "本地离线转写与开源获取", dark: false }),

    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 84,
          top: 138,
          width: 760,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 18}px)`,
        },
      },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: 16, marginBottom: 16 } },
        h(NicoSkipMark, { size: 58 }),
        h(
          "span",
          {
            style: {
              fontSize: 48,
              fontWeight: 900,
              letterSpacing: -1.5,
              color: V1_PALETTE.lightInk,
            },
          },
          "NicoSkip 1.0",
        ),
      ),
      h(
        "div",
        {
          style: {
            fontSize: 56,
            fontWeight: 880,
            letterSpacing: -1.8,
            lineHeight: 1.18,
            color: V1_PALETTE.lightInk,
          },
        },
        "开源免费 同步更新",
      ),
      h(
        "div",
        {
          style: {
            marginTop: 34,
            display: "flex",
            flexDirection: "column",
            gap: 20,
          },
        },
        ...highlights.map((item, idx) => {
          const p = easeIn(frame, fps, 10 + idx * 7);
          return h(
            "div",
            {
              key: item.label,
              style: {
                padding: "18px 22px",
                borderRadius: 12,
                background: V1_PALETTE.lightSurface,
                border: `1.5px solid ${V1_PALETTE.lightLine}`,
                borderLeft: `5px solid ${idx === 0 ? V1_PALETTE.blue : idx === 1 ? V1_PALETTE.blueBright : V1_PALETTE.emerald}`,
                opacity: p,
                transform: `translateX(${(1 - p) * -18}px)`,
              },
            },
            h(
              "div",
              {
                style: {
                  fontSize: 25,
                  fontWeight: 800,
                  color: V1_PALETTE.lightInk,
                  marginBottom: 4,
                },
              },
              item.label,
            ),
            h(
              "div",
              {
                style: {
                  fontSize: 21,
                  color: V1_PALETTE.lightMuted,
                },
              },
              item.detail,
            ),
          );
        }),
      ),
      h(
        "div",
        {
          style: {
            marginTop: 28,
            display: "inline-flex",
            alignItems: "center",
            gap: 14,
            padding: "14px 26px",
            borderRadius: 12,
            background: V1_PALETTE.blue,
            color: "#ffffff",
            fontSize: 24,
            fontWeight: 780,
          },
        },
        "获取地址见评论区置顶",
        h(
          "span",
          {
            style: {
              padding: "3px 12px",
              borderRadius: 8,
              background: "rgba(255, 255, 255, 0.18)",
              color: "#ffffff",
              fontSize: 21,
              fontWeight: 700,
            },
          },
          "Chrome 扩展 / 油猴脚本",
        ),
      ),
    ),

    // Right: layered light & dark 1.0 settings stills
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 886,
          top: 150,
          width: 954,
          height: 760,
        },
      },
      h(
        "div",
        {
          style: {
            position: "absolute",
            left: 0,
            top: 0,
            width: 780,
            borderRadius: 14,
            overflow: "hidden",
            border: `1.5px solid ${V1_PALETTE.lightLine}`,
            background: "#ffffff",
            boxShadow: "0 20px 50px rgba(17, 22, 31, 0.12)",
            opacity: easeIn(frame, fps, 10),
            transform: `translateY(${(1 - easeIn(frame, fps, 10)) * 22}px)`,
          },
        },
        h(Img, {
          src: staticFile(lightImg),
          style: { width: "100%", height: "auto", display: "block" },
        }),
      ),
      h(
        "div",
        {
          style: {
            position: "absolute",
            right: 0,
            bottom: 18,
            width: 720,
            borderRadius: 14,
            overflow: "hidden",
            border: "1.5px solid #2b3444",
            background: "#141518",
            boxShadow: "0 24px 56px rgba(17, 22, 31, 0.28)",
            opacity: easeIn(frame, fps, 22),
            transform: `translateY(${(1 - easeIn(frame, fps, 22)) * 26}px)`,
          },
        },
        h(Img, {
          src: staticFile(darkImg),
          style: { width: "100%", height: "auto", display: "block" },
        }),
      ),
    ),
  );
}

const SCENES = {
  hook: { component: HookScene, dark: false },
  demo: { component: DemoScene, dark: true },
  cache: { component: CacheScene, dark: false },
  models: { component: ModelsScene, dark: true },
  outro: { component: OutroScene, dark: false },
};

function SceneTransition({ duration, children }) {
  const frame = useCurrentFrame();
  const opacity = Math.min(
    interpolate(frame, [0, 8], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
    interpolate(frame, [Math.max(1, duration - 7), duration - 1], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }),
  );
  return h(AbsoluteFill, { style: { opacity } }, children);
}

export function NicoSkipV1Intro() {
  useV1Font();
  const frame = useCurrentFrame();

  const activeSegment =
    timeline.segments.find(
      (segment, index) =>
        frame >= (index === 0 ? 0 : segment.from) &&
        frame < (timeline.segments[index + 1]?.from ?? timeline.durationInFrames),
    ) || timeline.segments[0];
  const darkScene = SCENES[activeSegment?.scene || activeSegment?.id]?.dark ?? false;

  const caption = timeline.segments
    .flatMap((segment) => segment.captions || [])
    .find((line) => frame >= line.from && frame < line.from + line.durationInFrames);

  return h(
    AbsoluteFill,
    { style: { background: V1_PALETTE.lightBg, fontFamily: "NicoSkip Sans, sans-serif" } },
    ...timeline.segments.map((segment, index) => {
      const start = index === 0 ? 0 : segment.from;
      const end = timeline.segments[index + 1]?.from ?? timeline.durationInFrames;
      const sceneDef = SCENES[segment.scene || segment.id] || SCENES.hook;
      const duration = Math.max(1, end - start);
      return h(
        Sequence,
        { key: segment.id, from: start, durationInFrames: duration },
        h(SceneTransition, { duration }, h(sceneDef.component, { durationInFrames: duration })),
      );
    }),
    h(Audio, { src: staticFile("v1.0/audio/narration.wav"), volume: 1 }),
    caption
      ? h(
          "div",
          {
            style: {
              position: "absolute",
              left: "50%",
              bottom: 24,
              transform: "translateX(-50%)",
              maxWidth: 1620,
              padding: "12px 28px",
              borderRadius: 12,
              background: darkScene ? "rgba(13, 22, 32, 0.92)" : "rgba(255, 255, 255, 0.95)",
              border: `1.5px solid ${darkScene ? "rgba(56, 189, 248, 0.24)" : "rgba(7, 158, 209, 0.22)"}`,
              boxShadow: "0 8px 28px rgba(13, 22, 32, 0.18)",
              fontSize: 34,
              fontWeight: 740,
              color: darkScene ? "#eef6fc" : V1_PALETTE.lightInk,
              whiteSpace: "nowrap",
              letterSpacing: -0.3,
            },
          },
          caption.text,
        )
      : null,
  );
}
