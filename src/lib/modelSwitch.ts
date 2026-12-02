// Free model switching: a chat is no longer bound to its first provider.
// When the model changes mid-chat, a divider line marks the switch in the
// transcript. The divider is a ChatMessage with divider: true — the same
// shape as the steer flag: shown in the transcript, never sent back as
// history, saved with the thread like any other message.
import type { ChatMessage } from "./api/bindings";

/** Build the divider line inserted when the user switches model mid-chat. */
export function modelSwitchDivider(fromLabel: string, toLabel: string): ChatMessage {
  const from = fromLabel.trim() || "the previous model";
  const to = toLabel.trim() || "the new model";
  return {
    role: "system",
    content: `Changed from ${from} to ${to} — results may differ in quality`,
    ts: Date.now(),
    divider: true,
  };
}
