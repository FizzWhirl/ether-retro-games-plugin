// Build the two editions that ship beside the full plugin (ADR-0128): `marketplace`, the library without
// the built-in sources, and `sources`, the source plugin that finds copies for it. Into .tmp/<edition>/plugin.js,
// where scripts/pack.sh takes them from.
//
//   node scripts/editions.mjs            # build both
//   node scripts/editions.mjs sources    # build one
//   node scripts/editions.mjs --check    # and pack them, and check what the packages hold
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { full } from "../src/editions/full.mjs";
import { marketplace, marketplaceSources } from "../src/editions/marketplace.mjs";
import { missingGlobals } from "./guest-globals.ts";

const HOSTED = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(HOSTED, "..");
/** Ether refuses a cache write to a library that is not the plugin's own, and its library is named after its id. */
const sourcePluginId = {
  name: "source-plugin-id",
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]library\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, "utf8");
      const contents = source.replace(/^(export const PLUGIN_ID = "[^"]+)";$/m, '$1-sources";');
      if (contents === source) throw new Error("PLUGIN_ID was not found in library.ts");
      return { contents, loader: "ts" };
    });
  },
};
const ALL = {
  marketplace: { entry: "src/entry.ts", options: { ...marketplace, plugins: [marketplaceSources(HOSTED)] } },
  sources: { entry: "src/editions/sources.ts", options: { plugins: [sourcePluginId, ...full.plugins], minifySyntax: true } },
};

const only = process.argv.slice(2).filter((name) => Object.hasOwn(ALL, name));
const EDITIONS = Object.fromEntries(Object.entries(ALL).filter(([name]) => only.length === 0 || only.includes(name)));

await Promise.all(Object.entries(EDITIONS).map(async ([name, { entry, options }]) => {
  const result = await build({
    entryPoints: [resolve(HOSTED, entry)], bundle: true, write: false, format: "iife", platform: "neutral",
    target: ["es2022"], legalComments: "none", logLevel: "silent", ...options,
  });
  const code = result.outputFiles[0].text;
  const problems = missingGlobals(code);
  if (problems.length > 0) throw new Error(`The ${name} edition is not shippable:\n${problems.join("\n")}`);
  const out = resolve(ROOT, ".tmp", name, "plugin.js");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, code);
  console.log(`wrote ${out} (${(code.length / 1024).toFixed(0)} KiB)`);
}));

if (process.argv.includes("--check")) {
  for (const name of Object.keys(EDITIONS)) {
    const pkg = `.tmp/check-${name}.etherpkg`;
    execFileSync(resolve(ROOT, "scripts/pack.sh"), ["--edition", name, pkg], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
    execFileSync("node", ["scripts/check-editions.mjs", name, pkg], { cwd: ROOT, stdio: "inherit" });
  }
}
