import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import { PUBLIC_ROOT, TEMP_ROOT, VIDEO_ROOT } from "./paths.mjs";
import { alignCaptions } from "./caption-timing.mjs";

const projectRoot = process.argv[2] ? path.resolve(process.argv[2]) : VIDEO_ROOT;
const audioPrefix = process.argv[3] || "audio";
const temporaryRoot = path.join(TEMP_ROOT, path.basename(projectRoot));
const rows = JSON.parse(await readFile(path.join(projectRoot, "narration.json")));
const voice = JSON.parse(await readFile(path.join(projectRoot, "voice.json")));
const pacing = {
  introFrames: 9,
  gapFrames: 6,
  endFrames: 18,
  headMarginSeconds: 0.12,
  tailMarginSeconds: 0.22,
};
try {
  Object.assign(pacing, JSON.parse(await readFile(path.join(projectRoot, "pacing.json"))));
} catch (error) {
  if (error.code !== "ENOENT") {
    throw error;
  }
}
for (const name of ["introFrames", "gapFrames", "endFrames"]) {
  assert.ok(Number.isInteger(pacing[name]) && pacing[name] >= 0 && pacing[name] <= 30, name);
}
for (const name of ["headMarginSeconds", "tailMarginSeconds"]) {
  assert.ok(Number.isFinite(pacing[name]) && pacing[name] >= 0 && pacing[name] <= 0.3, name);
}
await mkdir(temporaryRoot, { recursive: true });
await mkdir(path.join(PUBLIC_ROOT, audioPrefix), { recursive: true });
const probe = (file) =>
  Number(
    JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "json", file],
        { encoding: "utf8" },
      ),
    ).format.duration,
  );
const trimmed = [];
for (const row of rows) {
  const input = path.join(PUBLIC_ROOT, audioPrefix, "originals", `${row.id}.mp3`);
  const metadata = JSON.parse(
    await readFile(path.join(PUBLIC_ROOT, audioPrefix, "originals", `${row.id}.json`)),
  );
  assert.equal(metadata.voice, voice.voice);
  assert.equal(metadata.rate, voice.rate);
  const { boundaries } = metadata;
  assert.ok(boundaries.length > 0);
  const trimStart = Math.max(0, boundaries[0].offset / 1e7 - pacing.headMarginSeconds);
  const lastWord = boundaries.at(-1);
  const trimEnd = Math.min(
    probe(input),
    (lastWord.offset + lastWord.duration) / 1e7 + pacing.tailMarginSeconds,
  );
  const output = path.join(temporaryRoot, `${row.id}-trim.wav`);
  // Keep a release margin around service word timings and retain every internal pause.
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-ss",
    String(trimStart),
    "-t",
    String(trimEnd - trimStart),
    "-ar",
    "48000",
    "-ac",
    "1",
    output,
  ]);
  trimmed.push({ row, output, boundaries, trimStart, seconds: probe(output) });
}
const fps = 30;
const { introFrames, gapFrames, endFrames } = pacing;
const rawSeconds = trimmed.reduce((sum, item) => sum + item.seconds, 0);
const speed = Math.max(
  1,
  rawSeconds / (58.5 - (introFrames + rows.length * gapFrames + endFrames) / fps),
);
assert.ok(speed <= 1.22, "Revise narration instead of excessive acceleration");
const timeline = {
  fps,
  width: 1920,
  height: 1080,
  durationInFrames: 0,
  voice: voice.label,
  voiceId: voice.voice,
  ttsRate: voice.rate,
  captionTiming: "Microsoft WordBoundary / 100ns",
  speed,
  rawSeconds,
  pacing,
  segments: [],
};
let cursor = introFrames;
const padded = [];
const silent = path.join(temporaryRoot, "lead.wav");
execFileSync("ffmpeg", [
  "-hide_banner",
  "-loglevel",
  "error",
  "-y",
  "-f",
  "lavfi",
  "-i",
  "anullsrc=r=48000:cl=mono",
  "-t",
  String(introFrames / fps),
  silent,
]);
padded.push(silent);
for (const { row, output, seconds, boundaries, trimStart } of trimmed) {
  const paced = path.join(PUBLIC_ROOT, audioPrefix, `${row.id}.wav`);
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    output,
    "-af",
    `atempo=${speed.toFixed(8)},loudnorm=I=-17:TP=-2:LRA=9`,
    "-ar",
    "48000",
    "-ac",
    "1",
    paced,
  ]);
  const duration = probe(paced);
  // Narration determines pacing; visual holds must never add multi-second audio gaps.
  const frames = Math.ceil(duration * fps) + gapFrames;
  const captions = alignCaptions({
    row,
    boundaries,
    trimStart,
    speed,
    fps,
    from: cursor,
    audioDuration: duration,
  });
  timeline.segments.push({
    id: row.id,
    scene: row.scene,
    from: cursor,
    durationInFrames: frames,
    audioDuration: duration,
    rawDuration: seconds,
    trimStart,
    audio: `${audioPrefix}/${row.id}.wav`,
    captions,
  });
  const withGap = path.join(temporaryRoot, `${row.id}-padded.wav`);
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    paced,
    "-af",
    "apad",
    "-t",
    String(frames / fps),
    withGap,
  ]);
  padded.push(withGap);
  cursor += frames;
}
timeline.durationInFrames = cursor + endFrames;
assert.ok(timeline.durationInFrames / fps < 60);
const end = path.join(temporaryRoot, "tail.wav");
execFileSync("ffmpeg", [
  "-hide_banner",
  "-loglevel",
  "error",
  "-y",
  "-f",
  "lavfi",
  "-i",
  "anullsrc=r=48000:cl=mono",
  "-t",
  String(endFrames / fps),
  end,
]);
padded.push(end);
const inputArgs = padded.flatMap((file) => ["-i", file]);
const filter =
  padded.map((_, index) => `[${index}:a]`).join("") + `concat=n=${padded.length}:v=0:a=1[out]`;
execFileSync("ffmpeg", [
  "-hide_banner",
  "-loglevel",
  "error",
  "-y",
  ...inputArgs,
  "-filter_complex",
  filter,
  "-map",
  "[out]",
  path.join(PUBLIC_ROOT, audioPrefix, "narration.wav"),
]);
await writeFile(path.join(projectRoot, "timeline.json"), JSON.stringify(timeline, null, 2) + "\n");
const stamp = (frame) => {
  const ms = Math.round((frame / fps) * 1000);
  return `00:${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
};
await writeFile(
  path.join(projectRoot, "narration.srt"),
  timeline.segments
    .flatMap((row) => row.captions)
    .map(
      (line, index) =>
        `${index + 1}\n${stamp(line.from)} --> ${stamp(line.from + line.durationInFrames)}\n${line.text}\n`,
    )
    .join("\n"),
);
console.log(
  JSON.stringify({
    seconds: timeline.durationInFrames / fps,
    speed,
    rawSeconds,
    segments: timeline.segments.map(({ id, from, durationInFrames }) => ({
      id,
      from,
      durationInFrames,
    })),
  }),
);
