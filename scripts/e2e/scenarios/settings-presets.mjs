import assert from "node:assert/strict";

export const settingsPresetsScenario = {
  id: "settings-presets",
  title: "设置页预设切换、本地 SVG 图标、HTTP 提示与重载持久化",
  suite: "local",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const { ui } = ctx;
    const assertions = [];

    await ui.openTab("model");

    const logos = await Promise.all([
      ui.query("#preset-deepseek"),
      ui.query("#preset-openai"),
      ui.query("#preset-ollama"),
      ui.query("#preset-custom"),
    ]);
    assert.equal(
      logos.every((item) => item.exists && item.hasSvg),
      true,
      "Expected inline SVG logos inside unified provider preset chips",
    );
    assertions.push("preset-svg-logos");

    // 0. Unified provider grid defaults to DeepSeek (or switches cleanly to DeepSeek)
    await ui.click("#preset-deepseek");
    await ui.waitFor(async () => !(await ui.query("#deepseek-fields")).hidden, {
      label: "DeepSeek fields visible",
    });
    assert.equal((await ui.query("#preset-deepseek")).ariaPressed, "true");
    assert.equal((await ui.query("#preset-openai")).ariaPressed, "false");
    assert.equal((await ui.query("#preset-custom")).ariaPressed, "false");
    assert.equal((await ui.query("#gateway-fields")).hidden, true);
    assertions.push("preset-deepseek-unified");

    // 1. OpenAI cloud preset directly from DeepSeek (endpoint/protocol collapsed by default; expandable)
    await ui.click("#preset-openai");
    await ui.waitFor(
      async () => (await ui.query("#gateway-url")).value === "https://api.openai.com/v1",
      { label: "OpenAI URL" },
    );
    const openaiState = {
      deepseekPressed: (await ui.query("#preset-deepseek")).ariaPressed,
      pressed: (await ui.query("#preset-openai")).ariaPressed,
      noKey: (await ui.query("#gateway-no-key")).checked,
      httpHintHidden: (await ui.query("#gateway-http-hint")).hidden,
      toggleHidden: (await ui.query("#gateway-endpoint-toggle")).hidden,
      toggleExpanded: (await ui.query("#gateway-endpoint-toggle")).ariaExpanded,
      endpointFieldsHidden: (await ui.query("#gateway-endpoint-fields")).hidden,
    };
    assert.equal(openaiState.deepseekPressed, "false");
    assert.equal(openaiState.pressed, "true");
    assert.equal(openaiState.noKey, false);
    assert.equal(openaiState.httpHintHidden, true);
    assert.equal(openaiState.toggleHidden, false);
    assert.equal(openaiState.toggleExpanded, "false");
    assert.equal(openaiState.endpointFieldsHidden, true);

    await ui.click("#gateway-endpoint-toggle");
    await ui.waitFor(async () => !(await ui.query("#gateway-endpoint-fields")).hidden, {
      label: "OpenAI endpoint fields expanded",
    });
    assert.equal((await ui.query("#gateway-endpoint-toggle")).ariaExpanded, "true");
    assert.equal((await ui.query("#gateway-protocol-openai")).ariaPressed, "true");
    assertions.push("preset-openai");

    // 2. Ollama preset (HTTP loopback, noKey=true, endpoint/protocol shown directly without toggle)
    await ui.click("#preset-ollama");
    await ui.waitFor(
      async () => (await ui.query("#gateway-url")).value === "http://127.0.0.1:11434/v1",
      { label: "Ollama URL" },
    );
    const ollamaHttpHint = await ui.query("#gateway-http-hint");
    assert.equal((await ui.query("#preset-ollama")).ariaPressed, "true");
    assert.equal((await ui.query("#gateway-no-key")).checked, true);
    assert.equal((await ui.query("#gateway-endpoint-toggle")).hidden, true);
    assert.equal((await ui.query("#gateway-endpoint-fields")).hidden, false);
    assert.equal(ollamaHttpHint.hidden, false);
    assert.doesNotMatch(ollamaHttpHint.text, /API Key 会明文传输/);
    assertions.push("preset-ollama");

    // 3. Custom preset clears built-in URL, shows endpoint/protocol directly, and persists across reload
    await ui.click("#preset-custom");
    await ui.waitFor(async () => (await ui.query("#gateway-url")).value === "", {
      label: "Custom URL cleared",
    });
    assert.equal((await ui.query("#preset-custom")).ariaPressed, "true");
    assert.equal((await ui.query("#gateway-endpoint-toggle")).hidden, true);
    assert.equal((await ui.query("#gateway-endpoint-fields")).hidden, false);

    await ui.setToggle("#gateway-no-key", false);
    const customUrl = "http://127.0.0.1:19876/v1";
    await ui.fillInput("#gateway-url", customUrl);
    await ui.waitFor(
      async () => {
        const hint = await ui.query("#gateway-http-hint");
        return !hint.hidden && /API Key 会明文传输/.test(hint.text);
      },
      { label: "HTTP plaintext API key warning" },
    );
    assertions.push("custom-http-plaintext-warning");

    // Manual model entry stays visible and editable
    await ui.selectOption("#gateway-choices", "__manual__");
    await ui.waitFor(async () => !(await ui.query("#gateway-model")).hidden, {
      label: "manual #gateway-model visible",
    });
    await ui.fillInput("#gateway-model", "custom-e2e-model");
    await ui.waitForSaved();
    assertions.push("manual-model-input");

    // Reload settings UI and confirm custom HTTP URL does not snap back to a preset
    await ui.reloadSettings();
    await ui.openTab("model");
    await ui.waitFor(async () => (await ui.query("#gateway-url")).value === customUrl, {
      label: "persisted custom HTTP URL after reload",
    });
    assert.equal((await ui.query("#preset-custom")).ariaPressed, "true");
    assert.equal((await ui.query("#preset-deepseek")).ariaPressed, "false");
    assert.equal((await ui.query("#gateway-http-hint")).hidden, false);
    assertions.push("reload-persists-custom-http-url");

    // Switch back to DeepSeek via unified provider chip and verify persistence across reload
    await ui.click("#preset-deepseek");
    await ui.waitFor(async () => !(await ui.query("#deepseek-fields")).hidden, {
      label: "Switch back to DeepSeek fields",
    });
    await ui.waitForSaved();
    assert.equal((await ui.query("#preset-deepseek")).ariaPressed, "true");
    assert.equal((await ui.query("#preset-custom")).ariaPressed, "false");
    assert.equal((await ui.query("#gateway-fields")).hidden, true);
    assertions.push("switch-back-deepseek");

    // Verify split Shared / ASR tabs and Pet moved to the final slot
    await ui.openTab("shared");
    await ui.waitFor(async () => !(await ui.query("#shared-section")).hidden, {
      label: "#shared-section visible",
    });
    const isDrawer = ctx.target === "userscript";
    const bsbReadSel = isDrawer ? "#setting-bsbRead" : "#bsb-read";
    const bsbUrlSel = isDrawer ? "#setting-bsbServerUrl" : "#bsb-server-url";
    const bsbUidSel = isDrawer ? "#setting-bsbUserId" : "#bsb-user-id";
    await ui.waitFor(async () => (await ui.query(bsbReadSel)).exists, {
      label: "BSB read toggle visible",
    });
    assert.equal((await ui.query(bsbReadSel)).checked, true, "BSB read should default to enabled");
    assert.ok((await ui.query(bsbUrlSel)).value, "BSB server selector should have default node");
    await ui.waitFor(async () => ((await ui.query(bsbUidSel)).value || "").length >= 30, {
      label: "BSB anonymous user ID auto-generated",
    });
    assertions.push("bsb-settings-card-defaults");
    await ui.openTab("asr");
    await ui.waitFor(async () => !(await ui.query("#asr-section")).hidden, {
      label: "#asr-section visible",
    });
    await ui.openTab("pet");
    await ui.waitFor(async () => !(await ui.query("#pet-section")).hidden, {
      label: "#pet-section visible",
    });
    assertions.push("split-shared-asr-and-pet-last");

    // Verify customizable shortcut recording, reload persistence, and reset on general tab
    await ui.openTab("general");
    await ui.waitFor(async () => (await ui.query("#shortcut-dismiss")).exists, {
      label: "#shortcut-dismiss visible",
    });
    assert.equal((await ui.query("#shortcut-skip")).text.trim(), "Enter");
    assert.equal((await ui.query("#shortcut-dismiss")).text.trim(), "Backspace");
    assert.equal((await ui.query("#shortcut-toggleAutoSkip")).text.trim(), "Shift + S");
    assert.equal((await ui.query("#shortcut-markToggle")).text.trim(), ";");

    await ui.click("#shortcut-dismiss");
    await ui.waitFor(async () => /请按快捷键/.test((await ui.query("#shortcut-dismiss")).text), {
      label: "#shortcut-dismiss recording mode",
    });
    await ctx.page.keyboard.press("Alt+KeyU");
    await ui.waitFor(async () => (await ui.query("#shortcut-dismiss")).text.trim() === "Alt + U", {
      label: "#shortcut-dismiss recorded Alt + U",
    });
    await ui.waitForSaved();
    await ui.reloadSettings();
    await ui.openTab("general");
    await ui.waitFor(async () => (await ui.query("#shortcut-dismiss")).text.trim() === "Alt + U", {
      label: "persisted custom shortcut after reload",
    });
    await ui.click("#reset-shortcuts");
    await ui.waitFor(
      async () => (await ui.query("#shortcut-dismiss")).text.trim() === "Backspace",
      {
        label: "reset shortcuts back to Backspace",
      },
    );
    await ui.waitForSaved();
    assertions.push("custom-shortcuts-record-persist-reset");

    // Verify local sanitized diagnostic log export button exists and is clickable in cache tab
    await ui.openTab("cache");
    await ui.waitFor(async () => (await ui.query("#export-diagnostics")).exists, {
      label: "#export-diagnostics button visible",
    });
    const diagBtn = await ui.query("#export-diagnostics");
    assert.equal(diagBtn.hidden, false, "Expected #export-diagnostics button to be visible");
    assert.equal(diagBtn.disabled, false, "Expected #export-diagnostics button to be enabled");
    assert.match(diagBtn.text, /导出诊断日志/);
    await ui.click("#export-diagnostics");
    assertions.push("export-diagnostics-button");

    return { assertions };
  },
};
