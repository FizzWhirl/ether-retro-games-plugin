# ADR-0071: The debrid's copy of the listed archive, and a game only Minerva holds

- **Status:** Accepted
- **Date:** 2026-12-01
- **Amends:** [ADR-0070](0070-the-listing-names-the-quicker-copy.md) (#5 amendment, point 4: a disc
  platform's Minerva archive is served whole where the listing names it),
  [ADR-0059](0059-a-discs-own-archive-served-whole.md) (the offers record, now shared)
- **Related:** [ADR-0034](0034-debrid-first-for-small-files.md), [ADR-0047](0047-every-indexer-on-every-platform.md),
  [ADR-0049](0049-trust-r-roms-sets-by-name.md), [ADR-0050](0050-quickest-load-first.md),
  [ADR-0067](0067-the-fastest-first-download.md), issue #5, `intake/resolve.ts` (`oneFileDownload`),
  `intake/quicker.ts`, `providers/minerva.ts`, `sources/torrent.ts`, `sources/debrid-offers.ts`,
  `CODING_STANDARDS.md` ("What a client is told must be what it gets", "Remembered state")

## Context

Since ADR-0070's #5 amendment a GameCube or Wii game with a trusted r-Roms archive on archive.org is
listed as that archive, at the size archive.org's index gives, and downloaded through a `quicker`
ticket. Minerva was taken off disc platforms for any file not in the catalogue's format, because its
release was found by a search the listing never saw. Two things were lost:

- **The debrid's speed.** Minerva's `NKit RVZ [zstd-19-128k]` sets hold a file of the same name for
  1,938 of the 1,967 archives in archive.org's `example-gamecube-set/2` and
  3,640 of the 3,740 in `Example-Wii-Redump-…Part1–6` (investigation, 2026-12-01). A debrid that holds
  the set serves one in seconds; archive.org's job takes minutes (a 1 GB GameCube archive, 25 minutes
  measured for ADR-0047).
- **About 170 GameCube and 200 Wii games** that only Minerva holds: listed as the catalogue's ISO and
  refused.

A listing may name a file only at the size served to the byte. Minerva's stored sizes are its web
listing's rounding (one game 863,460,392 there, 863,455,489 on archive.org), so they cannot be
listed. Ether's `release_files` gives exact sizes, but only for a torrent the debrid has added, and
it changes with what the debrid holds.

## Where the exact sizes come from

**The set's own `.torrent`.** Its info dictionary lists every file with its exact `length` (BEP 3), and
is what the infohash hashes, so the lengths are fixed for as long as the set's magnet names that
infohash. Minerva publishes one torrent per set at `/assets/<path>.torrent` on `minerva-archive.org`,
which no listing links; a file's page (`/rom?id=N`) names it in its `rom-data` JSON (`torrents`,
beside the set's `magnet`). Measured 2026-12-01:

| | GameCube set | Wii set |
| --- | --- | --- |
| Torrent | 2,282,422 bytes | 8,351,420 bytes |
| Files listed | 2,108 | 3,847 |
| Piece hashes | 1,999,880 bytes | 7,847,220 bytes |
| Infohash | equals the listing's magnet | equals the listing's magnet |

One GameCube game's zip is 863,455,489 bytes there, as on archive.org; another's 198,714,354. The
file page answered in 1.2 s and the Wii torrent in 1.4 s (`curl`). `minerva-archive.org` is already
in the manifest's network permissions; no host is added.

**Fetched once per set torrent, by a job.** A Minerva index build (the `prepare-item` job, or
maintenance's warm-up, never a viewer call) reads, for a disc platform's set with no DAT at the pinned
tag (`wantsExactSizes`), the first file's page, checks that its magnet names the set's infohash, caches
the torrent as a temporary, reads its file list from the front in chunks of at most 1 MiB
(`readTorrentFiles`: keys are sorted, so `files` precedes `pieces`, and the piece hashes are never
read), deletes it, and keeps each file's length under `minerva-torrent:v1:<infoHash>` with no lifetime.
Later builds read that record; a new infohash is read anew. The index marks a file whose size came
from it `exact` (`minerva:v3`). A torrent that cannot be read leaves the set at its rounded sizes,
unlisted, says why, and is tried by the next build. Measured in the tests: 4,000 files ahead of 8 MB of
hashes read in one 1 MiB chunk. A 429 from the host (`Retry-After: 1`, measured right after a listing)
is waited out, at most twice; a set whose torrent a call has no time for (`TORRENT_FETCH_MS`) is left
for the next call, as one whose DAT it could not fetch is.

## Decision

1. **One decision, `oneFileDownload`, gains a debrid copy and a fourth answer.**
   - `quicker` (ADR-0070) carries `debrid`: Minerva's file in a set r-Roms names for Minerva, with
     **exactly the archive's base name and exactly its size** by the torrent (`sameArchiveIn`), or null.
     The listing is unchanged.
   - **`debrid`**: on a disc platform, a game with no checksum-proven file whose archive.org index has
     no trusted archive confidently the game (none found, not an archive, not confident, a set r-Roms
     does not name) is listed as Minerva's archive confidently the game by name (`wholeArchiveFor`:
     `confidentArchive`, best by `nameScore`), at its exact size. Not where archive.org's archive is
     the game's but passed by (noted absent, over the owner's limit): Minerva's file of that name would
     be the same archive.
   - Only with the Minerva and r-Roms sources on and the archive.org source on (its index is what the
     decision reads first). Local state only: the owner's settings, the r-Roms index and the stored
     Minerva index, never a fetch and never the debrid.
2. **The listing** (`listedArchives`) names either answer's archive: `fs_name`, `files[0].file_name`
   and the sizes are the archive's, no checksum. The content route mints the same `quicker` ticket.
3. **A `quicker` ticket's resolve** (`quickerSource`), in order:
   - a copy already held (ADR-0070's `heldQuicker`);
   - **the debrid's copy**, when the decision gives one, the operator's debrid holds the torrent and
     lists the file (`releaseHolds`), and it is not passed by after a failed open (below): a `release`
     of that file, `application/zip`, no `container` (Ether serves a release with an archive MIME as
     the file itself, `shouldAutoComposeReleaseArchive`), `size` the listed size, `cachedOnly` (a set
     torrent is never queued at the debrid), id `quicker`. **Beside it, `pending`** with
     `prepare-item`: Ether tries the release and starts the job only when it failed as not cached
     (ether#853, `tryPendingFallback`);
   - archive.org's archive, pending while the job fetches it (ADR-0070).
   For a `debrid` game: the debrid's copy alone, or **a refusal naming why** (the debrid could not be
   asked, does not hold the torrent, or holds it without the file). Its job fetches nothing.
4. **A failed debrid open is remembered, and lapses** (`sources/debrid-offers.ts`). A scoped ticket opens
   one source with no failover, and Ether tells the plugin nothing about an open that failed; it keeps
   a source that opened for 15 minutes and asks again only without one (`openExactPartSource`,
   `docs/upstream/contract.md`). So an ask within `OFFER_RETRY_MS` (ten minutes) of an offer marks it
   failed, and the debrid is passed by for `OFFER_FAILED_MS` (six hours): archive.org's job answers
   meanwhile, and once its copy is held it is served first anyway. Only a game with that fallback: a
   `debrid` game's copy is offered on every ask, since a refusal remembered there would have nothing
   behind it. ADR-0059's disc ZIPs use the same record (`whole:<slug>:<set>`), which gains the six-hour
   hold; `whole:v1:offers` is gone.
5. **Ether's own player** (the unscoped resolve) is offered the same: after a copy already held
   (`answerFromVerified`), the debrid's copy of a `quicker` archive beside the pending job, or a
   `debrid` game's copy; otherwise it goes on as before (`debridAnswer` in `intake/quicker.ts`).
6. **Unchanged.** A Minerva file of another format than the catalogue's is still not offered under a
   listing that names the catalogue's file (ADR-0070's #5 point 4); cartridge platforms, multi-file
   games and ADR-0050's ratio rule are unchanged.

## What a client sees when it changes

- **Minerva's index is built after a client's sync.** A game archive.org also has is listed the same
  either way (same name, same size), so nothing changes but the order of copies. A game only Minerva
  holds moves from the catalogue's ISO (refused) to Minerva's archive; a client that synced before asks
  for the ISO name and gets the content route's 404 until it syncs again.
- **The debrid drops the set.** The listing stays (it asks no debrid); a `quicker` download takes
  archive.org's copy, and a `debrid` game is refused with the reason.
- **archive.org's index gains the game.** The answer turns from `debrid` to `quicker` under the same
  name and size when the archives match, which the torrent and archive.org's index agree on for every
  file checked; where they do not, the listed size changes and an old client gets a 404.

## Seen on the test instance (2026-12-01, 0.60.21)

- The GameCube set's torrent read once by a play's job; 2,108 files indexed at exact sizes.
- A game in both sets listed as its 575,773,712-byte zip and downloaded whole from TorBox in
  16.6 s (`debrid release ready` 1.1 s after the resolve), no job and no archive.org fetch; a second
  request reused Ether's kept source without a resolve, so it was not read as a failure.
- A game only in Minerva's set, listed at the torrent's 340,528,359 bytes and refused
  with the reason: TorBox holds the set's torrent without the file. A Minerva-only game served from the
  debrid was not seen: TorBox holds one game of each large disc set (`docs/status.md`, *Next*, 0a).
- Two faults found on the way and fixed: a set whose torrent a call had no time for was reported
  unreadable with no continuation (it is now left for the next call, `needsFetch`), and Minerva answers a
  file page asked right after its listing 429 with `Retry-After: 1` (waited out, at most twice).

## Cost

The listing reads Minerva's index pointer from KV and its blob once a page, and the parse is kept by
the blob's content-addressed ref (`storedIndex`), so a page of games costs no more host calls per
game. Measured on the in-memory host (`test/minerva-whole.test.ts`): 120 games only Minerva holds, 3 KV
reads and 4 blob reads in all. A resolve that offers the debrid adds one `release_files` call per
torrent in six hours (`releaseHolds`, ADR-0034). Not measured on a live listing.

## Consequences

- A GameCube or Wii game the debrid holds downloads in about the debrid's time, under the name and
  size it was listed with, and archive.org's copy is fetched only when the debrid's does not open.
- About 370 games only Minerva holds are listed and play from the debrid, or are refused with the reason.
- An open that failed for a reason other than "not cached" ends that request (Ether starts the job
  only for an uncached torrent); the next ask takes archive.org's copy.
- The Minerva listing (`minerva-list:v2`) and index (`minerva:v3`) were rebuilt on upgrade; the old
  keys were cleared from the test instance by hand.

## Amended 2026-12-02: a failed open is read in the runtime that made the offer

An ask within `OFFER_RETRY_MS` of an offer was read as the offer's failed open, on the ground that
Ether keeps a source that opened for 15 minutes. It also drops every kept source whenever it syncs the
plugin (an install, an update, an enable) and at its own start, so a re-ask after any of those was
read as a failure too. Seen on the test instance: that game's debrid copy opened
(Ether logged "opened release"), an install four minutes later cleared Ether's kept sources, and the
next download passed the debrid by for six hours and fetched archive.org's 575 MB copy instead.

Ether sends `/ether/configure` to every runtime it opens, before the call that opened it
(`docs/upstream/contract.md`). The configure route now notes the time (`runtime:v1:opened`), and an
ask counts as a failure only when the offer was made in the same runtime. A runtime reopened for
another reason offers a failed copy once more, and the next ask in that runtime marks it. An install
with no stored settings is sent no configure and keeps the old reading. The same rule serves a disc's
ZIP (ADR-0059).

**Considered and rejected the same day: Ether's `fallback: true`** (ether#895). It looks like the
failed-open signal this rule guesses at, since Ether re-asks with the failed id in `client.exclude`.
But a scoped ticket that falls back leaves its scope: Ether first opens the game's saved resolution
from an unscoped play, then its stored unscoped candidates, and asks the plugin only after both
(`docs/upstream/contract.md`). After a play in Ether's own player that saved resolution is the
catalogue's file, so a failed debrid open would be answered with another name and size than the
listing gave, without the plugin seeing it. Archive.org's copy of the listed archive has the same name
and size, so naming is not the problem. Also rejected: putting both copies in the scoped answer (Ether
opens only the source with the ticket's id; the debrid's copy beside a pending job is the one
fallback a scoped ticket has), dropping the debrid's copy (the quickest load, ADR-0050), and checking
its link in a job before offering it (a debrid fetch a game, and still no signal when an open fails).
The rule's remaining blind spot: a client request cancelled and retried soon after, in the same
runtime, reads as a failure. A scoped fallback that re-asks the plugin with the same scope, or a
failed-source notice, is drafted upstream (`docs/upstream/71-scoped-fallback-and-failed-source.md`).

## Tests

`test/minerva-whole.test.ts`: a set torrent's file list read from the front within the read limit
(4,000 files, 8 MB of hashes, one 1 MiB read), in chunks under a small ceiling, a one-file torrent and
HTML refused; a disc platform's set indexed at its torrent's sizes, the torrent fetched once per
infohash, a cartridge set's never, a 429 waited out, a set with no time for its torrent left for the
next call; a game in both sets listed as the archive and served from the
debrid at the listed size, then from archive.org after the debrid's open failed; archive.org's copy
when Minerva's size differs or the debrid does not hold it; a Minerva-only game listed at the torrent's
size and served exactly that file, or refused with the reason; the player offered the same; the
listing, the ticket and the player agreeing on name and size in every shape; and the listing's cost.
