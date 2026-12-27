# ADR-0063: Follow Ether `integration/0326` at `40492b79c`; the cache size is the owner's

- **Status:** Accepted
- **Date:** 2026-11-29
- **Supersedes:** [ADR-0054](0054-downloads-wait-for-the-file.md) as the pin
- **Amends:** [ADR-0057](0057-fetch-a-game-up-to-ethers-ceiling.md) (the declared 10 GiB cache),
  [ADR-0056](0056-one-pool-for-saves-and-states.md) (the fixed 1 GiB)
- **Related:** [ether#891](https://github.com/braedonsaunders/ether/issues/891),
  [#894](https://github.com/braedonsaunders/ether/issues/894),
  [#895](https://github.com/braedonsaunders/ether/issues/895),
  [#896](https://github.com/braedonsaunders/ether/issues/896), `docs/upstream/contract.md` ("In the pin
  since `7b3f6b64b`")

## Context

Ether released v0.3.25 (`c4da52b56`) on 2026-11-28 and opened `integration/0326`. The head,
`40492b79c`, is 190 commits past the old pin. Read in source, it holds four things this plugin asked
for:

- **#894**: plugin library files moved into Ether's media cache, under the owner's budget. The 2 GiB
  default quota and the 10 GiB shared cap are gone. A kind's declared `cache.maxBytes` now only
  lowers what the owner allows.
- **#891**: the durable quota (saves and states) is the owner's, 1 GiB and 10,000 files by default,
  and `cache.usage({durable: true})` reports what is held.
- **#896**: a `range` source may be read over up to six connections. It does not work for
  archive.org (decision 3).
- **#895**: a stream link may name a preferred source and fall back to the others.

It also records every reply that is not 2xx as a route failure shown to the owner, and no longer
keeps that reply's body in the calls log.

## Decision

1. **Pin to `integration/0326` at `40492b79c`.** The manifest schema is re-vendored (one new
   capability, not used).
2. **The library declares no cache size.** `cache.maxBytes` (10 GiB) is removed from the manifest and
   `LIBRARY_CACHE_BYTES` from the code. The 10 GiB was "all the shared cap allows" (ADR-0057); under
   the new head it would hold the library to 10 GiB on an install whose owner gave the media cache
   more. The owner sets the budget under Cache and may set this library's limit under Cache →
   Libraries.
3. **A `range` source does not ask `connections`.** Tried and withdrawn the same day: asking six
   (0.60.0) ended a stream after a few MiB at most, because Ether fails any read that archive.org
   answers from another server than the first, and archive.org redirects one file to several (six
   redirects: five to one server, one to another). Ether is asked to accept such a range as its
   download path does ([#946](https://github.com/braedonsaunders/ether/issues/946), draft [67](../upstream/67-range-connections-break-on-another-replica.md)).
4. **A full durable store answers 507 with Ether's own figures** (`cache.usage`), and tells the owner
   where to raise the limit. The message no longer states 1 GiB.
5. **Not adopted here:**
   - **A job download over 8 GiB.** The manifest still asks `fetchBytes` and `archiveMemberBytes` of
     8 GiB and `archiveExpandedBytes` of 16 GiB, and `JOB_FETCH_BYTES` is a constant. Following the
     owner's Limits means dropping those requests and reading the grant at run time
     (`runtime.limits()`), which changes `fetchedByJob` at eight call sites. Its own change.
     **Done** in [ADR-0065](0065-the-download-limit-is-the-owners.md) (0.60.6).
   - **`fallback`** on a stream link: the plugin's scoped sources name what to serve, not a
     preference.
   - **Structured error bodies** (`{"error": {"code", "message"}}`) so the owner console shows a
     reason for the plugin's refusals. The RomM clients read the current bodies; its own change.

## Consequences

- With no media cache budget set, Ether bounds the library only by free disk. With the media cache
  turned off, its capacity is 0 and a download is refused (read in source, not tried).
- Large games no longer evict each other at 10 GiB; they compete with Ether's playback segments for
  the owner's budget instead, least recently used first.
- The keep-warm guard (`intake/keep.ts`) is unchanged. Its figures were measured under the old 2 GiB
  quota and are now conservative.
- The owner console lists the plugin's ordinary 404 and 503 replies as route failures, and every
  download's 302 as well ([#947](https://github.com/braedonsaunders/ether/issues/947), draft [68](../upstream/68-redirect-recorded-as-route-failure.md)). Reading a
  refused reply's body from the calls log no longer works: use the `failure` field.
- A game over 8 GiB still plays only from the debrid or a range stream, on one connection as before.

## Addendum, 2026-11-29: measured

On the test instance (Ether `40492b79c`, plugin 0.60.0 then 0.60.1):

- The 8.8 GB library cache moved into the media cache folder at the first start. An 8 MiB Game Boy
  Advance game was then prepared and downloaded in one held request (43 s) and matched the
  catalogue's SHA-1; its blob was written under the media cache.
- Ether's owner API reported the durable store: 41 MB in 23 files of 1 GiB and 10,000.
- Asking six connections on a range stream broke it (decision 3): three requests for a 14.35 GiB
  file ended after 2.8 MB, 0 and 32 KiB. Without them the same file delivered the 100 MiB asked for
  in 71 s, 1.47 MB/s.
- Not measured: a 507 from a full durable store, a library limit set by the owner, a full media
  cache, and the owner console's pages.
