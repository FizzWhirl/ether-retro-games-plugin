# plugins: `http.fetchToCache` with `connections` drops its first GET and sends every range through the redirect, even for a small file

*Filed 2026-12-01 as [#1024](https://github.com/braedonsaunders/ether/issues/1024). Checked at v0.3.28 (`9e06f652a`).*

## What happens

A job's `http.fetchToCache` with `connections: 6` (#851) is much faster than one connection on a
large file, and barely faster, sometimes slower, on a small one. For a file of a few MiB most of the
time goes to setting up connections rather than to moving bytes.

To start, Ether sends one whole GET. If the answer allows ranges it closes that response unread and
opens six range requests. Each range goes to the URL the plugin gave, here archive.org's
`https://archive.org/download/<item>/<file>`, which redirects to a storage server. So each range pays
for its own connection to archive.org, the redirect, and a new TCP and TLS handshake to the storage
server, and each connection is closed when its range is done. There is no smallest part size: a
16 MiB file is split six ways like a 4 GiB one, into parts of about 2.7 MiB.

Measured 2026-12-01 from one machine against archive.org, public files, with curl:

| How | File | Time | Rate |
| --- | --- | --- | --- |
| Six ranges at once over the whole file | 64 MiB | 24.5 s | 2.74 MB/s |
| One plain GET | 64 MiB | 71 to 106 s | 0.63 to 0.95 MB/s |
| Six ranges at once over the whole file | 16 MiB | 12.4 s | 1.35 MB/s |
| One plain GET | 16 MiB | 16.6 s, and 49.6 s half an hour later | 1.0 and 0.34 MB/s |

Connecting to archive.org took about 0.3 s and TLS about 0.6 s, so two new connections, one to
archive.org and one to the storage server, cost each range about 1.8 s before its first byte, and a
2.7 MiB part has little time to leave TCP slow start.

Through a plugin job (`http.fetchToCache`, `connections: 6`) on the same day, whole-file rates were
2.1 to 2.9 MB/s, and a 16 MiB file took 6 to 14 s to download.

## Why

- `fetchToCache` (`internal/plugins/host_data.go`) opens the plain GET first; when `useParallel` and
  `canFetchCacheRanges` hold, it calls `_ = resp.Body.Close()` and hands over to `fetchCacheRanges`
  with `attemptReq`, which is the plugin's `req.FetchRequest`, the URL before any redirect. No byte of
  the first response is kept.
- `canFetchCacheRanges` (`internal/plugins/host_data_ranges.go`) asks only for a 200 with
  `Accept-Ranges: bytes`, a `Content-Length` of at least 2 and a strong validator (an ETag, or a
  `Last-Modified` at least a minute older than `Date`). It does not look at the size.
- `fetchCacheRanges` makes `min(connections, ContentLength)` parts
  (`current.RangeProgress = make([]int64, min(int64(connections), current.ContentLength))`), split
  evenly by `PartialMeta.RangeBounds` (`internal/blobcache/partial.go`).
- `fetchCacheRange` opens each part with
  `openFetchWithOptions(ctx, req, fetchOptions{applyHostLimit: true, dedicatedConnection: true})`, and
  `dedicatedConnection` sets `Close` on the request and on every redirect hop
  (`internal/plugins/host.go`), so no connection is reused, to the origin or to the storage server.

## What would help

1. **Send the ranges to the first response's final URL** when the validator is a strong ETag. The
   checks #855 added (`matchesFetchCacheRangeSource`: ETag and total length) already cover a range
   that lands on another replica, so going to the final URL directly saves a redirect and a
   connection on every range.
2. **Keep the first GET's body** as the first part: read it for the first range's bytes and open the
   other ranges beside it, instead of closing it and asking for those bytes again.
3. **Let the range connections be reused** (no `Close` on the request), at least to the origin that
   redirects, so six ranges do not make twelve new handshakes.
4. **Do not split below a few MiB a part**: for a small file use fewer connections, or one, so a
   part is large enough to get out of slow start.

Any of these helps most for files of a few to a few tens of MiB, where the fixed cost of each range
is now a large share of the download.
