#!/usr/bin/env bun
// L35: rewrite hardcoded hex colors in src/ to Loop @theme tokens.
// Mapping is value -> token; tokens are defined in src/styles.css (@theme static).
// Idempotent: re-run after rebasing instead of hand-merging.
//   bun scripts/tokenize-colors.mjs          rewrite files
//   bun scripts/tokenize-colors.mjs --check  exit 1 if any hex remains
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const MAP = {
  FAF9F6: "paper",
  F3F1EC: "sand",
  EAE6DD: "surface-sunken",
  E8E4DA: "surface-hover",
  E6E2D8: "line",
  F0EDE6: "line-faint",
  CFC9BC: "line-strong",
  D0CBC0: "line-hover",
  "1C1B1A": "ink",
  "33312F": "ink-hover",
  "4A4742": "ink-2",
  "5C5954": "ink-muted",
  "7A766F": "ink-subtle",
  "9A958C": "ink-faint",
  "8C877E": "ink-faint-2",
  E05A47: "brand",
  C94B39: "brand-hover",
  C94D3C: "brand-hover-2",
  F3A493: "brand-tint",
  "4D7C6F": "sage",
  "3F675C": "sage-hover",
  "2C4C43": "sage-deep",
  "3B6E9C": "cobalt",
  "33628D": "cobalt-hover",
  D98A2B: "ochre",
  "7D5683": "plum",
  "525866": "slate",
  B3261E: "danger",
};

const ROOT = new URL("..", import.meta.url).pathname;
const SRC = join(ROOT, "src");
const EXTS = new Set([".tsx", ".ts", ".jsx", ".js"]);
const HEX = /#([0-9A-Fa-f]{6})\b/g;

// Guard: every mapped token must exist in styles.css with the same value.
const css = readFileSync(join(SRC, "styles.css"), "utf8");
for (const [hex, token] of Object.entries(MAP)) {
  const m = css.match(new RegExp(`--color-${token}:\\s*#([0-9A-Fa-f]{6});`));
  if (!m || m[1].toUpperCase() !== hex) {
    console.error(`styles.css token --color-${token} missing or != #${hex}`);
    process.exit(1);
  }
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXTS.has(extname(p))) out.push(p);
  }
  return out;
}

const tokenFor = (hex) => {
  const t = MAP[hex.toUpperCase()];
  if (!t) throw new Error(`No token mapped for #${hex}`);
  return t;
};

const check = process.argv.includes("--check");
let files = 0, classRewrites = 0, valueRewrites = 0, leftovers = [];

for (const file of walk(SRC)) {
  const before = readFileSync(file, "utf8");
  if (check) {
    for (const m of before.matchAll(HEX)) leftovers.push(`${file}: ${m[0]}`);
    continue;
  }
  let after = before
    // Tailwind arbitrary color classes: bg-[#FAF9F6]/80 -> bg-paper/80
    .replace(/-\[#([0-9A-Fa-f]{6})\]/g, (_, h) => (classRewrites++, `-${tokenFor(h)}`))
    // JS string values: '#E05A47' -> 'var(--color-brand)'
    .replace(/(['"`])#([0-9A-Fa-f]{6})\1/g, (_, q, h) => (valueRewrites++, `${q}var(--color-${tokenFor(h)})${q}`));
  for (const m of after.matchAll(HEX)) leftovers.push(`${file}: ${m[0]}`);
  if (after !== before) { writeFileSync(file, after); files++; }
}

if (!check) console.log(`rewrote ${classRewrites} classes + ${valueRewrites} values in ${files} files`);
if (leftovers.length) {
  console.error(`hex remaining in src/ (outside styles.css):\n${leftovers.join("\n")}`);
  process.exit(1);
}
console.log("0 hex colors in src/ outside styles.css");
