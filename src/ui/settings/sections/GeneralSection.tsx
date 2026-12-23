import type { JSX, RefObject } from "preact";
import type { SettingsModel, ThemePref } from "../../types";
import { ShortcutSettingsCard } from "../components/ShortcutSettingsCard";
import type { SavePatchFn } from "../hooks/useSettingsState";

export interface GeneralSectionProps {
  hidden: boolean;
  isDrawer: boolean;
  settings: SettingsModel;
  setSettings: (updater: (prev: SettingsModel) => SettingsModel) => void;
  readyRef: { current: boolean };
  compatibleSelected: boolean;
  shortMinutesRef: RefObject<HTMLInputElement | null>;
  shortMinutesInput: string;
  onShortMinutesInput: (val: string) => void;
  onToggle: (field: string) => (event: Event) => void;
  savePatch: SavePatchFn;
  setNoticeState: (next: { text: string; error: boolean }) => void;
  onThemeChange: (pref: ThemePref) => (event: Event) => void;
  onNumberChange: (
    field: "shortVideoMinutes" | "confidenceThreshold",
    inputRef: { current: HTMLInputElement | null },
    min: number,
    max: number,
  ) => (event: Event) => void;
}

const THEME_OPTIONS: ReadonlyArray<[ThemePref, string]> = [
  ["auto", "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
];

export function GeneralSection({
  hidden,
  isDrawer,
  settings,
  setSettings,
  readyRef,
  compatibleSelected,
  shortMinutesRef,
  shortMinutesInput,
  onShortMinutesInput,
  onToggle,
  savePatch,
  setNoticeState,
  onThemeChange,
  onNumberChange,
}: GeneralSectionProps): JSX.Element {
  return (
    <section id="general-section" hidden={hidden}>
      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">自动跳过广告</div>
          <div class="bs-row-desc">自然播入广告时自动跳过；手动拖进广告默认停留并弹出提示条</div>
        </div>
        <input
          id={isDrawer ? "setting-autoSkip" : "auto-skip"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          checked={Boolean(settings.autoSkip)}
          onChange={onToggle("autoSkip")}
        />
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">打开视频自动识别</div>
          <div id="auto-analyze-hint" class="bs-row-desc">
            {settings.hasKey
              ? "仅处理当前观看的视频，命中缓存时不重复调用模型"
              : compatibleSelected
                ? "保存接口 Key 并选择模型后可开启自动识别"
                : "配置 DeepSeek Key 后可开启自动识别"}
          </div>
        </div>
        <input
          id={isDrawer ? "setting-autoAnalyze" : "auto-analyze"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          disabled={!settings.hasKey}
          checked={Boolean(settings.hasKey && settings.autoAnalyze)}
          onChange={onToggle("autoAnalyze")}
        />
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">跳过短视频识别</div>
          <div class="bs-row-desc">短于设定时长的视频直接跳过识别，节省接口额度</div>
        </div>
        <div class="bs-row-actions">
          <div
            id="short-minutes-row"
            class="bs-muted"
            data-muted={String(!settings.shortVideoExempt)}
            style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
          >
            <span style={{ fontSize: "12px", color: "var(--s-sub)" }}>少于</span>
            <input
              id="short-minutes"
              ref={shortMinutesRef}
              type="number"
              class="bs-num"
              min="0"
              max="180"
              step="0.1"
              required
              aria-label="跳过短视频时长（分钟）"
              value={shortMinutesInput}
              onInput={(e) => onShortMinutesInput(e.currentTarget.value)}
              onChange={onNumberChange("shortVideoMinutes", shortMinutesRef, 0, 180)}
            />
            <span style={{ fontSize: "12px", color: "var(--s-sub)" }}>分钟</span>
          </div>
          <input
            id={isDrawer ? "setting-shortVideoExempt" : "short-exempt"}
            type="checkbox"
            role="switch"
            class="bs-switch"
            checked={Boolean(settings.shortVideoExempt)}
            onChange={onToggle("shortVideoExempt")}
          />
        </div>
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">界面外观</div>
          <div class="bs-row-desc">同时应用于设置页与视频面板</div>
        </div>
        <div class="bs-seg" role="group" aria-label="界面外观">
          {THEME_OPTIONS.map(([val, label]) => (
            <button
              key={val}
              id={`theme-${val}`}
              type="button"
              class="bs-seg-btn"
              aria-pressed={(settings.theme || "auto") === val ? "true" : "false"}
              onClick={onThemeChange(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <ShortcutSettingsCard
        isDrawer={isDrawer}
        settings={settings}
        setSettings={setSettings}
        readyRef={readyRef}
        onToggle={onToggle}
        savePatch={savePatch}
        setNoticeState={setNoticeState}
      />
    </section>
  );
}
