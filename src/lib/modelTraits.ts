// Per-model traits: the controls beyond effort that a model actually
// supports on LocalAide's backends — temperature and max tokens (every
// OpenAI-compatible body takes them) and the service tier (OpenAI-style
// providers: default / flex / priority). Saved per picker key, so each
// model keeps its own. Pure helpers, so they can be tested.
import type { ModelChoice } from "./api/bindings";

export interface ModelTraits {
  /** null = the chat's own temperature. */
  temperature: number | null;
  /** null = the chat's own max tokens. */
  max_tokens: number | null;
  /** null = auto; the provider decides. */
  service_tier: string | null;
}

export const NO_TRAITS: ModelTraits = { temperature: null, max_tokens: null, service_tier: null };

export const TRAITS_KEY = "localaide-model-traits";

export const TEMPERATURE_OPTIONS: { id: string; label: string; value: number | null }[] = [
  { id: "auto", label: "Auto", value: null },
  { id: "precise", label: "Precise", value: 0.2 },
  { id: "balanced", label: "Balanced", value: 0.7 },
  { id: "creative", label: "Creative", value: 1 },
];

export const MAX_TOKENS_OPTIONS: { id: string; label: string; value: number | null }[] = [
  { id: "auto", label: "Auto", value: null },
  { id: "512", label: "512", value: 512 },
  { id: "1024", label: "1K", value: 1024 },
  { id: "2048", label: "2K", value: 2048 },
  { id: "4096", label: "4K", value: 4096 },
  { id: "8192", label: "8K", value: 8192 },
];

export const SERVICE_TIER_OPTIONS: { id: string; label: string; value: string | null }[] = [
  { id: "auto", label: "Auto", value: null },
  { id: "default", label: "Default", value: "default" },
  { id: "flex", label: "Flex", value: "flex" },
  { id: "priority", label: "Priority", value: "priority" },
];

/** True when at least one trait is set (anything but auto). */
export function anyTraitSet(t: ModelTraits): boolean {
  return t.temperature !== null || t.max_tokens !== null || t.service_tier !== null;
}

function parseOne(raw: unknown): ModelTraits {
  if (!raw || typeof raw !== "object") return { ...NO_TRAITS };
  const value = raw as Record<string, unknown>;
  const temperature = typeof value.temperature === "number" && value.temperature >= 0 && value.temperature <= 2 ? value.temperature : null;
  const maxTokens = typeof value.max_tokens === "number" && value.max_tokens >= 64 && value.max_tokens <= 8192 ? Math.round(value.max_tokens) : null;
  const tier = typeof value.service_tier === "string" && SERVICE_TIER_OPTIONS.some((o) => o.value === value.service_tier) ? value.service_tier : null;
  return { temperature, max_tokens: maxTokens, service_tier: tier };
}

/** Read all saved traits; anything unexpected counts as unset. */
export function loadModelTraits(): Record<string, ModelTraits> {
  try {
    const parsed = JSON.parse(localStorage.getItem(TRAITS_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ModelTraits> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === "string" && key) out[key] = parseOne(value);
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember the traits. Storage failing is not the picker's problem. */
export function saveModelTraits(all: Record<string, ModelTraits>): void {
  try {
    localStorage.setItem(TRAITS_KEY, JSON.stringify(all));
  } catch {
    // Optional; the traits still apply this session.
  }
}

/** The traits saved for one model, or all-auto when none were set. */
export function traitsFor(all: Record<string, ModelTraits>, key: string): ModelTraits {
  return all[key] ?? { ...NO_TRAITS };
}

/** The map after changing one model's traits. */
export function setModelTraits(
  all: Record<string, ModelTraits>,
  key: string,
  patch: Partial<ModelTraits>,
): Record<string, ModelTraits> {
  const next = { ...traitsFor(all, key), ...patch };
  if (!anyTraitSet(next)) {
    const { [key]: _removed, ...rest } = all;
    return rest;
  }
  return { ...all, [key]: next };
}

/** The temperature option id for a saved value, for the picker's buttons. */
export function temperatureOptionId(value: number | null): string {
  return TEMPERATURE_OPTIONS.find((o) => o.value === value)?.id ?? "auto";
}

/** The max-tokens option id for a saved value. */
export function maxTokensOptionId(value: number | null): string {
  return MAX_TOKENS_OPTIONS.find((o) => o.value === value)?.id ?? "auto";
}

/** The service-tier option id for a saved value. */
export function serviceTierOptionId(value: string | null): string {
  return SERVICE_TIER_OPTIONS.find((o) => o.value === value)?.id ?? "auto";
}

/** Whether this model can take a service tier: cloud models only. */
export function supportsServiceTier(m: ModelChoice | null): boolean {
  return !!m && !m.local;
}
