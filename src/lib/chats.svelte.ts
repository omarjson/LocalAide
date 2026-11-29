// Saved chats and open chat tabs, shared by the sidebar, the tab strip and
// the chat screen. A tab is one chat being used; several can stream at once
// because each tab mounts its own chat screen. The sidebar lists saved
// threads (grouped by project folder) and asks for a tab through openChat
// and newChat.
import { api, errorMessage } from "./api/client";
import type { ChatThread } from "./api/bindings";
import { capTabs } from "./tabCap";
import { rememberClosedView } from "./closedViews";
import { isPopout } from "./popout";

/** One open chat. `id` is null until the chat's first answer is saved. */
export type ChatTab = {
  key: string;
  id: string | null;
  title: string;
  folder: string | null;
  /** The tab's own chat is streaming, shown as a dot on the tab. */
  busy: boolean;
  /** Monotonic recency stamp; used to drop the least-recently-used tab at the cap. */
  lastUsed: number;
};

let tabCounter = 0;
const nextTabKey = () => `tab_${Date.now()}_${++tabCounter}`;

// A single clock for "when was this tab last brought forward". Restored stamps
// fold back into it so a reloaded session keeps its recency order.
let useCounter = 0;
const stamp = (): number => ++useCounter;
const adoptStamp = (value: number): void => {
  if (Number.isFinite(value) && value > useCounter) useCounter = value;
};

const emptyTab = (folder: string | null = null): ChatTab => ({
  key: nextTabKey(),
  id: null,
  title: "New chat",
  folder,
  busy: false,
  lastUsed: stamp(),
});

export const chats = $state({
  threads: [] as ChatThread[],
  /** The chat on screen, and the folder it works in. */
  activeId: null as string | null,
  activeFolder: null as string | null,
  /** The active tab's chat is streaming. Switching never waits: tabs are independent. */
  busy: false,
  error: null as string | null,
  /** Folders picked for chats, newest first, even before their first message. */
  folders: loadFolders(),
  /** Open chats, left to right, each rendered by its own chat screen. */
  tabs: [] as ChatTab[],
  activeTabKey: null as string | null,
});

const TABS_KEY = "localaide-chat-tabs";

const persistTabs = (): void => {
  // A pop-out window shares localStorage with the main window; its tabs
  // must never overwrite the main window's saved tab strip.
  if (isPopout()) return;
  try {
    localStorage.setItem(
      TABS_KEY,
      JSON.stringify({
        tabs: chats.tabs.map((tab: ChatTab) => {
          const { key, id, title, folder, lastUsed } = tab;
          return { key, id, title, folder, lastUsed };
        }),
        active: chats.activeTabKey,
      }),
    );
  } catch {
    // Storage full or unavailable: tabs are a nicety, not a promise.
  }
};

/** Reopens the tabs of the last session, if any survived. Pop-out windows
    never restore the main window's tabs; they open their one chat. */
export function restoreTabs(): boolean {
  if (isPopout()) return false;
  try {
    const saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? "{}") as {
      tabs?: { key?: string; id: string | null; title?: string; folder: string | null; lastUsed?: number }[];
      active?: string | null;
    };
    const tabs = (saved.tabs ?? []).map((t, index) => {
      const lastUsed = Number.isFinite(t.lastUsed) ? (t.lastUsed as number) : index + 1;
      adoptStamp(lastUsed);
      return {
        key: typeof t.key === "string" && t.key ? t.key : nextTabKey(),
        id: t.id ?? null,
        title: t.title ?? "New chat",
        folder: t.folder ?? null,
        busy: false,
        lastUsed,
      };
    });
    if (tabs.length === 0) return false;
    const active = tabs.some((t) => t.key === saved.active) ? (saved.active as string) : tabs[0].key;
    const capped = capTabs(tabs, active);
    chats.tabs = capped.tabs;
    chats.activeTabKey = active;
    return true;
  } catch {
    return false;
  }
}

/** One empty tab so the chat area is never bare. */
export function seedTab(folder: string | null = null): void {
  if (isPopout() || chats.tabs.length > 0) return;
  const tab = emptyTab(folder);
  chats.tabs = [tab];
  chats.activeTabKey = tab.key;
  persistTabs();
}

const rememberFolder = (folder: string): void => {
  chats.folders = [folder, ...chats.folders.filter((f) => f !== folder)].slice(0, 20);
  try {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(chats.folders));
  } catch {
    // Optional; the folder still shows while its chats exist.
  }
};

export function forgetFolder(folder: string): void {
  chats.folders = chats.folders.filter((f) => f !== folder);
  try {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(chats.folders));
  } catch {
    // Optional.
  }
}

export async function loadThreads(): Promise<void> {
  try {
    chats.threads = await api.listChatThreads();
    chats.error = null;
    // Restored tabs carry their last known title; the saved one is better.
    for (const tab of chats.tabs) {
      if (!tab.id) continue;
      const saved = chats.threads.find((t) => t.id === tab.id);
      if (saved?.title) tab.title = saved.title;
    }
  } catch (e: unknown) {
    chats.error = `Saved chats could not load: ${errorMessage(e)}`;
  }
}

const syncActive = (): void => {
  const tab = chats.tabs.find((t) => t.key === chats.activeTabKey);
  chats.activeId = tab?.id ?? null;
  chats.activeFolder = tab?.folder ?? null;
};

/** Bring a tab forward. */
export function focusTab(key: string): void {
  if (!chats.tabs.some((t) => t.key === key)) return;
  chats.activeTabKey = key;
  const tab = chats.tabs.find((t: ChatTab) => t.key === key);
  if (tab) tab.lastUsed = stamp();
  syncActive();
  persistTabs();
}

/** Open a chat: its existing tab comes forward, else it gets one. */
export function openChat(thread: ChatThread): void {
  const existing = chats.tabs.find((t) => t.id === thread.id);
  if (existing) {
    if (thread.title) existing.title = thread.title;
    focusTab(existing.key);
    return;
  }
  const tab: ChatTab = {
    key: nextTabKey(),
    id: thread.id,
    title: thread.title || "New chat",
    folder: thread.folder ?? null,
    busy: false,
    lastUsed: stamp(),
  };
  // Cap while opening, not just on restore: a ninth tab evicts the oldest
  // inactive one and keeps this newly focused tab. An evicted tab is a
  // closed tab: it goes on the closed-view stack, so Mod+Shift+T can
  // bring it back.
  const capped = capTabs(chats.tabs, tab.key, tab);
  for (const key of capped.dropped) rememberDroppedTab(key);
  chats.tabs = capped.tabs;
  chats.activeTabKey = tab.key;
  if (thread.folder) rememberFolder(thread.folder);
  syncActive();
  persistTabs();
}

/** Start a chat in its own new tab; it can stream while other tabs do. */
export function newChat(folder: string | null = null): void {
  if (folder) rememberFolder(folder);
  const tab = emptyTab(folder);
  const capped = capTabs(chats.tabs, tab.key, tab);
  for (const key of capped.dropped) rememberDroppedTab(key);
  chats.tabs = capped.tabs;
  chats.activeTabKey = tab.key;
  syncActive();
  persistTabs();
}

/** The chat screen reports its first saved id (and later re-mints). */
export function tabThreadStarted(key: string, id: string): void {
  const tab = chats.tabs.find((t) => t.key === key);
  if (!tab) return;
  tab.id = id;
  syncActive();
  persistTabs();
}

export function tabTitleChanged(key: string, title: string): void {
  const tab = chats.tabs.find((t) => t.key === key);
  if (!tab || !title || title === "New Conversation") return;
  tab.title = title;
  persistTabs();
}

export function tabBusyChanged(key: string, busy: boolean): void {
  const tab = chats.tabs.find((t) => t.key === key);
  if (!tab) return;
  tab.busy = busy;
  syncActive();
}

/** Remembers a tab that just closed (or was evicted by the tab cap) on the
    closed-view stack, so Mod+Shift+T can reopen it. Only saved chats
    qualify: an unsaved empty tab would reopen as a blank tab. */
function rememberDroppedTab(key: string): void {
  const tab = chats.tabs.find((t) => t.key === key);
  if (tab?.id) {
    rememberClosedView({ kind: "chat", threadId: tab.id, title: tab.title, folder: tab.folder });
  }
}

/** Close a tab. The chat itself stays saved; closing is not deleting, and
    the tab waits on the closed-view stack for Mod+Shift+T. */
export function closeTab(key: string): void {
  const index = chats.tabs.findIndex((t) => t.key === key);
  if (index < 0) return;
  rememberDroppedTab(key);
  chats.tabs = chats.tabs.filter((t) => t.key !== key);
  if (chats.activeTabKey === key) {
    const next = chats.tabs[Math.min(index, chats.tabs.length - 1)];
    chats.activeTabKey = next?.key ?? null;
  }
  syncActive();
  persistTabs();
}

/** Chats were deleted; their tabs go with them. */
export function closeTabsForThreads(ids: string[]): void {
  if (ids.length === 0) return;
  chats.tabs = chats.tabs.filter((t) => t.id === null || !ids.includes(t.id));
  if (!chats.tabs.some((t) => t.key === chats.activeTabKey)) {
    chats.activeTabKey = chats.tabs.at(-1)?.key ?? null;
  }
  syncActive();
  persistTabs();
}

export async function deleteChat(threadId: string): Promise<void> {
  try {
    await api.deleteChatThread(threadId);
    closeTabsForThreads([threadId]);
  } catch (e: unknown) {
    chats.error = `The chat could not be deleted: ${errorMessage(e)}`;
  }
}

/** Ask for a project folder, then start a chat that works in it. */
export async function newChatInFolder(): Promise<boolean> {
  const folder = await api.pickFolder();
  if (!folder) return false;
  newChat(folder);
  return true;
}

export { folderName, groupChats, type FolderGroup } from "./chatGroups";

const FOLDERS_KEY = "localaide-chat-folders";

function loadFolders(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}
