import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, renderMedia, selectComposition } from "@remotion/renderer";
import { PROJECT_ROOT, VIDEO_ROOT, PUBLIC_ROOT, TEMP_ROOT, chromeExecutable } from "./paths.mjs";
import { PET_COVER } from "../src/pet-design.js";

const episode = path.join(VIDEO_ROOT, "pet-0.2");
const revisionSuffix = process.argv.includes("--revision=r2") ? "-r2" : "";
const movieStem = `biliskip-pet-0.2${revisionSuffix}`;
const output = path.join(PROJECT_ROOT, "dist", movieStem);
const review = path.join(episode, "review");
await mkdir(output, { recursive: true });
await mkdir(review, { recursive: true });
await mkdir(path.join(episode, "cover"), { recursive: true });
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
  console.log("Render: pet cover");
  const serveUrl = await makeBundle("pet-cover-index.js", "pet-cover-bundle");
  const options = { ...base, serveUrl };
  const composition = await selectComposition({ ...options, id: "BiliSkipPetCover" });
  const raw = path.join(TEMP_ROOT, "pet-cover-render.png");
  await renderStill({ ...options, composition, frame: 0, output: raw });
  const files = [];
  for (const [width, height, filter] of [
    [1920, 1080, "null"],
    [1440, 1080, "crop=1440:1080:240:0"],
  ]) {
    for (const ext of ["png", "jpg"]) {
      const name = `biliskip-pet-cover-${width}x${height}.${ext}`;
      const file = path.join(episode, "cover", name);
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
    path.join(episode, "cover/manifest.json"),
    JSON.stringify({ ...PET_COVER, files }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ coverFiles: files.map((file) => file.file) }));
}
if (!process.argv.includes("--cover-only")) {
  console.log("Render: pet movie previews");
  const serveUrl = await makeBundle("pet-index.js", "pet-movie-bundle");
  const options = { ...base, serveUrl };
  const composition = await selectComposition({ ...options, id: "BiliSkipPetIntro" });
  const timeline = JSON.parse(await readFile(path.join(episode, "timeline.json")));
  assert.ok(composition.durationInFrames / composition.fps < 60);
  const stills = [];
  for (const segment of timeline.segments) {
    const frame =
      segment.from +
      Math.max(0, Math.min(segment.durationInFrames - 15, segment.id === "work" ? 120 : 60));
    const file = `${segment.id}.jpg`;
    await renderStill({
      ...options,
      composition,
      frame,
      output: path.join(review, file),
      scale: 0.5,
      imageFormat: "jpeg",
      jpegQuality: 82,
    });
    stills.push({ frame, file });
  }
  await writeFile(path.join(review, "frames.json"), JSON.stringify(stills, null, 2) + "\n");
  if (!process.argv.includes("--stills-only")) {
    const outputLocation = path.join(output, `${movieStem}.mp4`);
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
    await copyFile(path.join(episode, "narration.srt"), path.join(output, `${movieStem}.srt`));
    await copyFile(
      path.join(PUBLIC_ROOT, "pet-0.2/audio/narration.wav"),
      path.join(output, `${movieStem}-narration.wav`),
    );
    console.log(`Video: ${outputLocation}`);
  }
}
