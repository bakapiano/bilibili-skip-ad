import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import { AsrCard } from "../components/AsrCard";
import type { AsrConfigHook } from "../hooks/useAsrConfig";
import type { SavePatchFn } from "../hooks/useSettingsState";

export interface AsrSectionProps {
  hidden: boolean;
  isDrawer: boolean;
  adapter: SettingsUiAdapter;
  settings: SettingsModel;
  setSettings: (updater: (prev: SettingsModel) => SettingsModel) => void;
  readyRef: { current: boolean };
  asr: AsrConfigHook;
  onToggle: (field: string) => (event: Event) => void;
  savePatch: SavePatchFn;
  onCheckAsrResources: () => void;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

const CONCURRENCY_OPTIONS: ReadonlyArray<number> = [1, 2, 4, 6, 8];

export function AsrSection({
  hidden,
  isDrawer,
  adapter,
  settings,
  setSettings,
  readyRef,
  asr,
  onToggle,
  savePatch,
  onCheckAsrResources,
  setNoticeState,
}: AsrSectionProps): JSX.Element {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const localOnly = Boolean(settings.localOnly);

  return (
    <section id="asr-section" hidden={hidden}>
      <AsrCard
        asr={asr}
        settings={settings}
        isDrawer={isDrawer}
        onToggle={onToggle}
        onCheckAsrResources={onCheckAsrResources}
        setNoticeState={setNoticeState}
      />

      <div style={{ paddingTop: "10px" }}>
        <button
          id="asr-advanced-toggle"
          type="button"
          class="bs-btn bs-btn-sm bs-btn-ghost"
          aria-expanded={showAdvanced ? "true" : "false"}
          onClick={(e) => {
            if (e.isTrusted) {
              setShowAdvanced((prev) => !prev);
            }
          }}
        >
          {showAdvanced ? "收起高级选项" : "展开高级选项（转写并发、下载源与字幕上传）"}
        </button>

        <div class="bs-adv-box" hidden={!showAdvanced}>
          <div class="bs-row">
            <div class="bs-row-text">
              <div class="bs-row-title">上传转写字幕用于准确度评估</div>
              <div class="bs-row-desc">独立于广告标记上传</div>
            </div>
            <input
              id={isDrawer ? "setting-asrUpload" : "asr-upload"}
              type="checkbox"
              role="switch"
              class="bs-switch"
              disabled={localOnly}
              checked={Boolean(settings.asrUpload)}
              onChange={onToggle("asrUpload")}
            />
          </div>

          <div class="bs-row">
            <div class="bs-row-text">
              <div class="bs-row-title">转写 CPU 并发数</div>
              <div class="bs-row-desc">每路约占 512 MB 内存</div>
            </div>
            <select
              id="asr-concurrency"
              class="bs-input"
              style={{ width: "84px" }}
              disabled={asr.asrPaused}
              value={String(settings.asrConcurrency ?? 2)}
              onChange={(e) => {
                if (!e.isTrusted || !readyRef.current) {
                  return;
                }
                const num = Number(e.currentTarget.value);
                setSettings((prev) => ({ ...prev, asrConcurrency: num }));
                void savePatch("asrConcurrency", async () => ({
                  settings: { asrConcurrency: num },
                }));
              }}
            >
              {CONCURRENCY_OPTIONS.map((num) => (
                <option key={num} value={String(num)}>
                  {num}
                </option>
              ))}
            </select>
          </div>

          <div class="bs-row">
            <div class="bs-row-text">
              <div class="bs-row-title">模型下载源</div>
              <div class="bs-row-desc">校验 SHA-256 后跨源复用</div>
            </div>
            <select
              id="model-source"
              ref={asr.modelSourceRef}
              class="bs-input"
              style={{ width: "148px" }}
              disabled={asr.asrPaused}
              value={settings.asrModelSource || "biliskip"}
              onChange={(e) => {
                if (!e.isTrusted || !readyRef.current) {
                  return;
                }
                const val = e.currentTarget.value;
                setSettings((prev) => ({ ...prev, asrModelSource: val }));
                void savePatch("asrModelSource", async () => {
                  if (adapter.beforeModelDownload) {
                    await adapter.beforeModelDownload(val);
                  }
                  return { settings: { asrModelSource: val } };
                });
              }}
            >
              <option value="biliskip">BiliSkip 本站</option>
              <option value="hf-mirror">HF-Mirror 镜像</option>
              <option value="huggingface">Hugging Face 原站</option>
            </select>
          </div>
        </div>
      </div>
    </section>
  );
}
