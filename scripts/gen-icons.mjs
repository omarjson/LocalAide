// Builds the app icon set from the LA monogram in public/logo.svg:
//
//   src-tauri/icons/{32x32,64x64,128x128,128x128@2x,256x256,512x512,1024x1024}.png
//   src-tauri/icons/icon.png        512x512
//   src-tauri/icons/icon.ico        16, 24, 32, 48, 64, 256 (PNG-embedded)
//   src-tauri/icons/icon.icns       16 to 1024 incl. @2x (PNG-embedded)
//   src-tauri/icons/Square*Logo.png and StoreLogo.png (Windows tiles)
//
// All orange #FA7C25 on transparent. Icons of 32px and below use a simplified
// small-size variant (see SMALL below): the full monogram's thin counters
// and the crossbar notch fill in at 16px, so the variant thickens every
// stroke and crops the margin so the glyph uses the whole canvas.
//
// Run it after changing the logo:
//   npm i --no-save @resvg/resvg-js && node scripts/gen-icons.mjs
// (or: npx -y -p @resvg/resvg-js node scripts/gen-icons.mjs).
// Pass --preview <dir> to also write 16/24/32/48 PNGs there for inspection.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Resvg } = require("@resvg/resvg-js");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "src-tauri", "icons");
mkdirSync(out, { recursive: true });

const ORANGE = "#FA7C25";
const logo = readFileSync(join(root, "public", "logo.svg"), "utf8");
const L = logo.match(/<path fill="#FA7C25" d="(M 238[^"]+)"/)[1];
const A = logo.match(/<path fill="none"[^>]* d="([^"]+)"/)[1];
const BAR = logo.match(/<path fill="#FA7C25" d="(M 383[^"]+)"/)[1];

/** The full monogram, 1000 viewBox with the logo's own margins. */
const FULL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
  <path fill="${ORANGE}" d="${L}"/>
  <path fill="none" stroke="${ORANGE}" stroke-width="95" stroke-linejoin="round" stroke-linecap="round" d="${A}"/>
  <path fill="${ORANGE}" d="${BAR}"/>
</svg>`;

/** Small-size variant: heavier strokes (outlines add 14px each side to the L
 *  and bar, the A leg grows from 95 to 125) and a tighter 700px crop. */
const SMALL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="150 150 700 700">
  <path fill="${ORANGE}" stroke="${ORANGE}" stroke-width="28" stroke-linejoin="round" d="${L}"/>
  <path fill="none" stroke="${ORANGE}" stroke-width="125" stroke-linejoin="round" stroke-linecap="round" d="${A}"/>
  <path fill="${ORANGE}" stroke="${ORANGE}" stroke-width="28" stroke-linejoin="round" d="${BAR}"/>
</svg>`;

const png = (size) =>
  new Resvg(size <= 32 ? SMALL : FULL, { fitTo: { mode: "width", value: size } }).render().asPng();

const cache = new Map();
const get = (size) => {
  if (!cache.has(size)) cache.set(size, png(size));
  return cache.get(size);
};

// Tauri PNGs and the Windows tiles.
const files = {
  "32x32.png": 32,
  "64x64.png": 64,
  "128x128.png": 128,
  "128x128@2x.png": 256,
  "256x256.png": 256,
  "512x512.png": 512,
  "1024x1024.png": 1024,
  "icon.png": 512,
  "StoreLogo.png": 50,
};
for (const n of [30, 44, 71, 89, 107, 142, 150, 284, 310]) files[`Square${n}x${n}Logo.png`] = n;
for (const [name, size] of Object.entries(files)) writeFileSync(join(out, name), get(size));

// ICO: header, directory, then PNG payloads (Vista and later read these).
function ico(sizes) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  const dir = Buffer.alloc(16 * sizes.length);
  let offset = head.length + dir.length;
  const data = sizes.map((s, i) => {
    const p = get(s);
    dir.writeUInt8(s >= 256 ? 0 : s, i * 16);
    dir.writeUInt8(s >= 256 ? 0 : s, i * 16 + 1);
    dir.writeUInt16LE(1, i * 16 + 4); // planes
    dir.writeUInt16LE(32, i * 16 + 6); // bpp
    dir.writeUInt32LE(p.length, i * 16 + 8);
    dir.writeUInt32LE(offset, i * 16 + 12);
    offset += p.length;
    return p;
  });
  return Buffer.concat([head, dir, ...data]);
}
writeFileSync(join(out, "icon.ico"), ico([16, 24, 32, 48, 64, 256]));

// ICNS: 'icns' + total length, then (type, length, PNG) entries.
function icns() {
  const entries = [
    ["icp4", 16], ["icp5", 32], ["icp6", 64],
    ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024],
    ["ic11", 32], ["ic12", 64], ["ic13", 256], ["ic14", 512],
  ];
  const parts = entries.map(([type, size]) => {
    const p = get(size);
    const h = Buffer.alloc(8);
    h.write(type, 0, "ascii");
    h.writeUInt32BE(p.length + 8, 4);
    return Buffer.concat([h, p]);
  });
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.write("icns", 0, "ascii");
  h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}
writeFileSync(join(out, "icon.icns"), icns());

const at = process.argv.indexOf("--preview");
if (at > 0) {
  const dir = resolve(process.argv[at + 1]);
  mkdirSync(dir, { recursive: true });
  for (const s of [16, 24, 32, 48]) writeFileSync(join(dir, `small-${s}.png`), get(s));
  for (const s of [16, 32]) {
    const full = new Resvg(FULL, { fitTo: { mode: "width", value: s } }).render().asPng();
    writeFileSync(join(dir, `full-${s}.png`), full);
  }
}
console.log(`Wrote icons to ${out}`);
