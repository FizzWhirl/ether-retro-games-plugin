# ADR-0092: One file of a large ZIP is read by range

- **Status:** Accepted
- **Date:** 2026-12-17
- **Related:** #62, #61, [ADR-0091](0091-en-roms-fan-translations.md) (decision 15, the ranged read),
  [ADR-0041](0041-games-inside-tosec-packs.md), [ADR-0032](0032-stream-what-a-published-digest-proves.md)
  (part C, a member streamed as a `container`), `hosted/src/sources/ranged-zip.ts`, `hosted/src/intake/resolve.ts`

## Context

A file the set index finds inside a ZIP is checked by downloading the ZIP and extracting the member
(`lookupIndex`, `verifyInArchive`). For one small file of a large ZIP that is nearly all waste. Measured
2026-12-17 on a Redump ZIP of a 3DO game (216,673,446 bytes: a 313 MB `.bin`, 216.7 MB
compressed, and a 108-byte `.cue`, 92 bytes compressed):

| how | bytes | requests | time |
|---|---|---|---|
| the whole ZIP (before) | 216,673,446 | 1 | 76.0 s |
| the `.cue` by range (after): 128 KiB tail with the directory, local header, member | 131,194 | 3 | 4.5 s |

ADR-0091 decision 15 already reads one member of a remote ZIP by range (`sources/ranged-zip.ts`).

## Decision

1. **A file of an indexed ZIP of at least `RANGED_ARCHIVE_MIN_BYTES` is read by range** in a job
   (`rangedMemberArchive`). The ZIP's directory is read from its tail; the member is the one with the
   catalogue's CRC-32 and size (one named like the file first among equals); its compressed bytes are
   written into a one-entry ZIP of the plugin's own, which `verifyInArchive` checks like any archive, by
   SHA-1 through `archive.extract`. The threshold is about where a download takes as long as a ranged
   read at the measured 2.9 MB/s.
2. **Otherwise as before.** The whole ZIP is downloaded and checked when the catalogue gives no CRC-32 or
   size, the directory holds no member with them, the member is over `RANGED_MEMBER_MAX_BYTES`
   compressed (a disc's tracks), a range read fails, or the member read fails its SHA-1 (so a ZIP is only
   noted as not holding a file after it was read whole). A playback call never downloads either way.
3. **The one-entry copy is cached apart** (`<url>#<file>` in the recent archives), since it holds one
   member and another file of the same ZIP must not find it.
4. **A pack member stays on archive.org's extractor first** (ADR-0041): its member is a small per-game
   ZIP, one request; the ranged read is its fallback on a 503 (#61).

## Can Ether stream a byte range of a stored member itself?

Checked at the pin (`ddf83ae46`, 2026-12-17):

- **A `range` source cannot start at an offset.** `core.PlayableSource` (`internal/core/kinditem.go`,
  `PlayableSource`) has a `url`, a `size` and digests, and no start offset or byte range; the source is
  the URL's whole body.
- **A `container` source over a URL volume already does it.** `openContainer` and `openResolvedMember`
  (`internal/kindstream/container.go`) read the ZIP's directory and local header from the volume, and a
  stored member is served through `archive.NewMemberReader` over the volume's ranged reader
  (`openVolumeRef` builds `newHTTPReaderAt` for a URL volume), with no guest in the path. A compressed
  member is decoded from ranged reads into the library cache (`extractResolvedMember`). This is what the
  contract records ("Playable sources", `container`), and what `streamMember` offers for a member under
  `STREAM_MEMBER_BYTES` (ADR-0032, part C). Declared digests make Ether read a member that fits
  `maxBytes` whole before serving it (`applyDigests`, `internal/kindstream/digest.go`).

So nothing new is needed from Ether for a large stored member: it is a `container` source. The limit is
not the format but Ether's open timeout for a member checked before its first byte (ADR-0033), which is
why `STREAM_MEMBER_BYTES` stays where it is. Nothing here relies on a behaviour the contract did not
already list.

**A job cannot take a large member by range either** (checked at the pin, 2026-12-18, for En-ROMs'
discs: [ADR-0091](0091-en-roms-fan-translations.md), amendment of 2026-12-18). `http.fetchToCache` takes
an explicit `Range` only on one connection (0.42 MB/s against 2.14 MB/s on six, measured), and the host
inflates a deflated member only from a whole ZIP blob, while every En-ROMs disc member is deflated. So
this technique stays for members under `RANGED_MEMBER_MAX_BYTES`, whose compressed bytes the guest can
wrap in a one-entry ZIP.

## Amendment (2026-12-20): the host takes the member

From Ether v0.4.2-beta.7 `http.fetchToCache` takes a `member` (ether#1618,
[ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md)). The guest still reads the directory to find the member
by CRC-32 and size, then the host downloads only that member, on six connections, whatever its size, and
the plugin checks the digests it reports. `RANGED_MEMBER_MAX_BYTES` and the one-entry ZIP remain only
for a member whose stored name is not UTF-8, which the host cannot be told; decision 2's "over
`RANGED_MEMBER_MAX_BYTES` compressed (a disc's tracks)" no longer sends a track to the whole download.

## Consequences

- A disc set's `.cue`, `.gdi` or other small file comes out of its ZIP in seconds rather than after the
  disc's download; the tracks still download whole for a job, as before.
- A file found by CRC-32 and size whose SHA-1 differs costs a ranged read and then the whole download.
- Not yet measured through the plugin on the test instance.
