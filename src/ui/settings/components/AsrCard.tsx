import type { JSX } from "preact";
import { ASR_API_PRESETS } from "../../../../extension/lib/asr-api.js";
import { ProviderIcon } from "../../shared/ProviderIcons";
import type { SettingsModel } from "../../types";
import { IDLE_TEST_RESULT, MANUAL_MODEL_VALUE } from "../hooks/gateway-helpers";
import type { AsrConfigHook } from "../hooks/useAsrConfig";

export interface AsrCardProps {
  asr: AsrConfigHook;
  settings: SettingsModel;
  isDrawer: boolean;
  onToggle: (field: string) => (event: Event) => void;
  onCheckAsrResources: () => void;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

function AsrLocalFields({
  asr,
  isDrawer,
  onCheckAsrResources,
}: {
  asr: AsrConfigHook;
  isDrawer: boolean;
  onCheckAsrResources: () => void;
}): JSX.Element {
  return (
    <div id="asr-local-fields" class="bs-field-stack" hidden={asr.asrApiSelected}>
      <div id="model-status" role="status" class="bs-row-desc">
        {asr.modelStatus}
      </div>
      {isDrawer ? (
        <div
          id="asr-resource-status"
          role="status"
          data-state={asr.asrAvailState.status}
          class="bs-row-desc"
        >
          {asr.asrAvailState.message}
        </div>
      ) : null}
      <progress
        id="model-download-progress"
        class="bs-progress"
        max="100"
        value={asr.modelProgress}
        hidden={!asr.modelDownloading && asr.modelProgress === 0}
        aria-label="模型下载进度"
      />
      <div class="bs-input-row" style={{ flexWrap: "wrap" }}>
        <fieldset
          id="asr-resource-controls"
          disabled={asr.asrPaused}
          style={{ border: 0, padding: 0, margin: 0, display: "inline-flex", gap: "6px" }}
        >
          <button
            id="download-model"
            type="button"
            class="bs-btn bs-btn-sm"
            disabled={asr.modelDownloading || asr.asrPaused}
            onClick={asr.handleDownloadModel}
          >
            {asr.modelDownloading ? "下载中…" : asr.modelCached ? "校验已缓存模型" : "下载模型"}
          </button>
          <button
            id="cancel-model-download"
            type="button"
            class="bs-btn bs-btn-sm"
            hidden={!asr.modelDownloading}
            onClick={(e) => {
              if (e.isTrusted) {
                asr.downloadAbortRef.current?.abort();
              }
            }}
          >
            取消下载
          </button>
        </fieldset>
        <button
          id="check-model-cache"
          type="button"
          class="bs-btn bs-btn-sm"
          onClick={(e) => {
            if (e.isTrusted) {
              void asr.checkModelCache();
            }
          }}
        >
          检查缓存
        </button>
        {isDrawer ? (
          <button
            id="check-asr-resources"
            type="button"
            class="bs-btn bs-btn-sm"
            disabled={asr.asrAvailState.status === "checking"}
            onClick={(e) => {
              if (e.isTrusted) {
                onCheckAsrResources();
              }
            }}
          >
            {asr.asrAvailState.status === "unavailable" ? "重新检查资源" : "检查转写资源"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function AsrApiModelField({
  asr,
  setNoticeState,
}: {
  asr: AsrConfigHook;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}): JSX.Element {
  return (
    <div class="bs-field">
      <label for="asr-api-choices">选择模型</label>
      <div class="bs-input-row bs-model-row">
        <select
          id="asr-api-choices"
          class="bs-input"
          value={asr.asrApiChoice}
          onChange={(e) => {
            if (!e.isTrusted) {
              return;
            }
            const val = e.currentTarget.value;
            asr.setAsrApiChoice(val);
            asr.setAsrTestResult(IDLE_TEST_RESULT);
            if (val === MANUAL_MODEL_VALUE) {
              asr.setAsrApiModelInput("");
            } else if (val) {
              asr.setAsrApiModelInput(val);
              void asr.commitAsrModel(val).catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                setNoticeState({ text: msg, error: true });
              });
            }
          }}
        >
          <option value="">请选择模型</option>
          {asr.asrApiModels.map((modelName) => (
            <option key={modelName} value={modelName}>
              {modelName}
            </option>
          ))}
          <option value={MANUAL_MODEL_VALUE}>手动填写模型名</option>
        </select>
        <div class="bs-model-actions">
          <button
            id="list-asr-models"
            type="button"
            class="bs-btn"
            disabled={asr.asrListing}
            onClick={asr.handleListAsrModels}
          >
            {asr.asrListing ? "获取中…" : "获取模型列表"}
          </button>
          <button
            id="test-asr-api"
            type="button"
            class="bs-btn"
            disabled={asr.asrTesting}
            onClick={asr.handleTestAsrApi}
          >
            {asr.asrTesting ? "测试中…" : "测试转写"}
          </button>
        </div>
      </div>
      <input
        id="asr-api-model"
        type="text"
        class="bs-input"
        style={{ marginTop: "6px" }}
        aria-label="手动填写转写模型名"
        placeholder="例如 Qwen/Qwen3-ASR-0.6B 或 whisper-large-v3-turbo"
        hidden={asr.asrApiChoice !== MANUAL_MODEL_VALUE}
        value={asr.asrApiModelInput}
        onInput={(e) => {
          asr.setAsrApiModelInput(e.currentTarget.value);
          asr.setAsrTestResult(IDLE_TEST_RESULT);
        }}
        onChange={(e) => {
          if (!e.isTrusted) {
            return;
          }
          void asr.commitAsrModel(e.currentTarget.value).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            setNoticeState({ text: msg, error: true });
          });
        }}
      />
      <div
        id="asr-test-result"
        role="status"
        aria-live="polite"
        class="bs-test-result"
        data-state={asr.asrTestResult.status}
        hidden={!asr.asrTestResult.text}
      >
        {asr.asrTestResult.text}
      </div>
    </div>
  );
}

function AsrApiFields({
  asr,
  settings,
  setNoticeState,
}: {
  asr: AsrConfigHook;
  settings: SettingsModel;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}): JSX.Element {
  return (
    <div id="asr-api-fields" class="bs-field-stack" hidden={!asr.asrApiSelected}>
      <div class="bs-field">
        <label>常用转写服务商快捷预设</label>
        <div class="bs-preset-grid" role="group" aria-label="常用转写服务商预设">
          {ASR_API_PRESETS.map((preset) => (
            <button
              key={preset.id}
              id={`asr-preset-${preset.id}`}
              type="button"
              class="bs-preset-chip"
              aria-pressed={asr.activeAsrPresetId === preset.id ? "true" : "false"}
              onClick={asr.handleAsrPresetSelect(preset)}
            >
              <ProviderIcon id={preset.id} />
              <span>{preset.label}</span>
            </button>
          ))}
          <button
            id="asr-preset-custom"
            type="button"
            class="bs-preset-chip"
            aria-pressed={asr.activeAsrPresetId === "" ? "true" : "false"}
            onClick={asr.handleAsrPresetSelect(null)}
          >
            <ProviderIcon id="custom" />
            <span>自定义</span>
          </button>
        </div>
      </div>

      <div class="bs-field">
        <label>接口协议</label>
        <div class="bs-protocol-group" role="group" aria-label="转写接口协议">
          <button
            id="asr-protocol-openai-audio"
            type="button"
            class="bs-protocol-btn"
            aria-pressed={asr.asrApiProtocolDraft === "openai_audio" ? "true" : "false"}
            onClick={asr.handleAsrProtocolSelect("openai_audio")}
          >
            OpenAI Audio
          </button>
          <button
            id="asr-protocol-chat-audio"
            type="button"
            class="bs-protocol-btn"
            aria-pressed={asr.asrApiProtocolDraft === "chat_audio" ? "true" : "false"}
            onClick={asr.handleAsrProtocolSelect("chat_audio")}
          >
            Chat Audio
          </button>
        </div>
        <div class="bs-row-desc" style={{ marginTop: "5px" }}>
          OpenAI Audio 使用 /audio/transcriptions，Chat Audio 使用 /chat/completions
        </div>
      </div>

      <div class="bs-field">
        <label for="asr-api-url">接口地址（Base URL，以 /v1 结尾）</label>
        <input
          id="asr-api-url"
          ref={asr.asrApiUrlRef}
          type="text"
          class="bs-input"
          placeholder="http://127.0.0.1:8000/v1 或 https://api.openai.com/v1"
          value={asr.asrApiUrlInput}
          onInput={(e) => {
            asr.setAsrCustomActive(false);
            asr.setAsrApiUrlInput(e.currentTarget.value);
          }}
          onChange={asr.handleAsrUrlChange}
        />
        <div
          id="asr-http-hint"
          class="bs-row-desc"
          style={{ marginTop: "6px" }}
          hidden={!asr.asrApiIsHttp}
        >
          {asr.asrApiNoKeyDraft
            ? "当前为 HTTP 明文连接，建议仅用于本机或内网自部署服务"
            : "当前为 HTTP 明文连接，API Key 会明文传输，建议仅用于本机或内网自部署服务"}
        </div>
      </div>

      <div class="bs-field">
        <div class="bs-field-head">
          <label for="asr-api-key" style={{ marginBottom: 0 }}>
            API Key
          </label>
          <label class="bs-inline-switch" for="asr-api-no-key">
            <span>无需 API Key</span>
            <input
              id="asr-api-no-key"
              type="checkbox"
              role="switch"
              class="bs-switch"
              checked={asr.asrApiNoKeyDraft}
              onChange={asr.handleAsrApiNoKeyToggle}
            />
          </label>
        </div>
        <div class="bs-input-row" hidden={asr.asrApiNoKeyDraft}>
          <input
            id="asr-api-key"
            type="password"
            class="bs-input"
            autocomplete="off"
            placeholder={settings.hasAsrApiKey ? "已保存，留空保留" : "填完后移开焦点自动保存"}
            value={asr.asrApiKeyInput}
            onInput={(e) => asr.setAsrApiKeyInput(e.currentTarget.value)}
            onChange={asr.handleAsrApiKeyCommit}
          />
          <button
            id="clear-asr-api-key"
            type="button"
            class="bs-btn"
            disabled={!asr.asrUrlMatchesSaved || asr.asrKeyBusy}
            onClick={asr.handleClearAsrApiKey}
          >
            清除 Key
          </button>
        </div>
        <div id="asr-api-no-key-hint" class="bs-row-desc" hidden={!asr.asrApiNoKeyDraft}>
          当前接口免 Key 调用（适用于本地 vLLM 等服务），请求不附带认证头
        </div>
      </div>

      <AsrApiModelField asr={asr} setNoticeState={setNoticeState} />
      <div id="asr-api-status" class="bs-row-desc">
        {asr.asrApiStatusText}
      </div>
    </div>
  );
}

export function AsrCard({
  asr,
  settings,
  isDrawer,
  onToggle,
  onCheckAsrResources,
  setNoticeState,
}: AsrCardProps): JSX.Element {
  return (
    <>
      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">无字幕时语音转写</div>
          <div class="bs-row-desc">
            {asr.asrApiSelected
              ? "视频没有自带字幕时调用转写 API 生成字幕，无需下载本地模型"
              : "视频没有自带字幕时在本机转写音频，首次需下载约 239 MB 模型"}
          </div>
        </div>
        <input
          id={isDrawer ? "setting-asrEnabled" : "asr-enabled"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          disabled={!asr.asrApiSelected && asr.asrPaused}
          checked={Boolean(settings.asrEnabled)}
          onChange={onToggle("asrEnabled")}
        />
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">转写方式</div>
          <div class="bs-row-desc">本地离线使用 CPU 运行，API 接口可连接云端或本地服务</div>
        </div>
        <div class="bs-seg" role="group" aria-label="转写方式">
          <button
            id="asr-provider-local"
            type="button"
            class="bs-seg-btn"
            aria-pressed={!asr.asrApiSelected ? "true" : "false"}
            onClick={asr.handleAsrProviderSelect("local")}
          >
            本地离线（CPU）
          </button>
          <button
            id="asr-provider-api"
            type="button"
            class="bs-seg-btn"
            aria-pressed={asr.asrApiSelected ? "true" : "false"}
            onClick={asr.handleAsrProviderSelect("api")}
          >
            API 接口
          </button>
        </div>
      </div>

      <AsrLocalFields asr={asr} isDrawer={isDrawer} onCheckAsrResources={onCheckAsrResources} />
      <AsrApiFields asr={asr} settings={settings} setNoticeState={setNoticeState} />
    </>
  );
}
