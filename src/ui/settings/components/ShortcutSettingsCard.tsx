import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  formatShortcutDisplay,
  resolveShortcuts,
  shortcutFromEvent,
  type ShortcutAction,
  type ShortcutMap,
} from "../../../core/shortcuts.js";
import type { SettingsModel } from "../../types";
import type { SavePatchFn } from "../hooks/useSettingsState";

export interface ShortcutSettingsCardProps {
  isDrawer: boolean;
  settings: SettingsModel;
  setSettings: (updater: (prev: SettingsModel) => SettingsModel) => void;
  readyRef: { current: boolean };
  onToggle: (field: string) => (event: Event) => void;
  savePatch: SavePatchFn;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

function isDefaultShortcuts(map: ShortcutMap): boolean {
  return SHORTCUT_ACTIONS.every((action) => map[action.id] === DEFAULT_SHORTCUTS[action.id]);
}

function findConflictLabel(
  map: ShortcutMap,
  targetAction: ShortcutAction,
  combo: string,
): string | null {
  if (!combo) {
    return null;
  }
  const conflict = SHORTCUT_ACTIONS.find(
    (item) => item.id !== targetAction && map[item.id] === combo,
  );
  return conflict ? conflict.label : null;
}

const STANDALONE_MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);

function useShortcutRecorder(params: {
  recordingId: ShortcutAction | null;
  setRecordingId: (id: ShortcutAction | null) => void;
  blockRef: { current: HTMLDivElement | null };
  recordingBtnRef: { current: HTMLButtonElement | null };
  shortcuts: ShortcutMap;
  commitShortcuts: (next: ShortcutMap) => void;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}): void {
  const latestRef = useRef(params);
  latestRef.current = params;

  useLayoutEffect(() => {
    if (!params.recordingId) {
      return;
    }
    const doc = latestRef.current.blockRef.current?.ownerDocument || document;
    const onCaptureKeyDown = (rawEvent: KeyboardEvent): void => {
      const cur = latestRef.current;
      if (!cur.recordingId) {
        return;
      }
      rawEvent.preventDefault();
      rawEvent.stopImmediatePropagation?.();
      rawEvent.stopPropagation();
      if (!rawEvent.isTrusted) {
        return;
      }
      if (rawEvent.key === "Escape") {
        cur.setRecordingId(null);
        cur.recordingBtnRef.current?.blur?.();
        return;
      }
      // Wait silently while the user holds a modifier key before pressing the main key.
      if (STANDALONE_MODIFIERS.has(rawEvent.key)) {
        return;
      }
      const result = shortcutFromEvent(rawEvent);
      if (!result.ok) {
        cur.setNoticeState({ text: result.reason, error: true });
        return;
      }
      const conflict = findConflictLabel(cur.shortcuts, cur.recordingId, result.combo);
      if (conflict) {
        cur.setNoticeState({
          text: `快捷键 ${formatShortcutDisplay(result.combo)} 已被「${conflict}」占用`,
          error: true,
        });
        return;
      }
      const targetAction = cur.recordingId;
      cur.setRecordingId(null);
      cur.recordingBtnRef.current?.blur?.();
      cur.commitShortcuts({ ...cur.shortcuts, [targetAction]: result.combo });
      if (result.warning) {
        cur.setNoticeState({ text: result.warning, error: false });
      }
    };
    doc.addEventListener("keydown", onCaptureKeyDown, true);
    return () => {
      doc.removeEventListener("keydown", onCaptureKeyDown, true);
    };
  }, [params.recordingId]);
}

export function ShortcutSettingsCard({
  isDrawer,
  settings,
  setSettings,
  readyRef,
  onToggle,
  savePatch,
  setNoticeState,
}: ShortcutSettingsCardProps): JSX.Element {
  const [recordingId, setRecordingId] = useState<ShortcutAction | null>(null);
  const blockRef = useRef<HTMLDivElement>(null);
  const recordingBtnRef = useRef<HTMLButtonElement | null>(null);
  const enabled = settings.shortcutsEnabled !== false;
  const shortcuts = resolveShortcuts(settings);
  const atDefault = isDefaultShortcuts(shortcuts);

  const commitShortcuts = (nextMap: ShortcutMap): void => {
    setSettings((prev) => ({ ...prev, shortcuts: nextMap }));
    void savePatch("shortcuts", async () => ({ settings: { shortcuts: nextMap } }));
  };

  useShortcutRecorder({
    recordingId,
    setRecordingId,
    blockRef,
    recordingBtnRef,
    shortcuts,
    commitShortcuts,
    setNoticeState,
  });

  const handleClear = (actionId: ShortcutAction) => (event: Event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setRecordingId(null);
    commitShortcuts({ ...shortcuts, [actionId]: "" });
  };

  const handleReset = (event: Event) => {
    if (!event.isTrusted || !readyRef.current) {
      return;
    }
    setRecordingId(null);
    commitShortcuts({ ...DEFAULT_SHORTCUTS });
    setNoticeState({ text: "已恢复默认快捷键", error: false });
  };

  return (
    <div id="shortcuts-card" ref={blockRef} class="bs-shortcut-block">
      <div class="bs-row bs-shortcut-head">
        <div class="bs-row-text">
          <div class="bs-row-title">播放器快捷键</div>
          <div class="bs-row-desc">点击右侧按键即可录制自定义组合键，输入框内自动屏蔽</div>
        </div>
        <div class="bs-row-actions">
          <button
            id="reset-shortcuts"
            type="button"
            class="bs-btn bs-btn-sm bs-btn-ghost"
            disabled={!enabled || atDefault}
            onClick={handleReset}
          >
            恢复默认
          </button>
          <input
            id={isDrawer ? "setting-shortcutsEnabled" : "shortcuts-enabled"}
            type="checkbox"
            role="switch"
            class="bs-switch"
            checked={enabled}
            onChange={(event) => {
              setRecordingId(null);
              onToggle("shortcutsEnabled")(event);
            }}
          />
        </div>
      </div>

      <div class="bs-shortcut-list bs-muted" data-muted={String(!enabled)}>
        {SHORTCUT_ACTIONS.map((action) => {
          const combo = shortcuts[action.id];
          const isRecording = recordingId === action.id;
          return (
            <div key={action.id} class="bs-shortcut-row">
              <div class="bs-row-text">
                <div class="bs-shortcut-label">{action.label}</div>
                <div class="bs-row-desc">{action.desc}</div>
              </div>
              <div class="bs-shortcut-controls">
                <button
                  id={`shortcut-${action.id}`}
                  type="button"
                  class="bs-shortcut-key"
                  disabled={!enabled}
                  data-recording={String(isRecording)}
                  data-shortcut-recording={isRecording ? "true" : undefined}
                  data-empty={String(!combo)}
                  aria-label={`${action.label}快捷键：${isRecording ? "等待按键输入" : formatShortcutDisplay(combo)}`}
                  title={isRecording ? "按 Esc 取消录制" : "点击录制快捷键"}
                  onClick={(event) => {
                    if (!event.isTrusted || !readyRef.current || !enabled) {
                      return;
                    }
                    const btn = event.currentTarget as HTMLButtonElement;
                    if (isRecording) {
                      setRecordingId(null);
                      btn.blur?.();
                    } else {
                      recordingBtnRef.current = btn;
                      btn.focus?.();
                      setRecordingId(action.id);
                    }
                  }}
                  onBlur={() => {
                    if (isRecording) {
                      setRecordingId(null);
                    }
                  }}
                >
                  {isRecording ? "请按快捷键…" : formatShortcutDisplay(combo)}
                </button>
                <button
                  id={`shortcut-clear-${action.id}`}
                  type="button"
                  class="bs-shortcut-clear"
                  disabled={!enabled}
                  hidden={!combo || isRecording}
                  aria-label={`清空${action.label}快捷键`}
                  title="清空（禁用此快捷键）"
                  onClick={handleClear(action.id)}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
