import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PROJECT_ROOT, PUBLIC_ROOT, VIDEO_ROOT } from "./paths.mjs";

const episode = path.join(VIDEO_ROOT, "v1.0");
const output = path.join(PROJECT_ROOT, "dist", "biliskip-v1.0");
const file = path.join(output, "nicoskip-v1.0.mp4");

const timeline = JSON.parse(await readFile(path.join(episode, "timeline.json"), "utf8"));
const capture = JSON.parse(await readFile(path.join(episode, "capture.json"), "utf8"));
const narration = JSON.parse(await readFile(path.join(episode, "narration.json"), "utf8"));
const srt = await readFile(path.join(episode, "narration.srt"), "utf8");

// Audit zero forbidden Bilibili terms across v1.0 narration, subtitles, and UI components
const FORBIDDEN = /B站|bilibili|BiliSkip|小电视|拦截广告/i;
for (const [label, text] of [
  ["v1.0/narration.json", JSON.stringify(narration)],
  ["v1.0/narration.srt", srt],
  ["v1.0/timeline.json", JSON.stringify(timeline)],
  ["src/v1-design.js", await readFile(path.join(VIDEO_ROOT, "src/v1-design.js"), "utf8")],
  ["src/v1-intro.js", await readFile(path.join(VIDEO_ROOT, "src/v1-intro.js"), "utf8")],
  ["src/v1-cover.js", await readFile(path.join(VIDEO_ROOT, "src/v1-cover.js"), "utf8")],
]) {
  assert.doesNotMatch(text, FORBIDDEN, `Forbidden Bilibili reference found in ${label}`);
  assert.equal(text.includes("·"), false, `Middle-dot concatenation found in ${label}`);
}

const probe = JSON.parse(
  execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file], {
    encoding: "utf8",
  }),
);
const video = probe.streams.find((stream) => stream.codec_type === "video");
const audio = probe.streams.find((stream) => stream.codec_type === "audio");

assert.equal(video.codec_name, "h264");
assert.equal(video.width, 1920);
assert.equal(video.height, 1080);
assert.equal(video.avg_frame_rate, "30/1");
assert.equal(Number(video.nb_frames), timeline.durationInFrames);
assert.equal(audio.codec_name, "aac");
const durationSeconds = Number(probe.format.duration);
assert.ok(
  durationSeconds >= 30 && durationSeconds <= 65,
  `Unexpected duration: ${durationSeconds}`,
);

execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-i", file, "-f", "null", "-"], {
  stdio: "pipe",
});

const loudness = spawnSync(
  "ffmpeg",
  [
    "-hide_banner",
    "-i",
    file,
    "-af",
    "loudnorm=I=-17:TP=-2:LRA=9:print_format=json",
    "-f",
    "null",
    "-",
  ],
  { encoding: "utf8" },
);
assert.equal(loudness.status, 0);
const measurement = JSON.parse(loudness.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0] || "{}");
assert.ok(Number(measurement.input_i) > -22 && Number(measurement.input_i) < -13);
assert.ok(Number(measurement.input_tp) < -0.5);

const pauses = spawnSync(
  "ffmpeg",
  [
    "-hide_banner",
    "-i",
    path.join(PUBLIC_ROOT, "v1.0/audio/narration.wav"),
    "-af",
    "silencedetect=noise=-38dB:d=0.25",
    "-f",
    "null",
    "-",
  ],
  { encoding: "utf8" },
);
assert.equal(pauses.status, 0);
const silencePeriods = [
  ...pauses.stderr.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g),
].map((match) => ({ end: Number(match[1]), duration: Number(match[2]) }));
const internalPauses = silencePeriods.filter(
  (item) => item.end < timeline.durationInFrames / timeline.fps - 0.15,
);
const maxInternalPauseSeconds = Math.max(0, ...internalPauses.map((item) => item.duration));
assert.ok(maxInternalPauseSeconds < 0.85, "Narration contains an excessively long internal pause");

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assets = [];
async function collect(directory) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collect(target);
    } else {
      const bytes = await readFile(target);
      assets.push({
        file: path.relative(PUBLIC_ROOT, target).replaceAll("\\", "/"),
        bytes: bytes.length,
        sha256: hash(bytes),
      });
    }
  }
}
await collect(path.join(PUBLIC_ROOT, "v1.0"));
const sharedLogo = path.join(PUBLIC_ROOT, "images/logo.svg");
const sharedLogoBytes = await readFile(sharedLogo);
assets.unshift({
  file: "images/logo.svg",
  bytes: sharedLogoBytes.length,
  sha256: hash(sharedLogoBytes),
});
await writeFile(path.join(episode, "assets-manifest.json"), JSON.stringify(assets, null, 2) + "\n");

const result = {
  status: "passed",
  renderer: "Remotion renderMedia",
  captureTool: "Playwright isolated Chromium",
  durationSeconds,
  frames: Number(video.nb_frames),
  width: video.width,
  height: video.height,
  fps: video.avg_frame_rate,
  videoCodec: video.codec_name,
  audioCodec: audio.codec_name,
  sampleRate: audio.sample_rate,
  integratedLufs: Number(measurement.input_i),
  truePeakDbtp: Number(measurement.input_tp),
  fullDecode: "passed",
  zeroBilibiliLeakage: true,
  modelRequests: capture.modelRequests ?? 0,
  sha256: hash(await readFile(file)),
  sourceAssets: assets.length,
  maxInternalPauseSeconds,
};

await writeFile(
  path.join(episode, "review/verification.json"),
  JSON.stringify(result, null, 2) + "\n",
);
await writeFile(path.join(output, "verification.json"), JSON.stringify(result, null, 2) + "\n");
await copyFile(path.join(episode, "README.md"), path.join(output, "README.md"));

const coverManifest = JSON.parse(await readFile(path.join(episode, "cover/manifest.json"), "utf8"));
assert.equal(coverManifest.files.length, 4);
for (const coverFile of coverManifest.files) {
  const srcCover = path.join(episode, "cover", coverFile.file);
  const dstCover = path.join(output, coverFile.file);
  await copyFile(srcCover, dstCover);
  assert.equal(
    hash(await readFile(dstCover)),
    coverFile.sha256,
    `Cover mismatch: ${coverFile.file}`,
  );
}

const hashes = [];
for (const name of (await readdir(output)).sort()) {
  if (name === "SHA256SUMS.txt") {
    continue;
  }
  hashes.push(`${hash(await readFile(path.join(output, name)))}  ${name}`);
}
await writeFile(path.join(output, "SHA256SUMS.txt"), hashes.join("\n") + "\n");

for (const segment of timeline.segments) {
  const offset =
    segment.id === "demo"
      ? Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 5.6))
      : segment.id === "models"
        ? Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 5.8))
        : Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 2.5));
  const seconds = (segment.from + Math.max(12, offset)) / timeline.fps;
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(seconds),
    "-i",
    file,
    "-vf",
    "scale=960:-1:flags=lanczos",
    "-frames:v",
    "1",
    "-q:v",
    "3",
    path.join(episode, "review", `final-${segment.id}.jpg`),
  ]);
}

console.log(JSON.stringify(result, null, 2));
