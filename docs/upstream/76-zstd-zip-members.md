---
labels: enhancement
---

> Filed 2026-12-21 as [#1766](https://github.com/braedonsaunders/ether/issues/1766).
> Checked against `v0.4.2-beta.8` (`8f573d029`):
> `internal/archive/zip.go`, `internal/plugins/host_data.go`, `internal/plugins/host_data_zip_fetch.go`,
> and `internal/vault/codec.go`.
> Text below as filed.
> Released in v0.4.2 (`651eb9587`) and adopted (ADR-0122).

# archive/plugins: support zstd (method 93) ZIP members

## What happens

Every ZIP reader path in Ether accepts only compression methods `0` (`store`) and `8` (`deflate`), and rejects method `93` (`zstd`):

- `internal/archive/zip.go:18-19` defines only `ZIPMethodStore` (`0`) and `ZIPMethodDeflate` (`8`). Line `52` already names `93: "zstd"` in `zipMethodNames`, and lines `356` and `434` return `ErrUnsupported` for any other method.
- `internal/plugins/host_data.go:1143` (`validateDataZIPMembers`) refuses any member where `f.Method != zip.Store && f.Method != zip.Deflate`.
- `internal/plugins/host_data_zip_fetch.go:128` rejects any member passed to `http.fetchToCache({ member })` where `member.Method != zip.Store && member.Method != zip.Deflate` (`"plugins: ZIP member must be an unencrypted stored or deflated file"`).

In practice, modern retro-software backup archives increasingly repackage ZIPs with zstd (method 93) for better compression. For example, a public 289 GB retro-software archive of 2,836 ZIPs stores every sampled member with method `93` (`1,303` of `1,303` members in one archive, `1,474` of `1,474` in another). Both `archive.*` extraction / `container` sources (HTTP 422) and `http.fetchToCache({ member })` refuse every member from such archives.

## What would help

Accept ZIP compression method `93` (`zstd`) alongside `store` (`0`) and `deflate` (`8`) across:

1. `internal/archive/zip.go` (member extraction and `container` streaming),
2. `internal/plugins/host_data.go` (`validateDataZIPMembers`), and
3. `internal/plugins/host_data_zip_fetch.go` (`http.fetchToCache` with `member`).

Ether already depends on `github.com/klauspost/compress/zstd` (`internal/vault/codec.go:13`), so no new dependency is needed to register a decompressor (e.g. `zstd.NewReader` with bounded memory / concurrency).
