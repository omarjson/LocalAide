<script lang="ts">
  // The in-app browser: tabs, address bar, back/forward/reload, history.
  //
  // GOAT's `HostedBrowserWebview.tsx` is an Electron `<webview>` with tabs,
  // profiles and history. This is the same shape in Svelte: one webview per
  // tab, created imperatively (the tag is not a Svelte component), each in
  // the `persist:localaide-browser` partition so logins survive a restart.
  // Links still open in the user's browser by default; Alt+click a link
  // (or the address bar here) opens it in this surface instead.
  import { onMount, tick } from "svelte";
  import Icon from "../components/Icon.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { isWebUrl } from "../lib/browser";
  import {
    activeBrowserTab,
    browserTabLoading,
    browserTabNavigated,
    browserTabTitle,
    browserTabUrl,
    browserTabs,
    clearBrowserHistory,
    closeBrowserTab,
    focusBrowserTab,
    navigateBrowserTab,
    newBrowserTab,
    openBrowserUrl,
  } from "../lib/browserTabs.svelte";
  import { showToast } from "../lib/toast.svelte";

  /** The webview element's surface, as far as this screen uses it. */
  type WebviewElement = HTMLElement & {
    src: string;
    loadURL: (url: string) => void;
    goBack: () => void;
    goForward: () => void;
    canGoBack: () => boolean;
    canGoForward: () => boolean;
    reload: () => void;
    stop: () => void;
  };

  let holder = $state<HTMLDivElement>();
  let addressInput = $state<HTMLInputElement>();
  let address = $state("");
  let addressEditing = $state(false);
  let historyOpen = $state(false);
  let canBack = $state(false);
  let canForward = $state(false);

  const active = $derived(activeBrowserTab());
  const webviews = new Map<string, WebviewElement>();
  /** The URL each webview was last pointed at, by us or by its own
      navigation. `webview.src` does not reliably report the current URL
      after the guest navigates, so the effect compares against this. */
  const appliedUrl = new Map<string, string>();

  const webviewOf = (id: string): WebviewElement | undefined => webviews.get(id);

  const syncNavButtons = () => {
    const webview = active ? webviewOf(active.id) : undefined;
    try {
      canBack = webview?.canGoBack() ?? false;
      canForward = webview?.canGoForward() ?? false;
    } catch {
      canBack = false;
      canForward = false;
    }
  };

  const ensureWebview = (tabId: string, url: string): WebviewElement | null => {
    const existing = webviews.get(tabId);
    if (existing) return existing;
    if (!holder) return null;
    const element = document.createElement("webview") as unknown as WebviewElement;
    element.setAttribute("partition", "persist:localaide-browser");
    element.setAttribute("webpreferences", "contextIsolation=yes, nodeIntegration=no");
    element.style.cssText = "flex:1; min-height:0; width:100%; border:0; background:#141414;";
    element.addEventListener("did-navigate", (event) => {
      const to = (event as unknown as { url?: string }).url ?? element.src;
      appliedUrl.set(tabId, to);
      browserTabNavigated(tabId, to);
      if (tabId === browserTabs.activeId) syncNavButtons();
    });
    element.addEventListener("did-navigate-in-page", (event) => {
      const to = (event as unknown as { url?: string }).url ?? element.src;
      appliedUrl.set(tabId, to);
      browserTabUrl(tabId, to);
    });
    element.addEventListener("page-title-updated", (event) => {
      browserTabTitle(tabId, (event as unknown as { title?: string }).title ?? "");
    });
    element.addEventListener("did-start-loading", () => browserTabLoading(tabId, true));
    element.addEventListener("did-stop-loading", () => {
      browserTabLoading(tabId, false);
      if (tabId === browserTabs.activeId) syncNavButtons();
    });
    element.addEventListener("did-fail-load", (event) => {
      browserTabLoading(tabId, false);
      const failure = event as unknown as { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };
      if (failure.isMainFrame && failure.errorCode !== -3 && tabId === browserTabs.activeId) {
        showToast(`That page could not load: ${failure.errorDescription ?? "unknown error"}`, "error");
      }
    });
    // Target=_blank and window.open stay in the browser, as a new tab.
    element.addEventListener("new-window", (event) => {
      const e = event as unknown as { url?: string; preventDefault?: () => void };
      e.preventDefault?.();
      if (e.url && isWebUrl(e.url)) openBrowserUrl(e.url);
    });
    webviews.set(tabId, element);
    appliedUrl.set(tabId, url);
    holder.appendChild(element);
    element.src = url;
    return element;
  };

  // Tabs come and go; the webviews follow them. Inactive webviews stay
  // mounted but hidden, so a tab keeps its page while another is shown.
  $effect(() => {
    const tabs = browserTabs.tabs;
    const activeId = browserTabs.activeId;
    void tick().then(() => {
      for (const [id, element] of [...webviews]) {
        if (!tabs.some((t) => t.id === id)) {
          element.remove();
          webviews.delete(id);
          appliedUrl.delete(id);
        }
      }
      for (const tab of tabs) {
        const element = ensureWebview(tab.id, tab.url);
        if (!element) continue;
        element.style.display = tab.id === activeId ? "flex" : "none";
        if (tab.id === activeId && appliedUrl.get(tab.id) !== tab.url && tab.url) {
          appliedUrl.set(tab.id, tab.url);
          try {
            element.loadURL(tab.url);
          } catch {
            element.src = tab.url;
          }
        }
      }
      syncNavButtons();
    });
  });

  // The address bar follows the active tab until the user starts typing.
  $effect(() => {
    const url = active?.url ?? "";
    if (!addressEditing) address = url;
  });

  onMount(() => {
    if (browserTabs.tabs.length === 0) newBrowserTab();
    return () => {
      for (const element of webviews.values()) element.remove();
      webviews.clear();
      appliedUrl.clear();
    };
  });

  const go = () => {
    if (!active) return;
    addressEditing = false;
    navigateBrowserTab(active.id, address);
    addressInput?.blur();
  };
  const goBack = () => {
    const webview = active ? webviewOf(active.id) : undefined;
    try {
      webview?.goBack();
    } catch {
      // No back history: the button is disabled then, so this is a no-op.
    }
  };
  const goForward = () => {
    const webview = active ? webviewOf(active.id) : undefined;
    try {
      webview?.goForward();
    } catch {
      // No forward history.
    }
  };
  const reload = () => {
    const webview = active ? webviewOf(active.id) : undefined;
    try {
      webview?.reload();
    } catch {
      // Nothing loaded yet.
    }
  };
  const openExternally = () => {
    if (!active || !isWebUrl(active.url)) return;
    api.openLink(active.url).catch((e: unknown) => showToast(`The link could not open: ${errorMessage(e)}`, "error"));
  };
</script>

<div class="flex h-full min-h-0 flex-col">
  <!-- Tabs -->
  <div class="flex h-10 shrink-0 items-center gap-1 border-b border-ink-800 px-2" role="tablist" aria-label="Browser tabs">
    <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      {#each browserTabs.tabs as tab (tab.id)}
        <div
          class={`group/btab flex h-8 max-w-52 min-w-0 shrink-0 items-center gap-1 rounded-md px-2 text-sm transition-colors ${
            tab.id === browserTabs.activeId ? "bg-ink-900 font-medium text-ink-50" : "text-ink-400 hover:bg-veil/5 hover:text-ink-100"
          }`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab.id === browserTabs.activeId}
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5"
            onclick={() => focusBrowserTab(tab.id)}
            title={tab.url}
          >
            {#if tab.loading}
              <span class="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-ink-600 border-t-ember-400" aria-hidden="true"></span>
            {:else}
              <Icon name="globe" class="h-3.5 w-3.5 shrink-0 opacity-70" />
            {/if}
            <span class="min-w-0 flex-1 truncate">{tab.title}</span>
          </button>
          <button
            type="button"
            class="grid h-5 w-5 shrink-0 place-items-center rounded-md text-ink-500 opacity-40 transition-[opacity,color] group-hover/btab:opacity-100 hover:bg-veil/10 hover:text-ink-50"
            aria-label={`Close the tab ${tab.title}`}
            onclick={() => closeBrowserTab(tab.id)}
          >
            <Icon name="close" class="h-3 w-3" />
          </button>
        </div>
      {/each}
    </div>
    <button
      type="button"
      class="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-sm text-ink-400 transition-colors hover:bg-veil/5 hover:text-ink-100"
      title="New browser tab"
      aria-label="Open a new browser tab"
      onclick={() => newBrowserTab()}
    >
      <Icon name="plus" class="h-3.5 w-3.5" />
    </button>
  </div>

  <!-- Navigation -->
  <div class="flex h-11 shrink-0 items-center gap-1 border-b border-ink-800 px-2">
    <button type="button" class="nav-btn" aria-label="Go back" title="Back" disabled={!canBack} onclick={goBack}>
      <Icon name="arrow-left" class="h-4 w-4" />
    </button>
    <button type="button" class="nav-btn" aria-label="Go forward" title="Forward" disabled={!canForward} onclick={goForward}>
      <Icon name="arrow-right" class="h-4 w-4" />
    </button>
    <button type="button" class="nav-btn" aria-label="Reload the page" title="Reload" onclick={reload}>
      <Icon name="refresh" class="h-4 w-4" />
    </button>
    <form
      class="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-ink-950 px-3 py-1.5"
      onsubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <Icon name="globe" class="h-3.5 w-3.5 shrink-0 text-ink-500" />
      <input
        bind:this={addressInput}
        bind:value={address}
        onfocus={() => (addressEditing = true)}
        onblur={() => (addressEditing = false)}
        onkeydown={(e) => {
          if (e.key === "Escape") {
            addressEditing = false;
            address = active?.url ?? "";
            addressInput?.blur();
          }
        }}
        aria-label="Address"
        placeholder="Search or type a web address"
        class="field-bare min-w-0 flex-1 bg-transparent text-sm placeholder:text-ink-500"
      />
    </form>
    <div class="relative shrink-0">
      <button
        type="button"
        class="nav-btn"
        aria-label="Browsing history"
        title="History"
        aria-expanded={historyOpen}
        onclick={() => (historyOpen = !historyOpen)}
      >
        <Icon name="history" class="h-4 w-4" />
      </button>
      {#if historyOpen}
        <button type="button" aria-hidden="true" tabindex="-1" class="fixed inset-0 z-40 cursor-default" onclick={() => (historyOpen = false)}></button>
        <div role="menu" aria-label="Browsing history" class="surface-glass absolute right-0 top-9 z-50 max-h-80 w-80 overflow-y-auto rounded-lg border border-ink-700 py-1 shadow-[var(--shadow-elev)]">
          {#if browserTabs.history.length === 0}
            <p class="px-3 py-2 text-sm text-ink-500">No pages visited yet.</p>
          {:else}
            {#each browserTabs.history.slice(0, 20) as entry (entry.url)}
              <button
                type="button"
                role="menuitem"
                class="menu-item truncate"
                title={entry.url}
                onclick={() => {
                  historyOpen = false;
                  if (active) navigateBrowserTab(active.id, entry.url);
                }}
              >
                {entry.title} — {entry.url}
              </button>
            {/each}
            <button
              type="button"
              role="menuitem"
              class="menu-item text-ink-500"
              onclick={() => {
                clearBrowserHistory();
                historyOpen = false;
              }}
            >
              Clear history
            </button>
          {/if}
        </div>
      {/if}
    </div>
    <button type="button" class="nav-btn" aria-label="Open this page in the system browser" title="Open in system browser" onclick={openExternally}>
      <Icon name="external" class="h-4 w-4" />
    </button>
  </div>

  <!-- Page -->
  <div bind:this={holder} class="flex min-h-0 flex-1 flex-col bg-ink-950">
    {#if browserTabs.tabs.length === 0}
      <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Icon name="globe" class="h-8 w-8 text-ink-600" />
        <p class="text-sm text-ink-400">No browser tabs open.</p>
        <button
          type="button"
          class="rounded-lg bg-ink-100 px-4 py-2 text-sm font-semibold text-on-ember hover:bg-ink-50"
          onclick={() => newBrowserTab()}
        >
          New tab
        </button>
      </div>
    {/if}
  </div>
</div>

<style>
  .nav-btn {
    display: grid;
    height: 2rem;
    width: 2rem;
    flex-shrink: 0;
    place-items: center;
    border-radius: 0.375rem;
    color: var(--color-ink-400);
    transition: background-color 120ms ease-out, color 120ms ease-out;
  }
  .nav-btn:hover:not(:disabled) {
    background: color-mix(in oklab, var(--color-veil) 10%, transparent);
    color: var(--color-ink-50);
  }
  .nav-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .menu-item {
    display: block;
    width: 100%;
    padding: 0.5rem 0.75rem;
    text-align: left;
    font-size: 0.875rem;
    color: var(--color-ink-200);
  }
  .menu-item:hover {
    background: color-mix(in oklab, var(--color-veil) 10%, transparent);
    color: var(--color-ink-50);
  }
</style>
