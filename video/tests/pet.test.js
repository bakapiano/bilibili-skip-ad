import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { PET_COVER } from "../src/pet-design.js";
import { normalizeSpeech } from "../scripts/caption-timing.mjs";

const root = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, root));
const json = async (name) => JSON.parse(await read(name));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("pet promo preserves the approved short script and complete Microsoft speech boundaries", async () => {
  const rows = await json("pet-0.2/narration.json");
  assert.equal(rows[0].text, "吃白饭但是干活的大肥鱼来了。");
  assert.equal(rows[1].text, "让这个大肥鱼帮你自动识别并跳过视频中的恰饭片段。");
  assert.equal(rows[2].text, "无聊的时候也可以戳一戳。");
  assert.equal(rows[3].text, "灵感来自于 DSH 的余额挂件，感谢原作者。");
  assert.equal(rows[4].text, "欢迎试用，插件的详细介绍可以参考上一期视频。");
  const timeline = await json("pet-0.2/timeline.json");
  assert.ok(timeline.durationInFrames / timeline.fps < 60);
  assert.equal(timeline.speed, 1);
  assert.equal(timeline.pacing.gapFrames, 3);
  for (const segment of timeline.segments) {
    const gap = segment.durationInFrames / timeline.fps - segment.audioDuration;
    assert.ok(gap >= 0.1 - 1e-6 && gap < 0.1 + 1 / timeline.fps, segment.id);
  }
  assert.ok(rows.every((row) => !Object.hasOwn(row, "minimumSeconds")));
  assert.deepEqual(
    timeline.segments.map((row) => row.id),
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    const metadata = await json(`public/pet-0.2/audio/originals/${row.id}.json`);
    assert.equal(metadata.voice, "zh-CN-XiaoxiaoNeural");
    assert.equal(metadata.text_sha256, hash(Buffer.from(row.text)));
    assert.equal(
      normalizeSpeech(metadata.boundaries.map((word) => word.text).join("")),
      normalizeSpeech(row.text),
    );
    assert.equal(normalizeSpeech(row.captions.join("")), normalizeSpeech(row.text));
    assert.equal(
      metadata.audio_sha256,
      hash(await read(`public/pet-0.2/audio/originals/${row.id}.mp3`)),
    );
  }
});

test("pet cover uses smaller equal-size side-by-side portrait and logo below the bubble", async () => {
  const { safeCrop, bubble, portrait, logo } = PET_COVER;
  assert.equal(PET_COVER.title, "帮你跳过恰饭片段的好模型");
  assert.equal(PET_COVER.logoInsideBubble, false);
  assert.equal(portrait.width, logo.width);
  assert.equal(portrait.height, logo.height);
  assert.equal(portrait.y, logo.y);
  assert.ok(portrait.width < 620);
  assert.ok(portrait.x + portrait.width < logo.x);
  assert.ok(bubble.y + bubble.height < portrait.y);
  for (const box of [bubble, portrait, logo]) {
    assert.ok(box.x >= safeCrop.x + 60);
    assert.ok(box.x + box.width <= safeCrop.x + safeCrop.width - 60);
    assert.ok(box.y >= 0 && box.y + box.height <= PET_COVER.height);
  }
  const manifest = await json("pet-0.2/cover/manifest.json");
  assert.equal(manifest.logoInsideBubble, false);
  assert.equal(manifest.files.length, 4);
  for (const file of manifest.files) {
    const bytes = await read(`pet-0.2/cover/${file.file}`);
    assert.equal(hash(bytes), file.sha256);
    assert.ok(bytes.length < 2 * 1024 * 1024);
    if (file.file.endsWith(".png")) {
      assert.equal(bytes[25], 2);
      assert.equal(bytes.readUInt32BE(16), file.width);
      assert.equal(bytes.readUInt32BE(20), 1080);
    }
  }
});

test("pet movie composes actual Playwright clips with Remotion animation and attribution", async () => {
  const capture = await json("public/pet-0.2/capture.json");
  assert.equal(capture.status, "passed");
  assert.equal(capture.apiKeyConfigured, false);
  assert.equal(capture.modelRequests, 0);
  assert.equal(capture.version, "0.2.0");
  assert.equal(capture.video.source, "shared");
  assert.ok(capture.events[0].to > capture.events[0].from);
  assert.match(capture.events[0].caption, /跳过 [\d.]+ 秒恰饭片段/);
  assert.equal(capture.events[1].caption, "好模型...");
  for (const clip of Object.values(capture.clips)) {
    assert.equal(clip.continuous, true);
    assert.ok((await read(`public/${clip.file}`)).length > 10000);
  }
  const movie = (await read("src/pet-intro.js")).toString();
  assert.match(movie, /OffthreadVideo/);
  assert.match(movie, /SceneMotion/);
  assert.match(movie, /DeepSeek 识别并自动跳过/);
  assert.match(movie, /B站视频中的恰饭片段/);
  assert.match(movie, /DSH 的/);
  assert.match(movie, /余额挂件/);
  assert.match(movie, /共享标记 · 实机演示/);
  assert.match(movie, /MeteorNOX/);
  assert.match(movie, /DeepSeek-Balance-Whale-Widget/);
  assert.match((await read("scripts/render-pet.mjs")).toString(), /renderMedia/);
  assert.deepEqual(
    await read("public/pet-0.2/images/character.png"),
    await readFile(new URL("../../assets/pet/character.png", import.meta.url)),
  );
  assert.deepEqual(
    await read("public/pet-0.2/images/logo.svg"),
    await readFile(new URL("../../extension/icons/icon.svg", import.meta.url)),
  );
});
