# ADR-0019: Adopt Ether v0.3.16

- **Status:** Accepted; amended by [ADR-0022](0022-parallel-build-with-maintenance.md), after which
  background work uses two of the three job slots and a play the third; superseded by
  [ADR-0033](0033-adopt-ether-v0.3.17.md) (the pin)
- **Date:** 2026-11-20
- **Supersedes:** the v0.3.15 pin ([ADR-0015](0015-adopt-ether-v0.3.15.md))
- **Amends:** [ADR-0017](0017-one-long-job-call-at-a-time.md) (why the long-work lease exists)
- **Related:** [upstream/contract.md](../upstream/contract.md),
  [request 37](../upstream/37-instance-wait-counts-as-crash.md)

## Context

Ether v0.3.16 (tag `2bc7c71d0`, released 2026-11-20) fixes request 37
([#620](https://github.com/braedonsaunders/ether/issues/620)) with all three things it asked for, read
in source at the tag:

1. **An instance wait is not a crash.** `wasm.ErrPoolBusy` becomes `plugins.ErrBusy`, which answers 503
   with `Retry-After: 5` and neither closes the runtime nor counts a failure.
2. **Background calls leave an instance for viewers.** Job calls and kind syncs take one of
   `poolSize − 1` job slots before they get an instance.
3. **A manifest can ask for up to four instances** (`ether.runtime.limits.poolSize`).

It also adds `kinds.visible` and `kinds.browse` for frontend adapters
([#615](https://github.com/braedonsaunders/ether/issues/615)), mid-stream failover across a resolve's
sources, and faster publishing, filters and search for plugin libraries
([#607](https://github.com/braedonsaunders/ether/issues/607),
[#608](https://github.com/braedonsaunders/ether/issues/608),
[#621](https://github.com/braedonsaunders/ether/issues/621)).

The plugin passes v0.3.16's own `ether plugin check` unchanged. Its one warning is that a hosted
frontend adapter must take media bytes from Ether's stream URLs, which it already does.

## Decision

**Pin v0.3.16, and ask for four instances.**

- `ether.runtime.limits.poolSize` is **4**, the most the host accepts, as for every other limit
  (`hosted/src/limits.ts`): an owner's ceiling, not this request, should be what binds. Instances are
  built on demand (`newPool`), so the request costs memory only when four calls run at once. With the
  long-work lease holding background work to one long call, that leaves up to three instances for
  viewers.
- **The long-work lease stays, for a different reason.** Ether now guarantees a viewer instance, and a
  starved request no longer cancels jobs, so the lease is no longer what keeps a play alive. It still
  decides *order*: a play's preparation goes before an owner's Build, and both before maintenance.
  Ether's job slots are first come, first served, and maintenance runs slice after slice.
- **`client.exclude` needs nothing from the plugin.** Its ids are Ether's own hashes of a source, and
  Ether drops those sources from a resolve's answer itself.
- `schemas/plugin-manifest.v1.json` is re-vendored from the tag (it gains `poolSize` and
  `browse.expand`).

## Consequences

- **A busy plugin answers "try again", not "crashed".** The failure ADR-0017 was written after cannot
  recur on this host.
- **Up to four calls at once.** Each can use the 384 MiB memory grant, so the plugin's worst case is
  about 1.5 GiB while four calls are in flight.
- **Library Rules reach Grout** since [ADR-0025](0025-library-rules-reach-the-romm-api.md), through
  `kinds.visible`. (Recorded here at adoption as "still do not reach Grout … separate work".)

## Addendum, 2026-11-20: a resolve never overruns

The crash policy still counts any call error, and a call that runs past its deadline is one
([contract](../upstream/contract.md), crash policy). Measured live on v0.3.16: a single-file game whose
verified blob had been evicted fell through to the index tier inside a playback resolve, fetched its
archive, ran past five seconds every time, and Ether disabled the plugin. The resolver's deadline
checks run only *between* host calls, so a single slow call — a bucket read measured at 1.6 s on
`arcade`, or any download — started with little time left still overran.

**A playback resolve starts a host call only when the time left covers a conservative estimate of it,
and never starts a download.** An index bucket read needs 2 s left, an archive reopen or member
extract 1 s, and Minerva's listing fetch or the debrid check 2.5 s (`intake/resolve.ts`). Short of
that, the resolve answers *pending* naming `/ether/job/prepare-item`, as a zipped set's file already
did. The index tier checks only an archive a job fetched within the hour; one it would have to
download is deferred whatever its size. The budget is taken at the top of the route, so the host
calls before the resolver count against it.

The cost is one job round trip on the first play of a small archive that used to be checked inline;
the retry answers from the verified blob the job leaves. A host call that takes longer than its
estimate can still overrun; the estimates are set above what was measured for that reason.

**Amended the same day: a playback resolve never fetches a Minerva listing either.** The 2.5 s
estimate was wrong: the Game Boy Advance No-Intro listing is 2.6 MB and measured 4.0 s to download,
and a resolve that started it overran. A resolve now answers Minerva only from an index it already
holds (`release(…, {fetch: false})`); with none, it replies pending and `prepare-item` builds the
index, a slice at a time. The listings and the index moved from KV to the blob cache behind a KV
pointer, as the catalogue index did ([ADR-0024](0024-index-in-the-blob-cache.md)): one parsed listing is
about 280 KB. And a file the plugin already verified is served whichever sources are switched on;
with archive.org off, the resolve used to skip the verified blob a job had just left and loop
pending → job → pending.
