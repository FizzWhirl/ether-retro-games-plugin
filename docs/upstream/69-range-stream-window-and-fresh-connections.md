# plugins: a `range` source with `connections` is no faster than one connection: 4 MiB windows, each piece on a new connection

*Filed 2026-12-01 as [#1018](https://github.com/braedonsaunders/ether/issues/1018). Checked at v0.3.28 (`9e06f652a`).*

## What happens

Since #946 a `range` source with `connections: 6` streams without breaking, and six connections are
open while it does. The rate does not rise. Measured 2026-12-01 through a frontend adapter, a
14.35 GiB file on archive.org: 510 MB in 420 s and 116 MB in 73 s, 1.4 to 1.6 MB/s. On one
connection two days earlier: 1.47 MB/s.

The origin is not the limit. The same day, from the same machine, a public 317 MiB file on
archive.org, fetched with curl:

| How | Rate |
| --- | --- |
| One connection, one request, 64 MiB | 3.63 MB/s |
| Six requests at once, 64 MiB between them | 4.40 MB/s |
| As Ether reads: 12 windows of 4 MiB one after another, each split over six new connections through the redirecting URL | **1.54 MB/s**, 2.7 s a window |
| The same with 32 MiB windows | 5.65 MB/s |

Connecting took 0.30 s and TLS 0.61 s (the client is an ocean away from the server).

## Why

- The read-ahead window stops at 4 MiB (`internal/kindstream/httpreader.go`, `seqBufMaxWindow`), and
  a window is fetched only when the client's read reaches it, so windows never overlap.
- Each piece of a split window is a request on its own connection (`doRangeRequest`,
  `req.Close = dedicated`), made to the source's URL, so it pays the origin's redirect, a TCP and TLS
  handshake to the storage server and TCP slow start, for about 700 KiB of data.

At six pieces a window the fixed cost is most of the time.

## What would help

1. **Keep the connections**: reuse a connection per worker across windows instead of closing it.
2. **A larger window when `connections` is set**, or fetch the next window while the client drains
   this one, so a worker's connection leaves slow start.
3. **Send ranges to the probe's final URL** when the validator is a strong ETag, saving the
   redirect on every piece.

Any one of them should bring a stream near what `http.fetchToCache` reaches with `connections`.
