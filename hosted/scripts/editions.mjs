// Build the two editions that ship beside the full plugin (ADR-0128): `marketplace`, the library without
// the built-in sources, and `sources`, the source plugin that finds copies for it. Into .tmp/<edition>/plugin.js,
// where scripts/pack.sh takes them from.
//
//   node scripts/editions.mjs            # build both
//   node scripts/editions.mjs sources    # build one
//   node scripts/editions.mjs --check    # and pack them, and check what the packages hold
import { build } from "esbuild";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { full } from "../src/editions/full.mjs";
import { marketplace, marketplaceFile, marketplaceSources } from "../src/editions/marketplace.mjs";
import { missingGlobals } from "./guest-globals.ts";

const HOSTED = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(HOSTED, "..");
/** Ether refuses a cache write to a key that is not the plugin's own. A kind without a library has one of its own spelling (Ether's `CacheKey`). */
const sourcePluginId = {
  name: "source-plugin-id",
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]library\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, "utf8");
      const renamed = source.replace(/^(export const PLUGIN_ID = "[^"]+)";$/m, '$1-sources";');
      const contents = renamed.replace(/^export const LIBRARY_KEY = .*$/m, "export const LIBRARY_KEY = `pc_${PLUGIN_ID}_${KIND_KEY}`;");
      if (renamed === source || contents === renamed) throw new Error("PLUGIN_ID or LIBRARY_KEY was not found in library.ts");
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

/**
 * What the Marketplace edition uses and does not have, one line each: a name, or a method of a stand-in. The
 * compiler reads the full edition alone, in which its marked lines are comments. Its other errors are left
 * out: a stand-in takes no arguments and names no types.
 */
async function missingUses(inputs) {
  const root = resolve(ROOT, ".tmp/marketplace-types");
  await rm(root, { recursive: true, force: true });
  await Promise.all(inputs.map(async (path) => {
    const name = relative(resolve(HOSTED, "src"), path).replaceAll("\\", "/");
    const to = resolve(root, "src", name);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, marketplaceFile(root, name.replace(/\.ts$/, ""), await readFile(path, "utf8")));
  }));
  const { compilerOptions } = JSON.parse((await readFile(resolve(HOSTED, "tsconfig.json"), "utf8")).replace(/^\s*\/\/.*$/gm, ""));
  await writeFile(resolve(root, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(resolve(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { ...compilerOptions, types: ["node"], typeRoots: [resolve(HOSTED, "node_modules/@types")] }, files: ["src/entry.ts"] }));
  const { stdout } = spawnSync(resolve(HOSTED, "node_modules/.bin/tsc"), ["--noEmit", "--pretty", "false", "-p", root], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (!stdout.includes("error TS")) throw new Error(`The Marketplace edition could not be type-checked: ${stdout.slice(0, 400)}`);
  return stdout.split("\n").filter((line) => /error TS(?:2304|2339|2349|2551|2552|18004):/.test(line) && !line.includes("on type 'never'"));
}

await Promise.all(Object.entries(EDITIONS).map(async ([name, { entry, options }]) => {
  const result = await build({
    entryPoints: [resolve(HOSTED, entry)], bundle: true, write: false, format: "iife", platform: "neutral",
    target: ["es2022"], legalComments: "none", logLevel: "silent", metafile: true, absWorkingDir: HOSTED, ...options,
  });
  const code = result.outputFiles[0].text;
  const inputs = Object.keys(result.metafile.inputs).map((path) => resolve(HOSTED, path)).filter((path) => path.startsWith(resolve(HOSTED, "src")));
  const problems = [...missingGlobals(code), ...(name === "marketplace" ? await missingUses(inputs) : [])];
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
