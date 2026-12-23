export type ShortcutAction = "skip" | "dismiss" | "toggleAutoSkip" | "markToggle";

export type ShortcutMap = Record<ShortcutAction, string>;

export interface ShortcutActionMeta {
  readonly id: ShortcutAction;
  readonly label: string;
  readonly desc: string;
  readonly defaultKey: string;
}

export const SHORTCUT_ACTIONS: readonly ShortcutActionMeta[] = Object.freeze([
  {
    id: "skip",
    label: "跳过当前广告",
    desc: "处于已识别广告段内时立即跳过，非广告段不拦截",
    defaultKey: "Enter",
  },
  {
    id: "dismiss",
    label: "不是广告",
    desc: "刚跳过后标为非广告并跳回（提示条消失后仍有效），段内直接取消标记",
    defaultKey: "Backspace",
  },
  {
    id: "toggleAutoSkip",
    label: "切换自动跳过",
    desc: "一键开启或暂停自动跳过广告，无需打开右侧抽屉",
    defaultKey: "Shift+S",
  },
  {
    id: "markToggle",
    label: "标记广告起止点",
    desc: "快速打点标记广告开始与结束时间",
    defaultKey: ";",
  },
]);

export const DEFAULT_SHORTCUTS: Readonly<ShortcutMap> = Object.freeze({
  skip: "Enter",
  dismiss: "Backspace",
  toggleAutoSkip: "Shift+S",
  markToggle: ";",
});

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

const CODE_TO_KEY: Readonly<Record<string, string>> = Object.freeze({
  Enter: "Enter",
  NumpadEnter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
});

const NAMED_KEYS: Readonly<Record<string, string>> = Object.freeze({
  enter: "Enter",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
});

const ALLOWED_PUNCTUATION = new Set([";", "'", "[", "]", "\\", ",", ".", "/", "-", "=", "`"]);

const FORBIDDEN_UNMODIFIED = new Set([
  "Escape",
  "Tab",
  " ",
  "Space",
  "Spacebar",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

const FORBIDDEN_COMBOS = new Set([
  "F5",
  "F11",
  "F12",
  "Ctrl+R",
  "Ctrl+W",
  "Ctrl+T",
  "Ctrl+N",
  "Ctrl+L",
  "Ctrl+C",
  "Ctrl+V",
  "Ctrl+X",
  "Ctrl+A",
  "Ctrl+F",
  "Ctrl+P",
  "Ctrl+S",
  "Meta+R",
  "Meta+W",
  "Meta+T",
  "Meta+N",
  "Meta+L",
  "Meta+C",
  "Meta+V",
  "Meta+X",
  "Meta+A",
  "Meta+F",
  "Meta+P",
  "Meta+S",
]);

const BILIBILI_NATIVE_KEYS = new Set(["F", "W", "T", "D", "M", "Q", "E", "R", "L", "[", "]"]);

const KBD_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  Enter: "↵",
  Backspace: "⌫",
  Delete: "Del",
  Insert: "Ins",
  PageUp: "PgUp",
  PageDown: "PgDn",
});

const MOD_KBD_PREFIX: Readonly<Record<string, string>> = Object.freeze({
  Ctrl: "^",
  Alt: "⌥",
  Shift: "⇧",
  Meta: "⌘",
});

function normalizeMainKeyToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (NAMED_KEYS[lower]) {
    return NAMED_KEYS[lower];
  }
  if (/^f(?:[1-9]|1[0-2])$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[a-z]$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[0-9]$/.test(trimmed)) {
    return trimmed;
  }
  if (ALLOWED_PUNCTUATION.has(trimmed)) {
    return trimmed;
  }
  return null;
}

function keyTokenFromCode(code: string): string | null {
  if (!code) {
    return null;
  }
  if (CODE_TO_KEY[code]) {
    return CODE_TO_KEY[code];
  }
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) {
    return code;
  }
  return null;
}

function formatComboParts(modifiers: Set<string>, mainKey: string): string {
  const ordered = MODIFIER_ORDER.filter((mod) => modifiers.has(mod));
  return ordered.length ? `${ordered.join("+")}+${mainKey}` : mainKey;
}

const MODIFIER_ALIASES: Readonly<Record<string, (typeof MODIFIER_ORDER)[number]>> = Object.freeze({
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
});

function parseModifierTokens(tokens: string[]): Set<string> | null {
  const modifiers = new Set<string>();
  for (const part of tokens) {
    const resolved = MODIFIER_ALIASES[part.toLowerCase()];
    if (!resolved) {
      return null;
    }
    modifiers.add(resolved);
  }
  return modifiers;
}

export function normalizeShortcutCombo(raw: unknown): string | null {
  if (raw === "" || raw === null || raw === undefined) {
    return "";
  }
  if (typeof raw !== "string") {
    return null;
  }
  const text = raw.trim();
  if (!text) {
    return "";
  }
  const parts = text.split("+").map((part) => part.trim());
  if (parts.some((part) => !part)) {
    return null;
  }
  const mainRaw = parts.pop() as string;
  const modifiers = parseModifierTokens(parts);
  const mainKey = modifiers ? normalizeMainKeyToken(mainRaw) : null;
  if (!modifiers || !mainKey) {
    return null;
  }
  const combo = formatComboParts(modifiers, mainKey);
  return FORBIDDEN_COMBOS.has(combo) ? null : combo;
}

function modifiersFromEvent(
  event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): Set<string> {
  const mods = new Set<string>();
  if (event.ctrlKey) {
    mods.add("Ctrl");
  }
  if (event.altKey) {
    mods.add("Alt");
  }
  if (event.shiftKey) {
    mods.add("Shift");
  }
  if (event.metaKey) {
    mods.add("Meta");
  }
  return mods;
}

export type ShortcutCaptureResult =
  { ok: true; combo: string; warning?: string } | { ok: false; reason: string };

export function shortcutFromEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): ShortcutCaptureResult {
  if (MODIFIER_KEYS.has(event.key)) {
    return { ok: false, reason: "请配合普通按键一起按下" };
  }
  const mods = modifiersFromEvent(event);
  if (mods.size === 0 && FORBIDDEN_UNMODIFIED.has(event.key)) {
    return { ok: false, reason: "该按键保留给播放器或页面导航，无法绑定" };
  }
  const mainKey = keyTokenFromCode(event.code || "") || normalizeMainKeyToken(event.key || "");
  if (!mainKey) {
    return { ok: false, reason: "暂不支持该按键，请换用字母、数字、常用符号或 Enter / Backspace" };
  }
  const combo = formatComboParts(mods, mainKey);
  if (FORBIDDEN_COMBOS.has(combo)) {
    return { ok: false, reason: `${formatShortcutDisplay(combo)} 为浏览器保留快捷键，无法绑定` };
  }
  const warning =
    mods.size === 0 && BILIBILI_NATIVE_KEYS.has(mainKey)
      ? `${mainKey} 为 B 站常用播放热键，可能会产生冲突`
      : undefined;
  return { ok: true, combo, warning };
}

export function matchesShortcut(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  combo: string,
): boolean {
  if (!combo) {
    return false;
  }
  const mainKey = keyTokenFromCode(event.code || "") || normalizeMainKeyToken(event.key || "");
  if (!mainKey) {
    return false;
  }
  const actual = formatComboParts(modifiersFromEvent(event), mainKey);
  return actual === combo;
}

export function resolveShortcuts(
  settings?: { shortcuts?: Partial<Record<ShortcutAction, string>> } | null,
): ShortcutMap {
  const raw = settings?.shortcuts;
  const resolved: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  if (!raw || typeof raw !== "object") {
    return resolved;
  }
  for (const action of SHORTCUT_ACTIONS) {
    if (Object.hasOwn(raw, action.id)) {
      const normalized = normalizeShortcutCombo(raw[action.id]);
      if (normalized !== null) {
        resolved[action.id] = normalized;
      }
    }
  }
  return resolved;
}

export function validateShortcutSettings(
  input: unknown,
  check: (condition: unknown, message: string) => void,
): ShortcutMap {
  if (input === undefined || input === null) {
    return { ...DEFAULT_SHORTCUTS };
  }
  check(typeof input === "object" && !Array.isArray(input), "快捷键配置格式异常。");
  const record = input as Record<string, unknown>;
  const result: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  const used = new Map<string, string>();
  for (const action of SHORTCUT_ACTIONS) {
    const raw = Object.hasOwn(record, action.id) ? record[action.id] : action.defaultKey;
    const normalized = normalizeShortcutCombo(raw);
    check(normalized !== null, `「${action.label}」快捷键格式无效或为系统保留键。`);
    const combo = normalized as string;
    if (combo) {
      const conflictLabel = used.get(combo);
      check(!conflictLabel, `快捷键 ${formatShortcutDisplay(combo)} 与「${conflictLabel}」重复。`);
      used.set(combo, action.label);
    }
    result[action.id] = combo;
  }
  return result;
}

export function formatShortcutDisplay(combo: string): string {
  if (!combo) {
    return "未绑定";
  }
  return combo.split("+").join(" + ");
}

export function formatShortcutKbd(combo: string): string {
  if (!combo) {
    return "";
  }
  const parts = combo.split("+");
  const main = parts.pop() as string;
  const mainLabel = KBD_SYMBOLS[main] || main;
  if (!parts.length) {
    return mainLabel;
  }
  return `${parts.map((mod) => MOD_KBD_PREFIX[mod] || `${mod}+`).join("")}${mainLabel}`;
}
