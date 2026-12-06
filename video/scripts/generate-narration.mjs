import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { VIDEO_ROOT } from "./paths.mjs";

// Authoring only: send the public narration to Microsoft's online speech service.
// PYTHON can select an isolated environment installed from requirements-tts.txt.
const result = spawnSync(
  process.env.PYTHON || "python",
  ["-X", "utf8", path.join(VIDEO_ROOT, "scripts/generate-narration.py"), ...process.argv.slice(2)],
  { stdio: "inherit" },
);
assert.equal(result.status, 0, "TTS stopped; completed clips remain available for the next run.");
