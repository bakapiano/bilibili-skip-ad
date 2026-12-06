import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { selectComposition, renderMedia, renderStill } from "@remotion/renderer";
import { VIDEO_ROOT, PUBLIC_ROOT, OUTPUT_ROOT, TEMP_ROOT, chromeExecutable } from "./paths.mjs";

await mkdir(OUTPUT_ROOT, { recursive: true });
await mkdir(TEMP_ROOT, { recursive: true });
const timeline = JSON.parse(await readFile(path.join(VIDEO_ROOT, "timeline.json")));
const serveUrl = await bundle({
  entryPoint: path.join(VIDEO_ROOT, "src/index.js"),
  publicDir: PUBLIC_ROOT,
  outDir: path.join(TEMP_ROOT, "bundle"),
  rootDir: VIDEO_ROOT,
  enableCaching: false,
});
const options = {
  serveUrl,
  browserExecutable: chromeExecutable(),
  chromiumOptions: { gl: "angle" },
  logLevel: "warn",
};
const composition = await selectComposition({ ...options, id: "BiliSkipIntro" });
assert.ok(composition.durationInFrames / composition.fps < 60);
const stills = [];
const qaRoot = path.join(VIDEO_ROOT, "review");
await mkdir(qaRoot, { recursive: true });
for (const segment of timeline.segments) {
  const frame = segment.from + Math.min(90, Math.floor(segment.durationInFrames / 2));
  const output = path.join(qaRoot, `${segment.id}.png`);
  await renderStill({ ...options, composition, frame, output, scale: 0.5 });
  stills.push({ frame, file: `review/${segment.id}.png` });
}
await writeFile(
  path.join(VIDEO_ROOT, "review/frames.json"),
  JSON.stringify(stills, null, 2) + "\n",
);
if (!process.argv.includes("--stills-only")) {
  const outputLocation = path.join(OUTPUT_ROOT, "biliskip-intro-0.1.10.mp4");
  let last = -1;
  await renderMedia({
    ...options,
    composition,
    codec: "h264",
    audioCodec: "aac",
    audioBitrate: "192k",
    pixelFormat: "yuv420p",
    crf: 19,
    concurrency: 4,
    outputLocation,
    onProgress: ({ progress }) => {
      const percent = Math.floor(progress * 100);
      if (percent >= last + 5) {
        console.log(`Render ${percent}%`);
        last = percent;
      }
    },
  });
  console.log(`Video: ${outputLocation}`);
}
