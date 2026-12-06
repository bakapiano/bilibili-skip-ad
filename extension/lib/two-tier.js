import { MODEL } from "./constants.js";
import { assert, normalize } from "./core.js";
import { compactPromptData } from "./prompt.js";
import {
  TWO_TIER_REVIEW_VERSION,
  TWO_TIER_FIRST_PROMPT,
  TWO_TIER_SECOND_PROMPT,
} from "./two-tier-prompts.js";

export const TWO_TIER_PROMPT_VERSION = "topic-quotation-v1-local-retry1";

function check(condition, message = "模型返回格式异常，请重新识别") {
  assert(condition, "OUTPUT", message);
}
function exactKeys(value, expected) {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).sort().join(",") === [...expected].sort().join(","));
}
function output(text) {
  check(typeof text === "string" && text.length > 0 && text.length <= 64000);
  try {
    return JSON.parse(text);
  } catch {
    check(false, "模型返回格式异常，请重新识别");
  }
}

export function parseFirstPass(context, text) {
  const value = output(text);
  exactKeys(value, ["topic", "blocks"]);
  check(typeof value.topic === "string" && value.topic.length <= 4000);
  check(Array.isArray(value.blocks) && value.blocks.length <= 50);
  let previous = 0;
  let pendingCount = 0;
  const segments = value.blocks.map((block) => {
    exactKeys(block, ["start", "end", "type", "subject", "reason"]);
    check(["ad", "review"].includes(block.type));
    check(
      Number.isSafeInteger(block.start) &&
        Number.isSafeInteger(block.end) &&
        block.start > previous &&
        block.end >= block.start &&
        block.end <= context.cues.length,
      "广告编号应有序、互不重叠且位于字幕范围内。",
    );
    for (const field of ["subject", "reason"]) {
      check(typeof block[field] === "string" && block[field].trim() && block[field].length <= 200);
    }
    previous = block.end;
    const start = context.cues[block.start - 1].from;
    const end = context.cues[block.end - 1].to;
    check(start >= 0 && start < end && end <= context.video.duration);
    return {
      start_id: block.start,
      end_id: block.end,
      start,
      end,
      type: block.type,
      subject: block.subject,
      reason: block.reason,
      ...(block.type === "review" ? { candidate_id: ++pendingCount } : {}),
    };
  });
  for (let i = 1; i < segments.length; i++) {
    check(segments[i].start >= segments[i - 1].end, "候选时间段重叠。");
  }
  return {
    topic: value.topic,
    direct: segments.filter((s) => s.type === "ad"),
    pending: segments.filter((s) => s.type === "review"),
  };
}
export function firstPassRequest(context, prompt = TWO_TIER_FIRST_PROMPT) {
  check(typeof prompt === "string" && prompt.trim() && prompt.length <= 30000);
  return {
    model: MODEL,
    messages: [
      { role: "system", content: prompt },
      { role: "user", content: compactPromptData(context) },
    ],
    thinking: { type: "disabled" },
    temperature: 0,
    max_tokens: 8192,
    response_format: { type: "json_object" },
    stream: false,
  };
}
export function reviewRequest(context, pending) {
  check(pending.length > 0);
  const candidates = pending.map(({ candidate_id, start_id, end_id }) => ({
    candidate_id,
    start_id,
    end_id,
  }));
  return {
    model: MODEL,
    messages: [
      { role: "system", content: TWO_TIER_SECOND_PROMPT },
      {
        role: "user",
        content: `${compactPromptData(context)}\n\n待复核区间：\n${JSON.stringify(candidates)}`,
      },
    ],
    thinking: { type: "enabled" },
    reasoning_effort: "high",
    max_tokens: 8192,
    response_format: { type: "json_object" },
    stream: false,
  };
}
export function parseReview(text, pending) {
  const value = output(text);
  exactKeys(value, ["decisions"]);
  check(Array.isArray(value.decisions) && value.decisions.length === pending.length);
  const allowed = new Set(pending.map((s) => s.candidate_id));
  const seen = new Set();
  for (const decision of value.decisions) {
    exactKeys(decision, ["candidate_id", "is_ad"]);
    check(allowed.has(decision.candidate_id) && !seen.has(decision.candidate_id));
    check(typeof decision.is_ad === "boolean");
    seen.add(decision.candidate_id);
  }
  return value.decisions;
}
export async function analyzeTwoTier(
  input,
  request,
  { firstPrompt = TWO_TIER_FIRST_PROMPT, version = TWO_TIER_REVIEW_VERSION } = {},
) {
  check(typeof version === "string" && version.trim() && version.length <= 100);
  const snapshot = structuredClone(input);
  const context = await normalize(snapshot.video, snapshot.cues, snapshot.source);
  assert(context.transcript_sha256 === snapshot.transcript_sha256, "BINDING", "字幕指纹不匹配。");
  const first = parseFirstPass(
    context,
    await request(firstPassRequest(context, firstPrompt), "first"),
  );
  const decisions = first.pending.length
    ? parseReview(await request(reviewRequest(context, first.pending), "review"), first.pending)
    : [];
  const accepted = new Set(decisions.filter((d) => d.is_ad).map((d) => d.candidate_id));
  const segments = [
    ...first.direct.map((s) => ({ ...s, source: "first-pass" })),
    ...first.pending
      .filter((s) => accepted.has(s.candidate_id))
      .map((s) => ({ ...s, type: "ad", source: "thinking-review" })),
  ].sort((a, b) => a.start_id - b.start_id);
  return {
    version,
    video_key: context.video_key,
    transcript_sha256: context.transcript_sha256,
    first,
    decisions,
    segments,
  };
}

// Separate local schema: never encode a binary decision as a fabricated confidence score.
export function validateConfirmedLabels(context, labels) {
  exactKeys(labels, ["video_key", "transcript_sha256", "summary", "segments"]);
  assert(
    labels.video_key === context.video_key &&
      labels.transcript_sha256 === context.transcript_sha256,
    "BINDING",
    "标记与本次字幕不匹配。",
  );
  check(typeof labels.summary === "string" && labels.summary.length <= 4000);
  check(Array.isArray(labels.segments) && labels.segments.length <= 50);
  let previousId = 0;
  let previousEnd = 0;
  const segments = labels.segments.map((s) => {
    exactKeys(s, ["start_id", "end_id", "brand", "reason", "decisionSource"]);
    check(
      Number.isSafeInteger(s.start_id) &&
        Number.isSafeInteger(s.end_id) &&
        s.start_id > previousId &&
        s.end_id >= s.start_id &&
        s.end_id <= context.cues.length,
    );
    check(["first-pass", "thinking-review"].includes(s.decisionSource));
    for (const field of ["brand", "reason"]) {
      check(typeof s[field] === "string" && s[field].trim() && s[field].length <= 200);
    }
    const start = context.cues[s.start_id - 1].from;
    const end = context.cues[s.end_id - 1].to;
    check(start >= previousEnd && start < end && end <= context.video.duration);
    previousId = s.end_id;
    previousEnd = end;
    return { ...s, start, end };
  });
  return { summary: labels.summary, segments };
}
