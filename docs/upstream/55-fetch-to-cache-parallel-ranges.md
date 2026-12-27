# http.fetchToCache: one connection and one source per download, so a host that limits each connection caps a large file at its per-connection rate

*Filed 2026-11-27 as [#851](https://github.com/braedonsaunders/ether/issues/851). Checked at v0.3.22 (`37b6e0200`).*

## What happens

A plugin job downloads a 985 MB file with
`http.fetchToCache({url, libraryKey, name, timeoutMs: 7200000, resume: true})`. The host serving it
limits each connection, so the download runs at about 620–700 KB/s and takes about 25 minutes. A
viewer waiting on it gets `503 preparing` the whole time.

The same host serves several connections to one client at once. Measured 2026-11-27 against a large
public file on that host, 20 s each, `Range` requests over separate connections:

| Connections | Bytes in 20 s | Rate |
| --- | --- | --- |
| 1 | 21.2 MB | 1.06 MB/s |
| 4 (each its own quarter of the range) | 60.9 MB (17.8 + 23.9 + 8.7 + 10.5) | 3.05 MB/s |

Four connections are about 2.9× faster. A plugin cannot get that speed: the call has no option for it,
and the plugin cannot assemble one file from parts itself (below).

## Why

`HTTPFetchToCache` (`internal/plugins/host_data.go:305`) opens one request (`openFetch`) and copies its
body into the cache. With `resume: true`, `httpFetchToCacheResumable` (`host_data.go:493`) also uses one
request, sending `Range: bytes=<cached>-` only to continue a partial after a break.
`FetchCacheRequest` (`host_data.go:80`) has no field asking for more.

A plugin cannot work around it:

- Several `fetchToCache` calls with `Range` headers give several blobs, and nothing joins blobs into one
  (`cache.put` takes bytes the guest holds, and a guest cannot hold a gigabyte).
- `archive.extract` and the stream sources need the whole file as one blob.

## What would help

1. **A `connections` option on `fetchToCache`** (say up to 4 or 8, for job and background calls only).
   When the response says `Accept-Ranges: bytes` with a `Content-Length` and an `ETag` or
   `Last-Modified`, Ether splits the length into ranges, fetches them at once, writes each at its offset
   in the partial (`blobcache.Partial` now only appends, continuing from the bytes it holds), and
   hashes the file once it is whole. A server that ignores ranges falls back to one connection, as `resume` does now.
2. Or apply the same split inside Ether for any resumable download over some size, with a
   host-level setting for the number of connections.

Either way, `resume` would keep each range's progress, so a break loses only the ranges in flight.

## Related: one file from several sources

The same split would let one download draw on several sources for the **same bytes**. A plugin often
knows two or more URLs for a file of a declared size and SHA-1: two mirrors, or a debrid link that
becomes ready only after the download has started elsewhere. Today it can pick one URL per call, and a
second call starts again from byte 0.

3. **Mirrors on `fetchToCache`**: `urls: [...]` (or a call to add one to a download in progress), each
   expected to serve identical bytes, with the declared `size` and `sha1` required. Ether assigns
   ranges to whichever source is free and fastest, moves unfinished ranges off a slow or failed source,
   and checks the SHA-1 when the file is whole; a mismatch fails the download, as a declared digest
   does now. This is only for byte-identical copies: an archive and the file inside it are different
   bytes.

For comparison, `OpenSources` (`internal/kindstream/kindstream.go:519`) already races up to four
equivalent sources when a stream is **opened** and keeps the winner, and video playback can fail over
mid-stream (`internal/playback/failover.go`). Neither applies to a plugin's cache download, and nothing
moves a download to a faster source once it has started.
