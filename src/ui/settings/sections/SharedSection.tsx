import type { JSX, RefObject } from "preact";
import { useState } from "preact/hooks";
import { sharedOrigin } from "../../../../extension/lib/core.js";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import { BsbSettingsCard } from "../components/BsbSettingsCard";
import type { SavePatchFn } from "../hooks/useSettingsState";

export interface SharedSectionProps {
  hidden: boolean;
  isDrawer: boolean;
  adapter: SettingsUiAdapter;
  settings: SettingsModel;
  readyRef: { current: boolean };
  onToggle: (field: string) => (event: Event) => void;
  savePatch: SavePatchFn;
  sharedUrlInput: string;
  setSharedUrlInput: (val: string) => void;
  sharedTokenInput: string;
  setSharedTokenInput: (val: string) => void;
  thresholdRef: RefObject<HTMLInputElement | null>;
  thresholdInput: string;
  setThresholdInput: (val: string) => void;
  onNumberChange: (
    field: "shortVideoMinutes" | "confidenceThreshold",
    inputRef: { current: HTMLInputElement | null },
    min: number,
    max: number,
  ) => (event: Event) => void;
  setNoticeState?: (next: { text: string; error: boolean }) => void;
}

function SharedServerFields(props: SharedSectionProps): JSX.Element | null {
  const {
    isDrawer,
    adapter,
    settings,
    readyRef,
    savePatch,
    sharedUrlInput,
    setSharedUrlInput,
    sharedTokenInput,
    setSharedTokenInput,
  } = props;
  if (isDrawer) {
    return null;
  }
  const localOnly = Boolean(settings.localOnly);

  return (
    <>
      <div class="bs-field" style={{ paddingTop: "10px" }}>
        <label for="shared-url">自定义共享服务地址</label>
        <input
          id="shared-url"
          type="url"
          class="bs-input"
          disabled={localOnly}
          placeholder="https://biliskipad.bakapiano.com"
          value={sharedUrlInput}
          onInput={(e) => setSharedUrlInput(e.currentTarget.value)}
          onChange={(e) => {
            if (!e.isTrusted || !readyRef.current) {
              return;
            }
            const raw = e.currentTarget.value.trim();
            void savePatch("sharedBaseUrl", async () => {
              const origin = sharedOrigin(raw);
              if (adapter.authorizeShared && !(await adapter.authorizeShared(origin))) {
                throw new Error("共享域名授权尚未完成，请重试");
              }
              return { settings: { sharedBaseUrl: origin } };
            });
          }}
        />
      </div>

      <div class="bs-field" style={{ paddingTop: "10px" }}>
        <label for="shared-token">共享服务访问令牌（可选）</label>
        <input
          id="shared-token"
          type="password"
          class="bs-input"
          disabled={localOnly}
          autocomplete="off"
          placeholder={
            settings.hasSharedToken ? "共享令牌已配置，留空保留" : "可选，与 DeepSeek Key 独立"
          }
          value={sharedTokenInput}
          onInput={(e) => setSharedTokenInput(e.currentTarget.value)}
          onChange={(e) => {
            if (!e.isTrusted || !readyRef.current) {
              return;
            }
            const val = e.currentTarget.value.trim();
            if (!val) {
              return;
            }
            void savePatch(
              "sharedToken",
              async () => ({ settings: {}, sharedToken: val }),
              () => setSharedTokenInput(""),
            );
          }}
        />
      </div>
    </>
  );
}

export function SharedSection(props: SharedSectionProps): JSX.Element {
  const {
    hidden,
    isDrawer,
    settings,
    onToggle,
    thresholdRef,
    thresholdInput,
    setThresholdInput,
    onNumberChange,
  } = props;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const localOnly = Boolean(settings.localOnly);

  return (
    <section id="shared-section" hidden={hidden}>
      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">查询线上共享缓存</div>
          <div class="bs-row-desc">优先复用社区已有标记，命中时无需调用 AI 模型</div>
        </div>
        <input
          id={isDrawer ? "setting-sharedRead" : "shared-read"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          disabled={localOnly}
          checked={Boolean(settings.sharedRead)}
          onChange={onToggle("sharedRead")}
        />
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">允许上传广告标记</div>
          <div class="bs-row-desc">将通过校验的广告区间分享给其他用户（仅上传时间段与模型名）</div>
        </div>
        <input
          id={isDrawer ? "setting-sharedUpload" : "shared-upload"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          disabled={localOnly}
          checked={Boolean(settings.sharedUpload)}
          onChange={onToggle("sharedUpload")}
        />
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">识别完成后自动上传</div>
          <div id="auto-upload-hint" class="bs-row-desc">
            {localOnly
              ? "当前结果仅保存在本机"
              : settings.sharedUpload
                ? "先保存在本机，再自动提交到共享缓存"
                : "需先开启「允许上传广告标记」"}
          </div>
        </div>
        <input
          id={isDrawer ? "setting-autoUpload" : "auto-upload"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          disabled={!settings.sharedUpload || localOnly}
          checked={Boolean(settings.autoUpload)}
          onChange={onToggle("autoUpload")}
        />
      </div>

      <BsbSettingsCard
        isDrawer={isDrawer}
        adapter={props.adapter}
        settings={settings}
        readyRef={props.readyRef}
        onToggle={onToggle}
        savePatch={props.savePatch}
        setNoticeState={props.setNoticeState}
      />

      <div style={{ paddingTop: "10px" }}>
        <button
          id="shared-advanced-toggle"
          type="button"
          class="bs-btn bs-btn-sm bs-btn-ghost"
          aria-expanded={showAdvanced ? "true" : "false"}
          onClick={(e) => {
            if (e.isTrusted) {
              setShowAdvanced((prev) => !prev);
            }
          }}
        >
          {showAdvanced ? "收起高级选项" : "展开高级选项（共享域名、访问令牌与旧版阈值）"}
        </button>

        <div class="bs-adv-box" hidden={!showAdvanced}>
          <SharedServerFields {...props} />

          <div class="bs-row">
            <div class="bs-row-text">
              <div class="bs-row-title">旧版缓存自评分阈值</div>
              <div class="bs-row-desc">仅用于兼容旧版共享缓存（0.75 至 1.00）</div>
            </div>
            <input
              id={isDrawer ? "confidence" : "threshold"}
              ref={thresholdRef}
              type="number"
              class="bs-num"
              min="0.75"
              max="1"
              step="0.01"
              required
              disabled={localOnly}
              value={thresholdInput}
              onInput={(e) => setThresholdInput(e.currentTarget.value)}
              onChange={onNumberChange("confidenceThreshold", thresholdRef, 0.75, 1)}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
