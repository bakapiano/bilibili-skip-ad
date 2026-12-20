export interface PcmChunk {
  start: number;
  end: number;
  pcm: Float32Array;
}

export interface SimpleCue {
  from: number;
  to: number;
  content: string;
}

export function roundTime(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function computeFrameRms(pcm: Float32Array, frameSamples: number) {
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

interface SplitBounds {
  minFrames: number;
  targetFrames: number;
  maxFrames: number;
}

function chooseSplitFrame(
  frameRms: Float32Array,
  startFrame: number,
  frameCount: number,
  bounds: SplitBounds,
): number {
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

function fallbackQuietChunks(
  pcm: Float32Array,
  sampleRate: number,
  targetChunkSec: number,
): PcmChunk[] {
  const chunks: PcmChunk[] = [];
  const stepSamples = Math.max(1, Math.round(targetChunkSec * sampleRate));
  for (let offset = 0; offset < pcm.length; offset += stepSamples) {
    const endSample = Math.min(pcm.length, offset + stepSamples);
    if ((endSample - offset) / sampleRate >= 0.25) {
      chunks.push({
        start: roundTime(offset / sampleRate),
        end: roundTime(endSample / sampleRate),
        pcm: pcm.subarray(offset, endSample),
      });
    }
  }
  return chunks;
}

function sliceActiveFrames(
  pcm: Float32Array,
  frameRms: Float32Array,
  params: {
    sampleRate: number;
    frameSamples: number;
    bounds: SplitBounds;
    minSpeechFrames: number;
    silenceRmsThreshold: number;
  },
): PcmChunk[] {
  const chunks: PcmChunk[] = [];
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
    if (
      trimmedEnd - startFrame >= params.minSpeechFrames &&
      peakRms >= params.silenceRmsThreshold * 0.8
    ) {
      const startSample = startFrame * params.frameSamples;
      const endSample = Math.min(pcm.length, trimmedEnd * params.frameSamples);
      chunks.push({
        start: roundTime(startSample / params.sampleRate),
        end: roundTime(endSample / params.sampleRate),
        pcm: pcm.subarray(startSample, endSample),
      });
    }
    cursor = Math.max(splitFrame, startFrame + 1);
  }
  return chunks;
}

export function slicePcmForApi(
  pcm: Float32Array,
  sampleRate = 16000,
  {
    minChunkSec = 20,
    targetChunkSec = 25,
    maxChunkSec = 28,
    silenceRmsThreshold = 0.008,
    frameMs = 100,
  } = {},
): PcmChunk[] {
  if (!pcm || !pcm.length || sampleRate <= 0) {
    return [];
  }
  const frameSamples = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const { frameRms, globalMaxAbs } = computeFrameRms(pcm, frameSamples);
  if (globalMaxAbs <= 1e-5) {
    return [];
  }
  const minFrames = Math.max(1, Math.round((minChunkSec * 1000) / frameMs));
  const maxFrames = Math.max(minFrames, Math.round((maxChunkSec * 1000) / frameMs));
  const targetFrames = Math.max(
    minFrames,
    Math.min(maxFrames, Math.round((targetChunkSec * 1000) / frameMs)),
  );
  const chunks = sliceActiveFrames(pcm, frameRms, {
    sampleRate,
    frameSamples,
    bounds: { minFrames, targetFrames, maxFrames },
    minSpeechFrames: Math.max(1, Math.round(250 / frameMs)),
    silenceRmsThreshold,
  });
  if (!chunks.length && globalMaxAbs > 1e-4) {
    return fallbackQuietChunks(pcm, sampleRate, targetChunkSec);
  }
  return chunks;
}

export function encodeWav16kMono(pcm: Float32Array, sampleRate = 16000): Uint8Array {
  const numSamples = pcm.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return bytes;
}

export function buildMultipartBody(
  fields: Array<[string, unknown]> = [],
  file: {
    name?: string;
    filename?: string;
    contentType?: string;
    data: Uint8Array | ArrayBuffer;
  } | null = null,
) {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);
  const suffix = Array.from(randomBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const boundary = `----BiliSkipAsrBoundary${suffix}`;
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];

  for (const [name, value] of fields) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    const safeName = String(name).replace(/[\r\n"]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${String(value)}\r\n`,
      ),
    );
  }

  if (file) {
    const safeField = String(file.name || "file").replace(/[\r\n"]/g, "");
    const safeFilename = String(file.filename || "chunk.wav").replace(/[\r\n"]/g, "");
    const safeType = String(file.contentType || "audio/wav").replace(/[\r\n"]/g, "");
    parts.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r\nContent-Type: ${safeType}\r\n\r\n`,
      ),
    );
    parts.push(file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data));
    parts.push(encoder.encode("\r\n"));
  }

  parts.push(encoder.encode(`--${boundary}--\r\n`));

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
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const segments: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    segments.push(String.fromCharCode(...slice));
  }
  return btoa(segments.join(""));
}

export function cleanTranscriptText(raw: unknown): string {
  let text = String(raw || "").trim();
  const asrTagMatch = text.match(/^language\s+[^<]{1,40}<asr_text>([\s\S]*)$/i);
  if (asrTagMatch) {
    text = asrTagMatch[1];
  }
  text = text
    .replace(/<\/?asr_text>/gi, "")
    .replace(/<\|[^|>]{1,32}\|>/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  return text;
}

function splitLongSentence(sentence: string): string[] {
  if (sentence.length <= 48) {
    return [sentence];
  }
  const pieces: string[] = [];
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

function splitSentences(text: string): string[] {
  const cleaned = cleanTranscriptText(text);
  if (!cleaned) {
    return [];
  }
  const primary: string[] = [];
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
    const isAsciiPeriodEnd =
      ch === "." && (i === cleaned.length - 1 || /\s/.test(cleaned[i + 1])) && buffer.length >= 8;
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

export function textToCues(
  text: string,
  chunkStart: number,
  chunkEnd: number,
  videoDuration = chunkEnd,
): SimpleCue[] {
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
  const cues: SimpleCue[] = [];
  let accumulated = 0;

  for (let i = 0; i < sentences.length; i++) {
    const from = roundTime(start + (span * accumulated) / totalWeight);
    accumulated += weights[i];
    const rawTo = i === sentences.length - 1 ? end : start + (span * accumulated) / totalWeight;
    const to = roundTime(Math.min(limit, Math.max(from + 0.01, rawTo)));
    if (to > from) {
      cues.push({ from, to, content: sentences[i] });
    }
  }
  return cues;
}

function mapTimedSegment(
  seg: { text?: string; start?: number; end?: number } | null | undefined,
  chunkStart: number,
  limit: number,
): SimpleCue | null {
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

export function parseTranscriptionCues(
  payload:
    | { segments?: Array<{ text?: string; start?: number; end?: number }>; text?: string }
    | null
    | undefined,
  chunkStart: number,
  chunkEnd: number,
  videoDuration = chunkEnd,
): SimpleCue[] {
  const limit = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : chunkEnd;
  if (Array.isArray(payload?.segments) && payload.segments.length) {
    const cues = payload.segments
      .map((seg) => mapTimedSegment(seg, chunkStart, limit))
      .filter((item): item is SimpleCue => item !== null);
    if (cues.length) {
      return cues;
    }
  }
  return textToCues(payload?.text || "", chunkStart, chunkEnd, limit);
}

export function extractChatAudioText(payload: {
  choices?: Array<{ message?: { content?: unknown } }>;
}): string {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : (part as { text?: string })?.text || ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export { readErrorText } from "./asr-api-presets.js";
