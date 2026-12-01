import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVmStat, parseMemInfo, modelBudgetBytes } from "../../electron/services/memstat.mjs";

const VM = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               100000.
Pages active:                             900000.
Pages inactive:                           800000.
Pages speculative:                         50000.
Pages purgeable:                           50000.
Pages wired down:                         300000.
`;

test("vm_stat counts free, inactive, speculative and purgeable pages", () => {
  assert.equal(parseVmStat(VM), (100000 + 800000 + 50000 + 50000) * 4096);
});

test("vm_stat honours a 16 KB page size and rejects empty output", () => {
  assert.equal(parseVmStat("page size of 16384 bytes\nPages free: 10."), 10 * 16384);
  assert.equal(parseVmStat(""), null);
});

test("meminfo reads MemAvailable", () => {
  assert.equal(parseMemInfo("MemTotal: 100 kB\nMemAvailable:   2048 kB\n"), 2048 * 1024);
  assert.equal(parseMemInfo("MemTotal: 100 kB\n"), null);
});

test("budget is the share of total, capped by what is available", () => {
  const GB = 1024 ** 3;
  assert.equal(modelBudgetBytes(32 * GB, 30 * GB, 85, 2 * GB), Math.floor(30 * GB * 0.85));
  assert.equal(modelBudgetBytes(32 * GB, 10 * GB, 85, 2 * GB), 8 * GB);
  assert.equal(modelBudgetBytes(32 * GB, 1 * GB, 85, 2 * GB), 0);
});
