function roundTime(value) {
  return Math.round(value * 1e3) / 1e3;
}
function computeFrameRms(pcm, frameSamples) {
  const frameCount = Math.ceil(pcm.length / frameSamples);
  const frameRms = new Float32Array(frameCount);
  let globalMaxAbs = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSamples;
    const end = Math.min(pcm.length, start + frameSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const sample = pcm[i];
      const abs = Math.abs(sample);
      if (abs > globalMaxAbs) {
        globalMaxAbs = abs;
      }
      sumSq += sample * sample;
    }
    frameRms[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }
  return { frameCount, frameRms, globalMaxAbs };
}
function chooseSplitFrame(frameRms, startFrame, frameCount, bounds) {
  if (frameCount - startFrame <= bounds.maxFrames) {
    return frameCount;
  }
  const searchStart = startFrame + bounds.minFrames;
  const searchEnd = Math.min(frameCount, startFrame + bounds.maxFrames);
  let bestFrame = Math.min(searchEnd, startFrame + bounds.targetFrames);
  let bestRms = Infinity;
  for (let f = searchStart; f < searchEnd; f++) {
    if (frameRms[f] < bestRms) {
      bestRms = frameRms[f];
      bestFrame = f;
    }
  }
  return bestFrame + 1;
}
function fallbackQuietChunks(pcm, sampleRate, targetChunkSec) {
  const chunks = [];
  const stepSamples = Math.max(1, Math.round(targetChunkSec * sampleRate));
  for (let offset = 0; offset < pcm.length; offset += stepSamples) {
    const endSample = Math.min(pcm.length, offset + stepSamples);
    if ((endSample - offset) / sampleRate >= 0.25) {
      chunks.push({
        start: roundTime(offset / sampleRate),
        end: roundTime(endSample / sampleRate),
        pcm: pcm.subarray(offset, endSample)
      });
    }
  }
  return chunks;
}
function sliceActiveFrames(pcm, frameRms, params) {
  const chunks = [];
  const frameCount = frameRms.length;
  let cursor = 0;
  while (cursor < frameCount) {
    while (cursor < frameCount && frameRms[cursor] < params.silenceRmsThreshold) {
      cursor++;
    }
    if (cursor >= frameCount) {
      break;
    }
    const startFrame = cursor;
    const splitFrame = chooseSplitFrame(frameRms, startFrame, frameCount, params.bounds);
    let trimmedEnd = splitFrame;
    while (trimmedEnd > startFrame && frameRms[trimmedEnd - 1] < params.silenceRmsThreshold) {
      trimmedEnd--;
    }
    let peakRms = 0;
    for (let f = startFrame; f < trimmedEnd; f++) {
      if (frameRms[f] > peakRms) {
        peakRms = frameRms[f];
      }
    }
    if (trimmedEnd - startFrame >= params.minSpeechFrames && peakRms >= params.silenceRmsThreshold * 0.8) {
      const startSample = startFrame * params.frameSamples;
      const endSample = Math.min(pcm.length, trimmedEnd * params.frameSamples);
      chunks.push({
        start: roundTime(startSample / params.sampleRate),
        end: roundTime(endSample / params.sampleRate),
        pcm: pcm.subarray(startSample, endSample)
      });
    }
    cursor = Math.max(splitFrame, startFrame + 1);
  }
  return chunks;
}
function slicePcmForApi(pcm, sampleRate = 16e3, {
  minChunkSec = 20,
  targetChunkSec = 25,
  maxChunkSec = 28,
  silenceRmsThreshold = 8e-3,
  frameMs = 100
} = {}) {
  if (!pcm || !pcm.length || sampleRate <= 0) {
    return [];
  }
  const frameSamples = Math.max(1, Math.round(sampleRate * frameMs / 1e3));
  const { frameRms, globalMaxAbs } = computeFrameRms(pcm, frameSamples);
  if (globalMaxAbs <= 1e-5) {
    return [];
  }
  const minFrames = Math.max(1, Math.round(minChunkSec * 1e3 / frameMs));
  const maxFrames = Math.max(minFrames, Math.round(maxChunkSec * 1e3 / frameMs));
  const targetFrames = Math.max(
    minFrames,
    Math.min(maxFrames, Math.round(targetChunkSec * 1e3 / frameMs))
  );
  const chunks = sliceActiveFrames(pcm, frameRms, {
    sampleRate,
    frameSamples,
    bounds: { minFrames, targetFrames, maxFrames },
    minSpeechFrames: Math.max(1, Math.round(250 / frameMs)),
    silenceRmsThreshold
  });
  if (!chunks.length && globalMaxAbs > 1e-4) {
    return fallbackQuietChunks(pcm, sampleRate, targetChunkSec);
  }
  return chunks;
}
function encodeWav16kMono(pcm, sampleRate = 16e3) {
  const numSamples = pcm.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const writeAscii = (offset2, text) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset2 + i] = text.charCodeAt(i);
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }
  return bytes;
}
function buildMultipartBody(fields = [], file = null) {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);
  const suffix = Array.from(randomBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const boundary = `----BiliSkipAsrBoundary${suffix}`;
  const encoder = new TextEncoder();
  const parts = [];
  for (const [name, value] of fields) {
    if (value === void 0 || value === null || value === "") {
      continue;
    }
    const safeName = String(name).replace(/[\r\n"]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r
Content-Disposition: form-data; name="${safeName}"\r
\r
${String(value)}\r
`
      )
    );
  }
  if (file) {
    const safeField = String(file.name || "file").replace(/[\r\n"]/g, "");
    const safeFilename = String(file.filename || "chunk.wav").replace(/[\r\n"]/g, "");
    const safeType = String(file.contentType || "audio/wav").replace(/[\r\n"]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r
Content-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r
Content-Type: ${safeType}\r
\r
`
      )
    );
    parts.push(file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data));
    parts.push(encoder.encode("\r\n"));
  }
  parts.push(encoder.encode(`--${boundary}--\r
`));
  let totalLength = 0;
  for (const part of parts) {
    totalLength += part.byteLength;
  }
  const body = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of parts) {
    body.set(part, cursor);
    cursor += part.byteLength;
  }
  return {
    body,
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}
function bytesToBase64(bytes) {
  const chunkSize = 32768;
  const segments = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    segments.push(String.fromCharCode(...slice));
  }
  return btoa(segments.join(""));
}
function cleanTranscriptText(raw) {
  let text = String(raw || "").trim();
  const asrTagMatch = text.match(/^language\s+[^<]{1,40}<asr_text>([\s\S]*)$/i);
  if (asrTagMatch) {
    text = asrTagMatch[1];
  }
  text = text.replace(/<\/?asr_text>/gi, "").replace(/<\|[^|>]{1,32}\|>/g, "").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  return text;
}
function splitLongSentence(sentence) {
  if (sentence.length <= 48) {
    return [sentence];
  }
  const pieces = [];
  let current = "";
  for (const part of sentence.split(/(?<=[，,、])/)) {
    if (current && current.length + part.length > 44) {
      pieces.push(current.trim());
      current = part;
    } else {
      current += part;
    }
  }
  if (current.trim()) {
    pieces.push(current.trim());
  }
  return pieces;
}
function splitSentences(text) {
  const cleaned = cleanTranscriptText(text);
  if (!cleaned) {
    return [];
  }
  const primary = [];
  let buffer = "";
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "\n") {
      if (buffer.trim()) {
        primary.push(buffer.trim());
      }
      buffer = "";
      continue;
    }
    buffer += ch;
    const isSentenceEnd = /[。！？!?；;]/.test(ch);
    const isAsciiPeriodEnd = ch === "." && (i === cleaned.length - 1 || /\s/.test(cleaned[i + 1])) && buffer.length >= 8;
    if (isSentenceEnd || isAsciiPeriodEnd) {
      if (buffer.trim()) {
        primary.push(buffer.trim());
      }
      buffer = "";
    }
  }
  if (buffer.trim()) {
    primary.push(buffer.trim());
  }
  return primary.flatMap(splitLongSentence).filter(Boolean);
}
function textToCues(text, chunkStart, chunkEnd, videoDuration = chunkEnd) {
  const start = Math.max(0, Number(chunkStart) || 0);
  const limit = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : chunkEnd;
  const end = Math.min(limit, Math.max(start + 0.05, Number(chunkEnd) || start + 0.05));
  const sentences = splitSentences(text);
  if (!sentences.length) {
    return [];
  }
  const weights = sentences.map((s) => Math.max(1, s.replace(/\s+/g, "").length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const span = Math.max(0.05, end - start);
  const cues = [];
  let accumulated = 0;
  for (let i = 0; i < sentences.length; i++) {
    const from = roundTime(start + span * accumulated / totalWeight);
    accumulated += weights[i];
    const rawTo = i === sentences.length - 1 ? end : start + span * accumulated / totalWeight;
    const to = roundTime(Math.min(limit, Math.max(from + 0.01, rawTo)));
    if (to > from) {
      cues.push({ from, to, content: sentences[i] });
    }
  }
  return cues;
}
function mapTimedSegment(seg, chunkStart, limit) {
  const content = cleanTranscriptText(seg?.text);
  const relStart = Number(seg?.start);
  const relEnd = Number(seg?.end);
  if (!content || !Number.isFinite(relStart) || !Number.isFinite(relEnd)) {
    return null;
  }
  const from = roundTime(Math.max(0, Math.min(limit - 0.01, chunkStart + relStart)));
  const to = roundTime(Math.min(limit, Math.max(from + 0.05, chunkStart + relEnd)));
  return to > from ? { from, to, content } : null;
}
function parseTranscriptionCues(payload, chunkStart, chunkEnd, videoDuration = chunkEnd) {
  const limit = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : chunkEnd;
  if (Array.isArray(payload?.segments) && payload.segments.length) {
    const cues = payload.segments.map((seg) => mapTimedSegment(seg, chunkStart, limit)).filter((item) => item !== null);
    if (cues.length) {
      return cues;
    }
  }
  return textToCues(payload?.text || "", chunkStart, chunkEnd, limit);
}
function extractChatAudioText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map((part) => typeof part === "string" ? part : part?.text || "").filter(Boolean).join("\n");
  }
  return "";
}
import { readErrorText } from "./asr-api-presets.js";
export {
  buildMultipartBody,
  bytesToBase64,
  cleanTranscriptText,
  encodeWav16kMono,
  extractChatAudioText,
  parseTranscriptionCues,
  readErrorText,
  roundTime,
  slicePcmForApi,
  textToCues
};
