import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("shared API deployment entry points pin the same patched Node 24 image", async () => {
  const compose = await readFile(new URL("../server/deploy/compose.yaml", import.meta.url), "utf8");
  const install = await readFile(new URL("../server/deploy/install.sh", import.meta.url), "utf8");
  const image = compose.match(
    /^ {4}image: (node:24\.(\d+)\.(\d+)-bookworm-slim@sha256:[a-f0-9]{64})$/m,
  );
  assert.ok(image, "Pin the Node LTS image version and immutable digest");
  assert.equal(install.match(/^image=(.+)$/m)?.[1], image[1]);
  // The October 2026 security release backports CVE-2026-111497 into Node 24.22.1.
  const minor = Number(image[2]);
  const patch = Number(image[3]);
  assert.ok(minor > 22 || (minor === 22 && patch >= 1), "Retain the Brotli security fix");
  assert.match(compose, /read_only: true/);
  assert.match(compose, /BILISKIP_HOST: 127\.0\.0\.1/);
  assert.match(compose, /user: "1000:1000"/);
});
