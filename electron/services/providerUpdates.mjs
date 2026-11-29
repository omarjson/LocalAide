// Provider updates (slice 7, GOAT `ProviderUpdatesAction.tsx`).
// Version reporting + update checks for the provider surface that exists
// here: the 11 coding-agent drivers (slice 5) and the local llama.cpp
// engine. A newer version is only claimed when a public release endpoint
// reports one — npm for Claude Code / Codex, GitHub for llama.cpp. Every
// other driver says so instead of guessing. Nothing here installs anything:
// the rows tell the user how to update (or that there is no way to check).

import { driversStatus } from "./drivers.mjs";
import { LLAMA_BUILD } from "./engine.mjs";
import {
  NPM_PACKAGE_FOR_DRIVER,
  driverUpdateRow,
  engineUpdateRow,
} from "./slice7.mjs";

const CACHE_MS = 3600_000;
const FETCH_TIMEOUT_MS = 10_000;

let cached = null;
let cachedAt = 0;

/** `https://registry.npmjs.org/<pkg>/latest` → the version, or null. */
export async function npmLatest(pkg, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body?.version === "string" ? body.version : null;
  } catch {
    return null;
  }
}

/** The newest llama.cpp release tag (`b<number>`), or null. */
export async function llamaLatestTag(fetchImpl = fetch) {
  try {
    const response = await fetchImpl("https://api.github.com/repos/ggml-org/llama.cpp/releases/latest", {
      headers: { "User-Agent": "LocalAide-provider-update-check", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body?.tag_name === "string" ? body.tag_name : null;
  } catch {
    return null;
  }
}

/**
 * Every provider row, with installed + newest versions. Cached an hour;
 * `force` re-checks. A feed that does not answer leaves latest_version
 * null — the row says so, it never claims an update.
 */
export async function providerUpdates({ force = false, fetchImpl = fetch } = {}) {
  const now = Date.now();
  if (!force && cached && now - cachedAt < CACHE_MS) return cached;
  const drivers = await driversStatus({ force });
  const packages = [...new Set(Object.values(NPM_PACKAGE_FOR_DRIVER))];
  const latestByPackage = {};
  await Promise.all(
    packages.map(async (pkg) => {
      latestByPackage[pkg] = await npmLatest(pkg, fetchImpl);
    }),
  );
  const llamaTag = await llamaLatestTag(fetchImpl);
  const rows = drivers.map((driver) => {
    const pkg = NPM_PACKAGE_FOR_DRIVER[driver.id] ?? null;
    return driverUpdateRow(driver, pkg ? latestByPackage[pkg] ?? null : null);
  });
  rows.push(engineUpdateRow(LLAMA_BUILD, llamaTag));
  cached = { checked_at: Math.floor(now / 1000), rows };
  cachedAt = now;
  return cached;
}
