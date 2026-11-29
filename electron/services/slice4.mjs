// Slice 4 validators: the pure, testable half of the new settings
// (beta, custom themes, source control, GoatBot, decision inbox,
// onboarding, snapshots). Each normalizer takes untrusted input and
// either returns a clean value or throws AppError.invalidInput; the IPC
// table merges the result into config.json, so a bad write can never
// corrupt the stored settings.

import { AppError } from "../core/errors.mjs";

const bad = (message) => {
  throw AppError.invalidInput(message);
};

const isObj = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const cleanStr = (value, max) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
};
const boolOf = (value, fallback) => (typeof value === "boolean" ? value : fallback);

/** Beta switches. Defaults match GOAT's DEFAULT_UNIFIED_SETTINGS. */
export const TOOL_CALL_VISIBILITIES = ["showAll", "hideSuccessful", "hideAll", "zen"];

export function normalizeBeta(input, current = {}) {
  const next = isObj(input) ? input : {};
  const visibility = next.tool_call_visibility ?? current.tool_call_visibility ?? "showAll";
  if (!TOOL_CALL_VISIBILITIES.includes(visibility)) bad("Tool-call visibility must be Show all, Hide successful, Hide all or Zen.");
  return {
    working_shelf: boolOf(next.working_shelf, current.working_shelf ?? false),
    tool_call_visibility: visibility,
    guest_links_enabled: boolOf(next.guest_links_enabled, current.guest_links_enabled ?? false),
  };
}

/** Snapshot capture settings: enabled + the global shortcut accelerator. */
export function normalizeSnapshotSettings(input, current = {}) {
  const next = isObj(input) ? input : {};
  const shortcut = next.shortcut === undefined ? (current.shortcut ?? "CommandOrControl+Shift+S") : next.shortcut;
  if (typeof shortcut !== "string" || !shortcut.trim() || shortcut.length > 60) {
    bad("The snapshot shortcut needs to be a key combination, like CommandOrControl+Shift+S.");
  }
  return {
    enabled: boolOf(next.enabled, current.enabled ?? true),
    shortcut: shortcut.trim(),
  };
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const THEME_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One custom theme: a name, a light/dark base, and four colors. */
export function validateCustomTheme(input) {
  if (!isObj(input)) bad("A theme needs a name, a base and its colors.");
  const id = typeof input.id === "string" && THEME_ID.test(input.id)
    ? input.id
    : `theme_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16)}`;
  const name = cleanStr(input.name, 40);
  if (!name) bad("Give the theme a name (up to 40 characters).");
  if (input.base !== "dark" && input.base !== "light") bad("A theme builds on Dark or Light.");
  const colors = isObj(input.colors) ? input.colors : {};
  for (const key of ["bg", "surface", "text", "accent"]) {
    if (typeof colors[key] !== "string" || !HEX_COLOR.test(colors[key])) {
      bad(`The ${key} color must be a hex color like #339cff.`);
    }
  }
  return { id, name, base: input.base, colors: { bg: colors.bg, surface: colors.surface, text: colors.text, accent: colors.accent } };
}

/** Imported themes: a JSON array of themes, at most 20, each validated. */
export function parseCustomThemesImport(text) {
  if (typeof text !== "string" || !text.trim()) bad("Paste or choose a themes file first.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    bad("That file is not valid JSON.");
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 20) {
    bad("A themes file holds 1 to 20 themes.");
  }
  const seen = new Set();
  return parsed.map((entry) => {
    const theme = validateCustomTheme(entry);
    if (seen.has(theme.id)) theme.id = `${theme.id}_${Math.floor(Math.random() * 0xffff).toString(16)}`;
    seen.add(theme.id);
    return theme;
  });
}

/** A theme id the settings_theme command may store: dark, light, system, or custom:<id>. */
export function validThemeValue(value, customThemes = []) {
  if (value === "dark" || value === "light" || value === "system" || value === null) return value;
  if (typeof value === "string" && value.startsWith("custom:")) {
    const id = value.slice("custom:".length);
    if (THEME_ID.test(id) && customThemes.some((t) => t.id === id)) return value;
  }
  return null;
}

export const SOURCE_CONTROL_PROVIDERS = ["github", "gitlab", "bitbucket", "azure", "forgejo", "gitcafe", "cursor-origin"];

/** One source-control host account. Stored only — slice 8 connects them. */
export function validateSourceControlHost(input) {
  if (!isObj(input)) bad("A host needs a provider and a label.");
  if (!SOURCE_CONTROL_PROVIDERS.includes(input.provider)) bad("Pick a host: GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo, GitCafe or Cursor.");
  const label = cleanStr(input.label, 80);
  if (!label) bad("Give the host a label (up to 80 characters).");
  const baseUrl = input.base_url === undefined || input.base_url === null || input.base_url === ""
    ? null
    : cleanStr(input.base_url, 200);
  if (input.base_url && !baseUrl) bad("The host address is too long.");
  if (baseUrl && !/^https?:\/\/[^/\s]+/.test(baseUrl)) bad("The host address must start with http:// or https://.");
  const username = input.username === undefined || input.username === null || input.username === ""
    ? null
    : cleanStr(input.username, 120);
  const token = typeof input.token === "string" && input.token.length <= 500 ? input.token : "";
  const id = typeof input.id === "string" && THEME_ID.test(input.id)
    ? input.id
    : `host_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16)}`;
  return { id, provider: input.provider, label, base_url: baseUrl, username, token };
}

export function normalizeSourceControl(input, current = {}) {
  const next = isObj(input) ? input : {};
  const hosts = Array.isArray(next.hosts) ? next.hosts : (current.hosts ?? []);
  if (hosts.length > 20) bad("Keep at most 20 source-control hosts.");
  return { hosts: hosts.map((h) => validateSourceControlHost(h)) };
}

/** GoatBot settings. The bot itself lands in slice 6; this is its stored config.
 *  Slack bindings (slice 8) name a channel + a bot; live delivery stays off
 *  until a Slack app + bot token exists, so `live` is always false here. */
export function normalizeGoatBot(input, current = {}) {
  const next = isObj(input) ? input : {};
  const model = next.model === undefined ? (current.model ?? null) : next.model;
  if (model !== null && (typeof model !== "string" || !model.trim() || model.length > 200)) {
    bad("The bot model must be a model id, or empty for the chat model.");
  }
  const status = next.status_message === undefined ? (current.status_message ?? "") : next.status_message;
  if (typeof status !== "string" || status.length > 140) bad("The bot status fits in 140 characters.");
  const slack = next.slack_bindings === undefined
    ? (current.slack_bindings ?? [])
    : next.slack_bindings;
  if (!Array.isArray(slack) || slack.length > 50) bad("Keep at most 50 Slack bindings.");
  const slackBindings = slack.map((b) => {
    if (!isObj(b)) bad("A Slack binding needs a channel and a bot.");
    const channelId = cleanStr(b.channel_id, 64);
    if (!channelId || !/^[A-Za-z0-9_-]{1,64}$/.test(channelId)) bad("The Slack channel id looks like C0123456789 (letters, digits, _ and -).");
    const botId = cleanStr(b.bot_id, 80);
    if (!botId) bad("Pick the bot this channel talks to.");
    return {
      id: typeof b.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.id)
        ? b.id
        : `slack_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16)}`,
      channel_id: channelId,
      channel_name: cleanStr(b.channel_name, 80),
      bot_id: botId,
      enabled: boolOf(b.enabled, true),
      live: false,
    };
  });
  return {
    enabled: boolOf(next.enabled, current.enabled ?? false),
    model: model === null ? null : model.trim(),
    status_message: status,
    alert_on_mention: boolOf(next.alert_on_mention, current.alert_on_mention ?? true),
    alert_on_error: boolOf(next.alert_on_error, current.alert_on_error ?? true),
    slack_bindings: slackBindings,
  };
}

/** Decision-inbox routing/notification prefs. The inbox lands in slice 8. */
export function normalizeDecisionInbox(input, current = {}) {
  const next = isObj(input) ? input : {};
  const route = next.route_to ?? current.route_to ?? "chat";
  if (route !== "chat" && route !== "notifications") bad("Decisions route to the chat or to notifications.");
  const time = (value, fallback) => {
    if (value === undefined || value === null) return fallback;
    return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : bad("Quiet hours use 24-hour times like 22:00.");
  };
  return {
    notify_on_question: boolOf(next.notify_on_question, current.notify_on_question ?? true),
    notify_on_deadline: boolOf(next.notify_on_deadline, current.notify_on_deadline ?? true),
    route_to: route,
    quiet_hours: boolOf(next.quiet_hours, current.quiet_hours ?? false),
    quiet_start: time(next.quiet_start, current.quiet_start ?? "22:00"),
    quiet_end: time(next.quiet_end, current.quiet_end ?? "08:00"),
  };
}

/** Onboarding choices. There is no telemetry to consent to: the record
 *  says so, and the choice is whether the user has seen that fact. */
export function normalizeOnboarding(input, current = {}) {
  const next = isObj(input) ? input : {};
  const consent = next.telemetry_consent ?? current.telemetry_consent ?? null;
  if (consent !== null && consent !== "acknowledged") bad("Telemetry consent is either recorded or not.");
  const sharing = next.memory_sharing ?? current.memory_sharing ?? "local-only";
  if (sharing !== "local-only" && sharing !== "off") bad("Memory is local-only, or off.");
  return { telemetry_consent: consent, memory_sharing: sharing };
}
