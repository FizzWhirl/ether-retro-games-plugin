# ADR-0024: The catalogue index lives in the blob cache, and ids in one KV record

- **Status:** Accepted
- **Date:** 2026-11-20
- **Amends:** [ADR-0022](0022-parallel-build-with-maintenance.md) (how ids are reserved across platforms)
- **Related:** `hosted/src/sources/store.ts`, `hosted/src/sources/ids.ts`, `hosted/src/sources/ingest.ts`
  (`INGEST_FORMAT` 5), `hosted/src/intake/platform-state.ts`,
  [upstream/contract.md](../upstream/contract.md#data-services)

## Context

Ether v0.3.16 gives a plugin **50 MiB and 10,000 keys of KV**, each key charged 256 bytes
(`internal/plugins/store.go`: `KVQuotaBytes = 50 << 20`, `KVKeyChargeBytes`, the check in `kvPut`).
Saves share it: `SAVE_BUDGET_BYTES` is 32 MiB.

The catalogue index was entirely in KV: per platform, base64 SHA-1 and CRC32 tables, a roster, packed
game shards, id buckets and a title search list (`idx:v1:<slug>:…`). An offline import of all 73
sources in QuickJS, with the real code at `main` 5923ada, wrote **125.6 MiB in 2,648 keys**. The
store would have filled around the 43rd platform. A live test install sat at 50.0 MiB with 2,702 keys
and every import failed ("acpc failed (not published)"), with no room left for a single save.

The largest platforms:

| Platform | Games | Records | KV before | After: KV | After: cache |
| --- | --- | --- | --- | --- | --- |
| wiiu | 2,604 | 245,820 | 23.6 MiB | 20 KiB | 23.6 MiB |
| amiga | 58,761 | 97,443 | 22.9 MiB | 314 KiB | 22.2 MiB |
| wii | 5,538 | 85,629 | 10.5 MiB | 33 KiB | 10.4 MiB |
| 3ds | 9,389 | 75,696 | 9.3 MiB | 53 KiB | 9.2 MiB |
| psx | 9,653 | 51,728 | 9.1 MiB | 53 KiB | 9.0 MiB |
| nds | 17,154 | 18,802 | 5.1 MiB | 92 KiB | 4.9 MiB |

(The "after" columns are this decision's, for comparison. In the harness the old layout crossed
50 MiB at the 35th platform, `nds`, importing in `sources.txt` order.)

Separately, ids are global (ADR-0022), so each import reserved every id another platform held. It
did so by reading each other platform's id buckets and `JSON.parse`-ing them into a `Set`: in
QuickJS, 100–300 ms per platform once the catalogue was large, **15.7 s summed**
over a full import, more than all conversions together. Live, a factor of ~30 slower.

## Decision

### The bulk goes to the blob cache, one blob per platform

`writePlatform` writes one text blob per platform (`cache.put`, name `index-<slug>.txt`), in sections:

| Section | Content | Encoding |
| --- | --- | --- |
| `sha`, `crc` | the sorted packed tables (28 and 12 bytes an entry) | base64 |
| `roster` | each game's first record, then the record count | base64 of big-endian `Uint32` |
| `ids` | each game's id, in game order | base64 of little-endian `Uint32` |
| `games` | packed games (`gp2:`), **256** a shard | ASCII already |
| `search` | `<id>\t<lowercase title>` per game | UTF-8, last |

Every section but the last is ASCII, so character offsets are byte offsets and only the search
section's length needs counting. The meta (`idx:v1:<slug>:meta`) holds the blob's ref, each section's
`[offset, length]` and the **fences**: the first four key bytes of every 384th table entry, and the
first record of every 384th game.

**A lookup is one ranged read of the table.** 384 is a multiple of three, so every chunk of every
table is a whole number of base64 groups and decodes on its own. A SHA-1 finds its chunk by binary
search over the fences and reads 14 KiB (two chunks when keys sharing four bytes straddle a fence),
then one roster chunk (2 KiB) and one 256-game shard. The old layout read and decoded a platform's
whole table, every KV shard of it, per platform asked.

**One blob, not one per section**, because the cache evicts whole blobs: a platform is then either
complete or lost, never half there, and one byte read checks and renews all of it.

Game shards are 256 games rather than KV's 2,000. The 2,000 was set by key count, which a blob does
not have; decoding one shard is the cost of answering one game, and was ~85 ms in QuickJS for 2,000.
A page of games reads consecutive shards as one range.

### KV keeps pointers and ids, within a budget

What stays in KV: each platform's meta, `idx:v1:meta` (which platforms exist) and `idx:v1:taken`
(every id). For the full catalogue that is **1.08 MiB in 75 keys**.

`INDEX_KV_BUDGET_BYTES` is **8 MiB**: seven times what the full catalogue measured, and with saves'
32 MiB it leaves 10 MiB for everything else. `writePlatform` projects the index's KV after the write
(this platform's new meta, every other platform's recorded meta size, the new id record and index
record, each with its 256-byte charge) and throws `IndexBudgetExceeded` **before deleting or writing
anything**. Ingest records it as the platform's failure, with the figures.

### Ids: one record, checked by revision

`idx:v1:taken` maps each platform to `{builtAt, ids}`, where `ids` is base64 of a little-endian
`Uint32Array` in game order. An import's reservation (`idsHeldElsewhere`) is one read: decode the
other platforms' runs (`__ether_b64_decode`, native), copy them into one `Uint32Array` and sort it
(native). `assignIds` asks `has(id)` of that sorted run by binary search instead of copying the ids
into a `Set`, so no step is a per-id JavaScript loop over the catalogue.

`locate(id)` is the same record: `indexOf` (native) over each run gives the platform and the game's
position. `ids(slug)` is one run.

**Two imports finishing together** (ADR-0022) can each write the record without the other's run, as
with the index record. A run is therefore used only when its `builtAt` is the revision the index names
for that platform; otherwise the reader takes the platform's own `ids` section from its blob, so a
crossed write costs a range read, never a wrong id. `reconcile`, which every import already calls
before and after writing, puts the missing or stale run back from the blob, never replacing a newer
revision with an older one.

### An evicted blob is noticed, and the platform imported again

The cache evicts the least recently opened blobs once a library namespace passes its quota (2 GiB by
default, `blobcache.go` `Sweep`), and every `cache.read` renews a blob. So:

- **Every maintenance tick reads one byte of every platform's blob** (`IndexStore.probe`, called by
  `readPlatformState`). That is 73 small reads per 15 minutes, which keeps every index blob among the
  most recently opened, and notices an eviction before a player does.
- A read that fails, or comes back short of a span the write recorded, is an eviction **if a
  one-byte read of the same blob also fails**; a deadline or busy host is not. The platform is marked
  `idx:v1:<slug>:lost` and answers nothing.
- `readPlatformState` reports `meta.lost`, and `reimportWork` answers `reimport` for it, so phase 3b of
  maintenance imports it again. A Hasheous dump converts its kept read without downloading
  (ADR-0021) when that is still cached; otherwise it downloads. The next `writePlatform` clears the
  mark.

**How index blobs weigh against verified ROM blobs** (for the cache-pressure work). Both are in the
plugin's one namespace. The index is ~123 MiB for the whole catalogue, about 5% of the default
quota, and losing a platform's blob costs one re-import of that platform; losing a verified ROM costs
its download and verification again, often far larger. The probe already keeps the index recently
opened, so a policy that touches verified blobs to protect them does not need to touch the index too;
if the namespace ever has to give something up, a verified ROM that nobody has played recently should
go before an index blob that maintenance reads every tick.

### The legacy layout stays readable, and drains

A platform imported before this change has no `blob` in its meta and is read from its old KV keys
exactly as before (lookups, games, search, buckets for ids and `locate`). `INGEST_FORMAT` 5 makes
maintenance re-import every platform; each import deletes its own legacy keys **first**, which is
what makes room on a store the old layout filled. A legacy platform's ids are still reserved, from its
buckets, until its own re-import moves it.

## Measurements

QuickJS (`quickjs-emscripten`), every pinned source imported in turn into one KV and one cache, the
real ingest steps, the KV budget enforced by `writePlatform`. The harness (`entry.ts`, `run.mjs`) is
the catalogue bench with the lookup timings added.

Both sides with Ether's native `__ether_b64_decode` installed, as the guest has it. Without it base64
decoding falls back to a JavaScript loop and the id record's advantage disappears (reservation summed
13.6 s), which is why the native decoder matters to this design.

| | Before (`main` 5923ada) | After |
| --- | --- | --- |
| Index KV, all 73 platforms | 125.6 MiB, 2,648 keys (over quota from the 35th) | **1.08 MiB, 75 keys** (budget 8 MiB) |
| Index in the blob cache | — | 122.7 MiB, 73 blobs |
| Platforms imported | 73 (KV quota not modelled) | 73, budget enforced, no failures |
| Id step per import (reconcile, reserve, assign), summed | 15.7 s | 7.2 s |
| … of which reserving others' ids, at the 73rd platform | ~300 ms (whole id step) | 46 ms |
| … summed over all imports | (most of the 15.7 s) | 2.6 s |
| `bySha1` in one platform, median / worst (wiiu) | 17.7 / 1,465 ms | **4.6 / 114 ms** |
| `bySha1` across all platforms, a hit / a miss, full catalogue | 242 / 206 ms | **18 / 6 ms** |
| `game(slug, i)`, median / worst (wiiu) | 16.3 / 1,402 ms | **4.3 / 114 ms** |
| `locate(id)`, full catalogue | 2.8 ms | 13 ms |
| `matches` (title search), median | 0.4 ms | 0.5 ms |
| `writePlatform`, summed | 17.8 s | 21.1 s |

`locate` is slower: it decodes every platform's run (1 MiB of base64, natively) and searches them,
where the legacy layout read one 2 KiB bucket. 13 ms per detail request is well inside any route's
deadline. `writePlatform` is slower by building the search lines at import, which publish used to
write separately. Per-platform figures are in the harness output (`compare.mjs`).

## Consequences

- The live install at 50 MiB recovers by itself: each re-import frees its platform's legacy keys
  before writing a few KiB of meta.
- The index costs ~123 MiB of the blob cache that it did not before, and every tick spends 73
  one-byte reads keeping it.
- An evicted platform is missing from lookups until maintenance re-imports it (one per tick, as for a
  format change).
- An old blob is not deleted when a platform is re-imported (plugins cannot delete from the cache); it
  ages out under the cache's least-recently-opened order.
- Fixed on the way: a title search listed nothing on a real store, because the catalogue loaded each
  match with `game(slug, id)`, which takes a position. It now uses `gameById`.
