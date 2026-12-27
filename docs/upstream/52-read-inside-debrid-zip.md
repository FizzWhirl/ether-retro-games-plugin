---
labels: enhancement
---

> Filed 2026-11-22 as [#709](https://github.com/braedonsaunders/ether/issues/709). Drafted 2026-11-22 against v0.3.17 (`5521241e7`) and `preview/0317` (`884876dd8`):
> `internal/debrid/torbox.go` (`Acquire`, the `errProviderZipped` check), `internal/debrid/service.go`
> (`knownFor`), the kind source `container` field. Depends on the TorBox behaviour in the comment drafted
> for #667 ([46-comment](46-comment-zip-only-cache.md)).

**debrid: let a release source read the named file from inside the debrid service's own zip**

## What happens

TorBox holds a torrent of 100 or more files cached only as one server-side zip, and returns that zip
whether or not `allow_zip=false` is sent (measured on a 2,313-file torrent cached seven months earlier).
Its `checkcached` reports such a torrent as not cached, while `createtorrent` with `add_only_if_cached`
accepts it in about a second. A release source that names one file of the torrent then cannot be served:
v0.3.17 fails `file matched 0 files`, and `preview/0317` refuses the zip outright (`errProviderZipped`).

## Why it matters

Large collection torrents (one torrent per collection, a source naming one entry) are exactly the
torrents TorBox caches this way, so none of them can be played through it, though the bytes are held
and ready.

## Proposed

1. **Find them by adding, not checking.** `checkcached` cannot see these torrents, so the cached-only
   add has to be tried. Trying it for every uncached release would add needless calls, so try it only
   where TorBox zips:
   - **when the torrent has 100 or more files** (TorBox's zip threshold), known from its metadata
     (`release_files`, or a `.torrent` Ether already parsed); or
   - **when the source says so**, for a magnet whose file list Ether has not seen yet: an optional hint
     on the `release` (for example `fileCount`, or `collection: true`), which a plugin serving one entry
     of a large collection usually knows from the collection's listing.

   For such a release, treat a `checkcached` "not cached" as unknown and try `createtorrent` with
   `add_only_if_cached=true`; don't let that "not cached" be remembered against the add (`knownFor`), and
   don't count a failed add of this kind as the provider being down. If the add succeeds with a single
   zipped file, go on to (2); if it is refused, the torrent really is not held.
2. **Serve the named file from inside the zip.** When the provider returns a single zipped file
   (`files[].zipped`), open it as a container and select the member whose path ends with the release's
   named file (the torrent's own path for it), instead of failing with `errProviderZipped`. Where the
   download link serves ranges, only the zip's central directory and the member need reading (not
   checked here for TorBox's server-side zips).
3. **A member inside a member.** Collection torrents often hold one archive per entry, so the file a
   source wants is inside the named member. Let a source's `container` name a member of that member, so
   the inner file is served and checked against the source's declared digests.

With (1) and (2), a source can already be served the entry's archive as is; (3) makes the declared
digests usable for it.
