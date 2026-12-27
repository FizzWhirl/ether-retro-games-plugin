// What an upgrade keeps is not dropped by accident (ADR-0112): every settings key and every kept record's
// KV prefix is a line of `kept-keys.txt`, and stays in the code for as long as the line does.
//
//   setting <key>             in settings.schema.json
//   setting <key> -> <new>    replaced: <new> is in the schema, and the code still reads <key>
//   kv <prefix>               a kept record's key prefix, written in src/
//   kv <prefix> -> <new>      replaced: both are in src/, the old one read and converted
//
// A new settings key, or a new prefix of a kept record, must be listed too. Before 1.0.0 a line may be
// taken out with its key; from 1.0.0 only a new major version takes one out.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The records of ADR-0112's *Kept* row, by the first part of their key. */
const KEPT_KV = /["'`]((?:save|state|device|romuser|play|shot|collection|setup):v\d+|build:v\d+:started)[:"'`]/g;

/** What is wrong, one line each. `source` is the code with its comment lines taken out. */
export function keptProblems(list: string, settings: readonly string[], source: string): string[] {
  const problems: string[] = [];
  const listed = { setting: new Set<string>(), kv: new Set<string>() };
  const quoted = (text: string): boolean => [`"${text}`, `'${text}`, `\`${text}`].some((start) => source.includes(start));
  for (const line of list.split("\n").map((entry) => entry.trim()).filter((entry) => entry !== "" && !entry.startsWith("#"))) {
    const match = /^(setting|kv) (\S+)(?: -> (\S+))?$/.exec(line);
    if (match === null) {
      problems.push(`not a line of kept-keys.txt: ${line}`);
      continue;
    }
    const kind = match[1] as "setting" | "kv";
    const key = match[2]!;
    const next = match[3];
    listed[kind].add(key);
    if (next !== undefined) listed[kind].add(next);
    const has = (name: string): boolean => (kind === "setting" ? settings.includes(name) : quoted(name));
    if (!has(next ?? key)) problems.push(`${kind} ${next ?? key} is gone: an owner's or viewer's data is under it`);
    if (next !== undefined && !quoted(key)) problems.push(`${kind} ${key} was replaced by ${next}, and nothing reads the old one`);
  }
  for (const key of settings) if (!listed.setting.has(key)) problems.push(`setting ${key} is not in kept-keys.txt: add it`);
  for (const prefix of new Set([...source.matchAll(KEPT_KV)].map((match) => match[1]!))) {
    if (!listed.kv.has(prefix)) problems.push(`kv ${prefix} is not in kept-keys.txt: add it, or say what it replaces`);
  }
  return problems;
}

/** Every field's key in the settings schema, in its groups at any depth. */
export function settingsKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(settingsKeys);
  if (value === null || typeof value !== "object") return [];
  const node = value as Record<string, unknown>;
  const own = typeof node.key === "string" && typeof node.kind === "string" ? [node.key] : [];
  return [...own, ...Object.entries(node).filter(([name]) => name === "groups" || name === "fields").flatMap(([, inner]) => settingsKeys(inner))];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "testing" ? [] : walk(path);
    return path.endsWith(".ts") ? [path] : [];
  });
  const source = walk(resolve(here, "..", "src")).map((path) => readFileSync(path, "utf8")).join("\n").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const settings = [...new Set(settingsKeys(JSON.parse(readFileSync(resolve(here, "..", "..", "settings.schema.json"), "utf8"))))];
  const problems = keptProblems(readFileSync(resolve(here, "kept-keys.txt"), "utf8"), settings, source);
  if (problems.length > 0) {
    console.error("an upgrade would lose data (docs/adr/0112-what-an-upgrade-keeps-from-v1.md):");
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
}
