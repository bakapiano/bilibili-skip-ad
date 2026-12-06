import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

export const VIDEO_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const PROJECT_ROOT = path.resolve(VIDEO_ROOT, "..");
export const PUBLIC_ROOT = path.join(VIDEO_ROOT, "public");
export const OUTPUT_ROOT = path.join(PROJECT_ROOT, "dist", "biliskip-remotion");
export const TEMP_ROOT = path.join(PROJECT_ROOT, ".tmp", "remotion");

export function chromeExecutable() {
  const candidates = [
    process.env.BILISKIP_CHROME,
    chromium.executablePath(),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ];
  return candidates.find((file) => file && existsSync(file));
}
