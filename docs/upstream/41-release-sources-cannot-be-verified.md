---
labels: enhancement
---

> Filed: [#642](https://github.com/braedonsaunders/ether/issues/642) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`), which is also `main` (`0537672ad`) on that date:
> `internal/core/kinditem.go`, `internal/kindstream/kindstream.go` and
> `internal/plugins/adapters/kindresolver.go` are identical at both. No open or closed issue asks for
> this.
> **Fixed for v0.3.17: `sha1` and `crc32` alongside `sha256`, and `size`, checked against a release file or archive member; within `maxBytes` verified before serving, larger hashed while streaming.** Reported 2026-11-20/21 by the maintainer on the issue. Released in **v0.3.17** (tag `15b186afa`, 2026-11-21), re-read at the tag; the issue is closed.

**kinds: a release source's bytes cannot be checked against a known digest**

## What happens

A plugin can declare `sha256` on a playable source, and Ether enforces it on the download paths: a
`download` source, and a `range` source demoted to a download, are rejected when the bytes do not
match (`PutWithExpectedSHA256`, `readIntoMemoryByteSource`). A `release` source (a torrent through
debrid, optionally unwrapped with a `container`) ignores the field, and nothing else lets a plugin
check what it will serve:

- `debrid_check` returns only a `cached` flag per info hash. There is no file list, no sizes, and no
  bytes.
- The plugin never sees a release's bytes, so it cannot hash them itself.
- The torrent's own piece hashes cover pieces of the selected file, not the file or an archive member
  inside it.

For content whose identity is a published digest (for example, a game ROM checked against a DAT that
lists CRC32, SHA-1 and size), a release source is the one kind of source that can never be confirmed
before it is served. If the release holds a different file than its name suggests, a different revision
or region for example, the client gets it with a 200 and no one can tell.

## Where

- `internal/core/kinditem.go`: `PlayableSource.SHA256` exists. There is no SHA-1, CRC32 or expected
  size field for a release or its container member.
- `internal/kindstream/kindstream.go`: `src.SHA256` is read only in `openDownloadSource` and
  `downloadFromNoRangeResponse`. `openReleaseSource` and the container composition never read it.

## Proposed

1. **Honour the declared digest on `release` sources, including a container member.** When the
   selected file or member is no larger than the source's `maxBytes`, read it into the cache first,
   check it, and serve it from there, as the download pattern already does. When it is larger, hash it
   as it streams and fail the read at the end on a mismatch. A client can at least be told then, and
   the resolution is not saved.
2. **Accept the digests a catalogue actually has**: `sha1` and `crc32` alongside `sha256`, and an
   expected `size`. Many content catalogues publish SHA-1, CRC32 and MD5 but not SHA-256. A size
   mismatch alone, which a container's directory already reveals, could reject a wrong member before
   any data is read.

Whichever is done, a mismatch should be reported like any other open failure, so the next candidate is
tried.
