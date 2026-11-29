// The live beta store, shared by Settings, the sidebar (working shelf),
// the transcript (tool-call visibility) and Share (guest links). Loads
// once at startup from App.svelte; until then the defaults stand.
import { api } from "./api/client";
import { DEFAULT_BETA, normalizeBetaSettings } from "./betaSettings";
import type { BetaSettings } from "./api/bindings";

export const beta = $state<{ settings: BetaSettings; loaded: boolean }>({
  settings: DEFAULT_BETA,
  loaded: false,
});

export async function loadBeta(): Promise<void> {
  try {
    beta.settings = normalizeBetaSettings(await api.getBeta());
  } catch {
    // The backend is unreachable or the value is stale: the defaults
    // stand, and Settings shows them until a save succeeds.
    beta.settings = DEFAULT_BETA;
  } finally {
    beta.loaded = true;
  }
}

export async function saveBeta(patch: Partial<BetaSettings>): Promise<void> {
  beta.settings = normalizeBetaSettings(await api.setBeta(patch));
}
