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
import timeline from "../pet-0.2/timeline.json";
import capture from "../public/pet-0.2/capture.json";
import {
  h,
  PET_COLORS,
  PetBackdrop,
  PetPortrait,
  ThoughtBubble,
  ThoughtDot,
  petText,
  usePetFont,
} from "./pet-design.js";

const { blue, navy, muted, gold } = PET_COLORS;
const motion = (frame, fps, delay = 0) =>
  spring({
    frame: Math.max(0, frame - delay),
    fps,
    config: { damping: 17, stiffness: 130, mass: 0.8 },
  });
function Header({ right }) {
  return h(
    "div",
    {
      style: {
        position: "absolute",
        left: 80,
        right: 80,
        top: 58,
        display: "flex",
        alignItems: "center",
        gap: 16,
        color: navy,
      },
    },
    h(Img, { src: staticFile("pet-0.2/images/logo.svg"), style: { width: 48, height: 48 } }),
    petText("BiliSkip", { fontSize: 30, fontWeight: 800 }),
    petText("0.2", {
      background: "#ddecf9",
      borderRadius: 18,
      padding: "5px 14px",
      color: blue,
      fontSize: 22,
      fontWeight: 800,
    }),
    petText(right, { marginLeft: "auto", fontSize: 24, color: muted }),
  );
}
function MediaCard({ src, x, y, width, height, label }) {
  return h(
    "div",
    {
      style: {
        position: "absolute",
        left: x,
        top: y,
        width,
        height,
        border: "2px solid #c4d9ec",
        borderRadius: 24,
        overflow: "hidden",
        background: "white",
        boxShadow: "0 18px 38px #39638916",
      },
    },
    h(OffthreadVideo, {
      src: staticFile(src),
      muted: true,
      style: { width: "100%", height: "100%", objectFit: "contain", display: "block" },
    }),
    label
      ? petText(label, {
          position: "absolute",
          right: 16,
          top: 16,
          padding: "7px 13px",
          borderRadius: 13,
          fontSize: 19,
          fontWeight: 650,
          color: "#526c82",
          background: "#ffffffed",
        })
      : null,
  );
}
function Arrival() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = motion(frame, fps);
  const bubble = motion(frame, fps, 12);
  return h(
    AbsoluteFill,
    null,
    h(Header, { right: "吃白饭 · 也干活" }),
    h(PetPortrait, {
      x: 1130,
      y: 335,
      size: 665,
      style: { transform: `translateY(${(1 - enter) * 160}px)` },
    }),
    h(ThoughtDot, { x: 1130, y: 665, width: 25, opacity: Math.min(1, frame / 5) }),
    h(ThoughtDot, {
      x: 1070,
      y: 612,
      width: 45,
      opacity: Math.min(1, Math.max(0, (frame - 5) / 5)),
    }),
    h(ThoughtBubble, {
      x: 135,
      y: 220,
      width: 1030,
      height: 430,
      first: "吃白饭，但是干活。",
      second: "大肥鱼来了",
      firstSize: 69,
      secondSize: 99,
      scale: 0.88 + bubble * 0.12,
      opacity: Math.min(1, Math.max(0, (frame - 10) / 5)),
    }),
    petText("DeepSeek 识别并自动跳过", {
      position: "absolute",
      left: 190,
      top: 710,
      fontSize: 48,
      fontWeight: 800,
      color: blue,
    }),
    petText("B站视频中的恰饭片段", {
      position: "absolute",
      left: 190,
      top: 785,
      fontSize: 48,
      fontWeight: 750,
      color: navy,
    }),
  );
}
function Work() {
  return h(
    AbsoluteFill,
    null,
    h(Header, { right: "共享标记 · 实机演示" }),
    petText("让大肥鱼，帮你干活。", {
      position: "absolute",
      left: 92,
      top: 132,
      fontSize: 59,
      fontWeight: 820,
      letterSpacing: -2,
    }),
    h(MediaCard, {
      src: capture.clips.work.file,
      x: 90,
      y: 260,
      width: 995,
      height: 666,
      label: "真实 B站播放器",
    }),
    h(MediaCard, {
      src: capture.clips["work-detail"].file,
      x: 1190,
      y: 230,
      width: 530,
      height: 633,
      label: "同画面放大",
    }),
    petText("识别标记 → 自动跳过 → 气泡提醒", {
      position: "absolute",
      left: 1185,
      top: 920,
      fontSize: 27,
      fontWeight: 680,
      color: blue,
    }),
  );
}
function Pat() {
  const frame = useCurrentFrame();
  const clicks = capture.events.find((event) => event.kind === "pet-clicks").times;
  const ringAge = clicks
    .map((time) => frame - Math.round(time * 30))
    .find((age) => age >= 0 && age < 17);
  return h(
    AbsoluteFill,
    null,
    h(Header, { right: "戳一戳 · 摸摸头" }),
    petText("无聊的时候", {
      position: "absolute",
      left: 120,
      top: 260,
      fontSize: 65,
      fontWeight: 720,
    }),
    petText("也可以戳一戳", {
      position: "absolute",
      left: 110,
      top: 355,
      fontSize: 95,
      fontWeight: 850,
      color: blue,
      letterSpacing: -4,
    }),
    petText("“好模型……”", {
      position: "absolute",
      left: 125,
      top: 535,
      fontSize: 54,
      fontWeight: 750,
      color: navy,
    }),
    petText("点击回弹  /  小黄鸭音效", {
      position: "absolute",
      left: 130,
      top: 675,
      fontSize: 30,
      color: muted,
    }),
    h(MediaCard, {
      src: capture.clips.pat.file,
      x: 1080,
      y: 185,
      width: 635,
      height: 758,
      label: "Playwright 实机录屏",
    }),
    ringAge === undefined
      ? null
      : h("div", {
          style: {
            position: "absolute",
            left: 1080 + (80 / 360) * 635 - 34,
            top: 185 + (334 / 430) * 758 - 34,
            width: 68,
            height: 68,
            border: "4px solid #f5ba40",
            borderRadius: "50%",
            opacity: 1 - ringAge / 17,
            transform: `scale(${0.7 + ringAge / 12})`,
          },
        }),
  );
}
function Thanks() {
  const frame = useCurrentFrame();
  return h(
    AbsoluteFill,
    null,
    h(Header, { right: "灵感来源 · 感谢原作者" }),
    petText("灵感来自于", {
      position: "absolute",
      left: 125,
      top: 195,
      fontSize: 46,
      fontWeight: 680,
      color: muted,
    }),
    petText("DSH 的", {
      position: "absolute",
      left: 115,
      top: 282,
      fontSize: 87,
      fontWeight: 830,
      letterSpacing: -3,
    }),
    petText("余额挂件", {
      position: "absolute",
      left: 115,
      top: 390,
      fontSize: 92,
      fontWeight: 850,
      letterSpacing: -3,
      color: blue,
    }),
    petText("MeteorNOX", {
      position: "absolute",
      left: 125,
      top: 550,
      fontSize: 42,
      fontWeight: 760,
    }),
    petText("github.com/MeteorNOX/", {
      position: "absolute",
      left: 125,
      top: 645,
      fontSize: 28,
      color: muted,
    }),
    petText("DeepSeek-Balance-Whale-Widget", {
      position: "absolute",
      left: 125,
      top: 688,
      fontSize: 28,
      color: muted,
    }),
    petText("感谢原作者", {
      position: "absolute",
      left: 128,
      top: 820,
      fontSize: 40,
      fontWeight: 760,
      background: gold,
      padding: "10px 25px",
      borderRadius: 18,
    }),
    h(PetPortrait, { x: 1270, y: 390 + Math.sin(frame / 20) * 5, size: 585 }),
  );
}
function Outro() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return h(
    AbsoluteFill,
    null,
    h(Header, { right: "你的看视频搭子" }),
    petText("欢迎试用", {
      position: "absolute",
      left: 128,
      top: 240,
      fontSize: 110,
      fontWeight: 850,
      color: blue,
      letterSpacing: -4,
    }),
    petText("插件的详细介绍", {
      position: "absolute",
      left: 135,
      top: 414,
      fontSize: 52,
      fontWeight: 720,
    }),
    petText("可以参考上一期视频", {
      position: "absolute",
      left: 135,
      top: 500,
      fontSize: 60,
      fontWeight: 820,
      letterSpacing: -2,
    }),
    petText("油猴脚本  ·  Chrome 扩展", {
      position: "absolute",
      left: 140,
      top: 665,
      fontSize: 31,
      fontWeight: 650,
      color: muted,
    }),
    petText("设置 → 宠物 → 开启", {
      position: "absolute",
      left: 140,
      top: 758,
      fontSize: 29,
      color: muted,
    }),
    h(PetPortrait, { x: 1120, y: 360 + (1 - motion(frame, fps)) * 90, size: 660 }),
  );
}
const scenes = { arrival: Arrival, work: Work, pat: Pat, thanks: Thanks, outro: Outro };
function SceneMotion({ children, duration }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = Math.min(
    interpolate(frame, [0, 9], [0, 1], { extrapolateRight: "clamp" }),
    interpolate(frame, [duration - 8, duration - 1], [1, 0], { extrapolateLeft: "clamp" }),
  );
  return h(
    AbsoluteFill,
    { style: { opacity, transform: `translateY(${(1 - motion(frame, fps)) * 24}px)` } },
    children,
  );
}
export function BiliSkipPetIntro() {
  usePetFont();
  const frame = useCurrentFrame();
  const caption = timeline.segments
    .flatMap((segment) => segment.captions)
    .find((line) => frame >= line.from && frame < line.from + line.durationInFrames);
  const pat = timeline.segments.find((row) => row.scene === "pat");
  const clickTimes = capture.events
    .find((event) => event.kind === "pet-clicks")
    .times.filter((seconds) => Math.round(seconds * timeline.fps) < pat.durationInFrames);
  return h(
    PetBackdrop,
    null,
    ...timeline.segments.map((segment, index) => {
      const start = index === 0 ? 0 : segment.from;
      const end = timeline.segments[index + 1]?.from ?? timeline.durationInFrames;
      return h(
        Sequence,
        { key: segment.id, from: start, durationInFrames: end - start },
        h(SceneMotion, { duration: end - start }, h(scenes[segment.scene])),
      );
    }),
    h(Audio, { src: staticFile("pet-0.2/audio/narration.wav"), volume: 1 }),
    ...clickTimes.flatMap((seconds, index) => [
      h(
        Sequence,
        {
          key: `press-${index}`,
          from: pat.from + Math.round(seconds * 30),
          durationInFrames: pat.durationInFrames - Math.round(seconds * 30),
        },
        h(Audio, { src: staticFile("pet-0.2/audio/press.mp3"), volume: 0.1 }),
      ),
      h(
        Sequence,
        {
          key: `release-${index}`,
          from: pat.from + Math.round((seconds + 0.198) * 30),
          durationInFrames: Math.max(1, pat.durationInFrames - Math.round((seconds + 0.198) * 30)),
        },
        h(Audio, { src: staticFile("pet-0.2/audio/release.mp3"), volume: 0.1 }),
      ),
    ]),
    caption
      ? petText(caption.text, {
          position: "absolute",
          left: "50%",
          bottom: 25,
          transform: "translateX(-50%)",
          padding: "13px 28px",
          borderRadius: 18,
          background: "#fffefaed",
          boxShadow: "0 5px 24px #37516d10",
          fontSize: 35,
          fontWeight: 700,
          color: navy,
          whiteSpace: "nowrap",
        })
      : null,
    petText(timeline.voice, {
      position: "absolute",
      bottom: 8,
      right: 35,
      fontSize: 14,
      color: "#8da4b8",
      opacity: interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" }),
    }),
  );
}
