function escapeChatMarkers(text) {
  return text.replaceAll("<|", "＜|").replaceAll("|>", "|＞").replaceAll("<｜", "＜｜").replaceAll("｜>", "｜＞");
}
function compactCueText(text) {
  return escapeChatMarkers(
    text.replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")
  );
}
function compactPromptData(context, options = {}) {
  const cues = options.cues || context.cues;
  return `标题：${compactCueText(context.video.title)}

` + cues.map((cue) => `${cue.id}|${compactCueText(cue.content)}`).join("\n");
}
export {
  compactCueText,
  compactPromptData
};
