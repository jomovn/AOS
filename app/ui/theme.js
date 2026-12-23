// V1.19: quản lý giao diện Tối / Sáng / Theo máy (lưu localStorage, theo dõi prefers-color-scheme).
export const THEME_STORAGE_KEY = "ao-theme-v1";
export const THEME_MEDIA_QUERY = "(prefers-color-scheme: light)";
export const THEME_MODES = Object.freeze(["dark", "light", "system"]);
export const THEME_LABELS = Object.freeze({
  dark: "Tối",
  light: "Sáng",
  system: "Theo máy",
});

export function normalizeThemeMode(value) {
  return value === "light" || value === "dark" || value === "system" ? value : "dark";
}

export function resolveTheme(mode, { systemLight = false } = {}) {
  const norm = normalizeThemeMode(mode);
  if (norm === "light") return "light";
  if (norm === "system") return systemLight ? "light" : "dark";
  return "dark";
}

function defaultStorage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readThemeMode(storage = defaultStorage()) {
  try {
    return normalizeThemeMode(storage?.getItem?.(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}

export function applyTheme(theme, doc = globalThis.document) {
  const resolved = theme === "light" ? "light" : "dark";
  const root = doc?.documentElement;
  if (!root) return resolved;
  if (root.dataset) root.dataset.theme = resolved;
  root.setAttribute?.("data-theme", resolved);
  return resolved;
}

export function createThemeController({
  storage = defaultStorage(),
  doc = globalThis.document,
  media = (query) => (typeof matchMedia === "function" ? matchMedia(query) : null),
} = {}) {
  let mode = readThemeMode(storage);
  let mql = null;
  let started = false;
  let lastResolved = "dark";
  const listeners = new Set();

  const isSystemLight = () => Boolean((mql ?? media?.(THEME_MEDIA_QUERY))?.matches);

  const sync = ({ notify = false } = {}) => {
    lastResolved = applyTheme(resolveTheme(mode, { systemLight: isSystemLight() }), doc);
    if (notify) {
      for (const fn of listeners) fn({ mode, resolved: lastResolved });
    }
    return lastResolved;
  };

  const onMediaChange = () => {
    if (mode === "system") sync({ notify: true });
  };

  return {
    start() {
      if (!started) {
        started = true;
        mql = media?.(THEME_MEDIA_QUERY) ?? null;
        mql?.addEventListener?.("change", onMediaChange);
      }
      return sync();
    },
    stop() {
      if (!started) return;
      started = false;
      mql?.removeEventListener?.("change", onMediaChange);
      mql = null;
    },
    getMode: () => mode,
    getResolved: () => lastResolved,
    setMode(next) {
      mode = normalizeThemeMode(next);
      try { storage?.setItem?.(THEME_STORAGE_KEY, mode); } catch { /* trình duyệt khóa bộ nhớ cục bộ */ }
      const resolved = sync({ notify: true });
      return { mode, resolved };
    },
    subscribe(fn) {
      if (typeof fn !== "function") return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
