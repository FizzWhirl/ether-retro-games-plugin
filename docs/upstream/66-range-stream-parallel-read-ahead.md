# plugins: a `range` source is read over one connection, so a large file streams at a fraction of what a cached download reaches

*Filed 2026-11-28 as [#896](https://github.com/braedonsaunders/ether/issues/896). Checked at `integration/0324` (`7b3f6b64b`).*

## What happens

A file too large to cache (over `fetchBytes`, 8 GiB, or over what the shared cache holds) can only be
served as a `range` source: Ether reads it from the origin as the client reads it from Ether. That
read is sequential over one connection (`kindstream.ReadAhead`, windows up to 4 MiB).

Many origins limit each connection rather than each client. From archive.org, `http.fetchToCache`
with `connections: 6` reached 3 to 9 MB/s here (#851, #855); a `range` stream of the same host ran
at about 1.6 MB/s. Measured 2026-11-28: a 14.35 GiB PlayStation 3 image, proved by its published
SHA-1 and streamed to a handheld, at that rate takes about two and a half hours. One download client
(Grout) gives up after its Download Timeout, 60 minutes by default and 120 at most, so the file
cannot arrive at all.

## Why

- `seqBufMaxWindow` is 4 MiB and the reader holds one upstream request at a time
  (`internal/kindstream/httpreader.go`).
- `PlayableSource` has nothing to ask for more (`internal/core/types.go`); `connections` exists only
  on `http.fetchToCache`.

## What would help

1. **Parallel read-ahead on a `range` source**: an optional `connections` (1 to 6, sharing the
   per-origin limit as `fetchToCache` does) so a whole-file read fetches the next windows over
   several connections and serves them in order. A seek would drop the windows in flight, as now.
2. Or **a larger shared cache cap and download ceiling** (#894), which lets such a file be fetched
   with `fetchToCache` instead.

The first needs no disk and suits the files too large for any cache.
