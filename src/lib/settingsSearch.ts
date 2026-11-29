// Settings search: every settings row registers a searchable id here, so
// the search box finds rows, not just sections. A result jumps to its
// section and scrolls to the row (`id="setting-<id>"` in the markup).
// Pure helpers, so unit tests can import them under plain Node.
import type { SettingsSectionId } from "./nav.svelte";

export interface SettingsSearchItem {
  id: string;
  title: string;
  keywords: string;
  section: SettingsSectionId;
}

export const SETTINGS_INDEX: SettingsSearchItem[] = [
  // General
  { id: "theme", title: "Theme", keywords: "theme dark light system appearance color", section: "general" },
  { id: "custom-themes", title: "Custom themes", keywords: "theme editor import custom create edit colors", section: "general" },
  { id: "accent", title: "Accent", keywords: "accent color blue links focus", section: "general" },
  { id: "font", title: "Font", keywords: "font typeface serif mono text", section: "general" },
  { id: "density", title: "Density", keywords: "density spacing compact comfortable", section: "general" },
  { id: "interface-scale", title: "Interface scale", keywords: "scale zoom size bigger smaller interface ui", section: "general" },
  { id: "notifications", title: "Notifications", keywords: "notifications alerts sound", section: "general" },
  { id: "model-engine", title: "Model engine", keywords: "engine llama download processor gpu", section: "general" },
  { id: "model-memory", title: "Memory for models", keywords: "memory ram models budget", section: "general" },
  { id: "conversation-memory", title: "Conversation memory", keywords: "context tokens window memory chat length", section: "general" },
  { id: "compact-prompt", title: "Use Compact Prompt", keywords: "compact prompt shorter instructions local", section: "general" },
  { id: "engine-flags", title: "Engine flags", keywords: "engine flags gpu layers threads flash attention cache", section: "general" },
  { id: "online-providers", title: "Online providers", keywords: "online providers cloud api key", section: "general" },
  // Beta
  { id: "beta", title: "Beta", keywords: "beta experimental new design working shelf tool calls guest links", section: "beta" },
  { id: "working-shelf", title: "Working shelf", keywords: "working shelf priority sidebar active threads running", section: "beta" },
  { id: "tool-call-visibility", title: "Tool-call visibility", keywords: "tool calls transcript show hide zen agent work", section: "beta" },
  { id: "guest-links", title: "Guest links", keywords: "guest links share thread watch live approve", section: "beta" },
  // Snapshots
  { id: "snapshots", title: "Snapshots", keywords: "snapshot screenshot capture screen attach thread shortcut", section: "snapshots" },
  // Projects
  { id: "projects", title: "Projects", keywords: "project folder defaults model effort system prompt per-project scope", section: "projects" },
  // Archived threads
  { id: "archived-threads", title: "Archived threads", keywords: "archived threads restore delete archive hidden chats", section: "archived" },
  // Source control
  { id: "source-control", title: "Source control", keywords: "source control git github gitlab bitbucket hosts accounts commit review", section: "sourcecontrol" },
  // GoatBot
  { id: "goatbot", title: "GoatBot", keywords: "goatbot bot model status alerts mention", section: "goatbot" },
  // Decision inbox
  { id: "decision-inbox", title: "Decision inbox", keywords: "decision inbox questions deadline notify route quiet hours", section: "decisions" },
  // Scheduled tasks
  { id: "scheduled-tasks", title: "Scheduled tasks", keywords: "scheduled tasks automations prompt run schedule daily hourly", section: "scheduled" },
  // Online providers
  { id: "add-provider", title: "Add a provider", keywords: "provider add cloud openai kilo remote key", section: "online" },
  { id: "coding-agents", title: "Coding agents", keywords: "coding agents claude codex cursor pi grok muse fx devin antigravity acp cli driver", section: "codingagents" },
  { id: "custom-acp-agents", title: "Custom ACP agents", keywords: "custom acp agent register command args models", section: "codingagents" },
  { id: "cloud-models", title: "Chat can use online models", keywords: "online allowed cloud models switch", section: "online" },
  // Tools and MCP
  { id: "mcp-servers", title: "MCP servers", keywords: "mcp tools servers commands allow deny permissions", section: "tools" },
  { id: "agents", title: "Agents", keywords: "agents autonomous plan mode approval opencode", section: "tools" },
  { id: "approval-timers", title: "Approval timers", keywords: "approval timer countdown auto-accept terminal plan", section: "tools" },
  // Web search
  { id: "web-search", title: "Web search", keywords: "web search internet duckduckgo brave exa firecrawl results", section: "web" },
  // Voice
  { id: "voice", title: "Voice", keywords: "voice speech microphone dictation speak talk listen tts stt whisper", section: "voice" },
  // Share
  { id: "share", title: "Share my assistant", keywords: "share link token invite friend publish assistant tunnel", section: "share" },
  { id: "share-clients", title: "Authorized clients", keywords: "authorized clients tokens scopes permissions revoke read chat write", section: "share" },
  // Integrations
  { id: "integrations", title: "Integrations", keywords: "integrations opencode bridge connect ide agent browser computer use", section: "integrations" },
  // Privacy & files
  { id: "privacy", title: "Privacy & files", keywords: "privacy files folders workspace safe data delete forget local", section: "privacy" },
  { id: "onboarding-choices", title: "Onboarding choices", keywords: "telemetry consent memory sharing chatgpt codex import privacy choices", section: "privacy" },
  { id: "no-tracking", title: "No tracking", keywords: "tracking analytics crash reports telemetry", section: "privacy" },
  // Backups
  { id: "backups", title: "Backups", keywords: "backup restore export import encrypted passphrase", section: "backups" },
  // Activity
  { id: "activity-log", title: "Activity log", keywords: "activity log logs file actions audit", section: "activity" },
  // Developer
  { id: "developer-mode", title: "Developer mode", keywords: "developer experimental flags modules request log", section: "developer" },
  { id: "keybindings", title: "Keyboard shortcuts", keywords: "keyboard shortcuts keybindings keys commands", section: "developer" },
  // About
  { id: "about", title: "About", keywords: "about version update check release license credits changelog", section: "about" },
  { id: "diagnostics", title: "Diagnostics", keywords: "diagnostics doctor health logs performance system", section: "about" },
];

/** Rows matching every word of the query, title matches first. */
export function searchSettings(query: string, limit = 8): SettingsSearchItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const scored = SETTINGS_INDEX.map((item) => {
    const haystack = `${item.title} ${item.keywords}`.toLowerCase();
    const title = item.title.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (title.includes(token)) score += 2;
      else if (haystack.includes(token)) score += 1;
      else return null;
    }
    return { item, score };
  }).filter((entry): entry is { item: SettingsSearchItem; score: number } => entry !== null);
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((entry) => entry.item);
}
