// Honest memory figures. Node's os.freemem() reports only the "free" pages on
// macOS, which excludes inactive, speculative and purgeable pages the system
// hands out on demand, so it under-reports what is really available (a 32 GB
// Mac shows about 6 GB). Activity Monitor counts those pages as available.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

/** Parse `vm_stat` output into available bytes (free+inactive+speculative+purgeable). */
export function parseVmStat(text) {
  const size = /page size of (\d+) bytes/.exec(text)?.[1];
  const pageSize = size ? Number(size) : 4096;
  const pages = (label) => {
    const m = new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text);
    return m ? Number(m[1]) : 0;
  };
  const total =
    pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable");
  return total > 0 ? total * pageSize : null;
}

/** Parse /proc/meminfo into MemAvailable bytes. */
export function parseMemInfo(text) {
  const m = /^MemAvailable:\s+(\d+)\s*kB/m.exec(text);
  return m ? Number(m[1]) * 1024 : null;
}

/** Bytes the system can give to a new allocation right now. */
export function availableMemoryBytes() {
  const total = os.totalmem();
  let bytes = null;
  try {
    if (process.platform === "darwin") {
      bytes = parseVmStat(execFileSync("/usr/bin/vm_stat", { encoding: "utf8", timeout: 2000 }));
    } else if (process.platform === "linux") {
      bytes = parseMemInfo(fs.readFileSync("/proc/meminfo", "utf8"));
    }
  } catch {
    bytes = null;
  }
  if (bytes === null) bytes = os.freemem();
  return Math.min(total, Math.max(0, bytes));
}

/** The models budget: the configured share of total memory after the OS reserve, never more than what is available now. */
export function modelBudgetBytes(totalBytes, availableBytes, percent, reserveBytes) {
  const cap = Math.floor((Math.max(0, totalBytes - reserveBytes) * percent) / 100);
  const free = Math.max(0, availableBytes - reserveBytes);
  return Math.min(cap, free);
}
