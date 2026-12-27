# http.fetchToCache connections: a range answered by another replica of the same file falls back to one connection

*Filed 2026-11-27 as [#855](https://github.com/braedonsaunders/ether/issues/855). Checked at `integration/0323` (`1b7451892`).*

## What happens

A job calls `http.fetchToCache({..., resume: true, connections: 6})` for a large file on a public archive
whose download URL redirects each request to one of several storage nodes holding the same file. The
probe passes `canFetchCacheRanges` and the ranges start, but one range is redirected to another node and
the whole download falls back to one connection.

Measured 2026-11-27 with log lines added at the fallbacks of `1b7451892` (values from the log):

- probe: 200, `Accept-Ranges: bytes`, strong ETag, `Content-Length` 23982182, final host
  `dn711205.ca.archive.org`;
- a range: 206, `Content-Range` exactly as asked, same total, `validatorsMatch` true, not compressed, final
  host `ia801807.us.archive.org`, so `fetchCacheRangeSource(resp) != meta.RangeSource`;
- then "fetchToCache cannot use parallel ranges" and a single-connection download.

The same happened on the first try of an 863 MB file from that archive, which then ran at 0.58 MB/s;
on a second try every range happened to stay on one node and it ran at 3.2–5.0 MB/s.

## Why

`fetchCacheRange` (`internal/plugins/host_data_ranges.go`) refuses a range whose final URL differs from
the probe's: `RangeSource` is a hash of `resp.Request.URL` (`fetchCacheRangeSource`). Two replicas behind
one redirecting URL have different final URLs, though their strong ETag, `Last-Modified` and length all
match (`validatorsMatch`, `host_data.go:415`).

## What would help

1. **Send every range to the probe's final URL**, so a redirecting front door picks a node once.
2. Or **accept a range from another final URL when the strong validator and total length match**, since
   that is what identifies the representation, and keep the URL check only for a weak or absent one.

The multi-source variant planned in #851 (the same bytes from several URLs) has the same question in a
sharper form: two different hosts give different ETags for identical bytes, so it would need the
declared size and SHA-1 checked on the assembled file rather than a shared validator.
