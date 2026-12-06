import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { VIDEO_ROOT, OUTPUT_ROOT, PUBLIC_ROOT } from "./paths.mjs";

const file = path.join(OUTPUT_ROOT, "biliskip-intro-0.1.10.mp4");
const probe = JSON.parse(
  execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file], {
    encoding: "utf8",
  }),
);
const video = probe.streams.find((stream) => stream.codec_type === "video");
const audio = probe.streams.find((stream) => stream.codec_type === "audio");
assert.equal(video.width, 1920);
assert.equal(video.height, 1080);
assert.equal(video.codec_name, "h264");
assert.equal(video.avg_frame_rate, "30/1");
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
    "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
    "-f",
    "null",
    "-",
  ],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
assert.equal(loudness.status, 0, "Loudness measurement failed");
const measurement = JSON.parse(loudness.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0] || "{}");
const integratedLufs = Number(measurement.input_i);
const truePeakDbtp = Number(measurement.input_tp);
assert.ok(integratedLufs > -21 && integratedLufs < -13, "Check narration loudness");
assert.ok(truePeakDbtp < -0.5, "Check narration peak headroom");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const files = [];
async function collect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(target);
    } else {
      const bytes = await readFile(target);
      files.push({
        file: path.relative(PUBLIC_ROOT, target).replaceAll("\\", "/"),
        bytes: bytes.length,
        sha256: hash(bytes),
      });
    }
  }
}
await collect(PUBLIC_ROOT);
await writeFile(
  path.join(VIDEO_ROOT, "assets-manifest.json"),
  JSON.stringify(files, null, 2) + "\n",
);
const result = {
  status: "passed",
  durationSeconds: Number(probe.format.duration),
  frames: Number(video.nb_frames),
  width: video.width,
  height: video.height,
  fps: video.avg_frame_rate,
  videoCodec: video.codec_name,
  audioCodec: audio.codec_name,
  sampleRate: audio.sample_rate,
  sha256: hash(await readFile(file)),
  bytes: Number(probe.format.size),
  fullDecode: "passed",
  integratedLufs,
  truePeakDbtp,
  sourceAssets: files.length,
};
await writeFile(
  path.join(VIDEO_ROOT, "review/verification.json"),
  JSON.stringify(result, null, 2) + "\n",
);
await writeFile(`${file}.sha256`, `${result.sha256}  ${path.basename(file)}\n`);
console.log(JSON.stringify(result, null, 2));
