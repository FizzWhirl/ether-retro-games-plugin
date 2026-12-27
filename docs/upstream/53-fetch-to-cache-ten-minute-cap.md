---
labels: enhancement
---

> Filed 2026-11-23 as [#730](https://github.com/braedonsaunders/ether/issues/730). Drafted 2026-11-23 against the v0.3.18 candidate (`140d36602`): `internal/plugins/host_data.go`
> (`HTTPFetchToCache`, `maxHostDataFetchTimeout`), `internal/kindstream/kindstream.go`
> (`extractFromOpenVolumes`). Follows #627, which made `timeoutMs` apply.

**plugins: `http.fetchToCache` cannot run longer than 10 minutes, even from a job, so a large file from a slow server can never be cached**

## What happens

`HTTPFetchToCache` bounds every fetch at ten minutes:

```go
const maxHostDataFetchTimeout = 10 * time.Minute
timeout := maxHostDataFetchTimeout
if req.TimeoutMS > 0 {
    timeout = min(time.Duration(req.TimeoutMS)*time.Millisecond, maxHostDataFetchTimeout)
}
```

A larger `timeoutMs` is clamped to it, and that holds in a job call too, whose own deadline can be
hours. So a file is cacheable only if the server delivers it within ten minutes: about 700 MB at
1.2 MB/s. Measured: a 735 MB archive from a public archive server that served 1–2 MB/s, fetched
from a job, failed with `host call http.fetchToCache exceeded its 10 min deadline`. The retry starts from
byte 0, so it fails the same way.

## Why a plugin cannot work around it

- The file is a ZIP whose member is deflated. A plugin can fetch ranges into separate blobs, but
  nothing joins blobs into one, and `archive.*` reads one blob.
- Streaming instead is not available for a compressed member: `extractFromOpenVolumes` extracts it
  whole inside the 30 s open, which a slow server cannot meet either.
- The server's per-member URL ignores `Range`, so it cannot be fetched in pieces.

## Repro

From a job, `http.fetchToCache({url, timeoutMs: 3_600_000})` for any file over ~10 minutes of
transfer at the server's rate. It fails at 10:00 with a deadline error.

## What would help (any one)

1. Let `timeoutMs` go up to the calling job's remaining deadline when the call comes from a job,
   keeping ten minutes as the default and the ceiling for viewer and request paths.
2. Resume: accept a `resume: true` (or `blob` to continue) that sends `Range: bytes=<cached>-` and
   appends to a partial blob, so a job can grow one blob across calls.
3. A host call that concatenates cache blobs into a new blob, so ranged fetches can be joined.
