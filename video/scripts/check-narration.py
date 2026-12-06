"""Optional offline speech sanity check; model weights remain in the user's local cache."""

import json
from pathlib import Path

from faster_whisper import WhisperModel

root = Path(__file__).resolve().parents[1]
rows = json.loads((root / "narration.json").read_text(encoding="utf-8"))
model = WhisperModel(
    "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    device="cpu",
    compute_type="int8",
    cpu_threads=8,
    local_files_only=True,
)
checks = []
for row in rows:
    segments, _ = model.transcribe(
        str(root / "public/audio" / f"{row['id']}.wav"),
        language="zh",
        beam_size=5,
        word_timestamps=True,
        condition_on_previous_text=False,
    )
    segments = list(segments)
    checks.append({
        "id": row["id"],
        "expected": row["text"],
        "recognized": "".join(segment.text for segment in segments),
        "words": [
            {"text": word.word, "start": word.start, "end": word.end}
            for segment in segments for word in segment.words
        ],
    })
    print(json.dumps({"id": row["id"], "recognized": checks[-1]["recognized"]}, ensure_ascii=False), flush=True)
(root / "review/speech-check.json").write_text(
    json.dumps(checks, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
)
