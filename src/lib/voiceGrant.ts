// Voice consent / grant (slice 7, GOAT `speech/voiceConsent.ts`).
// One grant for this computer — LocalAide has a single environment, so the
// "per-environment" grant is one record in localStorage. Three states:
//
//   none     — never asked (or never granted): the mic button asks first.
//   granted  — the user allowed the microphone: recording just works.
//   revoked  — the user revoked it, or the browser refused the mic: voice
//              input stays disabled with the reason, until they allow it
//              again in Settings → Voice.
//
// GOAT keeps revocations in memory only, so a reload forgets them; here the
// revoked state is also stored (`...:revoked`), so the disabled-with-reason
// state survives a restart and the user is never silently re-asked. A
// revocation also travels to other tabs at once over a BroadcastChannel,
// plus the in-memory revoked set, so a failed write cannot keep an old
// grant alive while tabs run.

export const VOICE_GRANT_KEY = "localaide-voice-grant:v1";
export const VOICE_GRANT_REVOKED_KEY = "localaide-voice-grant:v1:revoked";
export const VOICE_GRANT_REVOKED_CHANNEL = `${VOICE_GRANT_KEY}:revoked`;

export interface VoiceGrant {
  id: string;
  granted_at: number;
}

export type VoiceGrantStatus = "granted" | "revoked" | "none";

export interface VoiceGrantStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const defaultStorage = (): VoiceGrantStorage | null => {
  try {
    const ls = (globalThis as { localStorage?: VoiceGrantStorage }).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
};

const newId = (): string => {
  try {
    return (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? "";
  } catch {
    return "";
  }
};

/** Ids revoked in this session, before storage was touched. */
const revokedIds = new Set<string>();
let revokedChannel: BroadcastChannel | null = null;
let channelTried = false;

const channel = () => {
  if (channelTried) return revokedChannel;
  channelTried = true;
  // Cross-tab revocation only means something where tabs exist (the
  // renderer). In Node (tests, scripts) there is no other tab — and a
  // BroadcastChannel there would keep the process alive for nothing.
  if (typeof window === "undefined") return null;
  try {
    const BC = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
    if (!BC) return null;
    revokedChannel = new BC(VOICE_GRANT_REVOKED_CHANNEL);
    revokedChannel.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (typeof event.data === "string") revokedIds.add(event.data);
    });
  } catch {
    revokedChannel = null;
  }
  return revokedChannel;
};

/** The stored grant, or null when there is none or it was revoked. */
export function readVoiceGrant(storage: VoiceGrantStorage | null = defaultStorage()): VoiceGrant | null {
  if (!storage) return null;
  // A revoke removes the stored grant (and leaves a revoked marker), so a
  // tab re-reading storage can never see a stale grant — the in-memory
  // revoked set below only covers a revoke whose storage write failed.
  let raw: string | null = null;
  try {
    raw = storage.getItem(VOICE_GRANT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let grant: VoiceGrant | null = null;
  try {
    const parsed = JSON.parse(raw) as Partial<VoiceGrant>;
    if (typeof parsed?.id === "string" && parsed.id && typeof parsed.granted_at === "number" && Number.isFinite(parsed.granted_at)) {
      grant = { id: parsed.id, granted_at: parsed.granted_at };
    }
  } catch {
    return null;
  }
  if (!grant || revokedIds.has(grant.id)) return null;
  return grant;
}

/** "granted" / "revoked" / "none", from the stored grant + revoked marker. */
export function voiceGrantStatus(storage: VoiceGrantStorage | null = defaultStorage()): VoiceGrantStatus {
  if (readVoiceGrant(storage)) return "granted";
  if (!storage) return "none";
  try {
    if (storage.getItem(VOICE_GRANT_REVOKED_KEY)) return "revoked";
  } catch {
    return "none";
  }
  return "none";
}

/** Allow the microphone: stores a fresh grant, clears any revoked marker. */
export function grantVoice(storage: VoiceGrantStorage | null = defaultStorage()): VoiceGrant | null {
  if (!storage) return null;
  const grant: VoiceGrant = {
    id: newId() || `grant_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16)}`,
    granted_at: Date.now(),
  };
  try {
    storage.setItem(VOICE_GRANT_KEY, JSON.stringify(grant));
    storage.removeItem(VOICE_GRANT_REVOKED_KEY);
  } catch {
    return null;
  }
  return grant;
}

/**
 * Revoke the microphone: the stored grant goes at once (other tabs hear it
 * over the channel before storage is touched), and a revoked marker stays
 * so the button shows the reason instead of asking again.
 */
export function revokeVoiceGrant(storage: VoiceGrantStorage | null = defaultStorage()): boolean {
  const current = readVoiceGrant(storage);
  if (current) {
    revokedIds.add(current.id);
    try {
      channel()?.postMessage(current.id);
    } catch {
      /* the local set already blocks the grant */
    }
  }
  if (!storage) return false;
  try {
    storage.removeItem(VOICE_GRANT_KEY);
    storage.setItem(VOICE_GRANT_REVOKED_KEY, JSON.stringify({ revoked_at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** Whether a grant object is the one currently stored and not revoked. */
export function isVoiceGrantCurrent(grant: VoiceGrant, storage: VoiceGrantStorage | null = defaultStorage()): boolean {
  const current = readVoiceGrant(storage);
  return current?.id === grant.id;
}

/** Re-read the grant when another tab changes it. Returns an unsubscribe. */
export function subscribeVoiceGrant(onChange: () => void): () => void {
  channel();
  const onStorage = (event: StorageEvent) => {
    if (event.key === VOICE_GRANT_KEY || event.key === VOICE_GRANT_REVOKED_KEY) onChange();
  };
  try {
    globalThis.addEventListener?.("storage", onStorage);
  } catch {
    /* no window: no cross-tab updates */
  }
  return () => {
    try {
      globalThis.removeEventListener?.("storage", onStorage);
    } catch {
      /* already gone */
    }
  };
}
