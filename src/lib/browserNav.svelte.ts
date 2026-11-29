// Requests to open a URL in the in-app browser. The browser screen watches
// `browserRequest` and opens the URL in a new tab; `tick` changes on every
// request so the same URL twice still fires.
//
// Alt+click on a chat link is the main sender (see links.ts); the browser
// screen itself and the command palette use `openInAppBrowser` directly.
export const browserRequest = $state<{ url: string; tick: number }>({ url: "", tick: 0 });

export function openInAppBrowser(url: string): void {
  browserRequest.url = url;
  browserRequest.tick += 1;
}
