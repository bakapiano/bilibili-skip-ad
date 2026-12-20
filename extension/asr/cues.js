function clock(value) {
  const milliseconds = Math.max(0, Math.round(value * 1e3));
  const seconds = Math.floor(milliseconds / 1e3);
  return `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")},${String(milliseconds % 1e3).padStart(3, "0")}`;
}
function srt(segments) {
  return segments.map(
    (segment, index) => `${index + 1}
${clock(segment.start)} --> ${clock(segment.end)}
${segment.text}
`
  ).join("\n");
}
function cleanText(value) {
  return value.replace(/<\|[^|]*\|>/g, "").trim();
}
const SEGMENTATION_VERSION = "asr-cues-v2";
const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
const SPEECH = /[\p{L}\p{N}]/u;
const STRONG_END = /[。！？!?；;.][”’」』）》】\])]*\s*$/u;
const SOFT_END = /[，：,:][”’」』）》】\])]*\s*$/u;
const MAX_CHARACTERS = 36;
const MAX_SECONDS = 6;
function cue(segment, bounds) {
  return {
    start: Math.max(segment.start, bounds.start),
    end: Math.min(segment.end, bounds.end),
    text: bounds.text.trim(),
    timing: bounds.timing ?? "model-token",
    splitReason: bounds.reason
  };
}
function collectTokenGroups(segment) {
  const groups = [];
  let text = "";
  const tokens = segment.tokens;
  const timestamps = segment.timestamps;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].replace(/<\|[^|]*\|>/g, "").replaceAll("▁", " ");
    if (!token) {
      continue;
    }
    const time = segment.start + timestamps[index];
    const previous = groups.at(-1);
    if (previous && time === previous.start) {
      previous.text += token;
      previous.endOffset += token.length;
    } else {
      groups.push({
        start: time,
        text: token,
        beginOffset: text.length,
        endOffset: text.length + token.length
      });
    }
    text += token;
  }
  return { groups, text };
}
function collectBoundaries(segment, groups, text) {
  const wordEnds = new Set(
    [...WORDS.segment(text)].map((word) => word.index + word.segment.length)
  );
  const protectedSpans = [
    ...text.matchAll(
      /[A-Za-z0-9]+(?:[._:/+-][A-Za-z0-9]+)*(?:[%％])?|\d+(?:[,，]\d{3})+(?:\.\d+)?/gu
    )
  ].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  for (const match of text.matchAll(/\d+(?:[,，]\d{3})+(?:\.\d+)?/gu)) {
    protectedSpans.push({ start: match.index, end: match.index + match[0].length });
  }
  const boundaries = [];
  for (let index = 0; index < groups.length; index++) {
    const current = groups[index];
    const next = groups[index + 1];
    const position = current.endOffset;
    if (!next) {
      boundaries.push({
        index: index + 1,
        position,
        end: segment.end,
        reason: "segment-end",
        natural: true
      });
      continue;
    }
    if (!SPEECH.test(next.text) || !wordEnds.has(position) || protectedSpans.some((span) => position > span.start && position < span.end)) {
      continue;
    }
    const prefix = text.slice(0, position);
    const strong = STRONG_END.test(prefix);
    const soft = SOFT_END.test(prefix);
    const pause = next.start - current.start >= 0.65;
    boundaries.push({
      index: index + 1,
      position,
      end: next.start,
      reason: strong ? "sentence" : soft ? "clause" : pause ? "pause" : "length",
      natural: strong || soft || pause
    });
  }
  return boundaries;
}
function hasValidTimestamps(segment) {
  if (!segment.tokens?.length || segment.timestamps?.length !== segment.tokens.length) {
    return false;
  }
  const span = segment.end - segment.start;
  return !segment.timestamps.some(
    (time, index) => !Number.isFinite(time) || time < 0 || time >= span || index > 0 && time < segment.timestamps[index - 1]
  );
}
function selectNextBoundary(candidates, start, begin) {
  const fits = (boundary) => boundary.position - begin <= MAX_CHARACTERS && boundary.end - start <= MAX_SECONDS;
  const natural = candidates.find(
    (boundary) => boundary.natural && (boundary.reason === "sentence" || boundary.reason === "segment-end" || boundary.position - begin >= 4)
  );
  return (natural && fits(natural) ? natural : candidates.filter(fits).at(-1)) || candidates[0];
}
function tokenCues(segment) {
  const fallback = () => SPEECH.test(segment.text) ? [
    cue(segment, {
      start: segment.start,
      end: segment.end,
      text: segment.text,
      reason: "fallback",
      timing: "vad-segment"
    })
  ] : [];
  if (!Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.end <= segment.start) {
    throw new Error("Invalid segment bounds");
  }
  if (!hasValidTimestamps(segment)) {
    return fallback();
  }
  const { groups, text } = collectTokenGroups(segment);
  if (!groups.length || !SPEECH.test(text)) {
    return fallback();
  }
  const boundaries = collectBoundaries(segment, groups, text);
  const pieces = [];
  let first = 0;
  while (first < groups.length) {
    const start = groups[first].start;
    const begin = groups[first].beginOffset;
    const selected = selectNextBoundary(
      boundaries.filter((boundary) => boundary.index > first),
      start,
      begin
    );
    const content = text.slice(begin, selected.position);
    if (SPEECH.test(content)) {
      pieces.push(
        cue(segment, { start, end: selected.end, text: content, reason: selected.reason })
      );
    } else if (pieces.length) {
      pieces.at(-1).text += content;
      pieces.at(-1).end = selected.end;
    }
    first = selected.index;
  }
  return pieces.length ? pieces : fallback();
}
export {
  SEGMENTATION_VERSION,
  cleanText,
  clock,
  srt,
  tokenCues
};
