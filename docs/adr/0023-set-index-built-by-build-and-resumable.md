# ADR-0023: Set indexes are built a set at a time, by the Build, and a play reads only until it finds its title

- **Status:** Accepted
- **Date:** 2026-11-20
- **Amends:** [ADR-0007](0007-index-sets-ranked-newest-first.md) (how an index is built, not how it ranks),
  [ADR-0022](0022-parallel-build-with-maintenance.md) (the Build now ends with every imported platform indexed)
- **Related:** `hosted/src/providers/set-index-build.ts`, `hosted/src/providers/collections.ts`,
  `hosted/src/routes/jobs.ts` (`buildStep`, `buildPlatformIndex`), `hosted/src/routes/kinds.ts`
  (`prepareItemStep`), `hosted/src/intake/resolve.ts` (`lookupIndex`), `hosted/src/intake/maintain.ts` (phase 5)

## Context

A platform's set index lists the archive.org items (sets) that hold its games, with every archive's
name and size. It costs one archive.org search plus one `/metadata` read per set: 57 sets for `arcade`
(35 from the search, 22 from r-Roms), 100 for PlayStation, 8 for Super Nintendo.

The Build did not build indexes. Maintenance built them lazily, one platform per tick, and logged
"40 more index(es) due a build". A play on a platform with no index made `prepare-item` build the
whole index inside the play's preparation: measured live, `arcade`'s first play took about 15 minutes,
nearly all of it the index, while the viewer saw "preparing".

### Where a build spent its time

Measured from here against the real archive.org (responses saved, then replayed through the plugin's
own code in QuickJS compiled to wasm, `quickjs-emscripten` under Node — the harness of ADR-0020; it runs
about 30 times faster than Ether's guest, so compare the ratios).

**Network, sequential.** Ether's host calls are synchronous (`internal/plugins/wasm/js.go`,
`servicePrelude`: every service is `__ether_host(name, args)`), so the reads cannot overlap.

| Platform | Sets | Search | `/metadata`, one after another | Bytes | Same reads, 8 at once (not possible in the guest) |
| --- | --- | --- | --- | --- | --- |
| arcade | 35 + 22 r-Roms | 0.9 s | 28.0 s + 13.3 s | 7.5 MB, plus a 19.5 MB listing over `http.fetch`'s 10 MiB | 1.6 s (search sets) |
| snes | 8 | 0.8 s | 6.1 s | 5.2 MB | 1.8 s |
| psx | 100 | 0.9 s | 61.7 s | 10.0 MB | 5.3 s |

**Guest work, per step, `arcade` (26,957 files, harness ms):**

| Step | Before | After |
| --- | --- | --- |
| `JSON.parse` of the listings | 88 | 94 |
| `parseMetadata` | 145 | 142 |
| file-list cache write (`files-cache.ts`) | 152 | 100 |
| `nameKey`, once per file | 252 | 178 |
| `nameKey` again per archive, to bucket it | ~250 | 0 |
| index + buckets serialised and base64-encoded in the guest (`BlobStore.put`) | ~400 | 0 (`putText`) |

**Whole build, guest time in the harness (host time excluded), same responses:**

| Platform | Before | After | Host calls before → after |
| --- | --- | --- | --- |
| arcade | 1,490 ms | 812 ms (−45%) | 58 fetches, 71 blob writes → 59 fetches, 124 blob writes |
| snes | 1,990 ms | 880 ms (−56%) | 9, 21 → 9, 29 |
| psx | 3,570 ms | 1,620 ms (−55%) | 101, 111 → 101, 189 |

At the harness's 30× that is roughly 45 s → 24 s of guest time for `arcade` in Ether, beside 41 s of
sequential `/metadata` reads. Neither accounts for the 15 minutes measured live; the rest was not
reproduced here (no live instance was used) and is presumably waiting — for a seat behind the Build,
or for the CPU, since Ether parks jobs above 85% system CPU. What this decision changes does not depend
on which: the index stops being built inside a play.

## Decision

**1. Resumable, a set at a time** (`advanceSetIndex`). The first call runs the search once — for
identifiers, dates and `files_count` only — and asks the sizes of the r-Roms sets in one more search.
The set list goes in a KV record (`collections:build:v1:<slug>`). Each call then reads sets until its
slice ends (at least one per call): each set's indexable archives are keyed once and stored as one
blob, its ref recorded. When the last set is read the parts are assembled — newest set first, exactly
as `CollectionIndexer.build` does (a test checks they publish the same index) — and the record is
deleted. A record older than a day is begun again. A part evicted between calls is read again. Two
jobs advancing one platform merge each other's parts before writing, so the worst case is a set read
twice.

**2. The Build indexes each platform it imports, before importing the next.** `buildStep` first asks
whether a platform imported in this run has no complete index younger than a week; if so, the call
advances that index by one slice (20 s) under a claim of its own (`indexClaim`, `<slug>#index`), so
maintenance can import while the Build indexes. The Build does not finish while maintenance holds an
imported platform's index claim. Maintenance's phase 5 advances an index the same way, under the same
claim. Every slice is bounded, so a play waits behind at most one for a seat (ADR-0022's priorities
are unchanged). The owner's **Index** action keeps a platform until its build completes.

**3. A play reads sets only until one holds its title.** When `prepare-item` finds no complete index,
it advances the build with the item's lookup keys and stops at the first set holding a *confident*
copy — `nameScore` agreeing on region with a catalogue name that has one, and no penalty for a beta,
a re-release or a hack (`confidentMatch`). It then publishes the lookup buckets of every set read so
far as a **partial** index and goes on to verify the file. The resolver answers from a partial index
as from a complete one, except that a miss there is `pending`, not "not found": the item may be in a
set not read yet, and the next `prepare-item` reads on from where the last stopped. Out of time with
the title not seen, `prepare-item` returns a continuation and reads on. A rebuild that finds the title
leaves the complete index in place.

Sets are read **biggest first** (a set too large to list — over 30,000 files, ~10 MiB of `/metadata`
— last). Only the early stop depends on the order; the published index is ordered by date whatever
order its sets were read in. A full No-Intro or Redump set holds most of a platform, so this both finds
a title soonest and finds it in the canonical set. Measured on the captured searches:

| Title | Sets read before (whole index) | Sets read now |
| --- | --- | --- |
| SNES game 1 | 8 | 1 |
| SNES game 2 | 8 | 5 — the first set with a match by key alone was a Wii U Virtual Console pack, which `confidentMatch` passes over |
| The first disc of a multi-disc PlayStation game | 100 | 7 |
| A title no set names (`arcade`'s Neo Geo titles, against sets keyed by MAME short names) | 57 | 57 |

**Why not build only the bucket the title hashes to.** Which archives fall in a bucket is known only
after every set is read, so the reads — the cost — would be the same as the whole index. The index is
keyed by name, so whether a set holds a title is known the moment that set is read: stopping there is
what cuts the reads.

**4. Smaller work per build.** The index, its buckets, each set's part and the file-list cache are
handed to the host as text (`BlobStore.putText`), not base64-encoded in a guest loop. Each archive is
keyed once (`archivesOf`), with its bucket. `nameKey` drops two passes that could not change its answer
(checked identical on all 140,203 captured file names). The lookup record (`collections:lookup:v1:<slug>`)
now carries the build date and whether the index is partial, so maintenance learns an index's age from
one small `kv.get` instead of loading the whole index (2.4 MB for `arcade`) for every imported
platform every tick, and a lookup compares a bucket's stored keys rather than re-keying every entry.
A record in the old shape (a bare array of refs) is still read.

**5. A failed search publishes nothing.** It used to publish an empty index, which then counted as
fresh for a week. Now nothing is written and the platform stays due; a search that answers with no
sets is still an empty index.

## Consequences

- A full Build leaves every platform it imported with a complete index, so a play does not build one.
  A Build takes longer by the index reads: about a minute for `arcade` and PlayStation each, in 20 s
  slices, interleaved with maintenance's imports.
- A play during a Build, on a platform not yet indexed, reads only the sets up to its title. A title
  no set names still reads them all — in slices, with "preparing" in between — and then the complete
  index says so.
- A partial index may answer with a copy from the sets read so far where the complete index would
  have preferred a newer build of the same game. Verification still decides; the next build that
  completes replaces it.
- The blob cache holds a part per set while a build is in progress (unreferenced afterwards, evicted by
  Ether like any other blob).
- Not done: re-reading only the sets that changed on a weekly rebuild. `files_count` and `publicdate`
  in the search row could tell; a rebuild is background work now, so it was left.

## Amendment, 2026-12-25: every platform is listed first, then indexed

Decision 2 had the Build index each platform before importing the next, when an index took about a minute.
Commodore 64's takes 14, and a timed Build of all 82 platforms spent 34.4 of 41.7 minutes on indexes while
67 platforms waited to be listed. So:

1. **The Build imports and publishes every platform, then builds the indexes.** It still ends only when both are
   done. While it has platforms to import, maintenance builds an index only for a platform somebody asked for or
   played.
2. **Maintenance's early turn for an index** (alternate slices) waits until every platform has been listed once, and
   a platform never listed is published before one only written again. Republishing does not hold indexes back, as
   that turn was made for.
3. **One order, best-selling consoles first** (`sources/platform-order.ts`), for imports, publishing and indexes:
   units sold is a public fact with no judgement in it. The rest keep their pinned order.
4. **A failed index waits an hour** (`maintain:v1:index-due:<slug>`) and the next platform's is built meanwhile. One
   that kept failing had stopped every other.
5. **Counting and the top-rated collections wait** until every game is listed, and the count until every index is
   built: it reads both, and a platform counted early stood at no games. The count then runs to the end of the slice.
6. **A set made of many small ZIPs has their listings read together** (`rangedZipsFiles`), twelve at a time.

A game played before its platform is indexed is prepared as decision 3 says, reading sets until one holds it. That
now happens for longer into a first setup; in exchange its platform is listed sooner.

**Measured** on a disposable Ether v0.4.2-beta.10, eight platforms (Game Boy Advance, SNES, Mega Drive, Dreamcast and
four small ones), 0.60.224 and this change turn about on a busy Mac. Minutes from pressing *Build*, including
ADR-0027's amendment of the same day:

| | Before | After |
| --- | --- | --- |
| Every platform imported | 9.3, 10.2 | 4.5, 2.9 |
| Every platform in the library | over 21.7, 18.6 | 7.5, 9.1 |
| Every index built | 10.2, 10.6 | 8.5, 8.9 |

All 82 platforms have not been timed.
