---
labels: enhancement
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set: [07](07-multicall-jobs.md),
> [08](08-large-fetch-and-ranged-blobs.md), [09](09-manifest-runtime-limits.md),
> [10](10-archive-read-hosted.md).
>
> 📌 **Filed:** [#477](https://github.com/braedonsaunders/ether/issues/477).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/host_data.go`: `archive.list(blob)` → `[{index, name, size}]`,
> and `archive.open(blob, memberIndex, {offset, length})` for ≤ 1 MiB of the
> uncompressed member, with split/encrypted/unsafe/oversized archives refused.
> **Two limits to live with:** the input must already be a cached blob (no
> owner-granted folders), and a Deflate range read inflates and discards up to its
> offset on every call. Verified shape:
> [contract.md](contract.md#10--archive-read-in-the-host-gh-477).

## Problem

Both SDKs can read a ZIP, and neither can read one that does not fit in memory.
That makes archive-shipped datasets unreadable in exactly the runtime where they
are largest.

**The helpers take the whole archive.** TypeScript: `archiveList(data: Uint8Array)`
(`sdk/typescript/src/kit.ts`). Go: `archivex.List(data []byte)` and
`ReadMember(data, name)` (`sdk/go/kit/archivex/archivex.go`). There is no streaming
variant and no host service behind them: the bytes must already be in the guest.

**The archives are bigger than the guest.** A Hasheous platform dump is a ZIP of
per-game JSON — the PS2 one is **34 MiB**. The hosted runtime gives an instance
32 MiB by default, and a single host result is capped at 4 MiB
([#08](08-large-fetch-and-ranged-blobs.md)). So a hosted plugin cannot list, let
alone read, the archive: the helper that exists is the one that cannot be used.

This is not an edge case in this problem space. DATs are routinely distributed as
ZIP or gzip — No-Intro and Redump both publish bundles — and platforms differ in
which container they use, so a plugin either supports archives or silently
supports half the catalogue.

## Proposed change

Move archive reading into the host, behind the blob reference
[#08](08-large-fetch-and-ranged-blobs.md) introduces:

```text
archive.list(blob)                        -> [{ index, name, size }]
archive.open(blob, member, { offset, length }) -> bytes  (≤ the host-result cap)
```

- `archive.list` reads only the central directory, so the archive never has to be
  resident.
- `archive.open` streams to the requested offset inside the **uncompressed**
  member and returns at most the host-result cap, so a parser can call it in a
  loop exactly as it would read a plain file.
- Zip and gzip, both with the same containment posture as everything else: no
  paths out of the archive, a member-count cap, an uncompressed-size cap, and a
  compression-ratio cap so a zip bomb is refused rather than expanded.

A lighter alternative, if host services are not wanted: add **ranged inflate** to
the SDK kits, so `archive.open` above becomes `archiveListRange(blob)` +
`readMemberRange(blob, member, offset, length)`. That still needs the blob
referred to rather than held — hence the dependency on #08.

**A note on gzip specifically.** Go's HTTP client transparently decodes a
`Content-Encoding: gzip` response, so a gzipped *response* already arrives
inflated. A `.gz` **file** does not, and an archive member that is gzipped needs
the same treatment as a zip member. Worth stating in the docs, because the
difference is invisible until it bites.

## Why the host

- A decompression buffer is the largest object the plugin would hold. Keeping it
  host-side is what makes the 32 MiB default survivable and gives the size decision
  one owner.
- The limits that matter (member count, uncompressed size, ratio) are the host's to
  enforce. A plugin-enforced cap is advisory; a hostile or buggy plugin would set
  its own.
- The blob cache already holds the archive ([#08](08-large-fetch-and-ranged-blobs.md)),
  so there is exactly one copy on disk and no transfer into the guest at all.

## Precedent

- `folders.hash` and `folders.list` show the project's position: host-side work
  with bounded results, no bytes crossing into the guest unnecessarily.
- `cache.put`/`cache.open` already give content-addressed blobs, and `archivex`
  already defines the member shape (`Index`, `Name`, `Size`) that `archive.list`
  would return.
- `docs/plugin-kinds.md` already caps every guest-facing result from a plugin;
  these services would obey the same cap rather than inventing a new one.

## What it unlocks

- Ingest of any archive-shipped source in a hosted plugin, without a prebuilt
  artifact and without a 34 MiB buffer.
- The existing SDK helpers stay useful for archives that do fit; the new path is
  for the ones that do not.
- A pattern other content plugins need: comic archives, EPUB, bundle releases.

## Fallback if declined

A hosted plugin supports only uncompressed DATs, which covers the MAME hash lists
and most libretro files and excludes No-Intro/Redump bundles and every Hasheous
dump. Those platforms then require a prebuilt index or a sidecar — and the sidecar
has the helper, which is the wrong direction for the argument.
