import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { COVER_LAYOUT } from "../src/cover-layout.js";

const root = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, root));

test("cover exports the approved title in opaque 16:9 and 4:3 PNG/JPEG pairs", async () => {
  const manifest = JSON.parse(await read("cover/manifest.json"));
  assert.equal(manifest.title, "AI 自动跳过 B站恰饭片段");
  assert.equal(manifest.width, 1920);
  assert.equal(manifest.height, 1080);
  assert.deepEqual(manifest.safeCrop, COVER_LAYOUT.safeCrop);
  assert.deepEqual(manifest.foreground, {
    title: COVER_LAYOUT.title,
    logo: COVER_LAYOUT.logo,
  });
  assert.equal(manifest.files.length, 4);
  assert.deepEqual(new Set(manifest.files.map((file) => file.width)), new Set([1920, 1440]));
  for (const file of manifest.files) {
    const bytes = await read(`cover/${file.file}`);
    assert.equal(bytes.length, file.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
    assert.ok(bytes.length < 2 * 1024 * 1024);
    if (file.file.endsWith(".png")) {
      assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(bytes.readUInt32BE(16), file.width);
      assert.equal(bytes.readUInt32BE(20), file.height);
      assert.equal(bytes[24], 8);
      assert.equal(bytes[25], 2);
    } else {
      assert.equal(bytes.toString("hex", 0, 2), "ffd8");
      assert.equal(bytes.toString("hex", bytes.length - 2), "ffd9");
    }
  }
});

test("cover uses the tracked logo and font with a separate rendering entry", async () => {
  const source = (await read("src/cover.js")).toString();
  assert.match(source, /staticFile\("images\/logo\.svg"\)/);
  assert.match(source, /staticFile\("fonts\/NotoSansSC-VF\.ttf"\)/);
  assert.match(source, /"自动跳过"/);
  assert.match(source, /"B站恰饭片段"/);
  assert.doesNotMatch(source, /"BiliSkip"|Chrome 扩展|油猴脚本/);
  assert.doesNotMatch(source, /fetch\(|src: ["']https?:/);
  const render = (await read("scripts/render-cover.mjs")).toString();
  assert.match(render, /src\/cover-index\.js/);
  assert.doesNotMatch(render, /renderMedia|narration\.wav/);
});

test("cover foreground fits the centered 4:3 crop with comfortable side margins", () => {
  const { safeCrop, title, logo, width, height } = COVER_LAYOUT;
  assert.equal(safeCrop.width / safeCrop.height, 4 / 3);
  assert.equal(safeCrop.x, (width - safeCrop.width) / 2);
  assert.equal(safeCrop.height, height);
  for (const element of [title, logo]) {
    assert.ok(element.x >= safeCrop.x + 60);
    assert.ok(element.x + element.width <= safeCrop.x + safeCrop.width - 60);
    assert.ok(element.y >= safeCrop.y);
    assert.ok(element.y + element.height <= safeCrop.y + safeCrop.height);
  }
  const gap = logo.x - (title.x + title.width);
  assert.ok(gap >= 20 && gap <= 40);
});
