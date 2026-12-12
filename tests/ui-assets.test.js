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

test("project links use symmetric pills in settings sidebar, persistent drawer footer and shared assets", async () => {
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
    const links = dom.window.document.querySelectorAll(".bs-sidebar-links a.bs-project-link");
    assert.equal(links.length, 2);
    assert.equal(links[0].href, "https://biliskipad.bakapiano.com/");
    assert.equal(links[0].textContent.trim(), "项目主页");
    const homeSvg = links[0].querySelector("svg.bs-icon-stroke");
    assert.ok(homeSvg);
    assert.equal(homeSvg.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(links[1].href, "https://github.com/bakapiano/bilibili-skip-ad");
    assert.equal(links[1].getAttribute("aria-label"), "GitHub 仓库");
    assert.equal(links[1].textContent.trim(), "GitHub");
    assert.ok(links[1].querySelector("svg.bs-icon"));
    for (const link of links) {
      assert.equal(link.target, "_blank");
      assert.match(link.rel, /noopener/);
      assert.doesNotMatch(link.textContent, /↗|·/);
    }
    const pageSaveStatus = dom.window.document.getElementById("save-status");
    assert.ok(pageSaveStatus.classList.contains("bs-save-pill"));
    app.destroy();

    const drawerApp = mountSettingsApp(dom.window.document.getElementById("app"), {
      mode: "drawer",
      version: `${BUILD_VERSION}.1`,
      brandIconHtml: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" /></svg>',
      loadSettings: async () => publicSettings(validateSettings()),
      saveSettings: async () => publicSettings(validateSettings()),
    });
    const drawerFooter = dom.window.document.querySelector(".bs-drawer-footer");
    assert.ok(drawerFooter);
    assert.equal(
      dom.window.document.getElementById("cache-section").querySelector(".bs-drawer-links"),
      null,
    );
    const drawerBrand = drawerFooter.querySelector(".bs-drawer-brand");
    assert.ok(drawerBrand);
    assert.ok(drawerBrand.querySelector(".bs-drawer-logo svg"));
    assert.equal(
      drawerBrand.querySelector(".bs-drawer-ver").textContent.trim(),
      `v${BUILD_VERSION}.1`,
    );
    const drawerLinks = drawerFooter.querySelectorAll(".bs-drawer-links a.bs-project-link");
    assert.equal(drawerLinks.length, 2);
    assert.equal(drawerLinks[0].textContent.trim(), "项目主页");
    assert.equal(drawerLinks[1].textContent.trim(), "GitHub");
    assert.equal(drawerLinks[1].getAttribute("aria-label"), "GitHub 仓库");
    const drawerSaveStatus = dom.window.document.getElementById("settings-status");
    assert.ok(drawerSaveStatus.classList.contains("bs-save-pill"));
    drawerApp.destroy();
  } finally {
    globalThis.document = prevDoc;
    dom.window.close();
  }

  const settingsCss = await readFile(new URL("../ui/settings.css", import.meta.url), "utf8");
  assert.match(settingsCss, /html,\s*\nbody\s*\{\s*\n\s*margin:\s*0;/);
  assert.match(
    settingsCss,
    /\.bs-settings-root,\s*\n\.bs-settings-root \*\s*\{\s*\n\s*box-sizing:\s*border-box;/,
  );
  assert.match(settingsCss, /\.bs-settings-root\.is-page\s*\{[\s\S]*?height:\s*100dvh;/);
  assert.match(settingsCss, /\.bs-pane-body\s*\{[\s\S]*?overflow-y:\s*auto;/);
  assert.match(settingsCss, /\.bs-save-pill:empty\s*\{\s*\n\s*display:\s*none;/);
  assert.match(settingsCss, /\.bs-save-pill\[data-state="saved"\]/);
  assert.match(
    settingsCss,
    /\.bs-drawer-footer\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?bottom:\s*0;/,
  );
  assert.match(settingsCss, /\.bs-toast-stack\s*\{[\s\S]*?pointer-events:\s*none;/);
  assert.doesNotMatch(settingsCss, /\.bs-brand\s*\{[^}]*border-bottom:/);
  assert.doesNotMatch(
    settingsCss,
    /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.bs-sidebar-links\s*\{[^}]*display:\s*none/,
  );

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
  assert.match(sandbox.BiliSkipPlayerAssets.html, /id="mark-hint"/);
  assert.match(sandbox.BiliSkipPlayerAssets.html, /id="edit-mode-pill"/);
  assert.match(sandbox.BiliSkipPlayerAssets.html, /id="exit-edit-mode"/);
  assert.match(sandbox.BiliSkipPlayerAssets.html, /id="auto-skip-wrap"/);
  assert.doesNotMatch(sandbox.BiliSkipPlayerAssets.html, /·/);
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
      ...dom.window.document.querySelectorAll("#model-section .bs-preset-grid .bs-preset-chip"),
    ];
    const expectedIds = ["deepseek", ...GATEWAY_PRESETS.map((preset) => preset.id), "custom"];
    assert.deepEqual(
      chips.map((chip) => chip.id),
      expectedIds.map((id) => `preset-${id}`),
    );
    assert.equal(
      dom.window.document.querySelectorAll("#model-section .bs-seg").length,
      0,
      "Model provider section should use unified preset chips and field protocol buttons without .bs-seg",
    );
    assert.equal(
      dom.window.document.querySelectorAll("#gateway-fields .bs-row, #asr-api-fields .bs-row")
        .length,
      0,
      "Gateway and ASR API forms should render protocol inside .bs-field without .bs-row dividers",
    );
    assert.equal(
      dom.window.document.querySelectorAll("#gateway-fields .bs-protocol-btn").length,
      2,
      "Gateway protocol should render two unified .bs-protocol-btn buttons",
    );
    assert.equal(
      dom.window.document.querySelectorAll("#asr-api-fields .bs-protocol-btn").length,
      2,
      "ASR API protocol should render two unified .bs-protocol-btn buttons",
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
