import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { V1_COVER } from "../src/v1-design.js";
import { normalizeSpeech } from "../scripts/caption-timing.mjs";

const root = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, root));
const json = async (name) => JSON.parse(await read(name));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

const FORBIDDEN = /B站|bilibili|BiliSkip|小电视|拦截广告/i;

test("v1.0 narration uses Xiaoxiao voice with 0.1.10 pacing, covers every word boundary, and has zero forbidden leakage", async () => {
  const rows = await json("v1.0/narration.json");
  assert.deepEqual(
    rows.map((row) => row.id),
    ["hook", "demo", "cache", "models", "outro"],
  );
  const timeline = await json("v1.0/timeline.json");
  assert.equal(timeline.width, 1920);
  assert.equal(timeline.height, 1080);
  assert.equal(timeline.fps, 30);
  assert.equal(timeline.voiceId, "zh-CN-XiaoxiaoNeural");
  assert.equal(timeline.ttsRate, "+10%");
  assert.ok(timeline.speed <= 1.13);
  assert.deepEqual(timeline.pacing, {
    introFrames: 9,
    gapFrames: 6,
    endFrames: 18,
    headMarginSeconds: 0.12,
    tailMarginSeconds: 0.22,
  });
  assert.ok(timeline.durationInFrames / timeline.fps < 60);
  assert.deepEqual(
    timeline.segments.map((row) => row.id),
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    const metadata = await json(`public/v1.0/audio/originals/${row.id}.json`);
    assert.equal(metadata.voice, "zh-CN-XiaoxiaoNeural");
    assert.equal(metadata.text_sha256, hash(Buffer.from(row.text)));
    assert.equal(
      normalizeSpeech(metadata.boundaries.map((word) => word.text).join("")),
      normalizeSpeech(row.text),
    );
    assert.equal(normalizeSpeech(row.captions.join("")), normalizeSpeech(row.text));
    assert.equal(
      metadata.audio_sha256,
      hash(await read(`public/v1.0/audio/originals/${row.id}.mp3`)),
    );
  }
  const srt = (await read("v1.0/narration.srt")).toString("utf8");
  for (const [label, text] of [
    ["v1.0/narration.json", JSON.stringify(rows)],
    ["v1.0/timeline.json", JSON.stringify(timeline)],
    ["v1.0/narration.srt", srt],
    ["src/v1-design.js", (await read("src/v1-design.js")).toString("utf8")],
    ["src/v1-intro.js", (await read("src/v1-intro.js")).toString("utf8")],
    ["src/v1-cover.js", (await read("src/v1-cover.js")).toString("utf8")],
  ]) {
    assert.doesNotMatch(text, FORBIDDEN, `${label} must not leak Bilibili terms`);
    assert.equal(text.includes("·"), false, `${label} must not use middle-dot concatenation`);
  }
});

test("v1.0 cover fits strictly inside 4:3 safe crop and ships verified 16:9 and 4:3 PNG/JPG files", async () => {
  const { safeCrop, contentBox, title, logo, width, height } = V1_COVER;
  assert.equal(width, 1920);
  assert.equal(height, 1080);
  assert.equal(safeCrop.width, 1440);
  assert.equal(safeCrop.height, 1080);
  assert.equal(V1_COVER.badgeText, "AI");
  assert.equal(V1_COVER.titleLine1, "自动识别并跳过");
  assert.equal(V1_COVER.titleLine2, "NicoNico 上视频恰饭片段");
  assert.equal(V1_COVER.titleLine3, "的浏览器插件");
  assert.ok(title.x + title.width < logo.x);
  for (const box of [title, logo, contentBox]) {
    assert.ok(box.x >= safeCrop.x + 40);
    assert.ok(box.x + box.width <= safeCrop.x + safeCrop.width - 40);
    assert.ok(box.y >= 40 && box.y + box.height <= height - 40);
  }

  const manifest = await json("v1.0/cover/manifest.json");
  assert.equal(manifest.files.length, 4);
  for (const file of manifest.files) {
    const bytes = await read(`v1.0/cover/${file.file}`);
    assert.equal(hash(bytes), file.sha256);
    assert.ok(bytes.length < 2 * 1024 * 1024);
    if (file.file.endsWith(".png")) {
      assert.equal(bytes[25], 2);
      assert.equal(bytes.readUInt32BE(16), file.width);
      assert.equal(bytes.readUInt32BE(20), 1080);
    }
  }
});

test("v1.0 composition wires real keyless captures and renders with Remotion", async () => {
  const capture = await json("v1.0/capture.json");
  assert.equal(capture.modelRequests ?? 0, 0);
  const clipFiles = [
    capture.clips?.playerMp4?.file || "v1.0/clips/player-demo.mp4",
    capture.clips?.settingsMp4?.file || "v1.0/clips/settings-demo.mp4",
  ];
  for (const rel of clipFiles) {
    assert.ok((await read(`public/${rel}`)).length > 10000, rel);
  }
  const imageFiles = [
    typeof capture.images?.settingsLight === "string"
      ? capture.images.settingsLight
      : capture.images?.settingsLight?.file || "v1.0/images/settings-light.png",
    typeof capture.images?.settingsDark === "string"
      ? capture.images.settingsDark
      : capture.images?.settingsDark?.file || "v1.0/images/settings-dark.png",
  ];
  for (const rel of imageFiles) {
    assert.ok((await read(`public/${rel}`)).length > 5000, rel);
  }
  const design = (await read("src/v1-design.js")).toString("utf8");
  assert.match(design, /images\/logo\.svg/);
  assert.deepEqual(
    await read("public/images/logo.svg"),
    await readFile(new URL("../../extension/icons/icon.svg", import.meta.url)),
  );
  const movie = (await read("src/v1-intro.js")).toString("utf8");
  assert.match(movie, /OffthreadVideo/);
  assert.match(movie, /NicoBrowserFrame/);
  assert.match(movie, /nicovideo\.jp\/watch\//);
  assert.match((await read("scripts/render-v1.mjs")).toString("utf8"), /renderMedia/);

  const manifest = await json("v1.0/assets-manifest.json");
  assert.ok(Array.isArray(manifest) && manifest.length >= 20);
  for (const item of manifest) {
    const bytes = await read(`public/${item.file}`);
    assert.equal(bytes.length, item.bytes, item.file);
    assert.equal(hash(bytes), item.sha256, item.file);
  }
  const verification = await json("v1.0/review/verification.json");
  assert.equal(verification.status, "passed");
  assert.equal(verification.zeroBilibiliLeakage, true);
  assert.equal(verification.modelRequests, 0);
  assert.equal(verification.width, 1920);
  assert.equal(verification.height, 1080);
});
