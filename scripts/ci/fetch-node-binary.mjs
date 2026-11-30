#!/usr/bin/env node
// Fetches the standalone Node.js binary for the machine this runs on and
// stages it as the app resource the Tauri shell loads, so the release bundle
// runs the sidecar on machines without Node installed.
//
//   node scripts/ci/fetch-node-binary.mjs [--target <rust-target-triple>]
//
// Without --target it fetches for this machine (host platform/arch) —
// what a local dev run wants. CI always passes --target: the build
// machine's arch is NOT the bundle's arch (macOS runners are arm64 while
// one of the macOS bundles is x86_64), and fetching by host arch once
// shipped an arm64 Node inside the Intel DMG, which cannot start there —
// Rosetta only translates x86_64 -> arm64, never the reverse — so the app
// closed instantly with no window and no error. Never select by host
// arch for a release bundle.
//
// What it does:
//   1. Picks the newest Node 24.x from https://nodejs.org/dist/index.json.
//   2. Downloads that version's archive for this platform/arch and its
//      SHASUMS256.txt, and refuses to continue when the hash does not match.
//   3. Extracts the `node` binary to src-tauri/resources/node
//      (src-tauri/resources/node.exe on Windows) — the exact path
//      `resolve_node` in src-tauri/src/lib.rs looks for in the resource dir.
//   4. Writes src-tauri/tauri.node.conf.json, a partial config that adds
//      just that file to bundle.resources. `tauri build` merges --config
//      overlays into tauri.conf.json, so the committed config stays
//      platform-neutral and each platform's bundle carries its own Node.
//   5. Writes src-tauri/tauri.node.target.json, a stamp recording which
//      target triple and archive were staged, so the CI bundle-verify
//      step can assert the binary matches the build target instead of
//      only checking the file exists.
//
// The files it writes are generated: src-tauri/resources/,
// src-tauri/tauri.node.conf.json and src-tauri/tauri.node.target.json are
// gitignored and never committed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const resourcesDir = join(repoRoot, "src-tauri", "resources");

const DIST = "https://nodejs.org/dist";

// nodejs.org dist names, keyed by Node's process.platform/arch.
const ARCHIVES = {
  "darwin/arm64": { file: (v) => `node-${v}-darwin-arm64.tar.gz`, inner: (v) => `node-${v}-darwin-arm64/bin/node` },
  "darwin/x64": { file: (v) => `node-${v}-darwin-x64.tar.gz`, inner: (v) => `node-${v}-darwin-x64/bin/node` },
  "linux/x64": { file: (v) => `node-${v}-linux-x64.tar.xz`, inner: (v) => `node-${v}-linux-x64/bin/node` },
  "win32/x64": { file: (v) => `node-${v}-win-x64.zip`, inner: (v) => `node-${v}-win-x64/node.exe` },
  "win32/arm64": { file: (v) => `node-${v}-win-arm64.zip`, inner: (v) => `node-${v}-win-arm64/node.exe` },
};

// Rust target triples (the CI matrix values) -> Node dist keys. This is
// the selection that matters for a release bundle: the target, never the
// machine doing the building.
const TARGETS = {
  "x86_64-apple-darwin": "darwin/x64",
  "aarch64-apple-darwin": "darwin/arm64",
  "x86_64-pc-windows-msvc": "win32/x64",
  "aarch64-pc-windows-msvc": "win32/arm64",
  "x86_64-unknown-linux-gnu": "linux/x64",
};

// --target <triple> or --target=<triple>; absent means "this machine".
const argv = process.argv.slice(2);
let targetTriple;
const flagIndex = argv.findIndex((a) => a === "--target" || a.startsWith("--target="));
if (flagIndex >= 0) {
  targetTriple = argv[flagIndex].startsWith("--target=")
    ? argv[flagIndex].slice("--target=".length)
    : argv[flagIndex + 1];
  if (!targetTriple) {
    console.error("::error title=node-binary::--target needs a Rust target triple (e.g. x86_64-apple-darwin).");
    process.exit(1);
  }
}

let key;
if (targetTriple) {
  key = TARGETS[targetTriple];
  if (!key) {
    console.error(`::error title=node-binary::No standalone Node archive mapped for target ${targetTriple}.`);
    process.exit(1);
  }
} else {
  key = `${process.platform}/${process.arch}`;
}
const archive = ARCHIVES[key];
if (!archive) {
  console.error(`::error title=node-binary::No standalone Node archive mapped for ${key}.`);
  process.exit(1);
}
const targetPlatform = key.split("/")[0]; // "darwin" | "linux" | "win32"

async function getText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

async function getBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

const index = JSON.parse(await getText(`${DIST}/index.json`));
const release = index.find((r) => r.version.startsWith("v24."));
if (!release) throw new Error("No Node 24.x release in the dist index.");
const version = release.version; // e.g. v24.22.3
const file = archive.file(version);
console.log(`Node ${version} for ${key}${targetTriple ? ` (target ${targetTriple})` : " (host)"}: ${file}`);

const sumsText = await getText(`${DIST}/${version}/SHASUMS256.txt`);
const sums = new Map(
  sumsText
    .trim()
    .split("\n")
    .map((line) => {
      const [hash, name] = line.trim().split(/\s+/);
      return [name, hash];
    }),
);
const expected = sums.get(file);
if (!expected) throw new Error(`No SHA-256 for ${file} in ${version}/SHASUMS256.txt.`);

const bytes = await getBytes(`${DIST}/${version}/${file}`);
const actual = sha256Hex(bytes);
if (actual !== expected) {
  console.error(`::error title=node-binary::SHA-256 mismatch for ${file}: got ${actual}, want ${expected}.`);
  process.exit(1);
}
console.log(`SHA-256 verified for ${file}.`);

const workDir = join(tmpdir(), `localaide-node-${version}-${key.replace("/", "-")}`);
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const archivePath = join(workDir, file);
writeFileSync(archivePath, bytes);
// bsdtar ships on the GitHub runners for every platform and reads
// .tar.gz, .tar.xz and .zip alike.
execFileSync("tar", ["-xf", archivePath, "-C", workDir], { stdio: "inherit" });
const innerPath = join(workDir, archive.inner(version));
if (!existsSync(innerPath)) throw new Error(`Archive did not contain ${archive.inner(version)}.`);

mkdirSync(resourcesDir, { recursive: true });
// The binary name follows the TARGET platform, not the host: a Windows
// target stages node.exe even when built on a non-Windows runner.
const binaryName = targetPlatform === "win32" ? "node.exe" : "node";
const target = join(resourcesDir, binaryName);
copyFileSync(innerPath, target);
if (targetPlatform !== "win32") {
  execFileSync("chmod", ["+x", target]);
}
rmSync(workDir, { recursive: true, force: true });

const sizeMb = (readFileSync(target).length / 1024 / 1024).toFixed(1);
console.log(`Staged ${binaryName} (${sizeMb} MB) at src-tauri/resources/${binaryName}.`);

// The overlay is written next to the main config so its resource path
// resolves the same way; `tauri build --config` merges it in.
const overlay = {
  bundle: {
    resources: {
      [`resources/${binaryName}`]: binaryName,
    },
  },
};
writeFileSync(join(repoRoot, "src-tauri", "tauri.node.conf.json"), JSON.stringify(overlay, null, 2) + "\n");
console.log("Wrote src-tauri/tauri.node.conf.json.");

// Stamp what was staged, so the CI bundle-verify step can assert the
// binary matches the build target instead of only checking it exists.
const stamp = { target: targetTriple ?? `host:${key}`, key, file, version };
writeFileSync(join(repoRoot, "src-tauri", "tauri.node.target.json"), JSON.stringify(stamp, null, 2) + "\n");
console.log(`Wrote src-tauri/tauri.node.target.json (target ${stamp.target}, archive ${file}).`);
