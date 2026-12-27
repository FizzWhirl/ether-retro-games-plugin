# ADR-0065: The download limit and the job deadline are the owner's; a game over 8 GiB is fetched by a job

- **Status:** Accepted
- **Date:** 2026-12-01
- **Amends:** [ADR-0057](0057-fetch-a-game-up-to-ethers-ceiling.md) (the 8 GiB ceiling),
  [ADR-0063](0063-follow-integration-0326.md) (its decision 5, now done)
- **Related:** `limits.ts` `ownerLimits`, `intake/resolve.ts`, `numbers.ts`,
  [#1018](https://github.com/braedonsaunders/ether/issues/1018) ([69](../upstream/69-range-stream-window-and-fresh-connections.md))

## Context

A game over 8 GiB was never downloaded: it played only from the debrid or a range stream, and a
range stream runs at about 1.5 MB/s. That rate is Ether's, not archive.org's. Measured 2026-12-01
against archive.org directly: one plain connection 3.6 MB/s; Ether's way of reading (4 MiB windows,
each split over six new connections through the redirect) 1.5 MB/s; the same with 32 MiB windows
5.7 MB/s (ether#1018). A job's download is not read that way and reached 7 MB/s the same day.

The 8 GiB was the plugin's own doing since ADR-0063's pin: Ether grants the smaller of the owner's
ceiling and the manifest's request, the owner may raise the ceiling, and the manifest asked 8 GiB.

In the test catalogue (2026-12-01) 946 of 110,689 games are over 8 GiB: PlayStation 3 651, Wii U 245,
PlayStation 2 21, Wii 15, Mac 7, Xbox 4, PlayStation 2, CD-i 1. 400 are over 20 GiB (Wii U 245,
PlayStation 3 146), 26 over 40 GiB and 5 over 50 GiB; three of those five are console hard-disk
images of 149, 298 and 466 GiB.

## Decision

1. **The manifest asks no byte limits.** `fetchBytes`, `archiveMemberBytes` and
   `archiveExpandedBytes` are removed, so each is the owner's: 8 GiB, 8 GiB and 32 GiB by default,
   raised under the plugin's Limits in Ether ("Download", "File inside an archive", "Archive total").
2. **A job downloads up to the owner's download limit**, read with the two archive limits from
   `runtime.limits()` once a call (`ownerLimits`, `limits.ts`). A figure the host does not report is Ether's
   default, which lives in one place (`HOST_DEFAULT_CEILINGS`); a read that fails is not remembered.
3. **A refusal names the setting**, before anything is downloaded where the plugin can know, for a
   play and for a job alike (`overOwnerLimits`). An archive over the download limit says how large
   it is, what the limit is and that "Download" under the plugin's Limits raises it. An archive
   whose wanted file is over the smaller archive limit names "File inside an archive" and "Archive
   total"; this is checked only when the file's size is certain, so not for a trusted set's copy
   chosen by name, which may be a smaller format than the catalogue's file. What cannot be known
   first is found on opening the archive: Ether refuses the whole archive when one file is over the
   first limit or all its files together are over the second, and the plugin replaces Ether's
   message with one naming both settings (`explainArchiveSizeRefusal`). Sizes are written in GiB or
   MiB. A dump with too many files quotes the members the host grants, not the default.
4. **The manifest asks no `deadline`** either, so a job runs to the owner's, 12 h by default. The
   2 h it asked ended the first large download at 98.8% (Measured). A download asks a year
   (`FETCH_TIMEOUT_MS`), the most an owner's deadline may be, and Ether holds it to the time its call has
   left (`fetchToCacheTimeout`), so an owner's deadline over 12 h also lengthens a download. The
   lease a download holds is its size at 1 MB/s, within the call's deadline.
5. **Range sources keep `connections: 6`** (ADR-0064). It costs nothing and gains nothing today.

## Consequences

- An owner who wants large games sets three things in Ether: the plugin's download limit, its
  archive limits when the copy is zipped, and a media cache budget with room for the game. The
  plugin reads the first two before it downloads and says which is too small; it cannot read the
  cache budget, and Ether refuses a file that does not fit it.
- A figure in a message is grouped by the plugin (`numbers.ts`, `grouped`): `toLocaleString` does not
  group digits in Ether's guest, found in the 507 below. A test refuses the call anywhere in `src`.
- A zipped image needs room for the archive and the image at once.
- A job has the owner's deadline, 12 h by default. At the 2.1 MB/s measured below that is about
  90 GB; a download cut short keeps what arrived and resumes when the game is asked for again
  (`resume`, ether#730).
- Every other granted path (`/ether/action/`, `/ether/tool/`, a kind's background sync) has the same
  deadline. A maintenance slice still stops itself at 20 s.
- A client does not wait that long: Ether holds a download request 30 minutes, then answers 503
  while the job carries on. The game is there when it is asked for again.
- A game over the owner's limit still plays only from the debrid or a range stream.
- Not everything can fit anywhere: the largest catalogue entries are hard-disk images of hundreds
  of GiB.

## Measured

On the test instance, 2026-12-01, with the owner's limits at 64 GiB a download, 64 GiB a member and
128 GiB an archive (`PUT /ether/api/plugins/runtime-limits`), media cache budget 50 GiB:

- **A 14.35 GiB game arrived and was served.** A PlayStation 3 game, 15,405,154,304 bytes, from archive.org by `/ether/job/prepare-item` over six
  connections. 10.5 GB came in the first 30 minutes (5.8 MB/s), then archive.org slowed: 14.17 GiB
  after two hours, 2.1 MB/s overall. The held request answered 503 at 30 minutes.
- **The 2 h deadline then stopped the job at 98.8%** (`wasm: timeout: call exceeded its 2 h
  deadline`). Ether kept the partial file and its per-connection progress. Asked again on 0.60.7,
  the job fetched the last 190 MB and the request answered in 90 s; a 100 MiB range of the cached
  game then came in 0.16 s.
- **A full library makes room.** With the library's limit set 4 MiB above its use (25.46 GB,
  `PUT /ether/api/libraries/3/cache`), a 16 MiB game downloaded in 22 s and matched the catalogue's
  SHA-1; Ether evicted three idle files (0.66 GB). Search and the 73 platforms still answered, and
  the 14 GiB game stayed.
- **Full durable storage is refused with Ether's figures**: a save upload against a 20 MiB quota
  answered 507, "holds 39.2 MiB of 20.0 MiB and 23 of 10000 files".
- **A small game downloads while the large job runs**: about 2 s.
