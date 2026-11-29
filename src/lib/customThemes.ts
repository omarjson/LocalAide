// Custom themes: create, edit, delete and import themes beyond the
// built-in Dark / Light / System. A theme is a light or dark base plus
// four colors; applying one sets CSS variables on <html> over the base,
// so the whole app follows it. Pure helpers (no runes) so unit tests can
// import them under plain Node.
import type { CustomTheme, CustomThemeColors } from "./api/bindings";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const THEME_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

/** A blank theme to start the editor from. */
export function blankCustomTheme(base: "dark" | "light" = "dark"): CustomTheme {
  return {
    id: `theme_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16)}`,
    name: "",
    base,
    colors:
      base === "dark"
        ? { bg: "#141414", surface: "#212121", text: "#ececec", accent: "#339cff" }
        : { bg: "#f7f7f7", surface: "#ffffff", text: "#0d0d0d", accent: "#0169cc" },
  };
}

/** Validate untrusted theme input; throws a plain Error naming the problem. */
export function validateCustomTheme(input: unknown): CustomTheme {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A theme needs a name, a base and its colors.");
  }
  const value = input as Record<string, unknown>;
  const id =
    typeof value.id === "string" && THEME_ID.test(value.id)
      ? value.id
      : blankCustomTheme().id;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name || name.length > 40) throw new Error("Give the theme a name (up to 40 characters).");
  if (value.base !== "dark" && value.base !== "light") {
    throw new Error("A theme builds on Dark or Light.");
  }
  const colors = (value.colors ?? {}) as Record<string, unknown>;
  const clean: CustomThemeColors = { bg: "", surface: "", text: "", accent: "" };
  for (const key of ["bg", "surface", "text", "accent"] as const) {
    if (!isHexColor(colors[key])) throw new Error(`The ${key} color must be a hex color like #339cff.`);
    clean[key] = colors[key] as string;
  }
  return { id, name, base: value.base, colors: clean };
}

/** Parse an imported themes file: a JSON array of 1–20 valid themes. */
export function parseCustomThemesImport(text: string): CustomTheme[] {
  if (!text.trim()) throw new Error("Paste or choose a themes file first.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 20) {
    throw new Error("A themes file holds 1 to 20 themes.");
  }
  const seen = new Set<string>();
  return parsed.map((entry) => {
    const theme = validateCustomTheme(entry);
    if (seen.has(theme.id)) theme.id = `${theme.id}_${Math.floor(Math.random() * 0xffff).toString(16)}`;
    seen.add(theme.id);
    return theme;
  });
}

/** The CSS variables a custom theme overrides, over its light/dark base. */
export function customThemeCssVars(theme: CustomTheme): Record<string, string> {
  const { bg, surface, text, accent } = theme.colors;
  return {
    "--color-ink-950": bg,
    "--color-ink-900": bg,
    "--color-ink-800": surface,
    "--color-ink-100": text,
    "--color-ink-50": text,
    "--color-ember-500": accent,
    "--color-ember-400": accent,
    "--color-ember-600": accent,
  };
}

const CUSTOM_VARS = Object.keys(customThemeCssVars(blankCustomTheme()));

/** Show a custom theme now (over its base) and remember it for the next launch. */
export function applyCustomTheme(theme: CustomTheme): void {
  document.documentElement.dataset.theme = theme.base;
  document.documentElement.dataset.customTheme = theme.id;
  const style = document.documentElement.style;
  for (const [key, value] of Object.entries(customThemeCssVars(theme))) {
    style.setProperty(key, value);
  }
  try {
    localStorage.setItem("localaide-theme", `custom:${theme.id}`);
  } catch {
    // Storage unavailable; the theme still applies for this session.
  }
}

/** Drop every custom-theme override; the base theme's own rules return. */
export function clearCustomTheme(): void {
  delete document.documentElement.dataset.customTheme;
  const style = document.documentElement.style;
  for (const key of CUSTOM_VARS) style.removeProperty(key);
}
