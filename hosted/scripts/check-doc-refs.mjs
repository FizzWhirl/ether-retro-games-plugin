// Docs that name the plugin's code stay true to it, and the status page names the version shipped.
//
// - Every "`path.ts` `symbol`" in a living doc that names a file under hosted/src must name a file
//   that exists and contains the symbol: the contract says where each host claim is applied, and a
//   stale pointer sends the next reader to deleted code.
// - Every `CONSTANT_NAME` in a living doc is still in the plugin's code. A constant that was
//   removed or renamed left "at most 768 MiB" and its old name in docs/sources.md for months.
// - Every `{@link name}` in hosted/src names something declared there.
// - The first line of docs/status.md names manifest.json's version.
// - An entry in CHANGELOG.md is one line: GitHub shows a release's notes with every line break in them.
//
// A living doc says what is true now. ADRs and filed requests are history and are not read.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const src = resolve(repo, "hosted", "src");
const problems = [];

const LIVING = ["upstream/contract.md", "status.md", "unseen-live.md", "operating.md", "sources.md", "limits.md", "client-landscape.md"].filter((doc) =>
  existsSync(resolve(repo, "docs", doc)),
);

/** Every .ts file under a directory of hosted/, as [path, text]. */
function sources(dir) {
  const root = resolve(repo, "hosted", dir);
  return readdirSync(root, { recursive: true })
    .filter((file) => /\.(ts|mjs|sh|py)$/.test(file))
    .map((file) => [`${dir}/${file}`, readFileSync(resolve(root, file), "utf8")]);
}
const srcFiles = sources("src");
const code = [...srcFiles, ...sources("test"), ...sources("scripts")].map(([, text]) => text).join("\n");

for (const doc of LIVING) {
  const text = readFileSync(resolve(repo, "docs", doc), "utf8").replace(/\s*\n\s*/g, " ");
  for (const match of text.matchAll(/`([a-z][a-z0-9_/-]*\.ts)` `([A-Za-z_$][A-Za-z0-9_$.]*)`/g)) {
    const [, path, symbol] = match;
    // Ether's own TypeScript (`web/src/...`) is named too; only a path into one of the plugin's
    // directories is the plugin's.
    if (path.includes("/") && !existsSync(resolve(src, path.split("/")[0]))) continue;
    const file = resolve(src, path);
    if (!existsSync(file)) {
      problems.push(`${doc} names ${path} (${symbol}), which is not under hosted/src`);
      continue;
    }
    const name = symbol.split(".").pop();
    if (!readFileSync(file, "utf8").includes(name)) problems.push(`${doc} names ${path} \`${symbol}\`, which that file does not contain`);
  }
  // An environment variable (ETHER_…, CRON_TZ) and an HTTP or SQL word are not the plugin's constants.
  for (const name of new Set([...text.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)].map((match) => match[1]))) {
    if (!new RegExp(`\\b${name}\\b`).test(code)) problems.push(`${doc} names \`${name}\`, which is nowhere in hosted/src, test or scripts`);
  }
}

for (const [index, line] of readFileSync(resolve(repo, "CHANGELOG.md"), "utf8").split("\n").entries()) {
  if (/^\s+[^\s\-*]/.test(line)) problems.push(`CHANGELOG.md:${index + 1} goes on from the line above; keep an entry on one line`);
}

for (const [path, text] of srcFiles) {
  for (const name of new Set([...text.matchAll(/\{@link ([A-Za-z_$][A-Za-z0-9_$]*)/g)].map((match) => match[1]))) {
    const declared = new RegExp(`(?:function\\*?|const|let|class|interface|type|enum)\\s+${name.replace(/\$/g, "\\$")}\\b|\\b${name.replace(/\$/g, "\\$")}\\??\\s*[:(=<]`);
    if (!srcFiles.some(([, other]) => declared.test(other))) problems.push(`${path} links {@link ${name}}, which is not declared in hosted/src`);
  }
}

const version = JSON.parse(readFileSync(resolve(repo, "manifest.json"), "utf8")).version;
const status = readFileSync(resolve(repo, "docs", "status.md"), "utf8");
const stated = /manifest version (\d+\.\d+\.\d+)/.exec(status)?.[1];
if (stated !== version) problems.push(`docs/status.md says manifest version ${stated ?? "(none)"}; manifest.json is ${version}`);

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log("doc references: ok");
