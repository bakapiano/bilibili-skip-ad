import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import {
  playerAssetsSource,
  settingsCssSource,
  settingsUiBundleSource,
} from "../scripts/build-ui-assets.js";
import { Resvg } from "@resvg/resvg-js";
import { JSDOM } from "jsdom";
import vm from "node:vm";
import { ASR_API_PRESETS } from "../extension/lib/asr-api.js";
import { BUILD_VERSION } from "../extension/lib/constants.js";
import { validateSettings } from "../extension/lib/core.js";
import { GATEWAY_PRESETS } from "../extension/lib/gateway.js";
import { publicSettings } from "../extension/lib/messaging.js";
import { mountSettingsApp } from "../extension/settings-ui.js";

test("checked-in player and settings UI assets match their shared sources", async () => {
  const [playerActual, settingsJsActual, settingsCssActual] = await Promise.all([
    readFile(new URL("../extension/player-assets.js", import.meta.url), "utf8"),
    readFile(new URL("../extension/settings-ui.js", import.meta.url), "utf8"),
    readFile(new URL("../extension/options.css", import.meta.url), "utf8"),
  ]);
  assert.equal(playerActual, await playerAssetsSource());
  assert.equal(settingsJsActual, await settingsUiBundleSource());
  assert.equal(settingsCssActual, await settingsCssSource());
});

test("manifest, package metadata and settings UI share the release version", async () => {
  const json = async (file) =>
    JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
  const manifest = await json("extension/manifest.json");
  const pkg = await json("package.json");
  const lock = await json("package-lock.json");
  assert.equal(manifest.version, BUILD_VERSION);
  assert.equal(pkg.version, BUILD_VERSION);
  assert.equal(lock.version, BUILD_VERSION);
  assert.equal(lock.packages[""].version, BUILD_VERSION);

  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const app = mountSettingsApp(dom.window.document.getElementById("app"), {
      mode: "page",
      version: BUILD_VERSION,
      loadSettings: async () => publicSettings(validateSettings()),
      saveSettings: async () => publicSettings(validateSettings()),
    });
    assert.equal(
      dom.window.document.querySelector(".bs-brand-ver").textContent,
      `v${BUILD_VERSION}`,
    );
    assert.ok(dom.window.document.querySelector(".bs-brand-logo"));
    app.destroy();
  } finally {
    globalThis.document = prevDoc;
    dom.window.close();
  }
});

test("extension and website icons reproduce the approved SVG with source license notices", async () => {
  const svg = await readFile(
    new URL("../store/icons/biliskip-tv-coin.svg", import.meta.url),
    "utf8",
  );
  for (const size of [16, 32, 48, 128]) {
    assert.deepEqual(
      await readFile(new URL(`../extension/icons/icon-${size}.png`, import.meta.url)),
      new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng(),
    );
  }
  for (const file of ["extension/icons/icon.svg", "server/site/assets/site-icon.svg"]) {
    assert.equal(await readFile(new URL(`../${file}`, import.meta.url), "utf8"), svg);
  }
  assert.match(svg, /ISC License/);
  assert.match(svg, /Cole Bemis/);
  assert.doesNotMatch(svg, /<script|<foreignObject/);

  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const app = mountSettingsApp(dom.window.document.getElementById("app"), {
      mode: "page",
      version: BUILD_VERSION,
      loadSettings: async () => publicSettings(validateSettings()),
      saveSettings: async () => publicSettings(validateSettings()),
    });
    const checkboxes = dom.window.document.querySelectorAll('input[type="checkbox"]');
    assert.ok(checkboxes.length > 0);
    for (const input of checkboxes) {
      assert.equal(input.getAttribute("role"), "switch");
    }
    const text = dom.window.document.body.textContent;
    assert.doesNotMatch(text, /默认关闭|默认开启|·/);
    assert.equal(dom.window.document.getElementById("save"), null);
    assert.ok(
      dom.window.document.querySelector('a[href="https://github.com/bakapiano/bilibili-skip-ad"]'),
    );
    app.destroy();
  } finally {
    globalThis.document = prevDoc;
    dom.window.close();
  }
});

test("project links use GitHub icon and homepage link in settings sidebar and shared assets", async () => {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const app = mountSettingsApp(dom.window.document.getElementById("app"), {
      mode: "page",
      version: BUILD_VERSION,
      loadSettings: async () => publicSettings(validateSettings()),
      saveSettings: async () => publicSettings(validateSettings()),
    });
    const links = dom.window.document.querySelectorAll(".bs-sidebar-links a");
    assert.equal(links.length, 2);
    assert.equal(links[0].href, "https://github.com/bakapiano/bilibili-skip-ad");
    assert.equal(links[0].getAttribute("aria-label"), "GitHub 仓库");
    assert.ok(links[0].querySelector("svg"));
    assert.equal(links[1].href, "https://biliskipad.bakapiano.com/");
    assert.equal(links[1].textContent.trim(), "项目主页");
    assert.ok(links[1].querySelector("svg"));
    for (const link of links) {
      assert.equal(link.target, "_blank");
      assert.match(link.rel, /noopener/);
      assert.doesNotMatch(link.textContent, /↗/);
    }
    app.destroy();
  } finally {
    globalThis.document = prevDoc;
    dom.window.close();
  }

  const sandbox = {};
  vm.runInNewContext(await playerAssetsSource(), sandbox);
  for (const [key, filename] of [
    ["brandIcon", "icon.svg"],
    ["homeIcon", "link-home.svg"],
    ["githubIcon", "link-github.svg"],
  ]) {
    assert.equal(
      sandbox.BiliSkipPlayerAssets[key],
      await readFile(new URL(`../extension/icons/${filename}`, import.meta.url), "utf8"),
    );
  }
  assert.notEqual(sandbox.BiliSkipPlayerAssets.homeIcon, sandbox.BiliSkipPlayerAssets.githubIcon);
  assert.match(sandbox.BiliSkipPlayerAssets.githubIcon, /Copyright \(c\) 2026 GitHub Inc/);
});

test("gateway provider preset chips render local decorative inline SVG logos with text labels", async () => {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const app = mountSettingsApp(dom.window.document.getElementById("app"), {
      mode: "page",
      version: BUILD_VERSION,
      loadSettings: async () => publicSettings(validateSettings({ modelProvider: "compatible" })),
      saveSettings: async () => publicSettings(validateSettings({ modelProvider: "compatible" })),
    });
    const chips = [
      ...dom.window.document.querySelectorAll("#gateway-fields .bs-preset-grid .bs-preset-chip"),
    ];
    const expectedIds = [...GATEWAY_PRESETS.map((preset) => preset.id), "custom"];
    assert.deepEqual(
      chips.map((chip) => chip.id),
      expectedIds.map((id) => `preset-${id}`),
    );
    const seenPaths = new Set();
    for (const chip of chips) {
      const svg = chip.querySelector("svg.bs-preset-icon");
      assert.ok(svg, `${chip.id} should contain an inline SVG logo`);
      assert.equal(svg.getAttribute("aria-hidden"), "true");
      assert.equal(svg.getAttribute("focusable"), "false");
      assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
      assert.equal(svg.querySelectorAll("script,image,use,foreignObject").length, 0);
      assert.equal(chip.querySelectorAll("img").length, 0);
      const label = chip.querySelector("span");
      assert.ok(label && label.textContent.trim().length > 0, `${chip.id} keeps text label`);
      assert.doesNotMatch(chip.textContent, /·/);
      seenPaths.add(svg.innerHTML);
    }
    assert.equal(seenPaths.size, expectedIds.length, "Every preset chip renders a distinct logo");

    const asrChips = [
      ...dom.window.document.querySelectorAll("#asr-api-fields .bs-preset-grid .bs-preset-chip"),
    ];
    const expectedAsrIds = [...ASR_API_PRESETS.map((preset) => preset.id), "custom"];
    assert.deepEqual(
      asrChips.map((chip) => chip.id),
      expectedAsrIds.map((id) => `asr-preset-${id}`),
    );
    const seenAsrPaths = new Set();
    for (const chip of asrChips) {
      const svg = chip.querySelector("svg.bs-preset-icon");
      assert.ok(svg, `${chip.id} should contain an inline SVG logo`);
      assert.equal(svg.getAttribute("aria-hidden"), "true");
      assert.equal(svg.getAttribute("focusable"), "false");
      assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
      assert.equal(svg.querySelectorAll("script,image,use,foreignObject").length, 0);
      assert.equal(chip.querySelectorAll("img").length, 0);
      const label = chip.querySelector("span");
      assert.ok(label && label.textContent.trim().length > 0, `${chip.id} keeps text label`);
      assert.doesNotMatch(chip.textContent, /·/);
      seenAsrPaths.add(svg.innerHTML);
    }
    assert.equal(
      seenAsrPaths.size,
      expectedAsrIds.length,
      "Every ASR preset chip renders a distinct logo",
    );
    app.destroy();
  } finally {
    globalThis.document = prevDoc;
    dom.window.close();
  }
  const source = await readFile(new URL("../ui/provider-icons.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /https?:\/\/|<script|<foreignObject/i);
});
