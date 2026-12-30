// Keeping the verified ROMs in a cache that evicts by last open.
//
// Ether keeps this plugin's library in its media cache, one namespace a library, beside playback
// segments and other plugins' files (`blobcache/pool.go`, since `integration/0326`; ADR-0063). The
// owner sets the cache's budget and may set a limit for this library; the plugin declares none. When
// a write needs room, Ether deletes idle files **least recently opened first**, size and value
// ignored; `Put` and `Open` (every `cache.read`, `archive.list`, `archive.open`) set the time. A
// plugin cannot pin or rank a blob. The figures below were measured under the cache as it was before
// that: a 2 GiB namespace quota inside a 10 GiB cap.
//
// So the order is the one thing the plugin controls. A verified ROM blob is small and is the whole
// point of a play; a 521 MB LaunchBox extract, a 700 MB disc archive or a 173 MB dump is a temporary
// that is cheap to fetch again. Left alone, every new temporary is newer than every ROM, and the
// sweep removes the ROMs first: measured live, 39 of 41. Opening the ROMs before each large write
// makes them newer than every temporary already there, which the sweep then removes first.
//
// The refresh is one byte read per verified record (`cache.read` is 20 units, `kv.get` 5,
// `wasm.DefaultCosts`), so it runs only where a call can afford it, only after enough has been
// written to matter, and only over as many bytes of ROMs as the quota can hold beside a temporary.
//
// **The catalogue comes before the ROMs** (ADR-0028). The ROMs were not the only small blobs the
// sweep took: one test that prepared five multi-disc sets (332 MB to 1.18 GB each) evicted 69 of 73
// per-platform index blobs, and a platform whose index is gone lists nothing until it is imported
// again. An index blob costs a full import to rebuild; a verified ROM costs one download. So a
// refresh opens, in this order, oldest-opened first: the verified ROMs, then the catalogue's other
// small blobs (set indexes, Minerva listings and DATs, LaunchBox texts, clone lists), then every
// index blob. The last opened is the last the sweep takes. Each tier has its own time, so a long
// list of ROMs never starves the index. Measured cost of the index tier at 73 platforms: 73 `kv.get`
// for the metas and 73 one-byte `cache.read`s, 1,825 units.
//
// Since ADR-0028 the large temporaries go to their own namespace, so in the normal case nothing
// written beside these blobs is large except a verified disc extract. This guard is what still
// protects them from that, and on a host that refuses the temporaries key.
// (That namespace is not shipped: ADR-0028's amendment.)
//
// **The plugin deletes** each large temporary once used (`cache.delete`, ether#631; ADR-0030;
// `sources/discard.ts`). The guard stays, as a safety net that is cheap because it rarely fires: a
// temporary is not counted towards the next
// refresh (`guardedCacheWrite`), so it refreshes after {@link KEEP_EVERY_BYTES} of what *stays*
// (verified extracts, durable archives, fetched BIOS files) and still orders those so the index is the
// last the sweep takes. It still matters for a temporary a killed call never deleted, and for the
// moment a 1.2 GB archive sits beside a nearly full cache. {@link keptRefs} is the other half: what
// must never be deleted.
//
// **A play does not wait for it** (ADR-0068). The guard runs inside the job that downloads a game,
// which the player waits on, and a refresh took up to 9 s. The index's routine protection is the
// maintenance tick, which opens every index blob every 15 minutes (`readPlatformState` →
// `IndexStore.probe`, ADR-0024); the guard is only the backstop for a burst of the plugin's own
// writes faster than that, so it refreshes once per GiB rather than once per 64 MiB.

import { appendAll } from "../guest-limits.ts";
import type { Host } from "../host.ts";
import { RECENT_ARCHIVES_KEY, type CacheWriteGuard } from "../sources/blob.ts";
// @full-only
import { BIOS_FILE_KEY } from "../sources/bios-file.ts";
// @end-full
import { PROGRESS_KEY } from "../sources/ingest.ts";
import { toBytes } from "../sources/bytes.ts";
import { IndexStore } from "../sources/store.ts";
import { recallVerified, verifiedKey, type VerifiedBlob } from "./resolve.ts";
import { trustedKey } from "../sources/trusted.ts";

/** Where the bytes written since the last refresh are counted. One key, whatever the cache holds. */
export const KEEP_STATE_KEY = "cache:v1:keep";

/**
 * Refresh before a write once this much that stays has been written since the last refresh.
 *
 * **1 GiB, so a play almost never waits for it** (ADR-0068; it was 64 MiB). The refresh runs before
 * the download in the job a player waits on, up to 9 s (the three tiers' times), and at 64 MiB about
 * one small game in four fetched by the job waited for it (measured 2026-12-01). What it protects:
 *
 * - **The index** is opened by every maintenance tick anyway (ADR-0024), so a write can evict it only
 *   after the cache has given up everything opened before that tick. The guard adds protection only
 *   against the plugin's own kept writes piling up between two ticks: a burst of disc sets, as in the
 *   measured failure (3.6 GB of sets lost 69 of 73 index blobs, ADR-0028). At this figure the
 *   refresh still fires inside such a burst, after its first GiB.
 * - **The ROMs and the catalogue's other blobs** are refreshed only here, now less often. They cost
 *   a download or a rebuild when lost, which ADR-0024 ranks below an index blob, and the temporaries
 *   that used to evict them are deleted once used (ADR-0030).
 *
 * The 64 MiB figure was sized for a 2 GiB namespace quota that no longer exists: the cache is the
 * owner's media pool, shared with playback segments that the guard never counted (contract, "In the
 * pin since `7b3f6b64b`"). The same as {@link KEEP_BUDGET_BYTES} by coincidence, not by rule.
 */
export const KEEP_EVERY_BYTES = 1024 * 1024 * 1024;

/**
 * At most this many bytes of verified ROMs are kept warm, newest verification first.
 *
 * Half the default quota. Refreshing more than the quota can hold beside a temporary would only
 * make the sweep take ROMs in an order of its choosing; past this, the oldest verifications age out.
 */
export const KEEP_BUDGET_BYTES = 1024 * 1024 * 1024;

/** Wall time one refresh may take before it stops, most valuable records first. */
export const KEEP_TIME_MS = 2_000;

/**
 * Calls whose unit budget is below this never refresh.
 *
 * A viewer resolve has 50,000 units (`UnitsForDeadline`, 5 s); a thousand records would spend half
 * of them. A job has the granted budget (4,000,000,000 here). The bytes keep counting, so the next
 * job write refreshes instead.
 */
export const KEEP_MIN_UNIT_BUDGET = 10_000_000;

/** Wall time the catalogue tier of one refresh may take. */
export const KEEP_CATALOGUE_TIME_MS = 2_000;

/** At most this many catalogue pointer records are read per refresh. */
export const KEEP_CATALOGUE_MAX_KEYS = 1_000;

/**
 * Wall time the index tier may take. Generous on purpose: it is the tier that matters most, and 73
 * platforms are 146 host calls, far inside it. Past it, the platforms not reached keep their place.
 */
export const KEEP_INDEX_TIME_MS = 5_000;

/**
 * KV records that point at the catalogue's small blobs, opened before the index and after the ROMs.
 *
 * Each value is a `blob:` ref or JSON naming refs; every ref found in it is opened. Least costly to
 * rebuild first, so the set index (one per platform, rebuilt by a Build) is opened last of these.
 */
export const CATALOGUE_POINTER_PREFIXES: readonly string[] = [
  // @full-only
  "files:v2:", // archive.org file listings
  "rroms:v2:index",
  // @end-full
  "clonelists:v2:",
  "pubplan:v1:", // the 1G1R choice of each platform, kept for the next build of the same games
  // @full-only
  "minerva-list:v3:",
  "minerva-dat:v1:",
  "minerva-torrent:v2:",
  "minerva:v5:",
  "collections:lookup:v1:",
  "collections:v1:",
  // @end-full
  // @marketplace "stock:v1", // what the source plugins hold of each platform
];

const BLOB_REF = /blob:[0-9a-f]{64}/g;

/** The records of the source plugin that name blobs too: those kept warm, and those only never deleted. */
let more: { warm: readonly string[]; held: readonly string[] } = { warm: [], held: [] };

/** Keep what these records name as well (`editions/sources.ts`). */
export function alsoKeep(records: typeof more): void {
  more = records;
}

interface KeepState {
  /** Bytes written through the guard since the last refresh. */
  bytesSince: number;
  /** When the last refresh ran, epoch ms. */
  at: number;
}

async function readState(host: Host): Promise<KeepState | null> {
  try {
    const raw = await host.kv.get(KEEP_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KeepState>;
    if (typeof parsed.bytesSince !== "number" || typeof parsed.at !== "number") return null;
    return { bytesSince: parsed.bytesSince, at: parsed.at };
  } catch {
    return null;
  }
}

/** What one refresh did. */
export interface KeepReport {
  /** Records whose blob was read, and so is now newer than every temporary. */
  touched: number;
  /** Records whose blob was gone, now deleted so the file is found and verified again. */
  forgotten: number;
  /** Records left alone: past the byte budget, or the time ran out. */
  skipped: number;
}

/**
 * Open every verified blob worth keeping, most recently verified **last**, so it is the newest.
 *
 * Records are taken newest verification first until {@link KEEP_BUDGET_BYTES}; that set is then read
 * oldest first, so if the sweep ever has to reach into it, it takes the least recent.
 */
export async function keepVerifiedWarm(
  host: Host,
  options: { now?: () => number; budgetBytes?: number; timeMs?: number } = {},
): Promise<KeepReport> {
  const now = options.now ?? Date.now;
  const budget = options.budgetBytes ?? KEEP_BUDGET_BYTES;
  const deadline = now() + (options.timeMs ?? KEEP_TIME_MS);
  const report: KeepReport = { touched: 0, forgotten: 0, skipped: 0 };

  const keys = await host.kv.list(verifiedKey(""));
  const records: Array<{ key: string; blob: VerifiedBlob }> = [];
  for (const key of keys) {
    if (now() >= deadline) {
      report.skipped += keys.length - records.length;
      break;
    }
    const blob = await recallVerified(host.kv, key.slice(verifiedKey("").length));
    if (blob !== null) records.push({ key, blob });
  }
  // ISO timestamps sort as strings; a record without one sorts oldest.
  records.sort((a, b) => (a.blob.at < b.blob.at ? 1 : a.blob.at > b.blob.at ? -1 : 0));

  const kept: typeof records = [];
  let bytes = 0;
  for (const record of records) {
    if (bytes + record.blob.size > budget) {
      report.skipped += 1;
      continue;
    }
    bytes += record.blob.size;
    kept.push(record);
  }

  for (let at = kept.length - 1; at >= 0; at -= 1) {
    if (now() >= deadline) {
      report.skipped += at + 1;
      break;
    }
    const { key, blob } = kept[at]!;
    let present = false;
    try {
      present = blob.size <= 0 || toBytes(await host.cache.read(blob.blob, { offset: 0, length: 1 })).length > 0;
    } catch {
      // Missing or unreadable: the same answer as `checkVerified` gives.
    }
    if (present) {
      report.touched += 1;
    } else {
      await host.kv.delete(key);
      report.forgotten += 1;
    }
  }
  return report;
}

/** What the catalogue tier did. */
export interface CatalogueKeepReport {
  /** Distinct refs found behind the pointer records read. */
  refs: number;
  /** Refs opened, and so now newer than every temporary and every ROM. */
  touched: number;
  /** Refs already gone. Their owners notice on their next read and rebuild; nothing is deleted here. */
  missing: number;
  /** Pointer records not read: past the key cap, or the time ran out. */
  skipped: number;
}

/**
 * Open every small catalogue blob the KV pointers name ({@link CATALOGUE_POINTER_PREFIXES}).
 *
 * The pointers are read in prefix order and their refs opened in the same order, so the last
 * prefixes end newest. A missing ref is only counted: the module that owns it already treats an
 * unreadable blob as absent and rebuilds it (`MinervaProvider.readStored`, `CollectionIndexer`).
 */
export async function keepCatalogueWarm(
  host: Host,
  options: { now?: () => number; timeMs?: number; maxKeys?: number } = {},
): Promise<CatalogueKeepReport> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeMs ?? KEEP_CATALOGUE_TIME_MS);
  const maxKeys = options.maxKeys ?? KEEP_CATALOGUE_MAX_KEYS;
  const report: CatalogueKeepReport = { refs: 0, touched: 0, missing: 0, skipped: 0 };

  const keys: string[] = [];
  for (const prefix of [...CATALOGUE_POINTER_PREFIXES, ...more.warm]) appendAll(keys, await host.kv.list(prefix));
  const seen = new Set<string>();
  let readKeys = 0;
  for (const key of keys) {
    if (readKeys >= maxKeys || now() >= deadline) {
      report.skipped += keys.length - readKeys;
      break;
    }
    readKeys += 1;
    const value = await host.kv.get(key);
    for (const ref of value?.match(BLOB_REF) ?? []) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      report.refs += 1;
      try {
        if (toBytes(await host.cache.read(ref, { offset: 0, length: 1 })).length > 0) {
          report.touched += 1;
          continue;
        }
      } catch {
        // Gone; counted below.
      }
      report.missing += 1;
    }
  }
  return report;
}

/** What the index tier did. */
export interface IndexKeepReport {
  /** Platforms whose index blob holds anything. */
  platforms: number;
  /** Index blobs opened, and so the newest blobs in the namespace. */
  touched: number;
  /** Index blobs found gone, now marked lost so maintenance imports them again first. */
  lost: number;
  /** Platforms not reached in the time. */
  skipped: number;
}

/**
 * Open every platform's index blob, one byte each, through `IndexStore.probe`.
 *
 * The probe is the one maintenance runs every tick (ADR-0024): a blob that answers is renewed, and
 * one that does not is marked `idx:v1:<slug>:lost`, which maintenance re-imports ahead of any other
 * re-import. So a refresh before a large write both protects the index and reports what was lost.
 */
export async function keepIndexWarm(
  host: Host,
  options: { now?: () => number; timeMs?: number } = {},
): Promise<IndexKeepReport> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeMs ?? KEEP_INDEX_TIME_MS);
  const report: IndexKeepReport = { platforms: 0, touched: 0, lost: 0, skipped: 0 };
  const store = new IndexStore(host.kv, host);
  const metas = (await store.platforms()).filter((meta) => meta.blob.bytes > 0);
  report.platforms = metas.length;
  for (let at = 0; at < metas.length; at += 1) {
    if (now() >= deadline) {
      report.skipped += metas.length - at;
      break;
    }
    const meta = metas[at]!;
    if (await store.probe(meta.slug, meta)) report.touched += 1;
    else report.lost += 1;
  }
  return report;
}

/** Whether this call has the budget for a refresh. A host that cannot say is assumed to. */
async function canAfford(host: Host): Promise<boolean> {
  try {
    const budget = (await host.runtime.limits()).unitBudget;
    return typeof budget !== "number" || budget >= KEEP_MIN_UNIT_BUDGET;
  } catch {
    return true;
  }
}

/** The thresholds a guard uses; the defaults are the constants above. Smaller ones are for tests. */
export interface KeepOptions {
  everyBytes?: number;
  budgetBytes?: number;
  timeMs?: number;
  catalogueTimeMs?: number;
  indexTimeMs?: number;
}

/**
 * One refresh: the three tiers, least valuable first, so the index ends newest.
 *
 * Exported for maintenance and tests; the guard below is what runs it before large writes.
 */
export async function keepWarm(
  host: Host,
  options: Omit<KeepOptions, "everyBytes"> = {},
): Promise<{ roms: KeepReport; catalogue: CatalogueKeepReport; index: IndexKeepReport }> {
  const roms = await keepVerifiedWarm(host, {
    ...(options.budgetBytes !== undefined ? { budgetBytes: options.budgetBytes } : {}),
    ...(options.timeMs !== undefined ? { timeMs: options.timeMs } : {}),
  });
  const catalogue = await keepCatalogueWarm(host, options.catalogueTimeMs !== undefined ? { timeMs: options.catalogueTimeMs } : {});
  const index = await keepIndexWarm(host, options.indexTimeMs !== undefined ? { timeMs: options.indexTimeMs } : {});
  return { roms, catalogue, index };
}

/**
 * A guard for `setCacheWriteGuard`: refresh when due, count what was written.
 *
 * The one place the write path decides to refresh: before a write, once {@link KEEP_EVERY_BYTES}
 * have been counted since the last refresh (or none ever was). Before rather than after, because a
 * refresh after the write still runs inside the job the player waits on, and the write it should
 * have protected against has already swept.
 */
export function keepVerifiedGuardWith(options: KeepOptions = {}): CacheWriteGuard {
  const everyBytes = options.everyBytes ?? KEEP_EVERY_BYTES;
  return {
    async before(host) {
      const state = await readState(host);
      if (state !== null && state.bytesSince < everyBytes) return;
      if (!(await canAfford(host))) return;
      const { roms: report, catalogue, index } = await keepWarm(host, options);
      if (report.touched + report.forgotten + catalogue.refs + index.platforms > 0) {
        console.log(
          `[cache] before a large write: ${index.touched}/${index.platforms} index blobs, ` +
            `${catalogue.touched}/${catalogue.refs} catalogue blobs and ${report.touched} verified blobs kept warm; ` +
            `${index.lost} index and ${catalogue.missing} catalogue blobs and ${report.forgotten} verified blobs were already evicted`,
        );
      }
      await host.kv.put(KEEP_STATE_KEY, JSON.stringify({ bytesSince: 0, at: Date.now() } satisfies KeepState));
    },
    async after(host, bytes) {
      if (!(bytes > 0)) return;
      const state = (await readState(host)) ?? { bytesSince: 0, at: 0 };
      await host.kv.put(KEEP_STATE_KEY, JSON.stringify({ ...state, bytesSince: state.bytesSince + bytes } satisfies KeepState));
    },
  };
}

/** The guard the plugin installs. */
export const keepVerifiedGuard: CacheWriteGuard = keepVerifiedGuardWith();

/**
 * KV records whose refs are in use by a pass still running, besides the catalogue's pointers: a dump
 * read across slices (`ingest.ts`, `dumpCursorKey`: the dump archive and its signature pieces).
 */
export const IN_PROGRESS_POINTER_PREFIXES: readonly string[] = [`${PROGRESS_KEY}:dump:`];

/**
 * Every ref a record this plugin keeps still names, for `setKeptRefs` (`sources/discard.ts`).
 *
 * **What Ether serves**: verified files (`verified:v2:*`, played as their `blobRef`), fetched BIOS
 * files (served as a blob descriptor), and recent archives kept `durable` (handed to Ether as container
 * volumes). **What the catalogue reads**: every ref behind {@link CATALOGUE_POINTER_PREFIXES} and
 * every platform's index blob. **What a pass is part way through**: {@link IN_PROGRESS_POINTER_PREFIXES}.
 *
 * Not here, on purpose: a kept dump read's `dump` field (`dump-pile.ts`). It is the dump's content
 * hash, compared and never opened, and naming it would stop the dump from ever being deleted.
 * Saves and states live in the durable namespace, not the cache (`intake/durable.ts`); the copy a
 * download serves from the cache is made again when it is missing.
 *
 * Read in full, with no time or key cap: a missed record is a deleted served file. Its cost is the
 * keep-warm walk's, once a minute at most (`discard.ts` caches it).
 */
export async function keptRefs(host: Host): Promise<Map<string, Set<string>>> {
  const refs = new Map<string, Set<string>>();
  const hold = (ref: string, key: string) => {
    let holders = refs.get(ref);
    if (holders === undefined) {
      holders = new Set();
      refs.set(ref, holders);
    }
    holders.add(key);
  };
  const add = (key: string, value: string | null | undefined) => {
    for (const ref of value?.match(BLOB_REF) ?? []) hold(ref, key);
  };
  for (const key of await host.kv.list(verifiedKey(""))) {
    const blob = await recallVerified(host.kv, key.slice(verifiedKey("").length));
    if (blob !== null) hold(blob.blob, key);
  }
  // A trusted set's copy (ADR-0049): an archive or member served by name, as kept as a verified one.
  for (const key of await host.kv.list(trustedKey(""))) add(key, await host.kv.get(key));
  // @full-only
  for (const key of await host.kv.list(BIOS_FILE_KEY)) add(key, await host.kv.get(key));
  // @end-full
  try {
    const recent = JSON.parse((await host.kv.get(RECENT_ARCHIVES_KEY)) ?? "[]") as unknown;
    if (Array.isArray(recent)) {
      for (const entry of recent) {
        if (entry?.durable === true && typeof entry.blob === "string") hold(entry.blob, RECENT_ARCHIVES_KEY);
      }
    }
  } catch {
    // An unreadable list names nothing durable that `archiveForChecking` would reuse either.
  }
  for (const prefix of [...CATALOGUE_POINTER_PREFIXES, ...IN_PROGRESS_POINTER_PREFIXES, ...more.warm, ...more.held]) {
    for (const key of await host.kv.list(prefix)) add(key, await host.kv.get(key));
  }
  for (const meta of await new IndexStore(host.kv, host).platforms()) add(`index:${meta.slug}`, JSON.stringify(meta));
  return refs;
}
