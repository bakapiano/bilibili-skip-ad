"""Generate the reviewed public narration with Microsoft's configured Chinese voice.

Existing matching clips are reused. A changed voice/text requires moving the old
output to an explicit backup first. Requests are serial and stop on any failure.
"""

import argparse
import asyncio
from datetime import datetime, timezone
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import re
import subprocess
import tempfile

import edge_tts

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "public" / "audio" / "originals"


def digest(data):
    return sha256(data).hexdigest()


def write_json(file, value):
    file.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


async def generate(segment=None, project_root=ROOT, output=OUTPUT):
    config = json.loads((project_root / "voice.json").read_text(encoding="utf-8"))
    rows = json.loads((project_root / "narration.json").read_text(encoding="utf-8"))
    assert config["gender"] in ("Female", "Male")
    for row in rows:
        assert re.fullmatch(r"[a-z][a-z-]*", row["id"])
        assert not re.search(r"\bsk-[A-Za-z0-9]{20,}|SESSDATA\s*[:=]", row["text"])
        assert 0 < len(row["text"]) < 500
    if segment:
        rows = [row for row in rows if row["id"] == segment]
        assert rows, f"Unknown segment: {segment}"
    output.mkdir(parents=True, exist_ok=True)
    verified_voice = None
    for row in rows:
        audio = output / f"{row['id']}.mp3"
        metadata_file = output / f"{row['id']}.json"
        identity = {
            "text_sha256": digest(row["text"].encode("utf-8")),
            "voice": config["voice"],
            "rate": config["rate"],
            "volume": config["volume"],
            "pitch": config["pitch"],
        }
        if audio.exists() or metadata_file.exists():
            metadata = json.loads(metadata_file.read_text(encoding="utf-8"))
            assert all(metadata.get(key) == value for key, value in identity.items()), (
                f"Move old {row['id']} audio/metadata to a backup before changing narration."
            )
            assert metadata["audio_sha256"] == digest(audio.read_bytes())
            assert metadata["boundaries"]
            print(f"Reused verified Microsoft clip: {row['id']}", flush=True)
            continue
        if verified_voice is None:
            voices = await asyncio.wait_for(edge_tts.list_voices(), timeout=45)
            verified_voice = next(voice for voice in voices if voice["ShortName"] == config["voice"])
            assert verified_voice["Gender"] == config["gender"]
            assert verified_voice["Locale"] == config["locale"]
            print(
                f"Verified voice: {config['voice']} / {verified_voice['Gender']} / {config['locale']}",
                flush=True,
            )
        print(f"Generating public narration: {row['id']}", flush=True)
        communicate = edge_tts.Communicate(
            row["text"],
            voice=config["voice"],
            rate=config["rate"],
            volume=config["volume"],
            pitch=config["pitch"],
            boundary="WordBoundary",
            connect_timeout=15,
            receive_timeout=45,
        )
        with tempfile.TemporaryDirectory(prefix="biliskip-tts-") as temporary:
            temp_audio = Path(temporary) / "speech.mp3"
            boundaries = []
            async with asyncio.timeout(90):
                with temp_audio.open("wb") as handle:
                    async for chunk in communicate.stream():
                        if chunk["type"] == "audio":
                            handle.write(chunk["data"])
                        elif chunk["type"] == "WordBoundary":
                            boundaries.append({
                                "text": chunk["text"],
                                "offset": chunk["offset"],
                                "duration": chunk["duration"],
                            })
            probe = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "json", str(temp_audio),
            ], encoding="utf-8"))
            duration = float(probe["format"]["duration"])
            assert 0.5 < duration < 60 and boundaries
            data = temp_audio.read_bytes()
            assert len(data) > 1000
            metadata = {
                **identity,
                "provider": config["provider"],
                "gender": verified_voice["Gender"],
                "locale": verified_voice["Locale"],
                "edge_tts_version": version("edge-tts"),
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "audio_sha256": digest(data),
                "duration_seconds": duration,
                "boundary_unit": "100ns",
                "boundaries": boundaries,
            }
            audio.write_bytes(data)
            write_json(metadata_file, metadata)
            print(json.dumps({"id": row["id"], "seconds": duration, "words": len(boundaries)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--segment", help="Generate or reuse one narration segment")
    parser.add_argument("--project-dir", type=Path, default=ROOT)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT)
    args = parser.parse_args()
    asyncio.run(generate(args.segment, args.project_dir.resolve(), args.output_dir.resolve()))
