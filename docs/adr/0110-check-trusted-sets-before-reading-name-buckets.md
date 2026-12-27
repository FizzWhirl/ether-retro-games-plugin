# ADR-0110: Check trusted sets before reading name buckets on a listing

- **Status:** Accepted
- **Date:** 2026-12-21
- **Amends:** [ADR-0070](0070-the-listing-names-the-quicker-copy.md)

## Context

On the test instance running `0.60.190` (`catalogue-44`), listing pages of 50 games on platforms with
large TOSEC name buckets were noticeably slow for both Argosy and Grout:

- `amiga` (11,882 listed games): `offset=0` took **11.401 s** cold / **8.269 s** warm (Argosy),
  **8.298 s** / **8.223 s** (Grout); `offset=5000` took **5.692 s** / **4.510 s** (Argosy),
  **4.590 s** / **4.509 s** (Grout).
- `c64` (12,938 listed games): `offset=0` took **5.371 s** cold / **1.853 s** warm (Argosy),
  **1.840 s** / **1.863 s** (Grout); `offset=5000` took **2.271 s** / **1.870 s** (Argosy),
  **1.859 s** / **1.870 s** (Grout).
- By comparison, `gb` (1,704) took 0.86–2.03 s and `vectrex` (62) took 0.51–0.81 s.

In `hosted/src/intake/listed-copy.ts` (`decide`), `indexedArchive(...)` was called *before*
`trustedSets(host, platformSlug)`. For a game with a checksum-proven copy (`proven !== null`),
`orMinerva` always returns `otherwise` (`{ kind: "proven" }`), so a non-proven listing can only come
from a quicker ZIP in a set r-Roms names (`trusted.has(candidate.identifier)`). On platforms where
`rroms:v2:index` names zero sets (`amiga`, `c64`, `zxs`, `cave-story`, `videopac`), every name-bucket
blob read and parsed for a proven game was thrown away.

## Decision

Check `trustedSets(host, platformSlug)` (and `mayRead()`) *before* calling `indexedArchive(...)` in
`hosted/src/intake/listed-copy.ts`. When `proven !== null && trusted.size === 0`, return `otherwise`
immediately without opening any name-bucket blob.

The duplicate `trustedSets` lookup after `indexedArchive` is removed. Platforms with at least one
trusted r-Roms set behave identically to before, and games with `proven === null` still read the
name bucket so `orMinerva` can see whether archive.org holds an archive of the game (`archived`).

## Measurements

Offline benchmark against live `0.60.190` `collections:lookup:v1:amiga`, live `rroms:v2:index`, and
`catalogue-44/amiga.idx` (50 default-listed games per page, Node host reading the real disk blobs):

| Page | Before ms | After ms | Before opens | After opens | Before MB | After MB | Name opens | Name MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `offset=0` cold | 80.1 | 13.1 | 25 | 17 | 30.08 | 2.09 | 8 → 0 | 27.99 → 0 |
| `offset=0` warm | 71.0 | 1.9 | 25 | 1 | 30.08 | 0.06 | 8 → 0 | 27.99 → 0 |
| `offset=5000` cold | 36.0 | 5.2 | 20 | 16 | 15.94 | 1.97 | 4 → 0 | 13.98 → 0 |
| `offset=5000` warm | 36.5 | 1.3 | 13 | 1 | 15.04 | 0.06 | 4 → 0 | 13.98 → 0 |

Overrides returned were `0` before and `0` after on all four runs. Warm runs after the change read
only `rroms:v2:index` (`0.06 MB`), and the QuickJS guest no longer parses 14–28 MB of discarded
JSON name buckets per page.

## Consequences

- Listing pages on platforms with no trusted r-Roms sets (`amiga`, `c64`, `zxs`, `cave-story`,
  `videopac`) skip every name-bucket read for checksum-proven games.
- Warm listing pages also avoid re-reading digest buckets (already cached by `CollectionIndexer`),
  dropping total blob traffic on a 50-game Amiga page to a single `0.06 MB` read.
- **Two-way door:** moving `trustedSets` back below `indexedArchive` is a 5-line revert with no
  stored-format or API change.
