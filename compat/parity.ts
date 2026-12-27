// Response shapes, RomM against the plugin, for the routes Grout and Argosy read.
//
//   node compat/parity.ts --romm <url> --romm-token <token> --plugin <url> [--baseline <file>] [--update]
//
// Each route is asked of both servers with the ids each server itself lists (its first platform with
// games, that platform's first game). A response's shape is every JSON path it holds and the type at
// each (array elements merged into `[]`). A difference is reported when RomM has a path with a
// non-null value and the plugin:
//   missing  has no such path,
//   null     answers it null (a client that declares the field non-null fails),
//   type     answers another type.
// The plugin having more than RomM, or a value where RomM has null, is not a difference.
//
// Known differences are listed in the baseline, one per line, so the check fails only on a new one,
// and says which listed ones are gone. `--update` rewrites the baseline from this run.

import { readFileSync, writeFileSync } from "node:fs";

type Shape = Map<string, Set<string>>;

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i]!;
  if (key === "--update") args.set("update", "1");
  else args.set(key.replace(/^--/, ""), process.argv[++i] ?? "");
}
const rommUrl = (args.get("romm") ?? "").replace(/\/$/, "");
const pluginUrl = (args.get("plugin") ?? "").replace(/\/$/, "");
const rommToken = args.get("romm-token") ?? "";
const baselineFile = args.get("baseline") ?? new URL("./romm-parity-baseline.txt", import.meta.url).pathname;
if (!rommUrl || !pluginUrl) {
  console.error("usage: node compat/parity.ts --romm <url> --romm-token <token> --plugin <url> [--baseline <file>] [--update]");
  process.exit(2);
}

/** The routes both clients read, in the order a sync reads them. `{p}` is a platform id, `{r}` a game id. */
const ROUTES = [
  "/api/heartbeat",
  "/api/users/me",
  "/api/config",
  "/api/platforms",
  "/api/platforms/identifiers",
  "/api/platforms/{p}",
  "/api/roms?platform_ids={p}&with_files=true&limit=100&offset=0&order_by=id&order_dir=asc&with_char_index=false&with_filter_values=false",
  "/api/roms/identifiers",
  "/api/roms/{r}",
  "/api/collections",
  "/api/collections/smart",
  "/api/collections/virtual?type=collection",
  "/api/firmware?platform_id={p}",
  "/api/firmware/identifiers",
  "/api/saves?rom_id={r}",
  "/api/devices",
];

async function get(base: string, path: string, token: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: compared as a string.
  }
  return { status: response.status, body };
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function shapeOf(value: unknown, path = "$", into: Shape = new Map()): Shape {
  const type = typeOf(value);
  // An integer where a number is expected is the same JSON number to every client here.
  (into.get(path) ?? into.set(path, new Set()).get(path)!).add(type === "integer" ? "number" : type);
  if (Array.isArray(value)) for (const item of value) shapeOf(item, `${path}[]`, into);
  else if (type === "object") for (const [key, child] of Object.entries(value as object)) shapeOf(child, `${path}.${key}`, into);
  return into;
}

/**
 * A token for the plugin, signed in the way Grout signs in: the device flow, which the fixture server
 * approves at once (`hosted/src/testing/ether-proxy.ts`). Every RomM route needs a viewer.
 */
async function pluginToken(base: string): Promise<string> {
  const post = async (path: string, body: object) =>
    (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
  const started = await post("/api/auth/device/init", { name: "parity", client: "parity", client_device_identifier: "parity" });
  const answered = await post("/api/auth/device/token", { device_code: started.device_code });
  if (typeof answered.access_token !== "string") throw new Error(`${base} did not pair: ${JSON.stringify(answered)}`);
  return answered.access_token;
}

/** The ids a server lists: its first platform with games, and that platform's first game. */
async function idsOf(base: string, token: string): Promise<{ p: string; r: string }> {
  const listed = await get(base, "/api/platforms", token);
  if (!Array.isArray(listed.body)) throw new Error(`${base}/api/platforms answered ${listed.status}: ${JSON.stringify(listed.body)}`);
  const platforms = listed.body as Array<{ id: number; rom_count?: number }>;
  const platform = platforms.find((candidate) => (candidate.rom_count ?? 0) > 0) ?? platforms[0];
  if (platform === undefined) throw new Error(`${base} lists no platform`);
  const page = (await get(base, `/api/roms?platform_ids=${platform.id}&limit=1`, token)).body as { items: Array<{ id: number }> };
  const rom = page.items[0];
  if (rom === undefined) throw new Error(`${base} lists no game on platform ${platform.id}`);
  return { p: String(platform.id), r: String(rom.id) };
}

const rommIds = await idsOf(rommUrl, rommToken);
const pluginAuth = await pluginToken(pluginUrl);
const pluginIds = await idsOf(pluginUrl, pluginAuth);
const found: string[] = [];
for (const route of ROUTES) {
  const fill = (ids: { p: string; r: string }) => route.replace("{p}", ids.p).replace("{r}", ids.r);
  const label = route.split("?")[0];
  const [romm, plugin] = await Promise.all([get(rommUrl, fill(rommIds), rommToken), get(pluginUrl, fill(pluginIds), pluginAuth)]);
  if (romm.status >= 400) {
    console.log(`skip ${label}: RomM answered ${romm.status}`);
    continue;
  }
  if (plugin.status >= 400) {
    found.push(`${label}  status  ${plugin.status} where RomM answers ${romm.status}`);
    continue;
  }
  const theirs = shapeOf(romm.body);
  const ours = shapeOf(plugin.body);
  for (const [path, types] of theirs) {
    const real = [...types].filter((type) => type !== "null");
    if (real.length === 0) continue;
    const mine = ours.get(path);
    if (mine === undefined) {
      // A path under one already missing says nothing new.
      const parent = path.replace(/(\.[^.[\]]+|\[\])$/, "");
      if (parent !== path && !ours.has(parent)) continue;
      found.push(`${label}  missing  ${path} (${real.join("|")})`);
    } else if ([...mine].every((type) => type === "null")) {
      found.push(`${label}  null  ${path} (RomM: ${real.join("|")})`);
    } else if (!real.some((type) => mine.has(type))) {
      found.push(`${label}  type  ${path} (RomM: ${real.join("|")}, plugin: ${[...mine].join("|")})`);
    }
  }
}

const current = [...new Set(found)].sort();
if (args.has("update")) {
  writeFileSync(baselineFile, `${current.join("\n")}\n`);
  console.log(`baseline written: ${current.length} known differences`);
  process.exit(0);
}
let baseline: string[] = [];
try {
  baseline = readFileSync(baselineFile, "utf8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
} catch {
  // No baseline: every difference is new.
}
const known = new Set(baseline);
const fresh = current.filter((line) => !known.has(line));
const gone = baseline.filter((line) => !current.includes(line));
for (const line of gone) console.log(`fixed (remove from the baseline): ${line}`);
for (const line of fresh) console.log(`NEW: ${line}`);
console.log(`${current.length} differences, ${fresh.length} new, ${gone.length} no longer seen`);
process.exit(fresh.length > 0 ? 1 : 0);
