> Filed: [530](https://github.com/braedonsaunders/ether/issues/530) against v0.3.12.

---
labels: enhancement
---

**Reading *n* members of one archive costs *n* full listings of that archive**, because
`archive.open` re-opens and re-parses the container on every call. For a large archive read
in full this is quadratic, and it is the whole cost of the operation — not the network, not
the inflation.

## Why

`internal/plugins/host_data.go`, in the shared branch of both `archive.list` and
`archive.open`:

```go
rc, e := h.CacheOpen(ctx, ref)
defer rc.Close()
if name == "cache.read" {
        ...
} else {
        archive, e := openDataArchive(ctx, rc, limits)   // <- every call
        ...
        stream, e := archive.open(member)
```

`openDataArchive` sniffs the signature and reads the central directory:

```go
ra := &archiveIOBudget{r: seekReaderAt{ctx, rc}, left: l.FetchBytes}
if _, err = ra.ReadAt(sig[:], 0); err != nil { ... }
```

So each member is preceded by a full directory parse. The reason is sound and worth stating
so it is not "fixed" carelessly: every call gets its own byte grant (`archiveIOBudget`) and
a deadline-cancellable reader (`seekReaderAt`), and the sandbox has no handle it may keep
open between guest calls. Caching is therefore deliberate, not an oversight.

## Measured

A Hasheous platform dump: one ZIP, 5,760 JSON members, read in full by a hosted plugin.

| | Result |
| --- | --- |
| Per member, through `archive.open` | **~0.86 s** |
| One 600-member slice | **516 s** |
| Full dump | **~1.4 hours** |

The obvious explanation was tested and was wrong: the plugin was calling `fetchToCache` once
per slice, which re-downloads unconditionally (`blobcache.Cache.HostBackends` never checks
whether the name is already there). Reusing the cached blob moved a 600-member slice from
533 s to 516 s — **3%**. The download is not the cost. The directory parse is.

For a plugin whose value is a local index over such a dump, this turns a first run from
minutes into hours, and no plausible budget fixes it: a smaller slice finishes a fraction of
the archive in the same total time.

## Suggested fix

Either is sufficient, and the first is much smaller:

1. **Cache the parsed directory, keyed on the blob ref.** Blobs are content-addressed, so
   the key is stable, and `maxArchiveDirectory = 64 << 20` already bounds the structure
   (a 5,760-member directory is well under a megabyte). This requires **no plugin change**
   and speeds up every existing caller of `archive.open`, including `archive.list` itself.
   The byte grant and the deadline can stay per-call; only the parsed index is reused.
2. **A batch read**: `archive.read(blob, [i0…iN])` returning the requested members in one
   answer. This also removes the round trips rather than only the re-parsing. It needs to
   respect `MaxHostResultBytes` (`4 << 20`), and `readDataRange` base64s its answer, so a
   sane cap is ~3 MiB of members per call — still 30–50× fewer parses for a dump of this
   shape.

A **seekable handle** was considered and does not fit: the guest is destroyed at the end of
each call, so a handle cannot outlive the call that opened it, which is exactly where the
time goes. There is no random-access pattern to serve either.

## Workaround in the meantime

Splitting the read into resumable slices keeps each guest call inside its deadline, at the
cost of the full wall-clock time. That is what the plugin does now; it is a mitigation, not a
fix.
