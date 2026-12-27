---
labels: bug
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set: [07](07-multicall-jobs.md),
> [08](08-large-fetch-and-ranged-blobs.md), [09](09-manifest-runtime-limits.md),
> [10](10-archive-read-hosted.md).
>
> 📌 **Filed:** [#474](https://github.com/braedonsaunders/ether/issues/474).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/host_data.go`: `http.fetchToCache` streams into the library blob
> cache and returns `{blob, size, crc32, md5, sha1, status}` from one pass, and
> `cache.read` takes 1 MiB ranges. The 10 MiB fetch allowance is now reachable,
> because the JSON allowance covers encoding expansion. **One inconsistency left:**
> the TypeScript SDK caps `DataRange.offset` at 256 MiB while the host accepts
> 2^60. Verified shape: [contract.md](contract.md#08--fetch-to-cache-and-ranged-reads-gh-474).

## Bug

`MaxFetchBytes` is 10 MiB, and no fetch can return more than 4 MiB. The two limits
describe one behaviour and disagree by 6 MiB.

**Expected.** `http.fetch` accepts a response up to `MaxFetchBytes`:

```go
// internal/plugins/store.go
MaxFetchBytes = 10 << 20
```

**Actual.** Every host result passes a 4 MiB ceiling first, and there is no
exemption for `http.fetch`:

```go
// internal/plugins/wasm/wasm.go — callState.dispatch, "the single funnel
// for JS ether.* and raw ether.host_call"
if len(out) > MaxHostResultBytes {          // MaxHostResultBytes = 4 << 20
        return nil, &Fault{Code: "host_error", Message: "host result exceeds size cap"}
}
```

The value is JSON-encoded before that check, so a response near 4 MiB already
fails once its escaping is counted. In practice **the fetch ceiling is 4 MiB and
the 10 MiB constant is unreachable.**

**The same cap makes the blob cache write-only for large files.** `cache.open`
reads the whole blob into the guest (`internal/plugins/hosted.go`), under the same
4 MiB ceiling:

```go
data, err := io.ReadAll(io.LimitReader(rc, wasm.MaxHostResultBytes+1))
```

So a 34 MiB file can be stored and then never read back. There is no ranged or
streamed read.

**Reproduction.** In a hosted plugin, fetch a URL returning 5 MiB: `host result
exceeds size cap`. Fetch a URL returning HTML just under 4 MiB and one just over:
the second fails. `cache.put` a 5 MiB blob, then `cache.open` it: `cached blob
exceeds host result size cap`.

**How this shows up in practice.** Real single-platform DATs, measured:

| DAT | Size |
|---|---|
| MAME `psx.xml` | 3.74 MiB |
| MAME `nes.xml` | 3.59 MiB |
| MAME `snes.xml` | 2.71 MiB |
| MAME `gba.xml` | 1.65 MiB |
| MAME `megadriv.xml` | 1.58 MiB |
| MAME `gameboy.xml` | 1.08 MiB |

The cartridge sets fit, with no headroom. The rest do not: MAME arcade lists, and a
Hasheous dump (34 MiB, a ZIP of per-game JSON). A hosted plugin can ingest the
small half of a catalogue and must fail on the other half — not for disk, memory or
time, but because of a JSON envelope.

It is also why a hosted plugin cannot relay a verified download: verification means
reading the whole file.

## Proposed fix

Two additions, which also remove the need for a bigger cap.

**1. Fetch into the cache and return digests, not bytes.**

```text
http.fetchToCache({ url, headers?, cacheName? })
  -> { blob: "blob:<sha256>", size, crc32, md5, sha1, status }
```

Streamed in the host into the library's blob cache, no bytes in the guest. The
digests come from the same pass, so one call both **acquires** and **verifies**,
and the bytes are already where the resolver serves from — so a verified download
is not downloaded twice.

**2. Read a blob by range.**

```text
cache.read(blob, { offset, length }) -> bytes (≤ the host-result cap)
```

`cache.open` already exists; give it an offset and a length, and allow several
reads per call. A large file becomes a sequence of bounded reads, which is what a
streaming parser needs.

**And make the constants agree.** Either raise `MaxHostResultBytes` for binary
results to `MaxFetchBytes`, or correct the documentation and clamp
`MaxFetchBytes` to the real ceiling. Whichever, one number should describe it.

## Why not simply raise the cap

The cap is doing its job. A 32 MiB guest with 34 MiB of JSON in it is a trap: the
failure moves from a clear error to an out-of-memory, and it arrives on the
largest inputs last. Bounded reads keep memory flat and put the size decision in
one place.

Raising the fetch cap alone would also still send the file **twice** — once to
verify, once to serve.

## Precedent

- `folders.hash` streams in the host and returns only digests, with no bytes in the
  guest; `hashStart`/`hashPoll` show the project is comfortable with handles and
  progress for long I/O.
- `cache.put`/`cache.open` already give content-addressed `blob:` refs
  (`docs/plugin-kinds.md`), so the namespace, quota and lifecycle are settled. This
  adds a range to the read and a URL to the write.
- Serving is already built: a resolver returns a source and Ether relays from its
  own cache.

## What it unblocks

- Reading any file larger than 4 MiB in a hosted plugin — arcade lists, Hasheous
  dumps, bundled sets — with no build artifact.
- **Verified provider downloads in a hosted plugin**, which is the one thing
  preventing a hosted plugin from being a complete product rather than a
  local-file library.

## Fallback

A hosted plugin ingests only sources under 4 MiB and cannot verify downloaded
content at all. Hosted then means local files, and providers stay in a sidecar.
