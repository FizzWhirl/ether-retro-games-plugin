// One platform's state, read once, and the pure rules that decide what maintenance does with it.
//
// Before this, whether a platform was imported, published, current with its source, current with
// this build's item shape and import format, current with the operator's 1G1R setting, and indexed
// for playback was spread across five KV records, and `maintain` re-read and re-combined them inline
// in every phase. This module is the read model: `readPlatformState` gathers the records into one
// value, and each `*Work` function is a pure decision over it, so the rules are a table that can be
// tested without a host — and `maintain` is left with budgets, caps and counting.
//
// Storage is unchanged: each record is still written by the module that owns it (ingest, the index
// store, the publisher, the refresher). Only reading and deciding moved here.

import type { Host } from "../host.ts";
import type { IngestStatus } from "../sources/ingest.ts";
import type { IndexStore } from "../sources/store.ts";
import { BlobStore } from "../sources/blob.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { LIBRARY_KEY } from "../library.ts";
import { publishedSelection, readPublishedParsed } from "./publish.ts";
import { PublishedHashes } from "./published-hashes.ts";
import { cloneListKey } from "../sources/clonelists.ts";
import { formatWanted } from "../sources/ingest.ts";
import { sourcesBuiltAt } from "./sourced.ts";
import { CHD_SET_PLATFORMS, chdSetsToken } from "./chd-set.ts";

/** Everything maintenance knows about one platform. */
export interface PlatformState {
  slug: string;
  /** A Hasheous dump: read a slice per call, and only on a path allowed to start dumps. */
  heavy: boolean;
  /** From the import progress record: `pending`, `partial`, `ingested`, `failed`, `unavailable`. */
  ingest: { state: string; at: number | null };
  /**
   * From the stored index: when this revision was written, and by which import format (absent = 0).
   * `sourceUrl` is where the import came from, so a repin can be noticed. `lost` when the index blob was
   * evicted from the cache (`IndexStore.probe`): the platform answers nothing until it is imported again (ADR-0024). `accountOnly` when it holds games only En-ROMs
   * supplies (`PlatformMeta.accountOnly`, ADR-0091).
   */
  meta: { builtAt: string; format: number; sourceUrl: string; signature?: string; prebuilt?: boolean; lost?: boolean; accountOnly?: boolean; withoutEnRoms?: boolean } | null;
  /** From the publish record: what the item store was last written from, and how. */
  publish: { builtAt: string | null; shape: string | null; selection: string | null; art: string | null; cloneList: string } | null;
  /** A publish changed Ether's items and has not finished (`publishOpenKey`), so the record above does not say what Ether holds. */
  publishOpen?: boolean;
  /** The curated clone list in force now, as its `blob:` reference, or "" when none is stored. */
  cloneList: string;
  /** When the source was last checked and found current (epoch ms). */
  checkedAt: number | null;
  /** When the set index was built (epoch ms); `undefined` when this read did not load it. */
  indexBuiltAt?: number | null;
  /** The set index a 1G1R publish consults (`sourcesBuiltAt`); `undefined` when this read did not load it. */
  sourcesAt?: number | null;
  /** What the platform's CHD ZIPs are planned from (`chdSetsToken`); absent off `CHD_SET_PLATFORMS`. */
  chdSets?: string | null;
}

/** What this build wants every platform to match. */
export interface Wanted {
  now: number;
  /** `ITEM_SHAPE`: the field set a publish writes. */
  shape: string;
  /** The 1G1R selection fingerprint from the live settings. */
  selection: string;
  /** Whether an archive.org account is saved: without one, games only En-ROMs supplies are not published (ADR-0091). */
  signedIn: boolean;
  /** `decoration`: the cover source and the metadata services off when the items were decorated. */
  art: string;
  /** `INGEST_FORMAT`. */
  format: number;
  /** Whether this call may start reading a dump. */
  dumps: boolean;
  /** How long a failed import waits before it is retried. */
  failedRetryMs: number;
  /** How long a source check counts as current. */
  freshnessMs: number;
  /** How old a set index may get before it is rebuilt. */
  indexRefreshMs: number;
}

// ---------------------------------------------------------------------------------------------
// The decisions. Each answers one phase's question for one platform, and none touches the host.
// ---------------------------------------------------------------------------------------------

/**
 * Phase 1: does the item store need writing again for an already-imported platform?
 *
 * Three independent reasons, reported separately because maintenance caps them differently:
 * - **`rebuilt`** — the index was written after the last publish (`builtAt` moved), which catches a
 *   revision that renamed titles and changed no id. Also a publish that did not finish, whatever it was
 *   for: 1G1R turned on and off again part-way left games missing under a record that matched.
 * - **`shape`** — this build declares a different field set; ids, titles and timestamps are all
 *   unchanged, so nothing else would notice. Measured: a new `platform` field changed nothing on
 *   68,928 games until each happened to be re-imported.
 * - **`selection`** — the operator's 1G1R setting changed; only `publish` reads it. Measured: 9,087
 *   variants stayed published across 45 platforms because nothing asked again. Also an archive.org
 *   account saved or removed on a platform with games only En-ROMs supplies (`publishedSelection`, ADR-0091).
 * - **`art`** — the items' cover URLs were built for another image source, or from a fallback
 *   listing (ADR-0029). Like `shape`, an upgrade or an outage, and capped like one.
 * - **`cloneList`** — a curated clone list arrived or changed since the last publish, which changes
 *   which releases 1G1R keeps and nothing else, so with 1G1R off it is no reason. Measured 2026-11-23: Game Boy's list was fetched and
 *   the platform never published again, because only `publish` itself compared it.
 *
 * A missing or unreadable publish record counts as `rebuilt`: what cannot be proved current is
 * written again, never assumed to be.
 */
export function publishWork(
  state: PlatformState,
  wanted: Wanted,
): { rebuilt: boolean; shape: boolean; selection: boolean; art: boolean; cloneList: boolean } | null {
  if (state.ingest.state !== "ingested" || state.meta === null) return null;
  const rebuilt = state.publish?.builtAt !== state.meta.builtAt || state.publishOpen === true;
  const shape = !rebuilt && state.publish?.shape !== wanted.shape;
  const selection = !rebuilt && state.publish?.selection !== publishedSelection(wanted.selection, state.meta.accountOnly === true && !wanted.signedIn, state.sourcesAt ?? null, state.chdSets ?? null);
  const art = !rebuilt && state.publish?.art !== wanted.art;
  const cloneList = !rebuilt && (state.publish?.cloneList ?? "") !== (wanted.selection.startsWith("off:") ? "" : state.cloneList);
  return rebuilt || shape || selection || art || cloneList ? { rebuilt, shape, selection, art, cloneList } : null;
}

/**
 * Phase 3: a platform with no usable import yet.
 *
 * `wait` for a failure retried less than `failedRetryMs` ago (a malformed source retried every tick
 * is not progress); `defer` for a dump this call may not start (the owner's build reads it);
 * `import` otherwise.
 */
export function importWork(state: PlatformState, wanted: Wanted): "import" | "wait" | "defer" | null {
  if (state.ingest.state === "ingested") return null;
  if (state.ingest.state === "failed" && state.ingest.at !== null && wanted.now - state.ingest.at < wanted.failedRetryMs) {
    return "wait";
  }
  if (state.heavy && !wanted.dumps && state.ingest.state === "pending") return "defer";
  return "import";
}

/**
 * Phase 3b: an imported platform built by an older import format, so a fix to grouping, packing or
 * ids reaches it without its source moving — or one imported from a source the pin no longer names,
 * so a repinned platform is rebuilt from its new source at once rather than at the next daily check,
 * `defer` for a dump this call may not start.
 */
export function reimportWork(state: PlatformState, wanted: Wanted, sourceUrl?: string, signature = ""): "reimport" | "defer" | null {
  if (state.ingest.state !== "ingested" || state.meta === null) return null;
  // A pin to one signature source is part of where the catalogue comes from (`SIGNATURE_PINNED`).
  const repinned =
    (sourceUrl !== undefined && state.meta.sourceUrl !== "" && state.meta.sourceUrl !== sourceUrl) || (state.meta.signature ?? "") !== signature;
  // Built without En-ROMs for want of an account, it holds none of its games: a saved account brings
  // them only by an import, not a publish (`PlatformMeta.withoutEnRoms`). Only one this install built:
  // a built catalogue is never published without En-ROMs, and adopting the same one again would repeat.
  // @full-only
  const enRoms = state.meta.withoutEnRoms === true && state.meta.prebuilt !== true && wanted.signedIn;
  if (state.meta.format >= Math.min(wanted.format, formatWanted(state.slug)) && !repinned && state.meta.lost !== true && !enRoms) return null;
  // @end-full
  // @marketplace if (state.meta.format >= Math.min(wanted.format, formatWanted(state.slug)) && !repinned && state.meta.lost !== true) return null;
  return state.heavy && !wanted.dumps ? "defer" : "reimport";
}

/**
 * Phase 4: should the source be asked whether it moved? `fresh` when it was found current within
 * `freshnessMs`, which is what turns a 15-minute heartbeat into a daily check.
 */
export function checkWork(state: PlatformState, wanted: Wanted): "check" | "fresh" | null {
  if (state.ingest.state !== "ingested") return null;
  if (state.checkedAt !== null && wanted.now - state.checkedAt < wanted.freshnessMs) return "fresh";
  return "check";
}

/**
 * Phase 5: should the set index be built or rebuilt?
 *
 * Built lazily: a platform gets an index once it is published — the moment its games are browsable
 * and "published means playable" has to hold — and rebuilt when older than `indexRefreshMs`. An
 * imported but unpublished platform does not start costing metadata reads.
 */
export function indexWork(state: PlatformState, wanted: Wanted): "build" | "rebuild" | null {
  if (state.ingest.state !== "ingested" || state.indexBuiltAt === undefined) return null;
  if (state.indexBuiltAt === null) return (state.publish?.builtAt ?? null) !== null ? "build" : null;
  return wanted.now - state.indexBuiltAt >= wanted.indexRefreshMs ? "rebuild" : null;
}

// ---------------------------------------------------------------------------------------------
// Reading. One function per record, then one that assembles them.
// ---------------------------------------------------------------------------------------------

/** The publish record's three fields; an unreadable record reads as absent. */
async function readPublish(host: Host, slug: string): Promise<PlatformState["publish"]> {
  try {
    const parsed = (await readPublishedParsed(host, slug)) as { builtAt?: unknown; shape?: unknown; selection?: unknown; art?: unknown; cloneList?: unknown } | null;
    if (parsed === null) return null;
    return {
      builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : null,
      shape: typeof parsed.shape === "string" ? parsed.shape : null,
      selection: typeof parsed.selection === "string" ? parsed.selection : null,
      art: typeof parsed.art === "string" ? parsed.art : null,
      // Omitted from the record when no list was in force (`publish.ts`), so absent reads as "".
      cloneList: typeof parsed.cloneList === "string" ? parsed.cloneList : "",
    };
  } catch {
    return null;
  }
}

/** The KV key holding the last successful source check for one platform. */
export function checkedKey(slug: string): string {
  return `maintain:v1:checked:${slug}`;
}

async function readChecked(host: Host, slug: string): Promise<number | null> {
  const raw = await Promise.resolve(host.kv.get(checkedKey(slug)));
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : null;
}

/**
 * When the complete set index was built, or null when there is none (or only a partial one).
 *
 * From the small lookup record (`CollectionIndexer.builtAt`), not the whole index: this is asked
 * for every imported platform on every maintenance tick, and loading the index to read one date
 * parsed 2.4 MB for `arcade` alone.
 */
async function readIndexBuiltAt(host: Host, slug: string): Promise<number | null> {
  return await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).agedFrom(slug, async () => await accountConfigured(host));
}

/**
 * One platform's state. `withIndex` also loads the set index's age, which is a blob read and only
 * phase 5 needs; without it `indexBuiltAt` is `undefined` and `indexWork` answers null.
 */
export async function readPlatformState(
  host: Host,
  store: IndexStore,
  status: IngestStatus,
  source: { slug: string; heavy?: boolean },
  options: { withIndex?: boolean } = {},
): Promise<PlatformState> {
  const progress = status.platforms[source.slug];
  const at = progress?.at ? Date.parse(progress.at) : Number.NaN;
  const meta = await store.platform(source.slug);
  // One byte of the index blob: notices an eviction, and keeps the blob recently opened in the
  // cache's eyes, every tick (ADR-0024).
  const lost = meta !== null && ((await store.lost(source.slug)) || !(await store.probe(source.slug, meta)));
  const publish = await readPublish(host, source.slug);
  return {
    slug: source.slug,
    heavy: source.heavy === true,
    ingest: { state: progress?.state ?? "pending", at: Number.isFinite(at) ? at : null },
    meta:
      meta === null
        ? null
        // @full-only
        : { builtAt: meta.builtAt, format: meta.format ?? 0, sourceUrl: meta.source?.url ?? "", ...(meta.source?.signature ? { signature: meta.source.signature } : {}), ...(meta.source?.prebuilt ? { prebuilt: true } : {}), ...(lost ? { lost } : {}), ...((meta.accountOnly?.length ?? 0) > 0 ? { accountOnly: true } : {}), ...(meta.withoutEnRoms === true ? { withoutEnRoms: true } : {}) },
        // @end-full
        // @marketplace   : { builtAt: meta.builtAt, format: meta.format ?? 0, sourceUrl: meta.source?.url ?? "", ...(meta.source?.signature ? { signature: meta.source.signature } : {}), ...(meta.source?.prebuilt ? { prebuilt: true } : {}), ...(lost ? { lost } : {}), ...((meta.accountOnly?.length ?? 0) > 0 ? { accountOnly: true } : {}) },
    publish,
    publishOpen: await new PublishedHashes(host).open(source.slug),
    cloneList: (await host.kv.get(cloneListKey(source.slug))) ?? "",
    checkedAt: await readChecked(host, source.slug),
    ...(options.withIndex === true ? { indexBuiltAt: await readIndexBuiltAt(host, source.slug) } : {}),
    // Only for a platform published with 1G1R on, the one case it is part of the selection: the settings
    // and one small `kv.get` (the lookup record), what the publish itself reads, so the two agree.
    ...(publish?.selection?.startsWith("on:") === true ? { sourcesAt: await sourcesBuiltAt(host, source.slug) } : {}),
    // Only on a platform whose multi-disc games may be published as their CHDs: what the publish reads.
    ...(CHD_SET_PLATFORMS.has(source.slug) ? { chdSets: await chdSetsToken(host, source.slug) } : {}),
  };
}
