import assert from "node:assert/strict";

export const normalizeSpeech = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// Match human-edited caption phrases to the TTS service's actual word boundaries.
// Punctuation, spaces and capitalization remain presentation details.
export function alignCaptions({ row, boundaries, trimStart, speed, fps, from, audioDuration }) {
  const spoken = normalizeSpeech(row.text);
  let offset = 0;
  const words = boundaries.map((boundary) => {
    const word = normalizeSpeech(boundary.text);
    const start = spoken.indexOf(word, offset);
    assert.equal(start, offset, `Unexpected speech boundary in ${row.id}: ${boundary.text}`);
    offset = start + word.length;
    return {
      start,
      end: offset,
      time: boundary.offset / 1e7,
      duration: boundary.duration / 1e7,
    };
  });
  assert.equal(offset, spoken.length, `Incomplete TTS boundaries for ${row.id}`);
  offset = 0;
  const starts = row.captions.map((text) => {
    const phrase = normalizeSpeech(text);
    const position = spoken.indexOf(phrase, offset);
    assert.equal(position, offset, `Caption differs from narration in ${row.id}: ${text}`);
    offset = position + phrase.length;
    const word = words.find((item) => position >= item.start && position < item.end);
    assert.ok(word, `Missing word timestamp for ${text}`);
    const time = word.time + (word.duration * (position - word.start)) / (word.end - word.start);
    return Math.max(0, Math.round(((time - trimStart) / speed - 0.04) * fps));
  });
  assert.equal(offset, spoken.length, `Captions do not cover the full narration: ${row.id}`);
  return row.captions.map((text, index) => {
    const next = starts[index + 1] ?? Math.ceil(audioDuration * fps);
    assert.ok(next > starts[index]);
    return { text, from: from + starts[index], durationInFrames: next - starts[index] };
  });
}
