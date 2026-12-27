---
labels: bug
---

> Filed 2026-12-23 as [#1882](https://github.com/braedonsaunders/ether/issues/1882). Checked against `v0.4.2-beta.8` (`8f573d029`) and
> `preview-0.4.2-beta.9.1` (`c96e16f8c`), where it is unchanged. Fixed in `v0.4.2-beta.11` (`ce65b53bad`).
> Released in v0.4.2 (`651eb9587`) and adopted (ADR-0122).

# plugins: a ZIP member download fails when a range is redirected to another mirror

## What happens

`http.fetchToCache({ member })` fails with `plugins: could not verify the file range` when the server
redirects one of its range requests to a different copy of the same file.

`remoteZIPReader.ReadAt` (`internal/plugins/host_data_zip_fetch.go`) passes `rangeSource:
r.meta.RangeSource`, so `fetchCacheRangePart` (`internal/plugins/host_data_ranges.go:343`) refuses any
response whose final URL differs from the first range's. The check just before it,
`validateFetchCacheRange`, already accepts another URL when the strong ETag and the total length match
(`matchesFetchCacheRangeSource`), but `rangeSource` overrides that here.

## Impact

archive.org picks a copy for each request. Of 80 range requests for one 477 MB ZIP, 75 went to one
host and 5 to two others; all three answered with the same `ETag`, `Last-Modified` and length. A member
download makes several requests, and about one in six failed this way.

## Request

For a remote ZIP, accept a range from another URL under the rule `matchesFetchCacheRangeSource` already
applies: the same strong ETag and the same total length.

## Meanwhile

The plugin starts the member download again from the item's own server, which does not redirect.
