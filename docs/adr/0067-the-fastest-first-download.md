# ADR-0067: The fastest first download

- **Status:** Accepted
- **Date:** 2026-12-01
- **Supersedes:** [ADR-0066](0066-a-file-fetched-two-ways-is-ordered-not-raced.md) (a small file fetched
  whole before it is streamed)
- **Amends:** [ADR-0044](0044-usenet-and-indexers-as-a-source.md) and
  [ADR-0047](0047-every-indexer-on-every-platform.md) (the job searches the indexers first; a resolve
  with no copy ready searches them)
- **Related:** `intake/resolve.ts` `fetchedByJob`; `routes/kinds.ts`
  `DOWNLOAD_BEFORE_SEARCH_BYTES`, `prepareItemStep`, `sameTier`, `STREAM_VERIFIED_ABOVE`;
  `docs/upstream/contract.md` (a viewer's indexer wait); issue #1

## Context

The owner wants the first download of any game to be as fast as it can be. A repeat download is rare,
so caching should come from the route that caches anyway (the job), not be bought with a slower first
play. ADR-0066 did the opposite: it made a small game's first play wait for the whole file so the
second came from Ether's cache, and a first play went from 9 to 14 s streamed to 18 to 36 s.

Measured on the test instance, 2026-12-01:

- **The routes.** Ether's range stream 0.8 to 1.35 MB/s, about 1 to 2 s to its first byte; a plain
  whole-file GET 0.34 to 1.0 MB/s; the job's `http.fetchToCache` (six connections, then cached) 2.1 to
  2.9 MB/s.
- **The job route carries about 25 s of overhead.** A 16 MiB game took 30 to 37 s, a 64 MiB one 55 s.
  Two parts of it are the plugin's:
  - **7.8 s in the first resolve.** A resolve whose answer was already `pending` still searched the
    owner's indexers (`search: answer.sources.length === 0`). Ether caps a viewer's indexer wait at
    65% of the call's time, 7.8 s of 12 (`defaultIndexerWaitBudget`), a slow indexer uses all of it,
    and Ether starts the job only once the reply is back. With `pending` set the found releases were
    not used anyway; the job searches again.
  - **About 12 s in the job.** `prepareItemStep` searched the indexers (up to 25 s) before
    `prepareFile`; the search ran 12 to 13 s each time before the download began.

## Decision

1. **No indexer search in a resolve whose answer is pending.** The resolve searches only when the
   answer is neither sources nor pending. What a job remembered is still read (`search: false` reads
   the memo), so a checked release is still offered beside a pending job (ADR-0047's race, and the
   torrent-only `pending` reply of ADR-0051).
2. **The job downloads a small file before searching the indexers.** For one file of at most
   `DOWNLOAD_BEFORE_SEARCH_BYTES` with a known size, `prepareFile` runs first, and the
   indexers are searched only if it found no verified copy (neither a blob nor a digest-matched stream).
   *Amended after "Measured" below:* the bound was 24 MiB, what the job's slowest measured download
   (2.1 MB/s) fetches in the 12 s the search first took; it is now 64 MiB, because the search measured
   about 20 s and cost more than a 32 MiB download after it, archive.org fetched 64 MiB in 17 to 47 s,
   and a failed download is rare. Fetching first ends sooner, and no release the search found could
   have played sooner: one is offered only at the resolve after the search and its check. Above it,
   and for a file of unknown size, the order stays: archive.org may need minutes for a large game, and
   a release found first may play from the debrid or Usenet meanwhile (ADR-0044, ADR-0047).
3. **A remote file is not offered both whole and by range.** ADR-0066's pair is gone (`remoteSources`,
   `streamBehindWhole`, `WHOLE_FETCH_TIER`, `STREAM_AFTER_WHOLE_TIER` and `sameTier`'s exemption
   removed; nothing reads the old `whole:` id). `STREAM_VERIFIED_ABOVE` (16 MiB, the debrid's figure)
   is unchanged. In one tier, archive.org's stream and the debrid's copy of the same SHA-1 race again
   (ADR-0050).
   *Amended after "Measured" below:* this first said a small game streams: a file of at most 8 MiB
   (`FETCH_WHOLE_BYTES`, renamed for a while to the size above which the job fetches) was answered as
   its range stream, and only a larger one went to the job. The measurements showed the job's download
   beating the stream at every size, so **every remote file a job may download goes to the job**
   (`fetchedByJob`: any known size up to the owner's download limit) and the size bound is gone. A
   range stream is still answered for a file over that limit, one the job tried and could not download
   (`streamOnly`), and an archive member the plugin streams with its digests declared.

## Consequences

- A small game's first play is the job's download, not a stream (amended after "Measured"): it was
  7.7 to 17.3 s streamed and is now the job's 1 to 2 s of overhead plus the download; a repeat comes
  from Ether's cache in about 0.1 s.
- Every first download now waits on a job, so it takes one of Ether's held download requests (4 per
  plugin, `docs/upstream/contract.md`, "A download ticket may ask Ether to wait") and one of its 4
  resolver job slots; a fifth at once is answered `preparing` or `jobs_busy` and retried by the client.
- A game the job fetches starts its download about 12 s sooner when it is at most
  `DOWNLOAD_BEFORE_SEARCH_BYTES`, and Ether starts the job up to 7.8 s sooner for any game.
- A small game archive.org cannot verify is searched for after `prepareFile` gave up, so a release for
  it is found later than before by the time `prepareFile` took.
- Saved resolutions naming a `whole:` download expire on their own (at most 15 minutes); nothing clears
  them.

## Measured

**Before the change** (plugin 0.60.12, test instance, 2026-12-01 15:42 to 16:03), with decisions 1
and 2 as first written and a file of at most 8 MiB still streamed:

- **The stream route** (a file of at most 8 MiB, Ether's range stream): 4 MiB in 7.7 and 7.8 s; 8 MiB
  in 10.6, 11.5, 14.2 and 17.3 s. Every repeat streamed again, 7 to 12 s. Ether's preparation wait
  about 1 s, its first byte about 1.7 s, then 0.5 to 0.9 MB/s.
- **The job route** (over 8 MiB): its fixed overhead is now about 1 to 2 s (the first resolve 53 to
  69 ms, Ether polling every 1.5 s, 0.1 to 0.2 s from the job's end to the bytes). 12 MiB in 11.8 s;
  16 MiB in 6.5, 7.5, 10.6 and 16.0 s (no indexer search: downloaded first); 32 MiB in 31.8, 34.1
  and 41.6 s, of which about 20 s was the indexer search that ran first above 24 MiB and 12 to 21 s
  the download. Every repeat 0.11 to 0.13 s, from the cache.
- **archive.org varied threefold within minutes**: one 16 MiB job 6.3 s and another 15.8 s; 64 MiB
  over six curl connections 17.0 s and 47.3 s.

**What it decided.** The clients wait for the whole file before they play, so a stream's early first
byte buys nothing: the job's first download already beat the stream at every size measured, and it
caches. So the lower bound goes (decision 3, amended): every remote file a job may download is
downloaded by the job. And the indexer search before a 32 MiB download cost more than the download,
so the job downloads first up to 64 MiB (decision 2, amended).

**After the change** (plugin 0.60.13, test instance, 2026-12-01 16:09 to 16:10; `romm-ether download`,
asking as a client does, each game fresh and downloaded twice; stage times from the plugin's calls):

| Game (GBA, loose on archive.org) | Size | First | Repeat | First resolve | `prepare-item` job | Indexers searched |
|---|---|---|---|---|---|---|
| GBA game A | 4 MiB | 4.36 s | 0.106 s | 66 ms | 4.17 s | no |
| GBA game B | 4 MiB | 4.56 s | 0.109 s | 61 ms | 4.38 s | no |
| GBA game C | 8 MiB | 4.61 s | 0.119 s | 67 ms | 4.41 s | no |
| GBA game D | 8 MiB | 6.38 s | 0.108 s | 66 ms | 6.19 s | no |
| GBA game E | 32 MiB | 13.05 s | 0.124 s | 63 ms | 12.85 s | no |

Every first download was the job's: answered pending, downloaded into Ether's cache and served from
the blob, with no range stream. Against the stream before the change a 4 MiB game went from 7.7 s to
4.4 to 4.6 s and an 8 MiB one from 10.6 to 17.3 s to 4.6 to 6.4 s, and every repeat from 7 to 12 s
to about 0.1 s. A 32 MiB game, with no indexer search before its download, went from 31.8 to 41.6 s
to 13.1 s. All but about 0.2 s of each first download was the job.
