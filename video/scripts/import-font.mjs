import { mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { PUBLIC_ROOT } from "./paths.mjs";

// Import an unmodified Noto Sans SC font. Rendering later uses only this tracked local asset.
const source = process.argv[2];
assert.ok(source, "Pass NotoSansSC-VF.ttf");
const output = path.join(PUBLIC_ROOT, "fonts");
await mkdir(output, { recursive: true });
await copyFile(source, path.join(output, "NotoSansSC-VF.ttf"));
const response = await fetch(
  "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/OFL.txt",
  { redirect: "error", signal: AbortSignal.timeout(20000) },
);
assert.ok(response.ok);
const license = (await response.text()).replace(/[\t ]+$/gm, "");
assert.ok(license.includes("SIL OPEN FONT LICENSE Version 1.1"));
await writeFile(path.join(output, "OFL.txt"), license);
