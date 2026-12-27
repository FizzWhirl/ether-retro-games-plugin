---
labels: bug
---

> Filed: [#667](https://github.com/braedonsaunders/ether/issues/667) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`), the v0.3.17 preview (ether#655,
> `ebb3a14a`) and `main` (`393250ea4b`): `internal/debrid/torbox.go` (`Acquire`) is the same in all
> three. No open or closed issue mentions it. Confirmed on a TorBox account on 2026-11-21: the
> 3,688-file torrent added there showed a single zip as its contents.
> **Not in v0.3.17** (tag `15b186afa`). On 2026-11-21 the maintainer confirmed the cause (TorBox's
> `allow_zip` defaults to true) and named the fix for v0.3.18: `allow_zip=false`, and a lone server-side
> zip reported as such. Open.

**debrid/torbox: a release that names one file in a torrent of more than 100 files matches no file**

## What happens

A `release` source can name one file of a torrent (`ReleaseTarget.ExactFile`, with `AllowNonVideo` for
non-video files). `torBox.Acquire` creates the torrent with `POST /torrents/createtorrent` sending only
`magnet` and `add_only_if_cached`, then picks the file from TorBox's file list
(`/torrents/mylist?id=`) with `ChooseFile`, which matches the exact path or the base name.

TorBox zips a download of more than 100 files by default unless `allow_zip` is sent to
`create_torrent` (TorBox changelog, 2024-05-24: "By default, TorBox will zip the files prematurely (if
there are over 100 files in the download)"). The file list then holds one archive instead of the
files, no file matches, and the open fails with
`debrid: file matched 0 files: release contains different content`.

## Example

Two public multi-system ROM torrents, each a directory of one system's set, both cached on TorBox:

| Torrent | Files | The named file in the `.torrent` | Result |
| --- | --- | --- | --- |
| 81-file set | 81 | present | two different files opened and served |
| 2,186-file set | 2,186 | index 750, exact base name | `file matched 0 files` |
| 3,688-file set | 3,688 | index 840, exact base name | `file matched 0 files` |

The `.torrent` files were parsed directly: the info hashes match the magnets and the named files are
present under exactly the requested names. Adding the 3,688-file torrent to the same TorBox account by
hand shows a single zip as the download's contents, where the 81-file torrent shows its files.

## Which value

The sources disagree on the parameter's polarity: TorBox's changelog says sending `allow_zip` "tells
TorBox not to zip the torrent at all"; a third-party SDK documents it as a boolean that *permits*
zipping. The value should be taken from TorBox's API reference, and checked against a torrent of more
than 100 files.

## Proposed

1. Send TorBox's no-zip option on `createtorrent` for a release that names a file (or always, since
   Ether selects files itself), with the value TorBox's API reference gives.
2. When `ChooseFile` matches no file, include a short summary of the list it searched in the error
   (`torrentFileSummary`), as the video path already does, so a mismatch like this is diagnosable from
   the log: here the summary would have shown one zip.
3. Separately, TorBox limits a torrent's total size by plan (200 GB on paid plans per its April 2024
   changelog; third-party guides list more on the top tier). A torrent over the account's limit may be
   reported cached yet not be servable; a 1.27 TB, 2,186-file torrent failed the same way here. Naming
   the limit in the error, when TorBox reports it, would tell the two causes apart.
