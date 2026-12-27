---
labels: enhancement
---

> **Released in v0.4.2-beta.7** as `http.fetchToCache` with `member` (the preferred option below), and an
> explicit `Range` on several connections; adopted at beta.8 by [ADR-0106](../adr/0106-adopt-ether-v0.4.2-beta.8.md).
> Text below as filed.
>
> Filed 2026-12-18 as [#1618](https://github.com/braedonsaunders/ether/issues/1618). Drafted 2026-12-18 against v0.4.1 (`ddf83ae46`):
> `internal/plugins/host_data.go` (`httpFetchToCacheResumable`) and
> `internal/plugins/host_archive.go` (`parseDataArchive`). Measured from a Mac the same day.
> Follows ether#855, #1024.

# plugins: no way to take one deflated member out of a large remote ZIP without downloading the whole ZIP

## What happens

A plugin that needs one file held in a large ZIP on an HTTP server (one that serves byte ranges and a
strong ETag) has to download the whole ZIP with `http.fetchToCache` and then read the member with
`archive.*`. The member's position is known in advance: the central directory can be read by range
with `http.fetch`, and its local header too. Two things stop the plugin from fetching just those
bytes:

1. **A ranged download runs on one connection.** `http.fetchToCache` accepts an explicit `Range`
   header only on the plain path: `httpFetchToCacheResumable`, the path for `resume` or `connections`
   above 1, refuses it ("fetchToCache resume cannot be combined with an explicit Range header").
   Against one large file on a public archive host, measured 2026-12-18 with curl on the same 100 MB
   span: 0.42 MB/s on one ranged connection, 2.14 MB/s on six. So a ranged fetch of a 250 MB member
   takes longer than the whole 463 MB ZIP holding it.
2. **The member can't be inflated from a ranged slice.** Members are deflated (method 8), as most are.
   `archive.*` opens only a whole ZIP: `parseDataArchive` reads every member's local header from the
   central directory and refuses an offset before the blob, so a blob holding the ZIP from one
   member's local header onwards does not open. A hosted guest has no inflater of its own that could
   do it at this size (strings crossing the bridge, no append to a cache blob), and a `container`
   source over the URL decodes inside the 30 s open, which covers only some tens of MB.

So one 250 MB member costs a 463 MB download in the good case, and a whole 1.76 GB ZIP when the
member sits in a ZIP holding many files.

## What would help

In order of preference:

1. **Preferred: `http.fetchToCache` with a `member` (or an `archive.extract` over a URL), from a
   job.** Ether reads the central directory by range, fetches only the member's compressed bytes on
   `connections` ranges, inflates as it writes, checks the member's CRC-32 and stores the member as a
   cache blob. One call, no new blob shapes, and the speed of today's multi-connection download for a
   fraction of the bytes. Stored members come for free.
2. **Fallback: two smaller pieces.** `connections` honoured for an explicit `Range` (split within it),
   plus a way to inflate a blob of raw deflate data with an expected size and CRC-32 (`archive.*` or
   a `cache.inflate`). More general, but two calls and a plugin that parses ZIP headers itself.
3. **Least useful on its own: `parseDataArchive` accepting a partial ZIP**, opening a blob that holds
   one member's local header and data given its central-directory entry. It removes the inflate
   problem but not the one-connection download, so it is only worth doing alongside the first half
   of option 2.

## Meanwhile

The plugin downloads the whole ZIP on six connections and keeps it for an hour, so a second member
from the same ZIP is served from it.
