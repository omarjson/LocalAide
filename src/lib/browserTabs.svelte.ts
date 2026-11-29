// In-app browser tabs + visited history.
//
// The browser screen owns one `<webview>` per tab (created imperatively —
// the tag is not a Svelte component), so each tab keeps the webview's own
// back/forward stack. This store only owns the metadata: which tabs exist,
// which is active, and the visited-URL history. Tabs and history survive a
// restart in localStorage; closing a tab remembers it on the closed-view
// stack, so Mod+Shift+T brings it back.
import { hostOf, isWebUrl, normalizeUrl, recordHistory, type BrowserHistoryEntry } from "./browser";
import { rememberClosedView } from "./closedViews";

export type BrowserTab = {
  id: string;
  url: string;
  title: string;
  loading: boolean;
};

/** The most browser tabs kept open at once. */
export const MAX_BROWSER_TABS = 10;

const TABS_KEY = "localaide-browser-tabs";
const HISTORY_KEY = "localaide-browser-history";
const HOME_URL = "https://duckduckgo.com";

let tabCounter = 0;
const nextTabId = () => `browser_${Date.now()}_${++tabCounter}`;

const newTab = (url: string): BrowserTab => ({
  id: nextTabId(),
  url,
  title: hostOf(url),
  loading: false,
});

export const browserTabs = $state({
  tabs: [] as BrowserTab[],
  activeId: null as string | null,
  /** Visited URLs, newest first. */
  history: [] as BrowserHistoryEntry[],
});

const persistTabs = (): void => {
  try {
    localStorage.setItem(
      TABS_KEY,
      JSON.stringify({
        tabs: browserTabs.tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })),
        activeId: browserTabs.activeId,
      }),
    );
  } catch {
    // Storage full or unavailable: tabs are a nicety, not a promise.
  }
};

const persistHistory = (): void => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(browserTabs.history));
  } catch {
    // Optional.
  }
};

/** Reopens the browser tabs of the last session, if any survived. */
export function restoreBrowserTabs(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? "{}") as {
      tabs?: { id?: string; url?: string; title?: string }[];
      activeId?: string | null;
    };
    const tabs = (saved.tabs ?? [])
      .filter((t) => typeof t.url === "string" && isWebUrl(t.url))
      .slice(0, MAX_BROWSER_TABS)
      .map((t) => ({ id: typeof t.id === "string" ? t.id : nextTabId(), url: t.url as string, title: t.title ?? hostOf(t.url as string), loading: false }));
    if (tabs.length === 0) return false;
    browserTabs.tabs = tabs;
    browserTabs.activeId = tabs.some((t) => t.id === saved.activeId) ? (saved.activeId as string) : tabs[0].id;
    return true;
  } catch {
    return false;
  }
}

/** Loads the visited history of past sessions. */
export function restoreBrowserHistory(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as unknown;
    if (Array.isArray(saved)) {
      browserTabs.history = saved
        .filter((e): e is BrowserHistoryEntry => !!e && typeof e === "object" && typeof (e as BrowserHistoryEntry).url === "string")
        .slice(0, 100);
    }
  } catch {
    browserTabs.history = [];
  }
}

export function activeBrowserTab(): BrowserTab | null {
  return browserTabs.tabs.find((t) => t.id === browserTabs.activeId) ?? null;
}

/** Opens a URL in a new tab and focuses it. A blank-ish active tab is
    reused instead of piling up home pages. */
export function openBrowserUrl(rawUrl: string): BrowserTab | null {
  const url = normalizeUrl(rawUrl);
  if (!url) return null;
  const active = activeBrowserTab();
  if (active && (active.url === HOME_URL || active.url === "about:blank")) {
    navigateBrowserTab(active.id, url);
    return active;
  }
  const tab = newTab(url);
  browserTabs.tabs = [...browserTabs.tabs.slice(-(MAX_BROWSER_TABS - 1)), tab];
  browserTabs.activeId = tab.id;
  persistTabs();
  return tab;
}

/** Opens a fresh tab on the home page. */
export function newBrowserTab(): BrowserTab {
  const tab = newTab(HOME_URL);
  browserTabs.tabs = [...browserTabs.tabs.slice(-(MAX_BROWSER_TABS - 1)), tab];
  browserTabs.activeId = tab.id;
  persistTabs();
  return tab;
}

/** Brings a tab forward. */
export function focusBrowserTab(id: string): void {
  if (!browserTabs.tabs.some((t) => t.id === id)) return;
  browserTabs.activeId = id;
  persistTabs();
}

/** Points a tab at a URL (address bar, history pick, link). */
export function navigateBrowserTab(id: string, rawUrl: string): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  const url = normalizeUrl(rawUrl);
  if (!tab || !url) return;
  tab.url = url;
  tab.title = hostOf(url);
  persistTabs();
}

/** Updates a tab's URL without touching its title or history: in-page
    navigation (anchor jumps) reported by the webview. */
export function browserTabUrl(id: string, url: string): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  if (!tab || !isWebUrl(url)) return;
  tab.url = url;
  persistTabs();
}

/** Records a finished navigation for the tab and the visited history. */
export function browserTabNavigated(id: string, url: string, title?: string): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  if (!tab || !isWebUrl(url)) return;
  tab.url = url;
  if (title) tab.title = title;
  browserTabs.history = recordHistory(browserTabs.history, { url, title: title ?? tab.title, at: Date.now() });
  persistTabs();
  persistHistory();
}

export function browserTabTitle(id: string, title: string): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  if (!tab || !title) return;
  tab.title = title;
  persistTabs();
}

export function browserTabLoading(id: string, loading: boolean): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  if (tab) tab.loading = loading;
}

/** Closes a tab. A tab with a real URL can be reopened with Mod+Shift+T. */
export function closeBrowserTab(id: string): void {
  const tab = browserTabs.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (isWebUrl(tab.url)) {
    rememberClosedView({ kind: "browser", url: tab.url, title: tab.title });
  }
  browserTabs.tabs = browserTabs.tabs.filter((t) => t.id !== id);
  if (browserTabs.activeId === id) {
    browserTabs.activeId = browserTabs.tabs.at(-1)?.id ?? null;
  }
  persistTabs();
}

/** Clears the visited history (tabs stay open). */
export function clearBrowserHistory(): void {
  browserTabs.history = [];
  persistHistory();
}
