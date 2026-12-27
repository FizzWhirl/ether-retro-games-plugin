# ADR-0072: Adopt Ether's head at `d4e67b45d` (v0.3.29 and the v0.3.30 notes)

- **Status:** Accepted
- **Date:** 2026-12-04
- **Supersedes:** [ADR-0064](0064-adopt-ether-v0.3.28.md) as the pin
- **Related:** [ether#1018](https://github.com/braedonsaunders/ether/issues/1018),
  [#1024](https://github.com/braedonsaunders/ether/issues/1024),
  [#1025](https://github.com/braedonsaunders/ether/issues/1025),
  [#1069](https://github.com/braedonsaunders/ether/issues/1069), `docs/upstream/contract.md` ("In the
  pin since `9e06f652a`")

## Context

v0.3.29 was tagged on 2026-12-02 with three of this plugin's requests fixed: a parallel range stream
reuses its connections and overlaps its windows (#1018), `fetchToCache` with `connections` keeps its
first GET (#1024), and a Usenet check applies to the selected file (#1025). `main` then reached
`d4e67b45d` with the v0.3.30 notes written but not tagged: adapter tickets served through the shared
playback session with mid-play recovery (#1069), and the refused-copy hint `client.host_refused`.

Every contract entry whose cited code changed between `9e06f652a` and `d4e67b45d` was read again. All
that the plugin relies on still holds; the new behaviours are in the contract's "In the pin since
`9e06f652a`".

Two of them looked at first like risks and are not:

- **Shared playback for adapter tickets.** This plugin's kind declares no media class, so it is video
  by default, the class the new path serves. But `serveGrant` takes that path only for a ticket with
  no `wait` and no strict `source`, and every download ticket the plugin mints carries `wait`. A strict
  scoped ticket (the listed archive, a disc's archive, an extra) never takes it, so its replacement
  after a failed open, which is opened unscoped, cannot reach a listed download.
- **The refused-copy hint.** It reaches only the unscoped open; a source-scoped ticket neither
  excludes nor re-asks, so draft 71 (a scoped fallback) still stands.

## Decision

1. **Pin to `d4e67b45d`**, the head of `main`, built from source. The manifest schema is re-vendored
   (`debrid_cache_hints_search`, a source's `season`; neither used).
2. **No code changes.** Nothing in the plugin existed only for v0.3.28: the issues fixed upstream had
   no workarounds here. `client.host_refused` is not read (Ether already leaves the refused ids out of
   the answer it opens), and `release_files` `skipProbe` is not asked (the indexer step matches a file
   by its exact size).
3. **ADR-0067 stands**: a file the job may download is downloaded by the job, not streamed by range.
   Measured on the day, the range stream reached 1.5 to 1.9 MB/s on a 210 MB ISO, 1.6 to 2 times
   one plain connection (it had been under half), and the job delivered a 150 MB disc archive in 49.9 s
   end to end, 3.0 MB/s, about twice the stream. The job's copy also answers every repeat from the cache.

## Consequences

- The test instance runs `d4e67b45d` (`~/.ether-test/builds/d4e67b45d`), with the data folder as it
  was before the swap kept at `~/.ether-test/romm/backups/pre-d4e67b45d`.
- A game too large to cache still streams by range, now faster relative to the origin.
- v0.3.30's tag may carry commits `main` lacks today; re-read the contract's newest section against it
  when it is tagged.
