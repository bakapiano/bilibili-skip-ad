import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { VIDEO_ROOT, PUBLIC_ROOT, OUTPUT_ROOT, TEMP_ROOT, chromeExecutable } from "./paths.mjs";
import { COVER_LAYOUT } from "../src/cover-layout.js";

const coverRoot = path.join(VIDEO_ROOT, "cover");
await mkdir(coverRoot, { recursive: true });
await mkdir(OUTPUT_ROOT, { recursive: true });
await mkdir(path.join(VIDEO_ROOT, "review"), { recursive: true });
const serveUrl = await bundle({
  entryPoint: path.join(VIDEO_ROOT, "src/cover-index.js"),
  publicDir: PUBLIC_ROOT,
  outDir: path.join(TEMP_ROOT, "cover-bundle"),
  rootDir: VIDEO_ROOT,
  enableCaching: false,
});
const options = {
  serveUrl,
  browserExecutable: chromeExecutable(),
  chromiumOptions: { gl: "angle" },
  logLevel: "warn",
};
const composition = await selectComposition({ ...options, id: "BiliSkipCover" });
const raw = path.join(TEMP_ROOT, "cover-render.png");
await renderStill({ ...options, composition, frame: 0, output: raw });

const files = [];
const crop = COVER_LAYOUT.safeCrop;
const variants = [
  { width: COVER_LAYOUT.width, height: COVER_LAYOUT.height, filter: "null" },
  {
    width: crop.width,
    height: crop.height,
    filter: `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
  },
];
for (const variant of variants) {
  for (const extension of ["png", "jpg"]) {
    const name = `biliskip-cover-${variant.width}x${variant.height}.${extension}`;
    const output = path.join(coverRoot, name);
    // Flatten explicitly so upload files have opaque pixels in both formats.
    const codec =
      extension === "png" ? ["-pix_fmt", "rgb24"] : ["-q:v", "2", "-pix_fmt", "yuvj444p"];
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      raw,
      "-vf",
      variant.filter,
      "-frames:v",
      "1",
      ...codec,
      output,
    ]);
    const bytes = await readFile(output);
    if (extension === "png") {
      assert.equal(bytes.readUInt32BE(16), variant.width);
      assert.equal(bytes.readUInt32BE(20), variant.height);
      assert.equal(bytes[25], 2, "Cover PNG must be 24-bit RGB");
    }
    await copyFile(output, path.join(OUTPUT_ROOT, name));
    files.push({
      file: name,
      width: variant.width,
      height: variant.height,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
}
for (const [filter, name] of [
  ["scale=960:-1:flags=lanczos", "cover-preview.png"],
  ["scale=360:-1:flags=lanczos", "cover-thumbnail.png"],
  ["crop=1440:1080:240:0,scale=960:-1:flags=lanczos", "cover-4x3-preview.png"],
  ["crop=1440:1080:240:0,scale=360:-1:flags=lanczos", "cover-4x3-thumbnail.png"],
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
    "-pix_fmt",
    "rgb24",
    path.join(VIDEO_ROOT, "review", name),
  ]);
}
await writeFile(
  path.join(coverRoot, "manifest.json"),
  JSON.stringify(
    {
      title: "AI 自动跳过 B站恰饭片段",
      width: COVER_LAYOUT.width,
      height: COVER_LAYOUT.height,
      safeCrop: COVER_LAYOUT.safeCrop,
      foreground: { title: COVER_LAYOUT.title, logo: COVER_LAYOUT.logo },
      files,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify({ output: coverRoot, delivery: OUTPUT_ROOT, files }, null, 2));
