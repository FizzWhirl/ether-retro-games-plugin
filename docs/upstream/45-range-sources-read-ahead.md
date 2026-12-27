---
labels: enhancement
---

> Filed: [#666](https://github.com/braedonsaunders/ether/issues/666) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`) and the v0.3.17 preview (ether#655,
> `ebb3a14a`): `internal/plugins/frontendadapter/media.go` (`serve`), `internal/kindstream/httpreader.go`
> (`HTTPReaderAt`, `seqBufferedReaderAt`) and `internal/kindstream/kindstream.go` (`openRangeSource`,
> `Handler`) are the same in both. No open or closed issue asks for this.
> **Released in v0.3.17** (tag `15b186afa`, 2026-11-21; `0b81a06ca`): `kindstream.ReadAhead`, windows growing to 4 MiB, on both serve paths. Re-read at the tag; the issue is closed.

**kindstream: a `range` source makes one upstream request per 32 KiB read, so a whole-file download through it is very slow**

## What happens

A plugin's `range` source opens as an `HTTPReaderAt` (`openRangeSource`), and `ReadAt` makes one
ranged GET per call, with no read-ahead. Kind media is served with `http.ServeContent` over an
`io.SectionReader` of that reader (`frontendadapter/media.go`, `serve`; `kindstream.Handler` is the same),
and `ServeContent` copies through a 32 KiB buffer. So a client that downloads the whole file costs one
upstream request per 32 KiB: a 512 KiB file is 16 requests, a 500 MB one about 16,000.

Each request pays its own round trip, and for a host that redirects downloads to a storage node, the
redirect as well. `seqBufferedReaderAt`, which grows a sequential read-ahead window to 1 MiB, already
exists, but it wraps only container volumes (`container.go`), not a plain `range` source.

## Measured

Against a public archive host that redirects each download, from a home connection:

| | Time |
| --- | --- |
| 512 KiB file, fetched directly with one GET | 1.4 s |
| The same file through Ether as a `range` source | 13 s |
| 1 MiB ranged GET, direct | about 2.8 s |
| A 20 MB file, one GET, direct | 9 s (about 2.2 MB/s) |

At the rate above, a 26 MB file served through a `range` source takes about eleven minutes, where one
GET takes about twelve seconds. A plugin can avoid this only for files small enough to offer as a
`download` source instead, which blocks the open until the whole file is fetched.

Container volumes, which do get the read-ahead, are faster but still pay a request per 1 MiB window: a
16 MiB member streamed out of a remote ZIP took about 27 s before its first byte, the archive read in
1 MiB windows.

## Proposed

1. **Wrap a `range` source in `seqBufferedReaderAt`** in `openRangeSource` (or in the media handler's
   `serve`), as container volumes already are. That alone turns 32 KiB requests into windows growing to
   1 MiB on a sequential read, and keeps a random seek cheap.
2. **Optionally, read a sequential stream with one open-ended request.** When `ServeContent` reads from
   offset 0 (or any offset) to the end, a single `Range: bytes=N-` GET whose body is consumed as the
   client reads would cost one round trip instead of one per window. A seek, or a client `Range` that
   ends early, closes it and falls back to windows.
3. **Optionally, keep the redirect target** for the life of the reader: after the first request is
   redirected, later windows could go to the final URL directly, saving a round trip each.
