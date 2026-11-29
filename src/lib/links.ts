import { api, errorMessage } from "./api/client";
import { openInAppBrowser } from "./browserNav.svelte";
import { showToast } from "./toast.svelte";

/**
 * Opens a link in the user's browser instead of inside the app window. Use it
 * as the link's click handler. The backend opens http(s) links only.
 *
 * Alt+click opens the link in the in-app browser instead (see BrowserScreen):
 * links stay external by default, like GOAT, and the in-app surface is
 * opt-in per click.
 */
export function openInBrowser(event: MouseEvent, href: string): void {
  event.preventDefault();
  if (event.altKey) {
    openInAppBrowser(href);
    return;
  }
  api.openLink(href).catch((e: unknown) => {
    showToast(`The link could not open: ${errorMessage(e)}`, "error");
  });
}
