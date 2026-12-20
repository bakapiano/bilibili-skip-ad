import type { JSX } from "preact";
import { GATEWAY_PRESETS } from "../../../../extension/lib/gateway.js";
import { ProviderIcon } from "../../shared/ProviderIcons";
import type { SettingsModel } from "../../types";
import { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE } from "../hooks/gateway-helpers";
import type { GatewayConfigHook } from "../hooks/useGatewayConfig";

export interface GatewayCardProps {
  gw: GatewayConfigHook;
  settings: SettingsModel;
  isDrawer: boolean;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

function DeepSeekFields({
  gw,
  isDrawer,
}: {
  gw: GatewayConfigHook;
  isDrawer: boolean;
}): JSX.Element {
  return (
    <div id="deepseek-fields" class="bs-field-stack" hidden={gw.compatibleSelected}>
      {isDrawer ? (
        <div class="bs-field">
          <div class="bs-input-row bs-input-row-wrap">
            <button
              id="configure-key"
              type="button"
              class="bs-btn"
              onClick={gw.handleConfigureKeyPrompt}
            >
              配置 / 更换 Key
            </button>
            <button
              id="test-deepseek"
              type="button"
              class="bs-btn"
              disabled={gw.deepseekTesting}
              onClick={gw.handleTestDeepSeek}
            >
              {gw.deepseekTesting ? "测试中…" : "测试识别"}
            </button>
            <button id="clear-key" type="button" class="bs-btn" onClick={gw.handleClearDeepSeekKey}>
              清除 Key
            </button>
          </div>
          <div
            id="deepseek-test-result"
            role="status"
            aria-live="polite"
            class="bs-test-result"
            data-state={gw.deepseekTestResult.status}
            hidden={!gw.deepseekTestResult.text}
          >
            {gw.deepseekTestResult.text}
          </div>
          <div class="bs-row-desc" style={{ marginTop: "6px" }}>
            Key 保存在油猴专属存储，按 DeepSeek 官网用量计费
          </div>
        </div>
      ) : (
        <div class="bs-field">
          <label for="api-key">DeepSeek API Key</label>
          <div class="bs-input-row bs-input-row-wrap">
            <input
              id="api-key"
              type="password"
              class="bs-input"
              autocomplete="off"
              spellcheck={false}
              placeholder="留空保留已保存的 Key"
              value={gw.apiKeyInput}
              onInput={(e) => {
                gw.setApiKeyInput(e.currentTarget.value);
                gw.setDeepseekTestResult(IDLE_TEST_RESULT);
              }}
              onChange={gw.handleApiKeyChange}
            />
            <button
              id="test-deepseek"
              type="button"
              class="bs-btn"
              disabled={gw.deepseekTesting}
              onClick={gw.handleTestDeepSeek}
            >
              {gw.deepseekTesting ? "测试中…" : "测试识别"}
            </button>
            <button id="clear-key" type="button" class="bs-btn" onClick={gw.handleClearDeepSeekKey}>
              清除 Key
            </button>
          </div>
          <div
            id="deepseek-test-result"
            role="status"
            aria-live="polite"
            class="bs-test-result"
            data-state={gw.deepseekTestResult.status}
            hidden={!gw.deepseekTestResult.text}
          >
            {gw.deepseekTestResult.text}
          </div>
          <div class="bs-row-desc" style={{ marginTop: "6px" }}>
            按 DeepSeek 官网实际用量计费，建议创建专用限额 Key
          </div>
        </div>
      )}
    </div>
  );
}

function GatewayEndpointDisclosure({ gw }: { gw: GatewayConfigHook }): JSX.Element {
  return (
    <div class={gw.isCloudPreset ? "bs-endpoint-group is-collapsed-tail" : "bs-endpoint-group"}>
      <button
        id="gateway-endpoint-toggle"
        type="button"
        class="bs-disclosure-toggle"
        hidden={!gw.isCloudPreset}
        aria-expanded={gw.endpointFieldsExpanded ? "true" : "false"}
        aria-controls="gateway-endpoint-fields"
        onClick={(e) => {
          if (e.isTrusted) {
            gw.setGatewayEndpointOpen((prev) => !prev);
          }
        }}
      >
        <span class="bs-disclosure-left">
          <svg
            class="bs-disclosure-chevron"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M6 3.5 10.5 8 6 12.5" />
          </svg>
          <span>自定义接口地址与协议</span>
        </span>
        <span class="bs-disclosure-meta">
          {gw.gatewayProtocolDraft === "anthropic" ? "Anthropic" : "OpenAI 兼容"}
        </span>
      </button>
      <div
        id="gateway-endpoint-fields"
        class={gw.isCloudPreset ? "bs-disclosure-body" : "bs-endpoint-direct"}
        hidden={!gw.endpointFieldsExpanded}
      >
        <div class="bs-field">
          <label>接口协议</label>
          <div class="bs-protocol-group" role="group" aria-label="接口协议">
            <button
              id="gateway-protocol-openai"
              type="button"
              class="bs-protocol-btn"
              aria-pressed={gw.gatewayProtocolDraft === "openai" ? "true" : "false"}
              onClick={gw.handleProtocolSelect("openai")}
            >
              OpenAI 兼容
            </button>
            <button
              id="gateway-protocol-anthropic"
              type="button"
              class="bs-protocol-btn"
              aria-pressed={gw.gatewayProtocolDraft === "anthropic" ? "true" : "false"}
              onClick={gw.handleProtocolSelect("anthropic")}
            >
              Anthropic
            </button>
          </div>
          <div class="bs-row-desc" style={{ marginTop: "5px" }}>
            OpenAI 协议支持 Chat 与 Responses 自动适配，Anthropic 使用 Messages 接口
          </div>
        </div>
        <div class="bs-field">
          <label for="gateway-url">接口地址（Base URL，以 /v1 结尾）</label>
          <input
            id="gateway-url"
            ref={gw.gatewayUrlRef}
            type="text"
            class="bs-input"
            placeholder="https://api.openai.com/v1 或 http://192.168.1.10:3000/v1"
            value={gw.gatewayUrlInput}
            onInput={(e) => {
              gw.setGatewayCustomActive(false);
              gw.setGatewayUrlInput(e.currentTarget.value);
            }}
            onChange={gw.handleGatewayUrlChange}
          />
          <div
            id="gateway-http-hint"
            class="bs-row-desc"
            style={{ marginTop: "6px" }}
            hidden={!gw.gatewayIsHttp}
          >
            {gw.gatewayNoKeyDraft
              ? "当前为 HTTP 明文连接，建议仅用于本机或内网自部署服务"
              : "当前为 HTTP 明文连接，API Key 会明文传输，建议仅用于本机或内网自部署服务"}
          </div>
        </div>
      </div>
    </div>
  );
}

function GatewayModelChoiceField({
  gw,
  setNoticeState,
}: {
  gw: GatewayConfigHook;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}): JSX.Element {
  return (
    <div class="bs-field" style={{ order: 2 }}>
      <label for="gateway-choices">选择模型</label>
      <div class="bs-input-row bs-model-row">
        <select
          id="gateway-choices"
          class="bs-input"
          value={gw.gatewayChoice}
          onChange={(e) => {
            if (!e.isTrusted) {
              return;
            }
            const val = e.currentTarget.value;
            gw.setGatewayChoice(val);
            gw.setGatewayTestResult(IDLE_TEST_RESULT);
            if (val === MANUAL_MODEL_VALUE) {
              gw.setGatewayModelInput("");
            } else if (val) {
              gw.setGatewayModelInput(val);
              void gw.commitGatewayModel(val).catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                setNoticeState({ text: msg, error: true });
              });
            }
          }}
        >
          <option value="">请选择模型</option>
          {gw.gatewayModels.map((modelName) => (
            <option key={modelName} value={modelName}>
              {modelName}
            </option>
          ))}
          <option value={MANUAL_MODEL_VALUE}>手动填写模型 ID</option>
        </select>
        <div class="bs-model-actions">
          <button
            id="list-gateway"
            type="button"
            class="bs-btn"
            disabled={gw.gatewayListing}
            onClick={gw.handleListGatewayModels}
          >
            {gw.gatewayListing ? "获取中…" : "获取模型列表"}
          </button>
          <button
            id="test-gateway"
            type="button"
            class="bs-btn"
            disabled={gw.gatewayTesting}
            onClick={gw.handleTestGateway}
          >
            {gw.gatewayTesting ? "测试中…" : "测试识别"}
          </button>
        </div>
      </div>
      <input
        id="gateway-model"
        type="text"
        class="bs-input"
        style={{ marginTop: "6px" }}
        aria-label="手动填写模型 ID"
        placeholder="例如 gpt-4.1-mini 或 deepseek-chat"
        hidden={gw.gatewayChoice !== MANUAL_MODEL_VALUE}
        value={gw.gatewayModelInput}
        onInput={(e) => {
          gw.setGatewayModelInput(e.currentTarget.value);
          gw.setGatewayTestResult(IDLE_TEST_RESULT);
        }}
        onChange={(e) => {
          if (!e.isTrusted) {
            return;
          }
          void gw.commitGatewayModel(e.currentTarget.value).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            setNoticeState({ text: msg, error: true });
          });
        }}
      />
      <div
        id="gateway-test-result"
        role="status"
        aria-live="polite"
        class="bs-test-result"
        data-state={gw.gatewayTestResult.status}
        hidden={!gw.gatewayTestResult.text}
      >
        {gw.gatewayTestResult.text}
      </div>
    </div>
  );
}

export function GatewayCard({
  gw,
  settings,
  isDrawer,
  setNoticeState,
}: GatewayCardProps): JSX.Element {
  return (
    <>
      <div class="bs-field-stack">
        <div class="bs-row-text">
          <div class="bs-row-title">AI 服务商</div>
          <div class="bs-row-desc">识别时发送视频标题与字幕，Key 仅保存在本机</div>
        </div>
        <div class="bs-preset-grid" role="group" aria-label="AI 服务商">
          <button
            id="preset-deepseek"
            type="button"
            class="bs-preset-chip"
            aria-pressed={!gw.compatibleSelected ? "true" : "false"}
            onClick={(e) => {
              if (e.isTrusted) {
                gw.handleProviderSelect("deepseek");
              }
            }}
          >
            <ProviderIcon id="deepseek" />
            <span>DeepSeek</span>
          </button>
          {GATEWAY_PRESETS.map((preset) => (
            <button
              key={preset.id}
              id={`preset-${preset.id}`}
              type="button"
              class="bs-preset-chip"
              aria-pressed={
                gw.compatibleSelected && gw.activePresetId === preset.id ? "true" : "false"
              }
              onClick={gw.handlePresetSelect(preset)}
            >
              <ProviderIcon id={preset.id} />
              <span>{preset.label}</span>
            </button>
          ))}
          <button
            id="preset-custom"
            type="button"
            class="bs-preset-chip"
            aria-pressed={gw.compatibleSelected && gw.activePresetId === "" ? "true" : "false"}
            onClick={gw.handlePresetSelect(null)}
          >
            <ProviderIcon id="custom" />
            <span>自定义</span>
          </button>
        </div>
        <select
          id="provider"
          aria-label="AI 服务商"
          hidden
          value={gw.providerDraft}
          onChange={(e) => {
            if (e.isTrusted) {
              const next = e.currentTarget.value === "compatible" ? "compatible" : "deepseek";
              gw.handleProviderSelect(next);
            }
          }}
        >
          <option value="deepseek">DeepSeek</option>
          <option value="compatible">兼容接口</option>
        </select>
      </div>

      <DeepSeekFields gw={gw} isDrawer={isDrawer} />

      <div id="gateway-fields" class="bs-field-stack" hidden={!gw.compatibleSelected}>
        <GatewayEndpointDisclosure gw={gw} />
        <div class="bs-field" style={{ order: 1 }}>
          <div class="bs-field-head">
            <label for="gateway-key" style={{ marginBottom: 0 }}>
              API Key
            </label>
            <label class="bs-inline-switch" for="gateway-no-key">
              <span>无需 API Key</span>
              <input
                id="gateway-no-key"
                type="checkbox"
                role="switch"
                class="bs-switch"
                checked={gw.gatewayNoKeyDraft}
                onChange={gw.handleGatewayNoKeyToggle}
              />
            </label>
          </div>
          <div class="bs-input-row" hidden={gw.gatewayNoKeyDraft}>
            <input
              id="gateway-key"
              type="password"
              class="bs-input"
              autocomplete="off"
              placeholder={settings.hasGatewayKey ? "已保存，留空保留" : "填完后移开焦点自动保存"}
              value={gw.gatewayKeyInput}
              onInput={(e) => gw.setGatewayKeyInput(e.currentTarget.value)}
              onChange={gw.handleGatewayKeyCommit}
            />
            <button
              id="clear-gateway-key"
              type="button"
              class="bs-btn"
              disabled={!gw.gatewayUrlMatchesSaved || gw.gatewayKeyBusy}
              onClick={gw.handleClearGatewayKey}
            >
              清除 Key
            </button>
          </div>
          <div id="gateway-no-key-hint" class="bs-row-desc" hidden={!gw.gatewayNoKeyDraft}>
            当前接口免 Key 调用（适用于 Ollama 等本地服务），请求不附带认证头
          </div>
        </div>
        <GatewayModelChoiceField gw={gw} setNoticeState={setNoticeState} />
        <div class="bs-row-desc" style={{ order: 4 }}>
          开启共享后可复用线上缓存，并可上传脱敏广告区间（不上传接口地址与 Key）
        </div>
      </div>

      <div
        id={isDrawer ? "key-state" : "key-status"}
        class="bs-row-desc"
        style={{ padding: "8px 0 2px" }}
      >
        {gw.keyStatusText}
      </div>
    </>
  );
}
