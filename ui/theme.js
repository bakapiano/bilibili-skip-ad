// Shared Light/Dark/Auto theme resolution for Settings, Popup and Player Drawer.
export function resolveTheme(pref = "auto", win = globalThis) {
  if (pref === "light" || pref === "dark") {
    return pref;
  }
  try {
    const mq = win?.matchMedia?.("(prefers-color-scheme: light)");
    if (mq && typeof mq.matches === "boolean") {
      return mq.matches ? "light" : "dark";
    }
  } catch {
    // Fall back to dark in environments without matchMedia.
  }
  return "dark";
}

export function applyThemeAttr(target, pref = "auto", win = globalThis) {
  if (!target) {
    return "dark";
  }
  const resolved = resolveTheme(pref, win);
  target.dataset.theme = resolved;
  return resolved;
}

export function watchSystemTheme(onChange, win = globalThis) {
  const mq = win?.matchMedia?.("(prefers-color-scheme: light)");
  if (!mq || typeof mq.addEventListener !== "function") {
    return () => {};
  }
  const handler = () => onChange(mq.matches ? "light" : "dark");
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
