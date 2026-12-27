# ADR-0034: Play a small file from the debrid first when it holds the torrent

- **Status:** Accepted
- **Date:** 2026-11-22
- **Amends:** [ADR-0014](0014-indexers-and-providers.md) (Minerva asked last) and
  [ADR-0010](0010-stream-unverified-as-last-resort.md) (unverified sources after verified ones)
- **Related:** [ADR-0033](0033-adopt-ether-v0.3.17.md), [upstream/contract.md](../upstream/contract.md)
  (`release_files`, declared digests)

## Context

Minerva's releases were asked for last, after every archive.org tier, because the plugin could not
check their bytes. Since Ether v0.3.17 (#642) it does not have to: a release declares the catalogue's
`sha1`/`crc32`/`size`, and Ether refuses a different file before serving it, as it does for an
archive.org member streamed with declared digests. Both answers are checked by the same host, so the
order is now only a question of speed, and speed to play is what matters most.

Measured 2026-11-22 on Ether v0.3.17 with TorBox, time from the client's request to the whole file,
every file matching the catalogue:

| Virtual Boy games, 0.5–2 MB | archive.org (member streamed out of the set's archive) | TorBox (Minerva release) |
| --- | --- | --- |
| The same 8 games, each source cold | 4.3, 11.3, 11.3, 11.7, 13.2, 14.7, 17.3 s, and 55.6 s (the first open hit Ether's 30 s limit) | 0.7–2.8 s |
| The same 6 other games | 6.5–11.7 s | 1.3–2.2 s |
| 6 games played only through TorBox | – | 1.2–1.8 s |

TorBox gave Ether a link in 0.4–1.0 s when it held the torrent. The first file of a torrent it did
*not* hold took 13.4 s (measured the day before), so the gain depends on the torrent being cached.

Two things make a release fail rather than play: TorBox zips a torrent of 100 files or more into one
archive on v0.3.17 (#667, fixed for v0.3.18), and a set listing can name a file the torrent does not
hold (measured on one Virtual Boy game's zip: "file matched 0 files", on every play). Ether
v0.3.17's `release_files` (#644) answers both: the debrid's file list and whether it holds the torrent,
in 0.3–0.7 s.

Large files are not measured: TorBox's rate on them is unknown here, and Ether reads a
digest-declared release whole inside a 30 s open.

## Decision

On a playback resolve, when archive.org is on and Minerva is enabled, **a Minerva release goes first**
(`debridFirst`, `routes/kinds.ts`) when all of these hold:

- no file is already verified in the plugin's cache (a blob read beats both);
- the catalogue's file is at most `FETCH_WHOLE_BYTES` (16 MiB), the size measured;
- Minerva's stored index names it (a KV read, 16 ms; no listing is fetched);
- `release_files` says the debrid **holds the torrent** and **lists the file** by base name.

archive.org's own answer follows it as the fallback, from local data only, in at most
`DEBRID_FIRST_FALLBACK_MS` (1 s), so a release that fails still plays from archive.org in the same
open. Otherwise the order is unchanged.

The `release_files` answer is kept per torrent for six hours (`sources/release-files.ts`), in the
instance and in KV, as CRC-32s of the base names (a 3,688-file set is about 33 KB rather than
250 KB), so one call serves every game of a set; Ether allows 20 such calls a minute. A host without
the call, a refused permission or a debrid outage is "not checked", and the usual order stands.

## Consequences

- A cold play of a small game TorBox holds starts in about 1–3 s instead of 4–17 s (or a failed
  first open), measured as above.
- On v0.3.17 this applies only to sets of fewer than 100 files (TorBox zips larger ones, and
  `release_files` then lists one zip, so nothing is preferred). On v0.3.18 it reaches every Minerva set
  with no change here.
- A torrent the debrid dropped within the six hours is still preferred once: its first play waits for
  the debrid to fetch it, and archive.org is the fallback if that fails.
- Not measured: files over 16 MiB, other debrid services, and a TorBox account that holds few of the
  sets.

## Addendum, 2026-11-23: large files and disc sets

Measured on the test instance: a 735 MB 3DO disc stayed *preparing* for over ten minutes, because a
set streams only once every disc is a verified blob, and archive.org served the disc's archive at
1–2 MB/s until the host's 10-minute `fetchToCache` limit stopped it. A compressed member cannot be
streamed (Ether extracts it whole), so archive.org cannot start such a disc quickly; a torrent's file
is a plain file Ether can.

- **The size cap is lifted.** A file of any size the debrid holds and lists goes first. A release whose
  file is a plain file declares `maxBytes` of `STREAM_VERIFIED_ABOVE` (16 MiB) when it is larger, so Ether
  streams it behind `verifyingByteSource` ([contract](../upstream/contract.md), "Release and container
  digests"). A release that opens an archive member (every Minerva release: its sets are torrentzips)
  declares none, because Ether extracts a compressed member whole and refuses one larger than `maxBytes`.
- **A set's discs the debrid holds count as ready** (`setState`'s `held`), so part 0 streams without
  the `prepare-item` job, and a later disc with no verified copy resolves to its release instead of
  answering pending.

**What it changed, measured the same day: little yet.** TorBox holds the large Minerva torrents (the
N64 and disc sets) only as one zip of the whole torrent, so `release_files` lists one or two names and
no game's file ([#709](https://github.com/braedonsaunders/ether/issues/709), open). Large N64 games
(32–64 MB) still played from archive.org through `prepare-item`, in 38–99 s, every one matching. The
change takes effect where the debrid holds a torrent file by file, and for every large set once #709 is
fixed.

**The limit that remains is the host's.** `http.fetchToCache` stops at 10 minutes, and a longer
`timeoutMs` is clamped to it (`internal/plugins/host_data.go`, `maxHostDataFetchTimeout`). archive.org
served a 735 MB 3DO archive at 1–2 MB/s, so a disc that size cannot be prepared at all, and the plugin
cannot fetch a compressed archive in pieces and join them. archive.org's member URL
(`/download/<item>/<zip>/<member>`) does not help: it ignores `Range` and streamed at 0.3–0.6 MB/s.

**Measured on Ether v0.3.18 the same day.** The Game Boy torrent TorBox had held only as one zip
(2,311 files, listed as a single name before) now lists every file, and four random Game Boy
games played from it through TorBox at the first request in 1.4–4.4 s, every one matching the catalogue's
SHA-1, two of them under another convention's name (`(USA, Europe)` for the catalogue's
`(Europe)`). Large N64 games from the N64 torrent: 4.3 s (32 MB) and 8.4 s (64 MB).
