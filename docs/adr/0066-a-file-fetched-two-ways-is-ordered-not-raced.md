# ADR-0066: A small file offered whole and by range is ordered, not raced

- **Status:** Superseded by [ADR-0067](0067-the-fastest-first-download.md) (a small game streams; the first
  download is made as fast as it can be, not slower to cache a rare repeat)
- **Date:** 2026-12-01
- **Amends:** [ADR-0050](0050-quickest-load-first.md) (every accepted copy in one tier)
- **Amends also:** [ADR-0033](0033-adopt-ether-v0.3.17.md) (`FETCH_WHOLE_BYTES` was 16 MiB; now 8 MiB)
- **Related:** `intake/resolve.ts` `remoteSources`, `FETCH_WHOLE_BYTES`; `routes/kinds.ts` `STREAM_VERIFIED_ABOVE`; `streamBehindWhole`, `WHOLE_FETCH_TIER`,
  `STREAM_AFTER_WHOLE_TIER`; `routes/kinds.ts` `sameTier`; issue #1

## Context

A small game (at most `FETCH_WHOLE_BYTES`, then 16 MiB) took 9 to 14 s on every download, a repeat
minutes later included, while a large game came from Ether's cache in under a second the second
time. Measured on the test instance, 2026-12-01: two GBA games of
8 MiB each, at about 0.8 MB/s every time; Ether's saved resolutions for both were range streams.

For such a file `remoteSources` answers the same archive.org URL twice: a `download` (id
`whole:<range id>`) and then the `range` stream. Neither had a `tier`, and `sameTier` put both in tier
0 with any other copy of the SHA-1, so Ether treated them as two interchangeable copies.

What Ether does with that, at the pin (v0.3.28, `9e06f652a`):

- `kindstream.OpenSources` runs `resolver.RunRankedWindow` with two opens in flight, and lets a later
  source that is ready overtake a lead still running once the lead is `resolver.RankedSourceGrace`
  (2 s, `internal/resolver/ranked_hedge.go`) old, but only when the two are equivalent
  (`internal/resolver/ranked_window.go`). The loser is cancelled.
- `sourcesEquivalent` (`internal/kindstream/kindstream.go`) treats two nil tiers as equal, equal
  tiers as equal, and distinct tiers as not. A later tier may still be opened beside the lead (the
  window is two wide), but it wins only once every source ahead of it has failed.
- A `download` source is ready only when the whole file is in Ether's cache (`openDownloadSource`); a
  `range` source is ready at its first bytes.

So the race was one the download always lost: the stream was ready in 1 to 2 s, the download after
5 to 15 s at archive.org's rate. The download was cancelled before it filled the cache, the stream
was saved as the item's resolution, and every play streamed the file from archive.org again.

## Decision

1. **The file is offered whole in tier 0 and by range in tier 1** (`remoteSources`,
   `WHOLE_FETCH_TIER`, `STREAM_AFTER_WHOLE_TIER`). Distinct tiers keep the plugin's order and never
   race, so the stream is opened only when the download fails or runs out its 30 s open.
2. **`sameTier` leaves the stream behind its download** (`streamBehindWhole`). The same file fetched
   two ways is one copy, not two. The pair is recognised by its shape, a `range` beside a `download`
   of the same URL, not by labels. Every other accepted copy still shares tier 0 with the download, so
   the debrid's copy of the same SHA-1 still races archive.org's (ADR-0050). The order told to Ether
   is: tier 0, the other copies and archive.org's download; tier 1, archive.org's stream; untiered
   sources after, as before.
3. **The whole-fetch ceiling is 8 MiB** (`FETCH_WHOLE_BYTES`, was 16 MiB). Once the download is
   waited on, the 30 s open bounds it, and archive.org gave a 16 MiB file in 11 to 24 s by itself and
   19 to 30 s through Ether (Measured), so 16 MiB came within 0.3 s of losing 30 s and then streaming.
   A file over 8 MiB goes to the job instead (`fetchedByJob`), which has hours: slower to start, never
   cut off, and cached the same way. The debrid's ceiling (`STREAM_VERIFIED_ABOVE`) stays 16 MiB as a
   figure of its own: the debrid serves a small file in 1 to 2 s (ADR-0034).
4. **Nothing else changes**: the job for larger files, the stream gate and the stored formats.

## Consequences

- A small game's first play waits for the whole file; every later play is answered from Ether's
  cache (`downloadCacheKey` is the URL and item index, and `SingleFlightPut` returns a cached key
  without fetching) until the cache evicts it, and the next play then fetches it whole again.
- Ether's saved resolution for the item names the download once it has won, so a repeat opens it
  without a new race.
- **A first play is slower than a stream was.** Measured below: 18 to 26 s for an 8 MiB game through
  the download, 27 to 36 s for a 16 MiB game through the job, against 9 to 14 s a stream took. Every
  later play is about 0.1 s.
- **The one case that fails over**: an 8 MiB file arriving at under about 0.3 MB/s runs out the 30 s
  open and is then streamed. At 16 MiB that was 0.56 MB/s, a rate measured the same day.
- The stream may still be opened beside the download (the window is two wide) and then closed when
  the download wins. It does not slow the download measurably: a plain GET of a 16 MiB file took
  10.6 s with four 4 MiB range requests beside it, against 11.2 to 24.1 s alone.
- Saved range-stream resolutions for games played before the change expire on their own (at most
  15 minutes) and the next resolve takes the new order; nothing clears them.

## Measured

On the test instance, 2026-12-01, plugin 0.60.10, `romm-ether download` (the RomM adapter, as a
client asks):

- **A third GBA game**, 8,388,608 bytes, never downloaded before: the first
  request 25.6 s (Ether's preparation wait 25.5 s; the plugin's resolve answered in 36 ms), the second
  0.11 s. Ether saved the download as the item's resolution
- **The first of the two**, whose saved range-stream resolution had expired: 5.6 s, then 0.11 s;
  the saved resolution changed from a range stream to a whole download.
- **The second**: 9.3 s, and the saved resolution became a whole download.

Then directly from archive.org, the same day, curl from the same machine, the 16 MiB files of
two GBA games: a plain GET 24.1 s, 18.5 s and 11.2 s; with four
4 MiB range requests running beside it, 10.6 s. archive.org's own rate (0.7 to 1.5 MB/s) varies more
than anything the plugin or Ether adds, and the stream opened beside a download does not slow it.

Through Ether at 0.60.10 (16 MiB ceiling), never downloaded before: the same two, 18.9 s, then 0.12 s, and 29.7 s, then 0.12 s, 0.3 s inside the open's 30.

At 0.60.11 (8 MiB ceiling), never downloaded before:

| Game | Size | Way | First | Second |
| --- | --- | --- | --- | --- |
| GBA game A | 16 MiB | job | 36.2 s | 0.13 s |
| GBA game B | 16 MiB | job | 27.0 s | 0.11 s |
| GBA game C | 16 MiB | job | 31.4 s | 0.12 s |
| GBA game D | 8 MiB | download | 17.9 s | 0.12 s |

Ether saved `verified:…` (the job's blob) for the three 16 MiB games and `whole:stream:…` for the
8 MiB one.
