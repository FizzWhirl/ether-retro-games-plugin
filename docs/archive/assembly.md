# Assembly: building a multi-file download

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

> **Status (2026-11-19): not built.** The hosted port of this design (`sources/assembly.ts`) was
> never wired into a route and was deleted in step 9 of the
> [architecture review](../audits/2026-11-18-architecture-review.md). It assembled the ZIP in guest
> memory, which cannot hold a multi-gigabyte disc set, and multi-chip cartridges need their parts
> joined rather than zipped. Multi-file items are refused today (ether#576). This page is kept as the
> design record for when that changes.

[multi-file.md](multi-file.md) covers what Grout expects. This page covers the part that does the work: turning several verified parts into one ZIP that can be served and then thrown away.

## When it runs

Only for `content/{fs_name}` on an item flagged `has_multiple_files`. A single-file request never assembles anything, and a set of regional variants is not multi-file (see the shape table in [multi-file.md](multi-file.md)).

## Preconditions

Assembly starts only when all of these hold, and aborts cleanly when any does not:

1. **Every part is verified** against the DAT. Verification happens on the parts, before any byte is written to the archive.
2. **`fs_name_no_ext` is stable and safe** — no separators, no traversal, no characters the archive or the unpacking filesystem rejects.
3. **Part order is known.** Disc numbers from title parsing; if absent, original file order, and the order is recorded as inferred.

A missing part is not a partial success. The set is unresolved.

## Build

```text
temp/{item_id}.{nonce}.zip
  ├── {fs_name_no_ext}.m3u      ← at the archive root, disc names in order
  ├── Disc 1.bin
  └── Disc 2.bin
```

Rules that matter:

- **Playlist first in the archive and at the root.** Grout looks for `{base_name}.m3u` in the ROM directory first, then scans the extracted folder; a playlist nested one level down still works, but a root-level one is the path that is tested.
- **Flat member names.** Grout unpacks into `romDir/{fs_name_no_ext}`; nested directories are not needed and invite path surprises.
- **ZIP64 is mandatory for large sets.** A multi-disc set routinely exceeds 4 GiB, and a non-ZIP64 archive silently breaks at that boundary. `zipfile` emits ZIP64 when required; the flag must not be disabled.
- **STORED by default.** Disc images are already compressed or incompressible; deflating them burns CPU for roughly nothing. Compression is a per-provider option for uncompressed formats, not a default.
- **No symlinks, no absolute paths, no `..`.** Member names are sanitised from a whitelist, not escaped by hand.

## Verification order, precisely

Assembly is the last step, not the first:

| Step | What happens | If it fails |
|---|---|---|
| 1 | Resolve a source per part | Part unresolved → set unresolved |
| 2 | Fetch or range each part | Retry within provider policy, then fail the set |
| 3 | Hash each part, compare to DAT | Any mismatch fails the set |
| 4 | Write the archive | Delete the partial file, fail |
| 5 | Serve the archive | Delete on expiry |

**The archive itself is never a DAT subject.** No trusted record describes a ZIP we just built, so hashing it proves nothing. What is trustworthy is the verified parts inside it, which is why steps 1–3 must complete before step 4 begins.

## Serving

- The assembled file is materialised on disk, because the kind-media route supports byte ranges and a stream cannot be seeked.
- The adapter returns a redirect to the ticket URL; the sidecar serves bytes and Ether relays them.
- `HEAD` must work, and `Range` must be honoured — a launcher that resumes expects it.
- The ticket is the only credential. The temp path is never exposed in a URL.

## Lifecycle and cost

| Concern | Approach |
|---|---|
| Disk | Budget per build, checked before starting; refuse with `503` rather than filling the volume |
| Concurrency | One build per item, deduplicated while in flight; a small global cap |
| Cleanup | Delete on TTL expiry and after a configured idle period; sweep on startup |
| Reuse | A recent build may be reused for a repeat request, keyed by item and the set of verified part hashes |
| Failure | Delete partials immediately; a half-written archive must never be servable |

Disk is the real constraint: a multi-disc set is several gigabytes, so the budget and the sweep are part of the design rather than an optimisation.

## Failure behaviour

| Case | Result |
|---|---|
| Any part unverified | `503`; no archive written |
| Build exceeds the disk budget | `503` with that reason |
| Archive cannot be written | Delete partial, `503` |
| Request arrives mid-build | Wait or `503`; never serve a partial file |
| Playlist cannot be ordered | Build anyway, order by file order, record it as inferred |

## The v1 cut

Assembly is the largest and least-exercised piece in the design. A defensible v1 ships **single-file items only**, with multi-file items listed but unresolved, and adds assembly once the single-file path is proven against a real handheld. That is a scope decision, not a technical limitation — write it down either way, because "listed but unresolved" and "not implemented" look identical from the client.

## Open questions

- Is a single ZIP the right delivery for a 15 GB set on a handheld with a small card, or should parts be downloadable individually with the playlist generated on the device side?
- Does any firmware object to a root-level playlist, given some launchers scan for playlists beside ROMs rather than inside a folder?
- What TTL reuse balance keeps repeat installs fast without holding gigabytes indefinitely?

## What exists

`providers/assembly.py` implements the build half of this document:

- every part is re-hashed against its DAT record **before** a byte is written,
  and a part with no checksum at all is refused rather than trusted;
- the playlist is written first, at the archive root, named
  `{fs_name_no_ext}.m3u`, listing flat member names in the caller's disc order;
- ZIP64 stays enabled and STORED is the default;
- `fs_name_no_ext` is reduced to one safe path segment, and a name that cleans
  down to separators only is refused rather than silently becoming `_`;
- a failed build deletes its staging file, so a half-written archive is never
  servable.

A set is exposed through `/api/roms` as **one item with several files**
(`providers/catalogue.py` groups DAT records by game, so `has_multiple_files`
and a stable `fs_name` come from the catalogue rather than from the download).
`/api/roms/{id}/content/{fs_name}` assembles the ZIP on demand and caches it
under a digest of its parts, so a second request for the same set reuses the
archive instead of rebuilding it.

## Further reading

- [multi-file.md](multi-file.md) — Grout's contract and the ZIP requirement.
- [dat.md](dat.md) — where verification comes from.
- [request-flow.md](request-flow.md) — where this step sits.
