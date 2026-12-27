---
labels: bug
---

**A ZIP whose member count is large is refused for its *estimated* directory size, not its actual
one.** The estimate is ~33× the real central directory here, so a dump that is well inside every
declared grant fails on a fixed 64 MiB constant.

## Reproduced

`https://hasheous.org/api/v1/Dumps/platforms/Sony%20Playstation%203.zip`, read with `archive.list`
from a hosted plugin that declares:

```json
"limits": {
  "memoryBytes": 402653184,
  "archiveMemberBytes": 536870912,
  "archiveExpandedBytes": 2147483648,
  "archiveMembers": 32768
}
```

The call fails with:

```
__ETHER_FAULT__{"code":"host_error","message":"plugins: archive directory exceeds limit"}
```

## Measured, from the ZIP's own EOCD

| | |
|---|---|
| ZIP size | 113,777,734 bytes (108.5 MiB) |
| Entries | **26,102** |
| **Actual central directory** | **2,615,881 bytes (2.49 MiB)** |
| Longest names | ~40 bytes typical |

So the real directory is **2.49 MiB** and the archive is inside every grant: 26,102 ≤ 32,768
members, 108.5 MiB ≤ 2 GiB fetched, expanded well under 2 GiB.

## Why it fails

`internal/plugins/host_archive.go` estimates the directory rather than measuring it:

```go
// Conservatively include format tables, slice spare capacity and names.
names += int64(len(m.Name)) + 256
...
a.bytes = 1024 + int64(cap(a.members))*2048 + names*2
if a.bytes > maxArchiveDirectory {
        return nil, fmt.Errorf("plugins: archive directory exceeds limit")
}
```

With `maxArchiveDirectory = 64 << 20` (`host_data.go:23`):

- `cap(a.members) * 2048` = 26,102 × 2048 ≈ **53.5 MiB**
- `names * 2` where `names` adds 256 per member = 26,102 × ~296 ≈ 7.7 MiB, ×2 ≈ **15.5 MiB**
- total ≈ **69 MiB** — over the 64 MiB constant, and the geometry only gets worse as capacity
  rounds up.

The estimate is honest about being conservative, but it is conservative by **33×** against the
bytes actually retained, and unlike `archiveMembers` / `archiveMemberBytes` /
`archiveExpandedBytes` this cap is **not** derived from the plugin's grant, so a manifest cannot
raise it.

## Suggested fix

Either, in order of preference:

1. **Measure it.** The parser has already walked the central directory, so the retained size is
   `len(members) * sizeof(ArchiveMember) + Σ(len(name))` — computable exactly, and it is what the
   comment says is being modelled.
2. **Scale the cap** the way the other three archive limits already scale:
   `min(maxArchiveDirectory, limits.ArchiveMembers * 65536, archiveMemory(limits)/8)` — the same
   expression `host_data.go:170` uses for `directoryCap`. A plugin that declared
   `archiveMembers: 32768` would then be allowed for 32,768 members rather than refused at 26,102.

## Note on the second parser

There are two paths: `host_archive.go` (the ZIP parser used by `archive.list`/`archive.open`) and
`host_data.go` (which computes `directoryCap` from the grant). They disagree — the first uses the
fixed constant, the second uses the grant — so the same archive is refused by one and would be
acceptable to the other. Worth making them agree whichever fix is chosen.

## Impact

Any plugin reading a platform dataset with more than roughly 25–30k members. For this one it costs
a whole console: PlayStation 3 ingests to zero games and the platform is absent from the library,
while its 108 MB download is already cached and every other limit is satisfied.
