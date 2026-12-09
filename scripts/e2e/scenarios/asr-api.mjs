import assert from "node:assert/strict";

export const asrApiScenario = {
  id: "asr-api",
  title: "API 语音转写模型置顶排序及 OpenAI Audio / Chat Audio 双协议降级与缓存命中",
  suite: "local",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const { ui, mockServer } = ctx;
    const assertions = [];

    mockServer.reset();
    await ui.openTab("assist");
    await ui.click("#asr-provider-api");
    await ui.click("#asr-preset-custom");
    await ui.click("#asr-protocol-openai-audio");
    await ui.setToggle("#asr-api-no-key", true);
    await ui.fillInput("#asr-api-url", mockServer.baseUrl);

    // Fetch models and verify ASR models are prioritized ahead of text models
    await ui.click("#list-asr-models");
    await ui.waitFor(
      async () => {
        const values = (await ui.query("#asr-api-choices")).optionValues;
        return values.includes("Qwen/Qwen3-ASR-0.6B") && values.includes("whisper-large-v3-turbo");
      },
      { label: "ASR model options populated" },
    );
    const choices = (await ui.query("#asr-api-choices")).optionValues.filter(
      (v) => v && v !== "__manual__",
    );
    const qwenIdx = choices.indexOf("Qwen/Qwen3-ASR-0.6B");
    const whisperIdx = choices.indexOf("whisper-large-v3-turbo");
    const chatIdx = choices.indexOf("mock-chat-model");
    assert.ok(qwenIdx >= 0 && whisperIdx >= 0 && chatIdx >= 0);
    assert.ok(
      qwenIdx < chatIdx && whisperIdx < chatIdx,
      `Expected ASR models prioritized before text models, got ${JSON.stringify(choices)}`,
    );
    assertions.push("asr-models-prioritized");

    await ui.selectOption("#asr-api-choices", "Qwen/Qwen3-ASR-0.6B");

    const waitForAsrProbe = async (expectedPath) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const hasOkReq = mockServer.requests.some(
          (req) => req.path === expectedPath && req.status === 200,
        );
        const result = await ui.query("#asr-test-result");
        const btn = await ui.query("#test-asr-api");
        if (hasOkReq && !btn.disabled && result.dataState === "ok") {
          return result;
        }
        await ctx.page.waitForTimeout(40);
      }
      const finalResult = await ui.query("#asr-test-result");
      throw new Error(
        `Timed out waiting for #asr-test-result ok on ${expectedPath} (state=${finalResult.dataState}, text=${finalResult.text}, reqs=${mockServer.requests.length})`,
      );
    };

    // 1a. OpenAI Audio 1st click: verbose_json 400 -> json 200 with valid WAV
    mockServer.reset();
    await ui.click("#test-asr-api");
    const oaiFirstText = (await waitForAsrProbe("/v1/audio/transcriptions")).text;
    assert.match(oaiFirstText, /搓了一个小插件。/);
    assert.doesNotMatch(oaiFirstText, /·/);
    const oaiFirstReqs = mockServer.requests.filter(
      (req) => req.path === "/v1/audio/transcriptions",
    );
    assert.equal(
      oaiFirstReqs.length,
      2,
      `Expected [400, 200], got ${JSON.stringify(oaiFirstReqs)}`,
    );
    assert.equal(oaiFirstReqs[0].responseFormat, "verbose_json");
    assert.equal(oaiFirstReqs[0].status, 400);
    assert.equal(oaiFirstReqs[1].responseFormat, "json");
    assert.equal(oaiFirstReqs[1].status, 200);
    assert.equal(oaiFirstReqs[1].wavValid, true);
    assert.equal(oaiFirstReqs[1].hasAuth, false);
    assertions.push("openai-audio-fallback-and-wav-valid");

    // 1b. OpenAI Audio 2nd click: format cache hit -> 0 HTTP 400s
    mockServer.reset();
    await ui.click("#test-asr-api");
    const oaiSecondText = (await waitForAsrProbe("/v1/audio/transcriptions")).text;
    assert.match(oaiSecondText, /搓了一个小插件。/);
    const oaiSecondReqs = mockServer.requests.filter(
      (req) => req.path === "/v1/audio/transcriptions",
    );
    assert.equal(oaiSecondReqs.length, 1, "Expected single cached json request with zero 400s");
    assert.equal(oaiSecondReqs[0].responseFormat, "json");
    assert.equal(oaiSecondReqs[0].status, 200);
    assert.equal(oaiSecondReqs[0].wavValid, true);
    assertions.push("openai-audio-cache-hit-zero-400");

    // 2a. Chat Audio 1st click: data_uri 400 ("Incorrect padding") -> raw_b64 200 with valid WAV
    await ui.click("#asr-protocol-chat-audio");
    mockServer.reset();
    await ui.click("#test-asr-api");
    const chatFirstText = (await waitForAsrProbe("/v1/chat/completions")).text;
    assert.match(chatFirstText, /搓了一个小插件。/);
    const chatFirstReqs = mockServer.requests.filter((req) => req.path === "/v1/chat/completions");
    assert.equal(
      chatFirstReqs.length,
      2,
      `Expected [400 data_uri, 200 raw_b64], got ${JSON.stringify(chatFirstReqs)}`,
    );
    assert.equal(chatFirstReqs[0].payloadMode, "data_uri");
    assert.equal(chatFirstReqs[0].status, 400);
    assert.equal(chatFirstReqs[1].payloadMode, "raw_b64");
    assert.equal(chatFirstReqs[1].status, 200);
    assert.equal(chatFirstReqs[1].wavValid, true);
    assertions.push("chat-audio-raw-b64-fallback-and-wav-valid");

    // 2b. Chat Audio 2nd click: format cache hit -> 0 HTTP 400s
    mockServer.reset();
    await ui.click("#test-asr-api");
    const chatSecondText = (await waitForAsrProbe("/v1/chat/completions")).text;
    assert.match(chatSecondText, /搓了一个小插件。/);
    const chatSecondReqs = mockServer.requests.filter((req) => req.path === "/v1/chat/completions");
    assert.equal(chatSecondReqs.length, 1, "Expected single cached raw_b64 request with zero 400s");
    assert.equal(chatSecondReqs[0].payloadMode, "raw_b64");
    assert.equal(chatSecondReqs[0].status, 200);
    assert.equal(chatSecondReqs[0].wavValid, true);
    assertions.push("chat-audio-cache-hit-zero-400");

    return { assertions };
  },
};
