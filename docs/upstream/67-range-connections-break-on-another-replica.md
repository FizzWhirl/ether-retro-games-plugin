# plugins: a `range` source with `connections` fails when the origin answers a range from another replica

*Filed 2026-11-29 as [#946](https://github.com/braedonsaunders/ether/issues/946). Fixed in v0.3.28, seen fixed 2026-12-01 ([ADR-0064](../adr/0064-adopt-ether-v0.3.28.md)). Checked at `integration/0326` (`40492b79c`), 2026-11-29.*

## What happens

A `range` source that asks `connections: 6` (#896) opens, answers 206, and then the response ends
after a few KiB to a few MiB. Without `connections` the same source streams to the end.

Measured 2026-11-29 on a test instance at `40492b79c`: a 14.35 GiB file on archive.org, asked through
a frontend adapter three times with `connections: 6`, ended after 2,785,280, 0 and 32,768 bytes of
the 200 to 300 MiB asked for. Ether logged nothing about the read that failed. The same file from a
source without `connections` then delivered all 100 MiB asked for, in 71 s (1.47 MB/s).

archive.org redirects `https://archive.org/download/<item>/<file>` to one of several storage
servers, and not always the same one. Six requests for that file's URL on the same day: five were
redirected to `dn711103.ca.archive.org` and one to `ia601605.us.archive.org`.

## Why

With `connections` over 1 the reader records the probe's final URL and validator
(`internal/kindstream/httpreader.go`, `resourceURL`, `rangeValidator`), and then **every** read,
parallel or not, must land on that same final URL (`readRange`):

```go
if r.validator != "" && (!exactRange(resp, start, end, r.size) ||
    resp.Header.Get(r.validatorHeader) != r.validator ||
    resp.Request == nil || resp.Request.URL == nil || resp.Request.URL.String() != r.resourceURL) {
    return 0, errors.New("kindstream: range representation changed or incorrect interval")
}
```

A range the origin redirects to another replica fails the read, and the stream with it. This is the
case #855 fixed for `http.fetchToCache`, which accepts a range from another final URL when the
strong ETag and the total length match (`internal/plugins/host_data_ranges.go`,
`matchesFetchCacheRangeSource`).

## What would help

1. **Accept a range from another final URL when the strong ETag and the total length match**, as
   `fetchToCache` does. (A Last-Modified validator can differ between replicas, so that one would
   still need the same URL.)
2. Or **send every range to the probe's final URL** instead of the source's URL, so no later
   redirect happens.
3. **Log the read that fails**, with its reason. Nothing in Ether's log or the plugin's calls says
   why the stream ended.

Until then a plugin serving archive.org leaves `connections` unset and streams over one connection.
