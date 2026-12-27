# ADR-0020: LaunchBox keeps a title index, and its pass resumes

- **Status:** Accepted
- **Date:** 2026-11-20
- **Amends:** [ADR-0017](0017-one-long-job-call-at-a-time.md)'s addendum (the LaunchBox pass as one
  call of about ten minutes)
- **Related:** `hosted/src/sources/launchbox.ts`, `hosted/src/romm/enrich.ts`, `hosted/src/routes/jobs.ts`

## Context

LaunchBox metadata is ingested from one 496 MiB XML member into one blob per platform (76 platforms,
~104,000 games, up to 11 MB of JSON each). Two things were slow on a live install.

**A browse.** `GET /api/roms?limit=50` took about 2 s. Each request built a new store, listed all 76
platform records to ask whether any data existed, read the platform's whole blob, parsed it, and then
folded, stripped and keyed **every** title on the platform four times (one per matching tier) to look
up 50 of them. The store's "four platforms resident" cache lived on the store object, which dies with
the request, so every page paid all of it.

**The pass.** One job call of about ten minutes: ~33 chunks of 4 MiB, each ~1.4 s to read, ~1 s to
decode and ~8.5 s to scan, holding the long-work lease the whole time.

Measured without the live Ether, inside QuickJS compiled to wasm (`quickjs-emscripten` under Node).
That engine runs about 30 times faster than Ether's wazero guest, so the ratios matter, not the
milliseconds. In it, any string-method call costs about 0.15–0.3 µs whatever it does, and an
`indexOf` with a multi-character needle steps over characters at about 2 ns each.

## Decision

**Layout 2: each platform is two blobs.** The entries are one JSON object per line. A separate
*index* blob holds each entry's byte offset and the four tier keys of every title (`titleForms`, one
`bareTitle` per title), computed once at ingest. A lookup parses the index, finds positions, and reads
only the matched entries' byte ranges (`describeMany`), coalescing neighbours into one `cache.read`.
Parsed indexes are held in **module state** keyed by the index blob's content-addressed ref, so they
survive across requests in an instance and cannot go stale. `metadataList` no longer asks `hasData`.
A layout-1 record (no `index` field) is still read the old way until the next pass rewrites it.

**The scanner counts calls, not characters.** It normalises CRLF once per chunk, finds each
`<Game>…</Game>` with `indexOf`, reads `Platform` first and stops for a platform nobody stores, then
searches each kept field in the document's own order from where the previous one ended (falling back
to `lastIndexOf` for a field out of order). Entities are resolved only in a block containing `&`.

**The pass is resumable.** After each 4 MiB chunk the ingest reports a checkpoint: the byte offset
where the unfinished platform began (tracked through the scanner, so a block spanning chunks is
exact), the platforms already written, and their counts. `metadataStep` keeps it in KV with the
extracted member's blob ref, stops after a 60-second slice once it has written at least one platform,
and returns a continuation. The next call reads from the checkpoint with `cache.read` alone (no
download, no inflate) and skips the games of written platforms. No scanner state is saved: resuming
costs re-reading the open platform. A host without `archive.extract`, an evicted member, or a
checkpoint older than a day starts the pass over.

## Measurements

All in the QuickJS harness, against the 2026-11-19 `Metadata.xml` (521 MB, 190,845 games).

| What | Before | After |
| --- | --- | --- |
| 50-game page, `c64` (14,099 games), every request | 1,220 ms; 11 MB read | 42 ms on an instance's first page, then **3–5 ms**; 1 `cache.read` of ~36 KB for a page of neighbouring titles |
| 50-game page, `nes` (3,893 games) | 380 ms | 18 ms first, 3 ms after |
| Host calls per page | 1 `kv.list` + 76 `kv.get` + whole-blob reads | 1 `kv.get` per platform, then range reads |
| Scanning the games region (213 MiB, 151,725 games) | 7,958 ms | **4,847 ms** |
| Whole ingest (scan, entries, keys, writes) | 12,942 ms | 12,000 ms, now including the title keys every browse used to compute |
| One call of the pass | the whole pass (~10 min live) | a 60 s slice, plus at most the largest platform |

Correctness, checked against the code this replaces on the whole real file. The scanner produced
identical records for all 151,725 games and 781,597 images, at 4 MiB and 65,521-byte chunks.
`describe` gave identical answers for 416,532 lookups (every stored title on all 76 platforms, plus
three variant spellings each). The title functions matched on 8.5 million comparisons. A pass that
paused after every platform (28 calls) stored byte-identical records and blobs to one uninterrupted
pass.

## Consequences

- Storage grows from 86.7 MiB to 100.1 MiB: the indexes.
- An install answers slowly until its next metadata pass, because layout 1 is still read the old way.
- The live per-chunk scan should fall by roughly the measured ratio. The per-game ingest work (title
  keys, JSON) is now the larger share, and that is the next thing to cut if the pass needs to be faster
  again.
- Per-call overhead in Ether's guest is unmeasured. A page of titles scattered across a platform costs
  one `cache.read` per title, where a page of neighbours costs one in all.
