import assert from "node:assert/strict";
import { test } from "node:test";
import { alignCaptions, normalizeSpeech } from "../scripts/caption-timing.mjs";

test("subtitle alignment follows actual word offsets, including pauses and English names", () => {
  // Synthetic service timings keep this regression local and deterministic.
  const row = {
    id: "example",
    text: "你好，Bili Jump AI！",
    captions: ["你好", "bilijump-ai"],
  };
  const captions = alignCaptions({
    row,
    boundaries: [
      { text: "你好", offset: 1000000, duration: 5000000 },
      { text: "Bili", offset: 20000000, duration: 4000000 },
      { text: "Jump", offset: 24000000, duration: 4000000 },
      { text: "AI", offset: 28000000, duration: 4000000 },
    ],
    trimStart: 0,
    speed: 1,
    fps: 30,
    from: 9,
    audioDuration: 3.4,
  });
  assert.equal(normalizeSpeech(row.captions[1]), "bilijumpai");
  assert.equal(captions[0].from, 11);
  assert.equal(captions[1].from, 68);
  assert.equal(captions[1].from + captions[1].durationInFrames, 111);
});

test("incomplete speech metadata and mismatched captions fail rather than drifting silently", () => {
  const example = {
    row: { id: "example", text: "你好世界", captions: ["你好", "世界"] },
    boundaries: [{ text: "你好", offset: 1000000, duration: 5000000 }],
    trimStart: 0,
    speed: 1,
    fps: 30,
    from: 0,
    audioDuration: 2,
  };
  assert.throws(() => alignCaptions(example), /Incomplete TTS boundaries/);
  assert.throws(
    () =>
      alignCaptions({
        ...example,
        row: { id: "example", text: "你好", captions: ["大家好"] },
      }),
    /Caption differs/,
  );
});
