# ADR-0050: The quickest copy to load, not the strongest proof

- **Status:** Accepted
- **Date:** 2026-11-27
- **Amends:** [ADR-0049](0049-trust-r-roms-sets-by-name.md) (a trusted copy only after every checksum
  path failed), [ADR-0044](0044-usenet-and-indexers-as-a-source.md) (`sameTier`)
- **Amended by:** [ADR-0066](0066-a-file-fetched-two-ways-is-ordered-not-raced.md) (a small file's
  range stream is ordered after its download, not raced with it), superseded by
  [ADR-0067](0067-the-fastest-first-download.md), which restores one tier; and by
  [ADR-0070](0070-the-listing-names-the-quicker-copy.md) (decision 2 stands; a one-file game it
  chooses an archive for is listed and downloaded as that archive)
- **Related:** [ADR-0048](0048-follow-integration-0323.md) (six connections), `routes/kinds.ts` `sameTier`,
  `intake/resolve.ts` `quickerTrusted`

## Context

ADR-0049 made a trusted set's copy (one r-Roms names, matched by name) acceptable, but only after every
checksum path had failed. The owner's rule is the quickest load. A checksum-proven copy can be the slow
one: a Wii disc is a 4.7 GB ISO where the trusted sets hold an RVZ often under half that, and a large
archive.org file is downloaded by a job (at archive.org's rate, about 4 MB/s on six connections)
before it plays.

**What Ether measures, and what a plugin can read.** Ether tracks each release's delivery rate over the
last two minutes (`resolver.ObserveSourceDelivery`, `internal/resolver/delivery.go`) and orders a
plugin's tier by it, with its routing between Usenet and debrid and measured startup
(`RoutePlayableTier`, `routing.go`; applied to contiguous sources sharing a `tier`,
`kindstream.routeTieredSources`). None of it reaches a plugin: no host call or `sources.resolve` kind
reports a rate (`kind: "indexers"` gives search latency only). So Ether's measurements can only be used
by handing it interchangeable copies in one tier.

## Decision

1. **Every accepted copy in one tier** (`sameTier`): the copies declaring the catalogue's SHA-1 and the
   trusted ones (`isTrustedSource`), so Ether races them and its measured speed and routing decide
   which plays, whichever kind is quicker. A copy in the cache stays first, being instant.
2. **On one host, the smaller download** (`quickerTrusted`). Where the choice is the plugin's, before a
   job downloads, both copies are archive.org's and come at the same rate, so size is time: a
   checksum-proven file the job would download gives way to a trusted archive of the same game no larger
   than **0.8** of it (`QUICKER_TRUSTED_RATIO`); a near tie keeps the proof. The index already breaks a
   tie between equally named archives toward the smaller (`best`).
3. **A fast copy is not held back for a slow one**, as before: a Usenet or debrid copy found while
   archive.org's copy is being prepared is answered at once (ADR-0047).

The plugin keeps no rates of its own: the only rates it could measure are archive.org's job downloads,
and the choices that need another source's rate are the ones Ether makes in the tier.

## Consequences

- A game can now be served a trusted copy when a checksum-proven one exists, because it loads sooner.
- Ether's ordering inside a tier follows its last two minutes of measurements, so the first play of a
  copy is ordered by its routing defaults until a measurement exists.
- Not measured live: no game was found with both a checksum-proven archive.org file and a smaller
  trusted copy; the choice is covered by tests (`test/trusted.test.ts`).
