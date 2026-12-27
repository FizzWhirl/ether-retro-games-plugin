# http.fetchToCache with `resume`: a near-full namespace is never swept to make room, so a large download fails part-way

*Filed 2026-11-24 as [#770](https://github.com/braedonsaunders/ether/issues/770). Checked at v0.3.20 (`26d15a67b`).*

*Status 2026-11-25: fixed on `lab/0317-preview` (`2f8c90ffd`, "blobcache: sweep to make room and reserve space for resumable fetches"), not yet released; no release after v0.3.20. Large PSP downloads stay blocked until the pin moves.*

*2026-11-25: the plugin now pins Ether's head (ADR-0045), which has the fix. Measured: with the namespace at 8.0 GB, a 900 MB archive downloaded whole, and the namespace fell to 6.9 GB as older blobs were evicted.*

## What happens

A plugin's library namespace holds 7.8 GB of its 8 GiB quota, almost all of it blobs nobody has
opened for days. A job calls `http.fetchToCache({..., timeoutMs: 7200000, resume: true})` for a
1.08 GB file. The download writes a partial (`blobcache/<ns>/.partials/<id>.partial`) and stops at
about 500–600 MB with `storage quota exceeded: blobcache: … namespace quota … reached`. The next
attempt starts again from byte 0 and stops at the same place. Measured three times in 45 minutes.

## Why

`Partial.ensureSpace` (`internal/blobcache/partial.go`) sweeps when the write would cross the quota:

```go
if nsTotal+add > maxBytes {
    p.n.Sweep()
    ...
    if nextSize > maxBytes || nsTotal+add > maxBytes {
        return fmt.Errorf("%w: namespace quota %d bytes reached", ErrTooLarge, maxBytes)
    }
}
```

but `Namespace.Sweep` (`internal/blobcache/blobcache.go`) evicts least-recently-opened blobs only
**while `used + partialUsed > maxBytes`**. A namespace just under its quota is not over it, so
nothing is evicted, and the write fails although most of the namespace is evictable. The same is
true of the shared cap (`enforceGlobalLimit`).

## What would help

1. Let `ensureSpace` ask the sweep to make room for `add` (evict until `used + partialUsed + add <=
   maxBytes`), as a whole download into the cache would need.
2. Or reserve the declared `contentLength` (known from the response, and recorded in the partial's
   meta) up front, evicting for it once.
3. Keep the partial's bytes when the failure is a quota refusal, so a later attempt (after eviction)
   resumes instead of starting again.
