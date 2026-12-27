---
labels: bug
---

> Filed 2026-12-21 as [#1770](https://github.com/braedonsaunders/ether/issues/1770).
> Checked against `v0.4.2-beta.8` (`8f573d029`):
> `internal/plugins/host_data_zip_fetch.go`, `internal/plugins/host_data_ranges.go`,
> and `internal/plugins/host_data.go`.
> Text below as filed.
> Released in v0.4.2 (`651eb9587`) and adopted (ADR-0122).

# plugins: remoteZIPReader.ReadAt drops bytes when bytes.Buffer.ReadFrom reallocates

## What happens

`remoteZIPReader.ReadAt` (`internal/plugins/host_data_zip_fetch.go:37-67`) silently loses bytes whenever `bytes.Buffer.ReadFrom` reallocates its backing slice away from `p`:

1. Line `50` creates `out := bytes.NewBuffer(p[:0:prefix])` with `cap == prefix` and passes `out` to `fetchCacheRangePart` (`:56`) → `copyFetchCacheRange` (`internal/plugins/host_data_ranges.go:346,372`).
2. `copyFetchCacheRange` calls `io.CopyBuffer(writer, io.LimitReader(reader, length-1), buf)` (`:372`). Because `*bytes.Buffer` implements `io.ReaderFrom`, `io.CopyBuffer` bypasses `buf` and calls `(*bytes.Buffer).ReadFrom`.
3. `(*bytes.Buffer).ReadFrom` calls `b.grow(bytes.MinRead)` (`512` bytes) on every iteration. Whenever `cap(b.buf)-len(b.buf) < 512` — immediately for any `prefix < 512`, and near the end of any larger read (including the final `EOF` probe before `:389` writes the last byte) — `bytes.Buffer` allocates a new backing array and detaches from `p`.
4. `remoteZIPReader.ReadAt` returns `prefix + copy(p[prefix:], r.endRecord), nil` (`:66`) without copying `out.Bytes()` back into `p` (and early error returns at `:54`, `:60`, and `:63` similarly leave `p` stale).

## Impact

This breaks every `http.fetchToCache({ member })` call on a remote ZIP, not just a single edge case:

- **Commented ZIPs** (`host_data_zip_fetch.go:106-108`, `tailSize = min(total, 65557)`): `out` reallocates within the last 512 bytes of `prefix`, zeroing the EOCD record → `"plugins: ZIP directory not found"` (observed live against a 2.0 MB public retro-software ZIP with a 22-byte archive comment).
- **ZIP64 archives** (`internal/plugins/host_data.go:1053,1064`): the 20-byte locator read and 56-byte ZIP64 EOCD read both have `prefix < 512`, leaving `p` all zeros → `"plugins: invalid or split ZIP64 archive"`.
- **Central directory reads** (`host_data.go:1083`): directories under 512 bytes stay all zeros, and larger directories lose trailing bytes (including the final byte written at `host_data_ranges.go:389`).
- **Local header offset lookup** (`host_data_zip_fetch.go:142`): after `parseDataZIPDirectory` clears `reader.directory = nil` (`host_data.go:1118`), `member.DataOffset()` calls `archive/zip.(*File).findBodyOffset()`, which reads the 30-byte local header via `ReadAt` (`30 < 512`), leaving `p` all zeros → `zip.ErrFormat` (`"zip: not a valid zip file"`).

## Suggested fix

Either:
- write directly into a fixed-slice `io.Writer` wrapper around `p[:prefix]` that does **not** implement `io.ReaderFrom` (avoiding reallocation and letting `io.CopyBuffer` reuse its 64 KiB `buf`), or
- copy `out.Bytes()` into `p[:prefix]` before returning (including on the error paths at `:54`, `:60`, and `:63`).
