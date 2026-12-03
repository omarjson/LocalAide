// What the Models screen shows for a download row while a model downloads.
// Kept out of the component so it can be tested (same pattern as
// modelPicker.ts).
//
// The backend's download events say "done" when the last file lands
// (download.mjs emits "done", never "complete"). The screen used to only
// recognise "complete", so a finished row stayed on "Downloading… 100%"
// with Pause/Cancel showing — until a refresh raced the late event.
// Accept both spellings; "done" is the one the backend actually sends.
export type DownloadRowStatus = "installing" | "pausing" | "paused" | "installed" | "available";

export function downloadRowStatus(eventStatus: string, current: DownloadRowStatus): DownloadRowStatus {
  if (eventStatus === "paused") return "paused";
  // Cancel removes the partial file, and a failed download is offered again.
  if (eventStatus === "cancelled" || eventStatus === "failed") return "available";
  if (eventStatus === "complete" || eventStatus === "done") return "installed";
  if (current === "pausing") return "pausing";
  return "installing";
}
