import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PROJECT_ROOT, VIDEO_ROOT, PUBLIC_ROOT } from "./paths.mjs";

const episode = path.join(VIDEO_ROOT, "pet-0.2");
const revisionSuffix = process.argv.includes("--revision=r2") ? "-r2" : "";
const movieStem = `biliskip-pet-0.2${revisionSuffix}`;
const output = path.join(PROJECT_ROOT, "dist", movieStem);
const file = path.join(output, `${movieStem}.mp4`);
const timeline = JSON.parse(await readFile(path.join(episode, "timeline.json")));
const capture = JSON.parse(await readFile(path.join(PUBLIC_ROOT, "pet-0.2/capture.json")));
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
assert.ok(Number(probe.format.duration) < 60);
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
    path.join(PUBLIC_ROOT, "pet-0.2/audio/narration.wav"),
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
  (item) => item.end < timeline.durationInFrames / timeline.fps - 0.1,
);
const maxInternalPauseSeconds = Math.max(0, ...internalPauses.map((item) => item.duration));
assert.ok(maxInternalPauseSeconds < 0.7, "Narration contains a long internal pause");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assets = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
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
await collect(path.join(PUBLIC_ROOT, "pet-0.2"));
await writeFile(path.join(episode, "assets-manifest.json"), JSON.stringify(assets, null, 2) + "\n");
const result = {
  status: "passed",
  renderer: "Remotion renderMedia",
  captureTool: "Playwright recordVideo",
  durationSeconds: Number(probe.format.duration),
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
  modelRequests: capture.modelRequests,
  source: capture.video.source,
  sha256: hash(await readFile(file)),
  sourceAssets: assets.length,
  maxInternalPauseSeconds,
  narrationPadding: timeline.segments.map((segment) => ({
    id: segment.id,
    seconds: Number((segment.durationInFrames / timeline.fps - segment.audioDuration).toFixed(3)),
  })),
};
await writeFile(
  path.join(episode, "review/verification.json"),
  JSON.stringify(result, null, 2) + "\n",
);
await writeFile(path.join(output, "verification.json"), JSON.stringify(result, null, 2) + "\n");
await copyFile(
  path.join(PROJECT_ROOT, "assets/pet/NOTICE.md"),
  path.join(output, "PET-ASSETS-NOTICE.md"),
);
await copyFile(path.join(episode, "README.md"), path.join(output, "README.md"));
const hashes = [];
for (const name of (await readdir(output)).sort()) {
  if (name === "SHA256SUMS.txt") {
    continue;
  }
  hashes.push(`${hash(await readFile(path.join(output, name)))}  ${name}`);
}
await writeFile(path.join(output, "SHA256SUMS.txt"), hashes.join("\n") + "\n");
for (const id of ["arrival", "work", "pat", "thanks", "outro"]) {
  const segment = timeline.segments.find((row) => row.id === id);
  const seconds =
    (segment.from +
      Math.max(0, Math.min(segment.durationInFrames - 15, id === "work" ? 120 : 60))) /
    timeline.fps;
  const name = `final-${id}.jpg`;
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
    path.join(episode, "review", name),
  ]);
}
console.log(JSON.stringify(result, null, 2));
