// Every KV key prefix the plugin writes has a row in docs/architecture.md, which says to update it
// in the same commit as a change to what it describes. A prefix is `<name>:v<n>:` in a string.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "src");
const doc = readFileSync(resolve(here, "..", "..", "docs", "architecture.md"), "utf8");

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "testing" ? [] : walk(path);
  return path.endsWith(".ts") ? [path] : [];
});

const found = new Map();
for (const file of walk(root)) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(\/\/|\*)/.test(line)) continue; // a comment may name a key that is gone
    for (const match of line.matchAll(/["'`]([a-z][a-z0-9-]*(?::[a-z0-9-]+)*:v\d+)[:"'`]/g)) {
      if (!found.has(match[1])) found.set(match[1], file.slice(root.length + 1));
    }
  }
}
// A ratchet: prefixes that had no row when this check was added (2026-11-29). A new prefix must be
// documented; one listed here that gains a row, or leaves the code, must leave the list too.
const baseline = new Set(
  readFileSync(resolve(here, "kv-doc-baseline.txt"), "utf8").split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#")),
);
const stale = [...baseline].filter((prefix) => !found.has(prefix) || doc.includes(prefix));
if (stale.length > 0) {
  console.error("scripts/kv-doc-baseline.txt lists prefixes that are now documented or gone; remove them:");
  for (const prefix of stale) console.error(`  - ${prefix}`);
  process.exit(1);
}
const missing = [...found].filter(([prefix]) => !doc.includes(prefix) && !baseline.has(prefix));
if (missing.length > 0) {
  console.error("KV key prefixes with no row in docs/architecture.md:");
  for (const [prefix, file] of missing) console.error(`  - ${prefix} (${file})`);
  process.exit(1);
}
