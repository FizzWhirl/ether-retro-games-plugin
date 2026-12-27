---
labels: enhancement
---

> Filed: [#574](https://github.com/braedonsaunders/ether/issues/574) against v0.3.14.

**A `release` source can only ever select a video file, so a torrent that contains a
ROM cannot be played — even when the plugin names the file explicitly.**

#479 closed the first half of this: a non-video *playable source* is accepted, and
`selectsMembers` lets a provider choose the member rather than taking the largest
file. The selection gate itself is unchanged, and it is the gate that decides
whether a torrent is usable at all.

## The gate

`internal/debrid/provider.go`:

```go
var videoExts = map[string]bool{
        ".mkv": true, ".mp4": true, ".m4v": true, ".avi": true, ".mov": true, ".ts": true,
        ".m2ts": true, ".webm": true, ".wmv": true, ".mpg": true, ".mpeg": true,
}

func isVideo(p string) bool {
        return videoExts[strings.ToLower(path.Ext(p))]
}

func playableVideo(f File) bool {
        if !isVideo(f.Path) || isExtra(f.Path) || f.Size <= 0 {
                return false
        }
        ...
}
```

`ChooseFile` counts `playableVideo` first and returns `errNoVideo` when that count is
zero, so a release whose files are `.bin`, `.iso`, `.nsp`, `.7z` or `.zip` is refused
before any plugin hint is considered. `service.go` uses `ChooseFile` for release
playback, so this is the path a magnet actually takes.

## What it blocks

A ROM-style release is a bundle: `Game (USA).bin` + `.cue`, or a single `.iso`, or a
set of `.zip`s. None of those are in the list, so `errNoVideo` is the only possible
answer regardless of what the plugin asks for. MIME does not help either — the MIME
check runs *after* the extension check and only narrows.

Measured on archive.org items returned by a game-title query: `files=5, videos=0`.

## Proposed

1. Let an explicit `release.file` / `fileIndex` / `exactFile` bypass the video
   extension list. The plugin has named the file; the gate exists to pick a main
   feature from a season pack, which is a different job.
2. Or accept an extension list on the hint (`release.allowExt: ["bin","iso","zip"]`),
   defaulted to the video set so no existing behaviour changes.
3. Keep `errNoVideo` for *automatic* selection, where guessing a main file from a
   bundle of ROMs is genuinely unsafe.

Option 1 is the smallest change and is enough: the plugin already knows which member
it wants, and it is the only party that can compare it against a DAT.
