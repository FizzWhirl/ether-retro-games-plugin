# plugins: a staged upload carries no digest but SHA-256, so a plugin must hash it in the guest, which caps what it can accept far below `uploadPaths`' 64 MiB

*Filed 2026-11-27 as [#870](https://github.com/braedonsaunders/ether/issues/870). Checked at v0.3.23 (`3ec8d0e88`).*

## What happens

A frontend adapter serving a game-library client's save sync must answer an upload with the file's
MD5 (`content_hash` in RomM's API, which clients compare with the MD5 of their own copy to decide
whether to sync). Since #856 a declared upload route stages the body on disk and hands the plugin
refs, so the bytes no longer need to cross into the guest, except to be hashed. Hashing in a hosted
(QuickJS) plugin runs at about 0.7 MB/s even with an unrolled MD5. Measured on v0.3.23: a staged
upload took 1.8 s at 1 MiB, 5.6 s at 4 MiB and 11.2 s at 8 MiB. Inside an adapter call's 30 s, that
caps an upload at about 12 MiB, though the route allows 64 MiB. A GameCube memory card image is 16 MiB,
and save states of many consoles are larger.

## Why

`blobcache.Upload.Stage` (`internal/blobcache/durable.go`) already reads every staged byte once,
computing SHA-256 for the durable ref, but returns no digest. `FrontendUploadBlob` (`wasm/wasm.go`)
carries `ref`, `size`, `contentType`, `field` and `filename` only. No host call hashes an existing cache
or durable blob: `http.fetchToCache` and `archive.extract` return digests, but only of what they fetch
or extract.

## What would help

1. **Digests on each staged file**: `md5`, `sha1` and `crc32` (beside the SHA-256 the ref already
   names) on `upload.blob` and each `upload.files[]`, computed in the same pass `Stage` already makes.
   This alone lets a plugin accept up to the route's limit.
2. **A digest call for a blob the plugin holds** (`cache.stat(ref)` answering size and the same
   digests, for cache and durable refs), for bytes it stored before or assembled itself.
3. **A higher per-route cap** than 64 MiB (`MaxAdapterUploadBytes`), or one the owner can raise, for
   the largest saves and save states (a PlayStation 3 or Switch save, an emulator state of a later
   console), and an owner-adjustable durable quota (`DurableMaxBytes`, 1 GiB).

The first is the one that matters: with it, the plugin never needs the bytes.
