# ADR-0064: Adopt Ether v0.3.28 at `9e06f652a`; range streams ask six connections

- **Status:** Accepted
- **Date:** 2026-12-01
- **Supersedes:** [ADR-0063](0063-follow-integration-0326.md) as the pin, and its decision 3
- **Related:** [ether#946](https://github.com/braedonsaunders/ether/issues/946),
  [#947](https://github.com/braedonsaunders/ether/issues/947), `docs/upstream/contract.md` ("In the pin
  since `40492b79c`")

## Context

ADR-0063 withdrew `connections` from range sources: Ether ended a stream when archive.org answered
a range from another of its servers. That was filed as #946, and the redirect recorded as a route
failure as #947. Both were fixed in v0.3.28, released 2026-11-30, which is also the head of `main`;
`integration/0326` stopped 151 commits short of it and no later integration branch exists.

v0.3.28 also retires a plugin instance that ends a call with promise jobs still queued, and refuses
to load a bundle that leaves any at load.

## Decision

1. **Pin to v0.3.28 at `9e06f652a`.** The manifest schema is re-vendored (field sorts, a field's
   `rules`, a source's `fileCoverage`; none used).
2. **Every `range` source asks `connections: 6`** (`RANGE_CONNECTIONS`), restoring what 0.60.0
   tried. The whole-file copy made from a small range source does not carry it.
3. **Nothing is changed for queued jobs.** The bundle loads and runs clean at this commit (below).
   A call that leaves a promise unawaited would now cost an instance, so that stays a review point.

## Consequences

- A stream on six connections holds archive.org's six-per-origin slots, which a job's download from
  the same server shares. Not seen together.
- The owner console no longer lists a download's redirect as a failure. The plugin's 404 and 503
  replies are still listed.

## Measured, 2026-12-01

On the test instance (Ether `9e06f652a`, plugin 0.60.5):

- The 14.35 GiB PlayStation 3 image that broke on 2026-11-29 streamed without breaking: 510 MB in
  420 s in one request (57 s before the first byte), then 116 MB in 73 s from 1 GiB in. Six
  connections to one archive.org address were open during the second.
- **It was no faster**: 1.4 to 1.6 MB/s, against 1.47 MB/s on one connection two days before.
  Whether archive.org or Ether's 4 MiB read-ahead window sets that was not separated. A 14 GiB game
  still takes about two and a half hours, past Grout's longest timeout.
- A download's 302 was recorded with no failure.
- Ether's package check passed and its log held no "pending jobs" line after a maintenance slice,
  an install, a resolve and the streams.
- The plugin's archive.org account survived the upgrade's sealing of saved secrets.
- Not measured: a stream while a job downloads from archive.org, a full durable store, and what
  ADR-0063 left unmeasured.

## The test instance

Its data folder is under `/private/tmp`, which macOS prunes. By 2026-12-01 the prune had removed the
instance's `.credentials-key`, an owner token file and Ether's source checkout. The key was restored
from the 2026-11-29 backup and a copy is kept in `~/.ether-test/keys`; Ether's source and builds now
live under `~/.ether-test`. The data folder and cache were moved to `~/.ether-test/romm` the same day
([operating.md](../operating.md#the-test-instance)).
