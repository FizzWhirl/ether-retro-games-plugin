# ADR-0057: A job fetches a game up to Ether's 8 GiB ceiling

- **Status:** Accepted; the 8 GiB is the owner's to raise since [ADR-0065](0065-the-download-limit-is-the-owners.md)
- **Date:** 2026-11-28
- **Amends:** [ADR-0043](0043-adopt-ether-v0.3.20.md) (the 2 GiB job download), [ADR-0033](0033-adopt-ether-v0.3.17.md)
  (the declared cache)
- **Related:** `intake/resolve.ts` `JOB_FETCH_BYTES`, `sources/declared.ts`, `limits.ts`, draft
  [65](../upstream/65-shared-cache-cap-and-fetch-ceiling.md)

## Context

A job downloaded at most 2 GiB: a quarter of the 8 GiB cache the plugin declared, so one file could
not push out most of what the cache held. A file inside an archive could be at most 2 GiB
(`archiveMemberBytes`). Anything larger was refused, and since ADR-0054 the device waited for it.
Measured live: a Wii game, a 3.6 GB zip of a 4.7 GB image.

How many published games are over 2 GiB (test catalogue, 2026-11-28, whole-game sizes): PS2 2,507 of
5,433; Wii 1,713 of 1,740; PS3 1,623 of 1,836; Xbox 1,257 of 1,262; Wii U 245 of 249; Dreamcast 102;
PlayStation 64; 3DS 46; PSP 40; GameCube 32. Over 8 GiB: PS3 615, Wii U 245, PS2 21, Wii 14, Xbox 4.

Ether's limits (read at `7b3f6b64b`): a plugin may ask `fetchBytes` and `archiveMemberBytes` up to
8 GiB and `archiveExpandedBytes` up to 32 GiB (`defaultRuntimeCeilings`); every plugin library
shares a cache cap of the smaller of 10 GiB and 5% of the disk (`blobcache.DefaultSharedCap`), a
constant with no owner setting.

## Decision

1. **The manifest asks Ether's ceilings**: `fetchBytes` 8 GiB, `archiveMemberBytes` 8 GiB,
   `archiveExpandedBytes` 16 GiB, and a 10 GiB cache, which is all the shared cap allows.
2. **A job downloads up to 8 GiB** (`JOB_FETCH_BYTES` is `ONE_FETCH_BYTES`). The quarter-of-the-cache
   rule is gone: a refused game never arrives, while an evicted one is fetched again when asked for.
3. **Over 8 GiB nothing is fetched whole.** Such a game plays only from a source Ether streams
   without caching: the debrid, or a stored file read by range. Otherwise it is "no source", at once.
4. **Ether is asked** for an owner-set shared cache cap and for download ceilings above 8 GiB
   ([#894](https://github.com/braedonsaunders/ether/issues/894), draft 65).

## Consequences

- One large game can evict every other prepared game. The index is kept warm apart from them
  (`sources/blob.ts`); a game asked for again is prepared again.
- A zipped image needs room for the archive and, while Ether expands it, the image: 3.6 GB and
  4.7 GB for the game measured, inside 10 GiB. A larger pair may not fit, and is then refused by
  Ether when it is served, not by the plugin when it is fetched.
- Preparing a 4 GB game takes minutes at archive.org's rate, inside the 30-minute wait of ADR-0054.
- The owner approves the larger limits at install.

## Addendum, 2026-11-28: measured

On the test instance (Ether `7b3f6b64b`, plugin 0.59.0), a Wii game was asked for in
one request: held 9 min 30 s while the job fetched the 3.64 GB archive, then answered 200 with all
3,641,188,963 bytes. What arrived is the trusted set's zip with an RVZ inside, served on a name
match as [ADR-0049](0049-trust-r-roms-sets-by-name.md) decides, not the catalogue's 4.7 GB ISO, so
there is no catalogue checksum to compare it with. The cache stood at 7.4 GiB during the fetch.
The owner then downloaded the game to a handheld and it played.
Not measured: a game near 8 GiB, a zipped image Ether has to expand, and what else was evicted.

## Addendum, 2026-11-28: why not stream everything

A file is streamed straight from its origin only when it is a loose file whose published digest
matches the catalogue ([ADR-0032](0032-stream-what-a-published-digest-proves.md)). Most copies are a
member of a compressed archive, which cannot be read by range. And where both are possible the job's
download is the faster whole-file delivery: six connections against a stream's one (3 to 9 MB/s
against about 1.6 from archive.org, measured). So a file a job can fetch is fetched, and a stream is
for what is too large: a PlayStation 3 game, 14.35 GiB, was found by digest in
51 s and streamed at about 1.6 MB/s. [#896](https://github.com/braedonsaunders/ether/issues/896) (draft 66) asks Ether to read a stream over several connections.
