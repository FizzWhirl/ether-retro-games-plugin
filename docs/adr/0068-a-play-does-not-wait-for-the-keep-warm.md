# ADR-0068: A play does not wait for the cache keep-warm

- **Status:** Accepted
- **Date:** 2026-12-01
- **Numbering:** written beside another ADR on `main`; renumber this one if it lands second.
- **Amends:** [ADR-0028](0028-temporaries-namespace.md) and [ADR-0030](0030-delete-temporaries-on-v0.3.17.md)
  (the guard's trigger, 64 MiB of what stays)
- **Related:** `hosted/src/intake/keep.ts` (`KEEP_EVERY_BYTES`, `keepVerifiedGuardWith`),
  `hosted/src/sources/blob.ts` (`guardedCacheWrite`), `hosted/src/intake/platform-state.ts`
  (`readPlatformState`), `hosted/src/sources/store.ts` (`IndexStore.probe`),
  [ADR-0024](0024-index-in-the-blob-cache.md)

## Context

When the job that prepares a play downloads a game (`BlobStore.fetch` → `http.fetchToCache`),
`guardedCacheWrite` first runs the keep-warm guard: once 64 MiB that stays had been written since the
last refresh, it opens the verified ROMs, the catalogue's small blobs and every index blob, so a large
write evicts older files instead of them. The three tiers may take 2 + 2 + 5 s. **Measured 2026-12-01**:
about one small game in four fetched by the job waited up to 9 s before its download started (log
`[cache] before a large write`), and the player waits on that job.

What the guard is for: the cache takes idle files least recently opened first, and a plugin cannot
pin one (contract, "In the pin since `7b3f6b64b`", the eviction bullet). Without it, five disc sets
(3.6 GB) evicted 69 of 73 index blobs (ADR-0028), and earlier, temporaries evicted 39 of 41 verified
ROMs. Since ADR-0030 the temporaries are deleted once used, so only what stays is counted.

Two things the 64 MiB figure was sized for no longer hold. It assumed a 2 GiB namespace quota; the
cache is now the owner's media pool, with no plugin quota by default and playback segments in the
same order, which the guard never counted (ADR-0063). And the index already has a routine protection:
every maintenance tick opens every index blob, one byte each (`readPlatformState` →
`IndexStore.probe`, ADR-0024), on the 15-minute schedule. A write can evict an index blob only once
the cache has given up everything opened before the last tick.

## Decision

**The write path refreshes once per GiB that stays, not per 64 MiB** (`KEEP_EVERY_BYTES`). Everything
else is unchanged: before the write, in a call with at least 10 M units, the three tiers in the same
order, temporaries not counted, a first write ever still refreshing.

- **The index** is kept warm by the tick between refreshes; the guard remains the backstop for a burst
  of the plugin's own kept writes faster than the tick, which is the measured failure, and it still
  fires inside such a burst after its first GiB.
- **The ROMs and the catalogue's other blobs** are refreshed only by the guard, so now less often.
  ADR-0024 ranks them below an index blob: a lost ROM costs one download, a lost listing one rebuild,
  and both are noticed and redone when next needed.

Rejected:

- **Refresh after the write.** The refresh would still run inside the job the player waits on, and
  the write it protects against has already swept by then.
- **A refresh on the maintenance schedule for the ROM tier.** It takes the wait off entirely, but the
  tick is `intake/maintain.ts`'s, and the index, which matters most, is already on it. Worth doing if
  ROMs are seen evicted.
- **Skip the refresh when the write is small beside the cache's free room.** The plugin cannot know
  the room: `cache.usage` answers for the durable store only.

The rule stays in one place: `keepVerifiedGuardWith` decides, `guardedCacheWrite` only calls it.

## Consequences

- A play waits for the keep-warm once per GiB of kept downloads since the last refresh, rather than
  once per 64 MiB: for games of 8 to 64 MiB, about one in thirty or more instead of one in four.
- Between refreshes the index's protection is the tick's: an index blob is lost only if, between two
  ticks, the plugin's writes and the pool's other traffic take everything opened before the tick.
  An owner library limit close to the plugin's use makes that likelier; a lost index is marked and
  re-imported by the next maintenance slice (ADR-0028, part 3).
- A schedule run does not start while the maintenance job still runs (contract, "Jobs and the
  schedule"), but every slice of that job probes the index, so the index is opened at least as often.
- Tested on `MemoryHost` only (`cache-namespaces.test.ts`, "a game's download and the keep-warm"); not
  measured live.
