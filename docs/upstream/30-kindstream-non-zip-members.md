---
labels: enhancement
---

> Filed: [#573](https://github.com/braedonsaunders/ether/issues/573) against v0.3.14.

**A plugin can read a 7z or RAR member, but the client-facing container path still
refuses anything but ZIP, so the bytes cannot be delivered without copying them.**

v0.3.12 (#502) taught the *plugin* archive service all four formats. The
*viewer* container path did not get the same treatment, so a plugin can verify a
member of a 7z archive and then has no way to hand it over except by writing its own
copy into the cache — which it does, at the cost of a duplicate of the file.

## The two sides

`internal/plugins/host_archive.go`, plugin-facing, reads everything:

```go
switch format {
case container.Format7z:
        files, e := container.List7zData(...)
        ...
case container.FormatRAR4, container.FormatRAR5:
        v, e := container.ReadRARVolume(...)
```

`internal/kindstream/container.go`, client-facing, does not:

```go
if format != archive.FormatZIP || selected.Encrypted ||
        (selected.Method != "deflate" && selected.Method != "store") {
        return nil, fmt.Errorf("%w: %s member %q (method %s)",
                ErrMemberUndecodable, format, selected.Name, selected.Method)
}
```

So `listContainerMembers` will happily enumerate a 7z and `selectArchiveMember`
will find the file, and then `ExtractMember` refuses it. Note the error above is
`ErrMemberUndecodable`, which surfaces as "source temporarily unavailable" — the
same code as a broken source, so an operator cannot tell a format gap from a fault.

## Why it matters for this plugin

ROM sets are mostly not ZIP. Measured on collection indexes built from real
archive.org sets:

| platform | `.7z` | `.rar` | `.zip` |
| --- | --- | --- | --- |
| Game Boy (`No-Intro_GB_example`) | 1,892 | 6 | 5 |
| Commodore 64 | 4,035 | 0 | 0 |
| Genesis | 2,775 | 2,580 | 3,462 |

Treating a container as ZIP-only therefore makes the majority of a large library
unreachable, and it is why this plugin serves a verified member as its **own blob**
(`blobRef`) rather than as a container volume: a blob has no format, so every format
works. That fixes it at our end at the cost of a second copy on disk of every 7z
member we serve.

## Also: a compressed member forces the whole volume into cache

`openVolumeRef` reads a `url` volume through `httpReaderAt`, so a *stored* member
streams by range. A *compressed* member goes to `ExtractMember`, which calls
`ensureVolumeCached` for every volume first. For a per-game archive that is
proportionate; for a 215 MB collection it means downloading 215 MB to play a 20 MB
member, inside kind-media's 30 s limit — measured here as
`kindstream: cache container volume 0: context deadline exceeded`.

A ZIP member can be decoded from a ranged reader by inflating from the member's
start, which is exactly what the plugin-side `archive.open` already does
(`io.CopyN(io.Discard, cr, opt.Offset)`). Doing that for one member needs no whole
volume in cache.

## Proposed

1. Let `ExtractMember` handle 7z, RAR4 and RAR5 through `internal/archive`, which
   already decodes all three.
2. For a compressed member, decode from a ranged reader rather than requiring the
   whole volume in cache. For a single-member archive this is strictly cheaper.
3. Consider a distinct error for "this format cannot be streamed" so a client and an
   operator can tell it from a broken source.

Either 1 or 2 alone would let a plugin serve a 7z/RAR member without keeping a
second copy.
