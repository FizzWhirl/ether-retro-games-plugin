---
labels: enhancement
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set with
> [11](11-source-query-fields-ignored.md).
>
> 📌 **Filed:** [#479](https://github.com/braedonsaunders/ether/issues/479).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/adapters/kindresolver.go`: `release.file` (exact path or unique
> basename) and `release.fileIndex` open audio, books, comics, **ROMs** and
> archives, and the selection is folded into the release id and the debrid cache key
> so two files of one torrent stay separate. Explicit selection on an NZB is
> refused. Verified shape:
> [contract.md](contract.md#12--release-for-non-video-gh-479).

## Problem

The `release` playable source is documented as the way a plugin hands Ether a
torrent, and it can only open video. `docs/plugin-kinds.md`:

> **release** — hand Ether a magnet/infohash/NZB and its existing
> debrid/Usenet/torrent pipeline opens it.

That pipeline's file selection is `debrid.ChooseFile`
(`internal/debrid/provider.go`), reached from `internal/debrid/service.go` for
every acquire:

```go
var videoExts = map[string]bool{
        ".mkv": true, ".mp4": true, ".m4v": true, ".avi": true, ".mov": true, ".ts": true,
        ".m2ts": true, ".webm": true, ".wmv": true, ".mpg": true, ".mpeg": true,
}

// ChooseFile picks the main video file of a torrent: for a target episode
// the largest file whose name matches it, else the largest video.
```

There is no escape hatch. A name match still has to pass `isVideo`
(`if isVideo(f.Path) && ... EqualFold(basename(f.Path), basename(target.FileName))`),
and the fallback is "the largest video". When nothing qualifies:

```go
return File{}, fmt.Errorf("%w (%s)", errNoVideo, torrentFileSummary(files))
```

So a plugin whose content is not a video cannot use `release` at all, whatever
the protocol.

**This is runtime-independent.** Debrid acquisition is Ether's, not the plugin's,
so a hosted plugin hits the same `ChooseFile` through the same service. Hosted
changes what a plugin can *fetch and hash itself* (`folders.*`, and request
[08](08-large-fetch-and-ranged-blobs.md) for remote bytes); it does not change
what `release` can open.

## Whose problem this is

Every content kind that is not film or television:

| Kind | What the torrent holds | `ChooseFile` result |
|---|---|---|
| Music | `.flac`, `.mp3`, `.wav`, cue sheets | `errNoVideo` |
| Comics | `.cbz`, `.cbr`, `.pdf` | `errNoVideo` |
| Books | `.epub`, `.pdf`, `.mobi` | `errNoVideo` |
| ROMs | `.gb`, `.iso`, `.chd`, `.wux`, `.xci`, `.wbfs` | `errNoVideo` |
| Live/other | any single non-video artifact | `errNoVideo` |

**Measured**, hostile content is not required to prove it. Querying Internet
Archive as a Cardigann indexer with a normal game query returns 45–50
`ProtocolTorrent` releases per title, each with a valid `btih`. Opening the top
four items: `files=5, videos=0` — `.xci`, `.wux`, `.wua`, `.wbfs`, plus XML and
SQLite sidecars. Every one of them is a candidate that search accepts and
acquisition refuses.

The surrounding machinery is video-shaped too, and this is where the design
intent is explicit:

```go
// internal/core/release.go
var ProfileMediaTypes = []string{MediaMovie, MediaTV}
// Adding a media such as anime means adding its constant here and to
// PROFILE_MEDIA, plus classifying titles into media in the resolver;
// nothing else is restructured.
```

and `releaseparse.Parse` reads resolution, codec, source and group. Feeding it a
real ROM name yields empty fields across the board:

```
"Tetris (World) (Rev 1).gb"       -> container="" height=0 source="" codec="" group=""
"Super Mario World (USA)"         -> container="" height=0 source="" codec="" group=""
```

A quality profile therefore has nothing to score, and a `require` rule fails as
`Unknown`. That part may be genuinely out of scope; the file picker is not, and
it is the hard wall.

## What this does not fix

Even with a kind-aware picker, the plugin cannot verify what it returns. A
`SourceCandidate` carries `infoHash`, `magnet`, `nzbUrl`, `fileIndex`, `title`,
`size`, `seeders`, `cached` — **no digest** — and returning a `release` source
gives the plugin no later access to the bytes. For content whose acceptance
criterion is a hash (ROM DATs, AccurateRip, file-level manifests), that removes
the only check that matters. A separate ask: a `sha1`/`md5`/`crc32` on the
candidate, and/or a way for the resolver to name the artifact it wants checked.

That is **not** the same as [08](08-large-fetch-and-ranged-blobs.md). 08 gives a
plugin the digest of bytes it fetched itself, which is what a hosted resolver
needs. This is a digest on bytes *Ether* fetched, which is the only thing that
would make a `release` source verifiable at all. Answering one does not answer
the other.

## Proposed change

1. **Let the resolver choose the file.** Accept `file` (path or basename) and/or
   `fileIndex` on a `release` source and have `ChooseFile` honour it first,
   refusing rather than falling back when it does not match.
2. **Or make the picker kind-aware.** A kind already declares its levels and
   fields; a `container`-style `member` selector on a `release` source would use
   the same extraction machinery a `container` source already trusts.
3. **Keep `errNoVideo` for the media path** — Plex asking for a movie should not
   be handed an `.iso`. This is a request for a non-media path, not a loosening
   of the media one.

## Fallback

Never return a `release` source: fetch the candidate with
`http.fetchToCache` and verify the digest in the guest, which is the hosted plan
([hosted-plan](../archive/hosted-plan.md) step 4, gated on [08](08-large-fetch-and-ranged-blobs.md)),
or serve a host-side `range`/`container` source. That works, but it means the
owner's debrid account and Usenet provider — the infrastructure `ResolveSources`
exists to lend — are unusable for anything that is not a video.

## Evidence

- `docs/plugin-kinds.md` — the `release` pattern and the `ResolveSources`
  paragraph promising indexers and debrid to a resolver.
- `internal/debrid/provider.go` — `videoExts`, `isVideo`, `ChooseFile`,
  `errNoVideo`.
- `internal/debrid/service.go` — the two `ChooseFile` call sites.
- `internal/newznab/client.go` — `FetchNZB` refuses a torrent release outright
  ("it streams through a debrid provider"), so there is no second route.
- `internal/core/release.go`, `internal/core/types.go` — `ProfileMediaTypes` is
  movie/TV; `MediaType` has no other values.
- Measured 2026-11-14 at `16053c6` with a Cardigann definition against live
  Internet Archive; the probe definition and runner are reproducible from
  `internal/cardigann` (`Parse` → `newRunner` → `Runner.Search`).
