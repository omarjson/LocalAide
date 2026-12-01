/** True only when `latest` is strictly newer than `current` (dotted numbers). */
export function isNewerVersion(current: string | null | undefined, latest: string | null | undefined): boolean {
  if (!current || !latest) return false;
  const parse = (v: string) => v.replace(/^v/, "").split(".").map((p) => Number.parseInt(p, 10) || 0);
  const a = parse(current);
  const b = parse(latest);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (y !== x) return y > x;
  }
  return false;
}

/** An update is offered only when the backend says so and the version really is newer. */
export function offersUpdate(res: { update_available: boolean; current_version: string; latest_version: string | null }): boolean {
  return res.update_available && isNewerVersion(res.current_version, res.latest_version);
}
