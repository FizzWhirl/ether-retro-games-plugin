# ADR-0098: A ZIP's member CRC-32s are not read into the set index

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** #63, #58, [ADR-0092](0092-one-file-of-a-large-zip-by-range.md) (one file of a large ZIP by range),
  [ADR-0091](0091-en-roms-fan-translations.md) (decision 15, the ranged read), [ADR-0023](0023-set-index-built-by-build-and-resumable.md)
  (the set index built a set at a time), [ADR-0049](0049-trust-r-roms-sets-by-name.md) (trusted sets by name),
  `hosted/src/sources/ranged-zip.ts`, `hosted/src/providers/set-index-build.ts`

## Context

The set index finds a game's copy by name: one `/metadata` read per set gives every archive's name and
size, and nothing of what is inside. A ZIP's central directory holds each member's CRC-32 and size and is
readable by HTTP range (`ranged-zip.ts`), so the index could record what each ZIP holds and confirm a copy
before it is tried. #58 is how a wrong copy by name looked: a translation was offered its untranslated
archive. That was fixed by kind and region rules; #63 asked whether the CRC-32s are worth reading
anyway, once the cost was measured.

## Measured (2026-12-19)

From the owner's Mac against archive.org, each read a `Range: bytes=-8192` of
`/download/<set>/<zip>` (following the redirect to the storage node, as `http.fetch` does), on an
evenly spaced sample of each set: half one at a time, as consecutive `http.fetch` calls run, half six at
a time, the most Ether runs to one origin for every plugin together (`http.fetchMany`, contract
"At most 6 plugin fetches to one origin at a time").

| set | ZIPs | sample | one at a time, per ZIP | six at a time, per ZIP | latency p50 / p90 |
|---|---|---|---|---|---|
| `example_snes_no-intro_2024-04-20` | 4,122 | 120 | 489 ms | 90 ms | 447 / 705 ms |
| `No-Intro_SNES_example` | 3,996 | 120 | 494 ms | 90 ms | 443 / 691 ms |
| `example_playstation_redump_4of4` | 2,861 | 60 | 410 ms | 96 ms | 388 / 458 ms |

Every read answered 206 and every directory was inside the 8 KiB tail, so one request a ZIP is the
floor: a cartridge ZIP holds one member (a directory of at most 124 bytes), a disc ZIP 7.3 on average
and 73 at most (at most 7.5 KB). The cost is the request, not the bytes.

- **One set**: the SNES set's 4,122 ZIPs are 6.2 minutes of reads at six at a time, 34 minutes one at a
  time, where its archive names come today from one `/metadata` read of under a second.
- **Every set**: the 46 whole set indexes in the test instance's blob cache (2026-12-19; others, Super
  Nintendo's among them, were not in it, so this is a floor) hold 469,113 archives, **372,692 of them
  ZIPs** (arcade 67,500, ZX Spectrum 44,684, NES 39,501, PlayStation 27,860, Mega Drive 26,453, PS2
  23,150, PS3 20,299). At 90 ms a ZIP that is **9.3 hours** of archive.org's six slots; at 490 ms,
  51 hours. Indexes are rebuilt weekly, so without a cache keyed by
  each ZIP's own SHA-1 (which `/metadata` gives) it is that again every week; with one, it is still the
  first build of every install.
- **In maintenance's slices**: a slice has 20 s (`MAINTAIN_JOB_BUDGET_MS`) and already overruns it
  (`docs/status.md`, item 0c). At best about 220 ZIPs fit a slice, about 1,700 slices in all, during
  which the six archive.org slots, shared by every plugin and by a play's own listings and ranged
  reads, are full.

## What a CRC-32 in the index would buy

- **A ZIP of 16 MiB or more is already confirmed before it is downloaded.** A job reads its directory by
  range and takes the member with the catalogue's CRC-32 and size (ADR-0092). Indexing would move that
  one read from the play to the build, for every ZIP rather than the ones played.
- **A smaller ZIP downloads in about the time a ranged read takes**; that is where
  `RANGED_ARCHIVE_MIN_BYTES` was set. Confirming one first saves at most one small download per wrong
  copy, and 249,270 of the 372,692 ZIPs are this size.
- **A trusted set's copy in another format** (an RVZ or CHD for the catalogue's ISO, ADR-0049) never has
  the catalogue's CRC-32, so the index could not confirm it either: it is chosen by name on purpose.
- **A pack's directory, already read by range** (`rangedZipFiles`, ADR-0041), gives nothing usable: a
  pack's member is a per-game ZIP, and its CRC-32 is that ZIP's, not the game's.
- **The index grows** by a CRC-32 and size per member, while loading a large platform's whole index is
  already one of item 0c's unbounded steps (C64: 15.7 MB of JSON).

## Decision

1. **The set index does not read ZIP directories.** It stays one `/metadata` read per set, matched by
   name, kind and region.
2. **A copy's identity is confirmed when it is tried**, as now: by range for a ZIP of
   `RANGED_ARCHIVE_MIN_BYTES` or more (ADR-0092), by its download and SHA-1 below that.

## Would reopen it

- A measured play that tried a wrong copy by name and lost real time to it, that the kind and region
  rules cannot catch.
- A cheaper source of member checksums than one request a ZIP: archive.org's member listing
  (`/download/<set>/<zip>/`) gives each member's name, date and size, but no checksum (checked
  2026-12-19).
- More than six concurrent requests to archive.org from a plugin.
