import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSettings } from "../../extension/lib/core.js";
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  formatShortcutKbd,
  matchesShortcut,
  normalizeShortcutCombo,
  resolveShortcuts,
  shortcutFromEvent,
} from "../../extension/lib/shortcuts.js";

test("normalizeShortcutCombo canonicalizes modifiers and rejects forbidden browser combos", () => {
  assert.equal(normalizeShortcutCombo("shift+s"), "Shift+S");
  assert.equal(normalizeShortcutCombo("alt + ctrl + k"), "Ctrl+Alt+K");
  assert.equal(normalizeShortcutCombo("enter"), "Enter");
  assert.equal(normalizeShortcutCombo(";"), ";");
  assert.equal(normalizeShortcutCombo(""), "");
  assert.equal(normalizeShortcutCombo("Ctrl+R"), null);
  assert.equal(normalizeShortcutCombo("F5"), null);
  assert.equal(normalizeShortcutCombo("Shift+UnknownKey"), null);
});

test("shortcutFromEvent validates keys, warns on Bilibili native hotkeys, and blocks reserved keys", () => {
  assert.deepEqual(
    shortcutFromEvent({
      key: "S",
      code: "KeyS",
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    }),
    { ok: true, combo: "Shift+S", warning: undefined },
  );

  const biliWarn = shortcutFromEvent({
    key: "f",
    code: "KeyF",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  });
  assert.equal(biliWarn.ok, true);
  assert.equal(biliWarn.combo, "F");
  assert.match(biliWarn.warning, /B 站常用播放热键/);

  const modOnly = shortcutFromEvent({
    key: "Shift",
    code: "ShiftLeft",
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    metaKey: false,
  });
  assert.equal(modOnly.ok, false);

  const space = shortcutFromEvent({
    key: " ",
    code: "Space",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  });
  assert.equal(space.ok, false);
});

test("matchesShortcut supports physical key codes and synthetic key-only events", () => {
  assert.equal(
    matchesShortcut(
      {
        key: "；",
        code: "Semicolon",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      },
      ";",
    ),
    true,
  );
  assert.equal(
    matchesShortcut(
      { key: "Enter", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
      "Enter",
    ),
    true,
  );
  assert.equal(
    matchesShortcut(
      { key: "s", code: "KeyS", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
      "Shift+S",
    ),
    false,
  );
});

test("validateSettings preserves defaults, validates custom shortcut maps, and blocks duplicates", () => {
  const defaults = validateSettings({});
  assert.equal(defaults.shortcutsEnabled, true);
  assert.deepEqual(defaults.shortcuts, DEFAULT_SHORTCUTS);

  const custom = validateSettings({
    shortcutsEnabled: false,
    shortcuts: {
      skip: "alt+k",
      dismiss: "shift+z",
      toggleAutoSkip: "",
      markToggle: "'",
    },
  });
  assert.equal(custom.shortcutsEnabled, false);
  assert.deepEqual(custom.shortcuts, {
    skip: "Alt+K",
    dismiss: "Shift+Z",
    toggleAutoSkip: "",
    markToggle: "'",
  });

  assert.throws(
    () =>
      validateSettings({
        shortcuts: {
          skip: "Shift+S",
          dismiss: "Backspace",
          toggleAutoSkip: "Shift+S",
          markToggle: ";",
        },
      }),
    /重复/,
  );
});

test("format helpers produce readable settings labels and compact notice keycaps", () => {
  assert.equal(formatShortcutDisplay("Shift+S"), "Shift + S");
  assert.equal(formatShortcutDisplay(""), "未绑定");
  assert.equal(formatShortcutKbd("Enter"), "↵");
  assert.equal(formatShortcutKbd("Backspace"), "⌫");
  assert.equal(formatShortcutKbd("Shift+S"), "⇧S");
  assert.equal(formatShortcutKbd("Alt+D"), "⌥D");
  assert.equal(formatShortcutKbd(""), "");
  assert.deepEqual(resolveShortcuts(null), DEFAULT_SHORTCUTS);
});
