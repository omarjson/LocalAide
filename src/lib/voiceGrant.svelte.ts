// The live voice-grant store, shared by the mic button and Voice
// settings. Loads from localStorage; other tabs' changes arrive through
// the grant module's subscription.
import { grantVoice, revokeVoiceGrant, subscribeVoiceGrant, voiceGrantStatus } from "./voiceGrant";
import type { VoiceGrantStatus } from "./voiceGrant";

export const voiceGrantState = $state<{ status: VoiceGrantStatus }>({ status: "none" });

export function refreshVoiceGrant(): void {
  voiceGrantState.status = voiceGrantStatus();
}

/** Allow the microphone, then refresh the store. */
export function grantVoicePermission(): boolean {
  const ok = grantVoice() !== null;
  refreshVoiceGrant();
  return ok;
}

/** Revoke the microphone, then refresh the store. */
export function revokeVoicePermission(): boolean {
  const ok = revokeVoiceGrant();
  refreshVoiceGrant();
  return ok;
}

let subscribed = false;

/** Start listening for grant changes from other tabs (once). */
export function watchVoiceGrant(): void {
  if (subscribed) return;
  subscribed = true;
  refreshVoiceGrant();
  subscribeVoiceGrant(() => refreshVoiceGrant());
}
