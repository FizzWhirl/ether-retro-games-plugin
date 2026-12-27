# ADR-0007: Index whole-system sets, ranked newest-first

- **Status:** Accepted
- **Date:** 2026-11-16
- **Relates to:** [ADR-0006](0006-verify-with-published-digest.md),
  [archive-search.md](../archive/archive-search.md), [catalogue.md](../archive/catalogue.md)

## Context

Verification is only useful if a candidate can be *found*. Searching archive.org by
game title answers the common case and fails the rest: the set names a file
`sns-y5-0.u1` where the catalogue says `Claymates (USA).sfc`, so no title query
can bridge the two. Matching on the digest is what settles identity, but the digest
does not help find the file.

A whole-system fullset contains every game for that console, with its file names in
`/metadata`. Fetching that file list costs one search and one `/metadata` per set and
downloads nothing, so the location of every game on a platform can be learned at
ingest rather than paid for on a playback request. That is the "index of collections":
not a better title search, but a different question — ask for the No-Intro or Redump
pack for a *console* instead of for a *game*.

Three decisions were needed, and each was made from measurement because each guessed
answer was wrong.

### Newest-first is a tie-break, never a filter

A set is republished when its authority re-dumps a game or corrects a hash, so the same
pack exists in several builds. Measured on the SNES sets: four builds between 2022 and
2026, three of which contribute archives.

The obvious response — index only the newest — is badly wrong:

| SNES index | Titles |
| --- | --- |
| newest set alone (2026-04-02) | 3,168 |
| all sets together | 7,647 |

Older sets add 4,479 titles, more than the newest set contains on its own. So every set
is kept and the ordering only decides which copy wins when a title appears in several:
newest first. A title only the 2024 pack has still resolves.

The date comes from the identifier when it carries one (`example_snes_no-intro_2024-04-20`),
because that names the authority's build, and from `publicdate` otherwise. Ranking by
date alone also ranks irrelevant items: the newest match for "Super Nintendo" was a
SatellaView **BIOS** item. Reporting therefore reads the date from the archives that
actually contributed, not from search order.

### Region and dump tags must choose, not just match

`nameKey` strips every qualifier, which is right for matching — a set and a DAT spell
`(Rev 1)` differently — and fatal for choosing, because `(USA)`, `(Europe)` and
`(Japan)` collapse to the same key. Taking the first match answered 8 of 20 sample SNES
titles with the wrong file:

- `Street Fighter II Turbo (USA)` → the `(Europe)` file
- `Yoshi's Island (USA)` → `Super Mario - Yoshi Island (Japan) (Beta)`

Those are worse than misses: verification rejects the member, the resolve fails, and the
correct file was already indexed. Candidates are therefore scored by region, revision,
and whether the dump is finished, with the newest-first order as the tie-break. A
re-release or hack needs its own penalty because it ties with the original on region
alone — `Super Metroid (Japan, USA)` tied with `(Virtual Console, Switch Online)` and a
`[T-Pt]` fan translation, and file order chose the re-release.

A tag may name several terms at once (`(Japan, USA)`, `(Virtual Console, Switch Online)`),
so tags are split on commas before use. Left whole they matched nothing, which silently
disabled the scoring.

### A busy search must not condemn a platform

`advancedsearch.php` answers `404` while archive.org is busy and serves the identical
query seconds later — observed once, then three consecutive `200`s from `curl`. The
search is retried once; a `404` on `/metadata` is final, because the item is gone.

## Decision

Index each platform's No-Intro and Redump sets into KV at ingest. Rank sets newest-first
and keep them all. Rank candidates within a set by region, revision and completeness,
with newest-first as the tie-break. Retry a transient search failure once.

## Consequences

- A title the title-search cannot find is still reachable, which is the point.
- Coverage is a union, so a stale pack cannot reduce it — only lose ties.
- The index is built from file names, so its answers are candidates. Verification still
  decides; the index only chooses who gets checked first.
- Sets in `7z` and `rar` contribute nothing *to the hosted build*: its `archive.open`
  reads ZIP only ([ether#502](https://github.com/braedonsaunders/ether/issues/502)).
  Measured on SNES, 3,988 `rar` archives in one set and 94 `7z` are indexed as
  `skipped` rather than silently ignored.

  This is a **hosted** limitation, not a provider one. The Python plugin extracts
  every format: `zip` has its own backend and `{7z, rar, tar, gzip}` share one
  command backend, all five verified working 2026-11-16. So a `.rar` set is
  unreachable only through the hosted path, and the fix belongs upstream rather
  than in a provider.

- **No guest-side LZMA decoder will be written.** #502 is expected to land in the
  next Ether release, which makes the decoder redundant work at the wrong layer:
  `internal/archive` already parses 7z host-side, so the gap is in `openDataZIP`'s
  wiring, not in the parsing. A guest decoder would be thousands of lines in the
  sandbox, per-request CPU against a 5 s budget, and a second implementation of
  something Ether owns. Until it lands, `skipped` counts make the gap visible and
  `providers/opendirectory` + the Python plugin cover the formats today.
- Two archives in the index shared a key once already; a name collision costs a download
  and can never serve a wrong file, because the digest settles it.
