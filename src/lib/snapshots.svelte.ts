// A snapshot waiting to be attached: captured from Settings → Snapshots
// or by the global shortcut, it rides here until the active chat screen
// picks it up into the composer's image list. One at a time — a newer
// capture replaces the one still waiting.
import type { SnapshotCapture } from "./api/bindings";

export interface PendingSnapshot {
  data_url: string;
  source_name: string;
  at: number;
}

export const pendingSnapshot = $state<{ current: PendingSnapshot | null }>({
  current: null,
});

export function setPendingSnapshot(shot: SnapshotCapture | PendingSnapshot): void {
  pendingSnapshot.current = {
    data_url: shot.data_url,
    source_name: shot.source_name,
    at: Date.now(),
  };
}

/** Take the waiting snapshot, if any; the composer owns it from here. */
export function takePendingSnapshot(): PendingSnapshot | null {
  const shot = pendingSnapshot.current;
  pendingSnapshot.current = null;
  return shot;
}
