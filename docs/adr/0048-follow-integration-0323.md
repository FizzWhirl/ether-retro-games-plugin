# ADR-0048: Follow `integration/0323`, for parallel downloads

- **Status:** Accepted
- **Date:** 2026-11-27
- **Related:** [ADR-0045](0045-follow-ether-head.md) (follow the head), [ADR-0046](0046-adopt-ether-v0.3.22.md)
  (the previous pin, `37b6e0200`), [ADR-0047](0047-every-indexer-on-every-platform.md),
  [ether#851](https://github.com/braedonsaunders/ether/issues/851), `docs/upstream/contract.md`

## Context

archive.org limits each connection, so a 1 GB GameCube download ran at about 0.7 MB/s and took 25
minutes. Ether merged #851 (`fetchToCache` `connections`) on `integration/0323`, the branch v0.3.23 is
built from, not on `main`. Following the head (ADR-0045) means following that branch now. It is
`main`'s v0.3.22 plus 106 commits; at the plugin boundary they change:

- **#851** (`63a8a178f`, `internal/plugins/host_data_ranges.go`): `connections` 1–8 from a job or
  background call, capped at `DefaultMaxFetchPerHost` (6) per storage host, when the first response has
  `Accept-Ranges: bytes`, a `Content-Length` and a strong validator; ranges written at their offsets and
  the blob hashed once whole.
- **A play's retries join the search already running** (`90885c296`, `kindresolver_flight.go`), and the
  media route answers a waiting play through `frontend.WritePlaybackPending`: still 503 with `preparing`
  (now with a localized message, "Finding a source…" or "Waiting for the download service…"), plus a
  new `preparation_pending` 503 for a preparation still running (`core.ErrPrepareSlow`).
- `pluginitems` gains a field-presence index for rare empty fields (`1b9d0681d`); the database
  migrates on first start.

The manifest schema is unchanged. `pending.go`, `cardigann/search.go` and `core/kinditem.go`, which
ADR-0047 relies on, are unchanged.

## Decision

Pin to `integration/0323` at `1b7451892`, built from source as `0.3.23-dev`. Every download asks for
**six** connections (`FETCH_CONNECTIONS`, `sources/blob.ts`). Measured on one public archive.org file,
25 s a count, two rounds in opposite orders (MB/s):

| Connections | 1 | 2 | 4 | 6 | 8 |
| --- | --- | --- | --- | --- | --- |
| Round 1 | 0.85 | 3.18 | 4.20 | 6.08 | 6.47 |
| Round 2 | 0.41 | 2.64 | 4.11 | 6.77 | 6.41 |

Six is where the rate levels off, and Ether gives no more than six to one storage host: its documented
1–8 is capped by `DefaultMaxFetchPerHost` (6), which nothing configures (noted on #851, 2026-11-27). The slots are
shared only with other parallel downloads from the same host (the key is the host after archive.org's
redirect, `fetchHostKey`), not with ordinary fetches.

## Consequences

- **Measured live, 2026-11-27:** a signed-in 863 MB GameCube zip downloaded with 6 ranges at 3.2–5.0 MB/s
  (about 4 minutes, 3.7 MB/s on average); the same kind of download on one connection ran at 0.58 MB/s.
- **Ether falls back to one connection when archive.org answers a range from another replica.**
  `fetchCacheRange` requires every range to land on the probe's final URL (`fetchCacheRangeSource`), and
  archive.org spreads requests across storage nodes: measured, a probe on `dn711205.ca.archive.org` and a
  range on `ia801807.us.archive.org`, with the same strong ETag and length, so the download continued on
  one connection. The first try of the GameCube zip above fell back the same way. Filed as
  [#855](https://github.com/braedonsaunders/ether/issues/855).
- Two downloads from one archive.org storage node at once share its six slots.
- The test instance's data before the swap is cloned beside it as `backup-pre-0323`; the head migrates
  the database, so v0.3.22 is not a rollback without that copy.
