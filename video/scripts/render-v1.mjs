import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { PROJECT_ROOT, PUBLIC_ROOT, TEMP_ROOT, VIDEO_ROOT, chromeExecutable } from "./paths.mjs";
import { V1_COVER } from "../src/v1-design.js";

const episode = path.join(VIDEO_ROOT, "v1.0");
const output = path.join(PROJECT_ROOT, "dist", "biliskip-v1.0");
const review = path.join(episode, "review");
const coverDir = path.join(episode, "cover");

await mkdir(output, { recursive: true });
await mkdir(review, { recursive: true });
await mkdir(coverDir, { recursive: true });

const base = {
  browserExecutable: chromeExecutable(),
  chromiumOptions: { gl: "angle" },
  logLevel: "warn",
};

const makeBundle = async (entry, name) =>
  bundle({
    entryPoint: path.join(VIDEO_ROOT, "src", entry),
    publicDir: PUBLIC_ROOT,
    outDir: path.join(TEMP_ROOT, name),
    rootDir: VIDEO_ROOT,
    enableCaching: false,
  });

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

if (!process.argv.includes("--video-only")) {
  console.log("Render: v1.0 cover");
  const serveUrl = await makeBundle("v1-cover-index.js", "v1-cover-bundle");
  const options = { ...base, serveUrl };
  const composition = await selectComposition({ ...options, id: "NicoSkipV1Cover" });
  const raw = path.join(TEMP_ROOT, "v1-cover-render.png");
  await renderStill({ ...options, composition, frame: 0, output: raw });

  const files = [];
  for (const [width, height, filter] of [
    [1920, 1080, "null"],
    [1440, 1080, "crop=1440:1080:240:0"],
  ]) {
    for (const ext of ["png", "jpg"]) {
      const name = `nicoskip-v1-cover-${width}x${height}.${ext}`;
      const file = path.join(coverDir, name);
      execFileSync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        raw,
        "-vf",
        filter,
        "-frames:v",
        "1",
        ...(ext === "png" ? ["-pix_fmt", "rgb24"] : ["-q:v", "2", "-pix_fmt", "yuvj444p"]),
        file,
      ]);
      const bytes = await readFile(file);
      if (ext === "png") {
        assert.equal(bytes[25], 2);
        assert.equal(bytes.readUInt32BE(16), width);
        assert.equal(bytes.readUInt32BE(20), height);
      }
      await copyFile(file, path.join(output, name));
      files.push({ file: name, width, height, bytes: bytes.length, sha256: hash(bytes) });
    }
  }

  for (const [name, filter] of [
    ["cover-preview.jpg", "scale=960:-1:flags=lanczos"],
    ["cover-4x3-preview.jpg", "crop=1440:1080:240:0,scale=720:-1:flags=lanczos"],
    ["cover-thumbnail.jpg", "scale=360:-1:flags=lanczos"],
  ]) {
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      raw,
      "-vf",
      filter,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      path.join(review, name),
    ]);
  }

  await writeFile(
    path.join(coverDir, "manifest.json"),
    JSON.stringify({ ...V1_COVER, files }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ coverFiles: files.map((item) => item.file) }));
}

if (!process.argv.includes("--cover-only")) {
  console.log("Render: v1.0 scene stills");
  const serveUrl = await makeBundle("v1-index.js", "v1-movie-bundle");
  const options = { ...base, serveUrl };
  const composition = await selectComposition({ ...options, id: "NicoSkipV1Intro" });
  const timeline = JSON.parse(await readFile(path.join(episode, "timeline.json"), "utf8"));
  assert.ok(composition.durationInFrames / composition.fps <= 65);

  const stills = [];
  for (const segment of timeline.segments) {
    const offset =
      segment.id === "demo"
        ? Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 5.6))
        : segment.id === "models"
          ? Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 5.8))
          : Math.min(segment.durationInFrames - 18, Math.round(timeline.fps * 2.5));
    const frame = segment.from + Math.max(12, offset);
    const file = `${segment.id}.jpg`;
    await renderStill({
      ...options,
      composition,
      frame,
      output: path.join(review, file),
      scale: 0.5,
      imageFormat: "jpeg",
      jpegQuality: 85,
    });
    stills.push({ id: segment.id, frame, file });
  }
  await writeFile(path.join(review, "frames.json"), JSON.stringify(stills, null, 2) + "\n");

  if (!process.argv.includes("--stills-only")) {
    const outputLocation = path.join(output, "nicoskip-v1.0.mp4");
    let last = -1;
    await renderMedia({
      ...options,
      composition,
      outputLocation,
      codec: "h264",
      audioCodec: "aac",
      audioBitrate: "192k",
      pixelFormat: "yuv420p",
      crf: 18,
      concurrency: 4,
      onProgress: ({ progress }) => {
        const percent = Math.floor(progress * 100);
        if (percent >= last + 5) {
          console.log(`Render ${percent}%`);
          last = percent;
        }
      },
    });
    await copyFile(path.join(episode, "narration.srt"), path.join(output, "nicoskip-v1.0.srt"));
    await copyFile(
      path.join(PUBLIC_ROOT, "v1.0/audio/narration.wav"),
      path.join(output, "nicoskip-v1.0-narration.wav"),
    );
    console.log(`Video: ${outputLocation}`);
  }
}
