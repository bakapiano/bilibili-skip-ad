import assert from "node:assert/strict";

export const llmGatewayScenario = {
  id: "llm-gateway",
  title: "兼容模型网关拉取模型、OpenAI Chat/Responses 回退、Anthropic 与非法 JSON 测试识别",
  suite: "local",
  targets: ["chrome", "userscript"],
  async run(ctx) {
    const { ui, mockServer } = ctx;
    const assertions = [];

    mockServer.reset();
    await ui.openTab("model");
    await ui.click("#preset-custom");
    await ui.click("#gateway-protocol-openai");
    await ui.setToggle("#gateway-no-key", true);
    await ui.fillInput("#gateway-url", mockServer.baseUrl);

    // Fetch model directory from local mock gateway
    await ui.click("#list-gateway");
    await ui.waitFor(
      async () => {
        const values = (await ui.query("#gateway-choices")).optionValues;
        return (
          values.includes("mock-chat-model") &&
          values.includes("mock-responses-only") &&
          values.includes("mock-invalid-json")
        );
      },
      { label: "gateway model options populated" },
    );
    assertions.push("list-gateway-models");

    const waitForGatewayProbe = async (expectedState, predicate) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const hasReq = predicate ? predicate(mockServer.requests) : mockServer.requests.length > 0;
        const result = await ui.query("#gateway-test-result");
        const btn = await ui.query("#test-gateway");
        if (hasReq && !btn.disabled && result.dataState === expectedState) {
          return result;
        }
        await ctx.page.waitForTimeout(40);
      }
      const finalResult = await ui.query("#gateway-test-result");
      throw new Error(
        `Timed out waiting for #gateway-test-result state=${expectedState} (got state=${finalResult.dataState}, text=${finalResult.text}, reqs=${mockServer.requests.length})`,
      );
    };

    // 1. OpenAI Chat (mock-chat-model, keyless)
    mockServer.reset();
    await ui.selectOption("#gateway-choices", "mock-chat-model");
    await ui.click("#test-gateway");
    const chatResult = await waitForGatewayProbe("ok", (reqs) =>
      reqs.some((req) => req.path === "/v1/chat/completions" && req.model === "mock-chat-model"),
    );
    assert.match(chatResult.text, /识别出 1 段示例广告（星云快充）/);
    assert.doesNotMatch(chatResult.text, /·/);
    const chatReq = mockServer.requests.find(
      (req) => req.path === "/v1/chat/completions" && req.model === "mock-chat-model",
    );
    assert.ok(chatReq, "Expected POST /v1/chat/completions for mock-chat-model");
    assert.equal(chatReq.status, 200);
    assert.equal(chatReq.hasAuth, false);
    assertions.push("openai-chat-ad-probe");

    // 2a. OpenAI Responses auto-detected from /v1/models supported_endpoints
    mockServer.reset();
    await ui.selectOption("#gateway-choices", "mock-responses-only");
    await ui.click("#test-gateway");
    await waitForGatewayProbe("ok", (reqs) =>
      reqs.some((req) => req.path === "/v1/responses" && req.model === "mock-responses-only"),
    );
    assert.ok(
      mockServer.requests.some(
        (req) =>
          req.path === "/v1/responses" && req.model === "mock-responses-only" && req.status === 200,
      ),
      "Expected direct POST /v1/responses from supported_endpoints detection",
    );
    assertions.push("openai-responses-detected");

    // 2b. Clear detected endpoint via protocol click -> force Chat 400 -> auto-fallback to /v1/responses
    mockServer.reset();
    await ui.click("#gateway-protocol-openai");
    await ui.waitForSaved();
    await ui.click("#test-gateway");
    await waitForGatewayProbe("ok", (reqs) =>
      reqs.some((req) => req.path === "/v1/responses" && req.model === "mock-responses-only"),
    );
    const fallbackChat = mockServer.requests.find(
      (req) => req.path === "/v1/chat/completions" && req.model === "mock-responses-only",
    );
    const fallbackResp = mockServer.requests.find(
      (req) => req.path === "/v1/responses" && req.model === "mock-responses-only",
    );
    assert.ok(fallbackChat && fallbackChat.status === 400, "Expected Chat 400 before fallback");
    assert.ok(fallbackResp && fallbackResp.status === 200, "Expected /v1/responses 200 fallback");
    assertions.push("openai-chat-to-responses-fallback");

    // 3. Anthropic Messages protocol (/v1/messages + anthropic-version header)
    mockServer.reset();
    await ui.click("#gateway-protocol-anthropic");
    await ui.selectOption("#gateway-choices", "mock-chat-model");
    await ui.click("#test-gateway");
    await waitForGatewayProbe("ok", (reqs) => reqs.some((req) => req.path === "/v1/messages"));
    const antReq = mockServer.requests.find((req) => req.path === "/v1/messages");
    assert.ok(antReq, "Expected POST /v1/messages for Anthropic protocol");
    assert.equal(antReq.status, 200);
    assert.ok(
      antReq.headers?.["anthropic-version"],
      "Expected anthropic-version header on Anthropic request",
    );
    assertions.push("anthropic-messages-ad-probe");

    // 4. Invalid JSON output reports clear error (never generic fallback)
    mockServer.reset();
    await ui.click("#gateway-protocol-openai");
    await ui.selectOption("#gateway-choices", "mock-invalid-json");
    await ui.click("#test-gateway");
    const badResult = await waitForGatewayProbe("error", (reqs) =>
      reqs.some((req) => req.model === "mock-invalid-json"),
    );
    assert.ok(badResult.text.trim().length > 0, "Expected visible error text for invalid JSON");
    assert.doesNotMatch(badResult.text, /操作暂未完成/);
    assertions.push("invalid-json-error-surface");

    // 5. Switch back to DeepSeek directly from unified provider grid
    await ui.clickProvider("deepseek");
    await ui.waitFor(async () => !(await ui.query("#deepseek-fields")).hidden, {
      label: "Return to DeepSeek from gateway scenario",
    });
    assert.equal((await ui.query("#preset-deepseek")).ariaPressed, "true");
    assert.equal((await ui.query("#gateway-fields")).hidden, true);
    assertions.push("return-to-deepseek-chip");

    return { assertions };
  },
};
