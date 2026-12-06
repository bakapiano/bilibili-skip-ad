import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, root));
const json = async (name) => JSON.parse(await read(name));

test("narration timeline is under one minute and contains every approved complete segment", async () => {
  const timeline = await json("timeline.json");
  const narration = await json("narration.json");
  assert.equal(timeline.fps, 30);
  assert.equal(timeline.width, 1920);
  assert.equal(timeline.height, 1080);
  assert.ok(timeline.durationInFrames / timeline.fps < 60);
  assert.ok(timeline.speed >= 1 && timeline.speed <= 1.22);
  assert.deepEqual(
    timeline.segments.map((row) => row.id),
    narration.map((row) => row.id),
  );
  let end = 0;
  for (const segment of timeline.segments) {
    assert.ok(segment.from >= end);
    assert.ok(segment.audioDuration * timeline.fps <= segment.durationInFrames);
    assert.ok(
      segment.captions.every(
        (caption) =>
          caption.from >= segment.from &&
          caption.from + caption.durationInFrames <= segment.from + segment.durationInFrames,
      ),
    );
    assert.ok((await read(`public/${segment.audio}`)).length > 1000);
    const metadata = await json(`public/audio/originals/${segment.id}.json`);
    assert.equal(metadata.voice, "zh-CN-XiaoxiaoNeural");
    assert.equal(metadata.gender, "Female");
    assert.ok(metadata.boundaries.length > 0);
    const bytes = await read(`public/audio/originals/${segment.id}.mp3`);
    assert.equal(metadata.audio_sha256, createHash("sha256").update(bytes).digest("hex"));
    end = segment.from + segment.durationInFrames;
  }
  assert.ok(end <= timeline.durationInFrames);
});

test("screen assets are actual current UI and capture never used a model key", async () => {
  const capture = await json("public/capture.json");
  assert.equal(capture.status, "passed");
  assert.equal(capture.apiKeyConfigured, false);
  assert.equal(capture.modelRequests, 0);
  assert.equal(capture.video.source, "shared");
  assert.equal(capture.clip.muted, true);
  assert.equal(capture.clip.continuous, true);
  assert.deepEqual(
    capture.events.map((event) => event.kind),
    ["automatic-skip", "manual-seek-skip"],
  );
  for (const image of capture.screenshots) {
    const bytes = await read(`public/${image.file}`);
    assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  }
  assert.ok((await read(`public/${capture.clip.file}`)).length > 10000);
  assert.deepEqual(
    await read("public/images/logo.svg"),
    await readFile(new URL("../../store/icons/biliskip-tv-coin.svg", import.meta.url)),
  );
});

test("composition keeps rendering local and documents the real historical price basis", async () => {
  const source = (await read("src/intro.js")).toString();
  assert.match(source, /OffthreadVideo/);
  assert.match(source, /2026-10-02 实测/);
  assert.match(source, /2026-09-29 价格快照/);
  assert.doesNotMatch(source, /src: ["']https?:|fetch\(|Math\.random\(|Date\.now\(/);
  const render = (await read("scripts/render.mjs")).toString();
  assert.match(render, /@remotion\/renderer/);
  assert.match(render, /renderMedia/);
});

test("video source files retain credential isolation and output uses the ignored dist directory", async () => {
  async function scan(url) {
    for (const item of await readdir(url, { withFileTypes: true })) {
      if (["node_modules", ".git"].includes(item.name)) {
        continue;
      }
      const target = new URL(`${item.name}${item.isDirectory() ? "/" : ""}`, url);
      if (item.isDirectory()) {
        await scan(target);
      } else if (/\.(?:json|js|mjs|md|txt|srt|py)$/.test(item.name)) {
        const content = await readFile(target, "utf8");
        assert.doesNotMatch(content, /\bsk-[A-Za-z0-9]{24,}\b/, target.pathname);
        assert.doesNotMatch(content, /\bSESSDATA\s*[:=]\s*["'][^"']{16,}/, target.pathname);
      }
    }
  }
  await scan(root);
  assert.match((await read("scripts/paths.mjs")).toString(), /"dist", "biliskip-remotion"/);
});
