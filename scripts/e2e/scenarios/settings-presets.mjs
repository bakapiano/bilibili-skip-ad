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
    await ui.clickProvider("compatible");

    const logos = await Promise.all([
      ui.query("#preset-openai"),
      ui.query("#preset-ollama"),
      ui.query("#preset-custom"),
    ]);
    assert.equal(
      logos.every((item) => item.exists && item.hasSvg),
      true,
      "Expected inline SVG logos inside provider preset chips",
    );
    assertions.push("preset-svg-logos");

    // 1. OpenAI preset (HTTPS, requires key, hides HTTP warning)
    await ui.click("#preset-openai");
    await ui.waitFor(
      async () => (await ui.query("#gateway-url")).value === "https://api.openai.com/v1",
      { label: "OpenAI URL" },
    );
    const openaiState = {
      pressed: (await ui.query("#preset-openai")).ariaPressed,
      noKey: (await ui.query("#gateway-no-key")).checked,
      httpHintHidden: (await ui.query("#gateway-http-hint")).hidden,
    };
    assert.equal(openaiState.pressed, "true");
    assert.equal(openaiState.noKey, false);
    assert.equal(openaiState.httpHintHidden, true);
    assertions.push("preset-openai");

    // 2. Ollama preset (HTTP loopback, noKey=true, shows non-key HTTP hint)
    await ui.click("#preset-ollama");
    await ui.waitFor(
      async () => (await ui.query("#gateway-url")).value === "http://127.0.0.1:11434/v1",
      { label: "Ollama URL" },
    );
    const ollamaHttpHint = await ui.query("#gateway-http-hint");
    assert.equal((await ui.query("#preset-ollama")).ariaPressed, "true");
    assert.equal((await ui.query("#gateway-no-key")).checked, true);
    assert.equal(ollamaHttpHint.hidden, false);
    assert.doesNotMatch(ollamaHttpHint.text, /API Key 会明文传输/);
    assertions.push("preset-ollama");

    // 3. Custom preset clears built-in URL and preserves custom HTTP URL + manual model across reload
    await ui.click("#preset-custom");
    await ui.waitFor(async () => (await ui.query("#gateway-url")).value === "", {
      label: "Custom URL cleared",
    });
    assert.equal((await ui.query("#preset-custom")).ariaPressed, "true");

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
    assert.equal((await ui.query("#gateway-http-hint")).hidden, false);
    assertions.push("reload-persists-custom-http-url");

    return { assertions };
  },
};
