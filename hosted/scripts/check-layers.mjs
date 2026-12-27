// Imports point downward only (docs/architecture.md): routes → romm → intake → providers → sources.
// A value import the other way is refused; a type-only import is not a dependency at run time.
// Files at the top of src/ and src/testing/ are outside the layers.
// And no tracked file is a Finder copy of another (`xiso 2.ts`): committed once, copies were compiled
// and tested beside their originals, and an ADR's copy forked its text.
// And no doc comment stands on another: a declaration added under an older one's comment takes it over,
// and the older declaration is left without.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ORDER = ["routes", "romm", "intake", "providers", "sources"];

// Known exceptions, each with why it stands. Remove a line when the import goes.
const ALLOWED = new Set([
  // The AI collection job asks through the same search the RomM route uses.
  "intake/ai-collections.ts -> romm/ai-search.ts",
  // A set's own archive is found in the set index, which the Internet Archive provider builds.
  "sources/whole-archive.ts -> providers/collections.ts",
]);

/** A Finder copy's name: a space and a number before the extension. */
const FINDER_COPY = / [0-9]+\.[A-Za-z0-9]+$/;
let tracked = [];
try {
  tracked = execFileSync("git", ["ls-files", "-z"], { cwd: resolve(root, "..", ".."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0");
} catch {
  // Outside a checkout (an unpacked package) nothing is tracked to judge.
}
const copies = tracked.filter((name) => FINDER_COPY.test(name));
if (copies.length > 0) {
  console.error("these tracked files are Finder copies of another; delete each, keeping anything only the copy holds:");
  for (const name of copies) console.error(`  - ${name}`);
  process.exit(1);
}

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
});
const layerOf = (file) => relative(root, file).split("/").length > 1 ? relative(root, file).split("/")[0] : null;

const upward = [];
for (const file of walk(root)) {
  const from = layerOf(file);
  if (from === null || !ORDER.includes(from)) continue;
  for (const match of readFileSync(file, "utf8").matchAll(/^import (type )?[^;]*? from "(\.[^"]+)";/gms)) {
    if (match[1]) continue;
    const target = resolve(dirname(file), match[2]);
    const to = layerOf(target);
    if (to === null || !ORDER.includes(to) || ORDER.indexOf(to) >= ORDER.indexOf(from)) continue;
    const edge = `${relative(root, file)} -> ${relative(root, target)}`;
    if (!ALLOWED.has(edge)) upward.push(edge);
  }
}
if (upward.length > 0) {
  console.error("imports point downward only (docs/architecture.md); these point up:");
  for (const edge of upward) console.error(`  - ${edge}`);
  process.exit(1);
}

const stacked = [];
for (const file of walk(root)) {
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/^[ \t]*\/\*\*(?:[^*]|\*(?!\/))*\*\/(?=\s*\/\*\*)/gm)) {
    stacked.push(`${relative(root, file)}:${text.slice(0, match.index).split("\n").length}`);
  }
}
if (stacked.length > 0) {
  console.error("a doc comment describes what is right below it; these stand on another comment:");
  for (const place of stacked) console.error(`  - ${place}`);
  process.exit(1);
}
