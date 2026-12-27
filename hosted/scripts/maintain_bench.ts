/**
 * Where a maintenance map piece spends its time, offline, against a test Ether's real KV and blobs.
 *
 * Run: node scripts/maintain_bench.ts [slug] [games] [--record out.json]
 *   e.g. node scripts/maintain_bench.ts amiga 4000
 *
 * Read-only: the KV rows come from `sqlite3 -readonly` on the instance's database and blobs are read
 * from its blob directory (ETHER_DB, ETHER_BLOBS; the test instance under ~/.ether-test by default).
 * Nothing is written back: every write lands in a `MemoryHost`.
 *
 * Prints each step's time and the host calls it made (count and bytes). `--record` also writes every
 * KV value and blob range the steps read, which `maintain_bench_guest.ts` replays inside Ether's own
 * QuickJS (docs/audits/2026-12-05-maintenance-overruns.md): Node runs this code far faster than the
 * guest, so only the guest's figures say where a live slice's seconds go.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { runSteps } from "./maintain_bench_steps.ts";
import { selectionFrom, type OneGameOneRom } from "../src/intake/one-game-one-rom.ts";
import { oneGameOneRomSettings, type SettingsDocument } from "../src/settings.ts";

const args = process.argv.slice(2);
const recordAt = args.indexOf("--record");
const recordTo = recordAt >= 0 ? args.splice(recordAt, 2)[1] : undefined;
const slug = args[0] ?? "amiga";
const sample = Number(args[1] ?? "4000");
const db = process.env.ETHER_DB ?? join(homedir(), ".ether-test/romm/data/ether.db");
const blobDir = process.env.ETHER_BLOBS ?? join(homedir(), ".ether-test/romm/cache/plugin-media/pk-community-fizzwhirl-retro-games-platform");
const plugin = "community.fizzwhirl.retro-games";
const sqlite = existsSync("/opt/homebrew/opt/sqlite/bin/sqlite3") ? "/opt/homebrew/opt/sqlite/bin/sqlite3" : "sqlite3";

const rows = execFileSync(sqlite, ["-readonly", db, `select kkey || char(9) || hex(value) from plugins_kv where plugin='${plugin}'`], { maxBuffer: 1 << 30 })
  .toString()
  .split("\n")
  .filter((line) => line.includes("\t"));

const host = new MemoryHost();
for (const row of rows) {
  const tab = row.indexOf("\t");
  await host.kv.put(row.slice(0, tab), Buffer.from(row.slice(tab + 1), "hex").toString("utf8"));
}

/** What the steps read, for the guest's replay. */
const recorded = { kv: {} as Record<string, string | null>, reads: {} as Record<string, string>, plan: undefined as OneGameOneRom | undefined };
const calls = new Map<string, { n: number; bytes: number }>();
const count = (name: string, bytes: number): void => {
  const held = calls.get(name) ?? { n: 0, bytes: 0 };
  held.n += 1;
  held.bytes += bytes;
  calls.set(name, held);
};
const ownRead = host.cache.read.bind(host.cache);
const onDisk = new Map<string, Uint8Array>();
(host.cache as { read: unknown }).read = (ref: string, range: { offset: number; length: number }) => {
  let out: Uint8Array;
  try {
    out = ownRead(ref, range) as Uint8Array;
  } catch {
    const hash = ref.slice("blob:".length);
    let bytes = onDisk.get(hash);
    if (bytes === undefined) {
      const path = join(blobDir, hash.slice(0, 2), hash);
      if (!existsSync(path)) throw new Error(`host_error: blobcache: blob not found (${ref})`);
      bytes = new Uint8Array(readFileSync(path));
      onDisk.set(hash, bytes);
    }
    out = bytes.subarray(range.offset, range.offset + range.length);
  }
  recorded.reads[`${ref}|${range.offset}|${range.length}`] = Buffer.from(out).toString("base64");
  count("cache.read", out.length);
  return out;
};
const ownPut = host.cache.put.bind(host.cache);
(host.cache as { put: unknown }).put = (...put: Parameters<typeof host.cache.put>) => {
  const data: unknown = put[2];
  count("cache.put", typeof data === "string" ? data.length : 0);
  return ownPut(...put);
};
const ownGet = host.kv.get.bind(host.kv);
(host.kv as { get: unknown }).get = (key: string) => {
  const out = ownGet(key) as string | null;
  if (!(key in recorded.kv)) recorded.kv[key] = out;
  count("kv.get", out?.length ?? 0);
  return out;
};
const ownKvPut = host.kv.put.bind(host.kv);
(host.kv as { put: unknown }).put = (key: string, value: string) => {
  count("kv.put", value.length);
  return ownKvPut(key, value);
};

// `--1g1r`: also the publish plan's read and 1G1R, with the instance's own setting.
if (args.includes("--1g1r")) {
  args.splice(args.indexOf("--1g1r"), 1);
  const settings = JSON.parse(execFileSync(sqlite, ["-readonly", db, `select cast(settings as text) from plugins_settings where plugin='${plugin}'`]).toString() || "{}") as SettingsDocument;
  recorded.plan = selectionFrom({ oneGameOneRom: oneGameOneRomSettings(settings) });
}
console.log(`${slug}: ${sample} games a piece run, Node ${process.version}\n`);
calls.clear();
await runSteps(host, slug, () => performance.now(), (step) => {
  const made = [...calls.entries()].map(([name, c]) => `${name} ${c.n}× ${(c.bytes / 1024).toFixed(0)} KiB`).join(", ");
  console.log(`${step.label.padEnd(62)} ${step.ms.toFixed(1).padStart(9)} ms   ${made}`);
  calls.clear();
}, recorded.plan).catch((caught: unknown) => console.log(`stopped: ${caught instanceof Error ? caught.message : String(caught)}`));

if (recordTo !== undefined) {
  writeFileSync(recordTo, JSON.stringify(recorded));
  console.log(`\nrecorded ${Object.keys(recorded.kv).length} KV values and ${Object.keys(recorded.reads).length} blob ranges to ${recordTo}`);
}
