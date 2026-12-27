// Deleting the large temporaries this plugin writes, once it has finished with them.
//
// `cache.delete(blobRef)` (ether#631) removes a blob from **every** cache namespace the calling
// plugin owns and frees its quota at once. It is idempotent (an absent or already evicted ref
// succeeds), refused in a read-only tool context, and validates `blob:<sha256>`
// (`internal/plugins/host_kinds.go`, `CacheDelete`; `internal/blobcache/blobcache.go`,
// `HostBackends` → `Namespace.Delete`).
//
// **A ref is content, not a file, and the host keeps no reference count.** `blob:<sha256>` names
// bytes; the same bytes written twice (an archive fetched once to check a member and once as a
// container volume, a disc extracted while checking another disc that an earlier pass verified)
// are one blob, and deleting the temporary deletes the copy Ether serves: the item's `blobRef`
// then fails `Namespace.Open` with `ErrNotFound` until it is resolved again. So nothing is deleted
// that a record this plugin keeps still names ({@link setKeptRefs}, supplied by `intake/keep.ts`),
// or that this instance wrote to keep ({@link noteKept}). The check reads KV, and is not atomic with
// the delete: another instance recording the same bytes in between is the residual race, and it
// costs that item one re-resolve.
//
// Never throws: a discard that fails leaves a temporary for the cache's own sweep.

import type { Host } from "../host.ts";

/** Every ref the plugin's own records still name, each with the KV keys (or labels) that name it. */
export type KeptRefs = (host: Host) => Promise<Map<string, Set<string>>>;

let keptRefs: KeptRefs | null = null;

/**
 * Install what says which refs are kept. **Without one, nothing is ever deleted**: this module sits
 * below the intake, which is what knows the records, and guessing "nothing is kept" would be the
 * one unsafe default.
 */
export function setKeptRefs(provider: KeptRefs | null): KeptRefs | null {
  const previous = keptRefs;
  keptRefs = provider;
  memo = null;
  return previous;
}

/** Refs this instance wrote to keep, which may not be behind a KV record yet. */
const noted = new Set<string>();
const NOTED_MAX = 20_000;

/** Say that a ref is kept (a verified file, a durable download, anything `cache.put` wrote). */
export function noteKept(ref: string): void {
  if (noted.size >= NOTED_MAX) noted.clear();
  noted.add(ref);
}

/**
 * The kept set, read at most once a minute per instance. Reading it is one `kv.get` per record, the
 * same walk keep-warm makes; the notes above cover what this instance kept since, and a caller that
 * has just deleted a record says so (`released`), so a stale copy does not keep what it named.
 */
const KEPT_MEMO_MS = 60_000;
let memo: { at: number; refs: Map<string, Set<string>> } | null = null;

/** For tests: forget the cached kept set and the notes. */
export function resetDiscards(): void {
  memo = null;
  noted.clear();
}

async function kept(host: Host): Promise<Map<string, Set<string>> | null> {
  if (keptRefs === null) return null;
  const now = Date.now();
  if (memo === null || now - memo.at >= KEPT_MEMO_MS) memo = { at: now, refs: await keptRefs(host) };
  return memo.refs;
}

/**
 * Calls whose unit budget is below this never delete: reading the kept set is one `kv.get` per
 * record, and a viewer call (50,000 units, 5 s) has no room for it. The same floor as keep-warm's
 * (`KEEP_MIN_UNIT_BUDGET`); what such a call leaves, the next job call or the sweep removes.
 */
export const DISCARD_MIN_UNIT_BUDGET = 10_000_000;

async function affordable(host: Host): Promise<boolean> {
  try {
    const budget = (await host.runtime.limits()).unitBudget;
    return typeof budget !== "number" || budget >= DISCARD_MIN_UNIT_BUDGET;
  } catch {
    return true;
  }
}

/**
 * Delete temporaries the caller has finished with. Returns the refs actually deleted.
 *
 * `why` names the temporaries in the log line, so a cache that shrinks can be explained.
 * `released` lists KV keys the caller has just deleted (a finished pass's cursor), which no longer
 * keep what they named even if this instance's copy of the kept set still says they do.
 */
export async function discardTemporaries(
  host: Host,
  refs: readonly string[],
  why: string,
  released: readonly string[] = [],
): Promise<string[]> {
  if (refs.length === 0) return [];
  const deleted: string[] = [];
  try {
    if (!(await affordable(host))) return [];
    const keep = await kept(host);
    if (keep === null) return [];
    for (const ref of new Set(refs)) {
      if (!/^blob:[0-9a-f]{64}$/.test(ref) || noted.has(ref)) continue;
      const holders = keep.get(ref);
      if (holders !== undefined) {
        for (const key of released) holders.delete(key);
        if (holders.size > 0) continue;
        keep.delete(ref);
      }
      await host.cache.delete(ref);
      deleted.push(ref);
    }
  } catch (caught) {
    console.log(`[cache] could not delete ${why}: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  if (deleted.length > 0) console.log(`[cache] deleted ${deleted.length} ${why} (cache.delete, ADR-0030)`);
  return deleted;
}
