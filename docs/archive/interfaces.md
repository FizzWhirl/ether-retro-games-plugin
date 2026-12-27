# Matching interfaces

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The contracts between the pieces: what the adapter asks for, what a provider returns, what the catalogue stores, and what verification has to record. [matching.md](matching.md) describes the policy; this page describes the shapes.

## Search request

The current `SearchRequest` carries `query`, `platform_slug`, and `title`. That is too thin for the rubric in [matching.md](matching.md), which weights region and revision but has nowhere to put them.

Proposed shape:

| Field | Purpose | Notes |
|---|---|---|
| `platform_slug` | Canonical platform, e.g. `sfc` | Translated per provider; a provider owns its own taxonomy |
| `title` | Normalized catalogue title | The original client string is preserved separately for diagnostics |
| `query` | Raw free-text, when the caller has one | Takes precedence over `title` for a title search |
| `region` | Preferred region | Optional; never used to *reject* a candidate on its own |
| `revision` | Preferred revision or edition | Optional, advisory |
| `mode` | `title` or `pack` | Pack means "find a set containing this", which providers implement differently |
| `limit` | Bounded page size | Providers must clamp it, not trust it |

`mode` is the field that matters most. A title search and a pack search are different operations against a real source: one returns a file, the other returns a collection to page through. Collapsing them into one query is what forces providers to guess.

## Candidate and file

Unchanged in spirit from `providers/contract.py`:

- `Candidate(provider, id, title, files, hint)` — `files` stays empty until `describe`.
- `FileEntry(name, size, crc32, md5, sha1, fmt)` — `has_full_checksum()` reports whether the source attested enough to skip a fetch-then-hash.
- `Source(id, pattern, url, container, member, mime)` — `pattern` is `range` or `container`.

Two rules the shapes must keep enforcing:

1. **`describe` is the only place identity is discovered.** A provider that has not been described cannot be resolved, which is why `resolve` refuses an empty file list instead of guessing.
2. **A wrapper is not content.** `verification.rom_files()` filters to servable extensions and never returns an archive.

## Catalogue store

The kind library is the system of record. Two parts:

**Envelope** (host-owned keys, which a kind may not shadow — enforced by Ether's manifest validator): `id`, `title`, `sortTitle`, `year`, `released`, `summary`, `rating`, `index`, `parentId`, `level`.

**Declared fields** for this kind: `platformSlug`, `region`, `format`, `size`.

**Enriched fields**, populated from a metadata provider and recorded with their source ([catalogue.md](catalogue.md)): `igdbId`, `summary`, `releaseDate`, `genres`, `players`, `rating`, `franchise`, `coverUrl`. An item with no enrichment is still valid; it simply carries none of these.

Note what is *not* in the envelope or the fields: hash evidence and verification state. Those are plugin-side and belong beside the item, not in the catalogue the client reads. A client asking for a ROM should never receive "sha1 matches" as metadata; it should receive either a servable item or nothing.

### Hydration cache

`describe` is an HTTP round trip per candidate, and a set item lists thousands of files. A pull sync that describes on every cycle will hammer sources.

So: describe once, store the file list keyed by `(provider, provider_item_id)`, and re-describe on demand — a stale hit is fine for browsing and must be refreshed before resolving. This is the difference between a sync that costs one request per item and one that costs one per item per hour, per provider.

The cache is disposable. Losing it costs requests, never correctness, because resolution re-verifies anyway.

### Verification record

Per resolved item, store enough to answer "why is this served?":

- the trusted DAT record consulted (`dat_key`, `dat_revision`)
- the checksums actually computed
- which stage passed (transfer, content, or both)
- when it was last verified, and against which DAT revision

Without this, a verification claim cannot be reviewed or re-checked after a DAT update.

## What the adapter asks for

The RomM surface maps onto four internal calls and nothing else:

| RomM request | Internal call |
|---|---|
| `GET /api/platforms` | Read kind level `platform` |
| `GET /api/roms` (+ `with_files`) | Read kind level `game`, paged, filterable by `platformSlug` |
| `GET /api/roms/{id}` | Read one item |
| `GET /api/roms/{id}/content/{filename}` | Resolve, verify, then `StreamURL` |

Everything else in [romm-api-surface.md](romm-api-surface.md) is Phase 4 material.

## Failure shapes

The interfaces are only useful if they say what "no" looks like, because a plausible-looking empty answer is the failure mode that wastes a debugging session.

| Case | Interface result | Client sees |
|---|---|---|
| Unknown id | `None` from the store | `404` |
| Known item, no verified source | Resolver returns zero sources | `409` or `503` with the reason, never an empty `200` |
| Source found, verification failed | Resolution fails with a recorded reason | Error, and the item stays unverified |
| Verification impossible (no DAT) | Resolution refuses | Error naming the missing DAT |
| Provider error | Candidate unresolved | Error; never a substitute candidate |

"Returning zero sources means not available right now" is the host's own convention, which matches this.

## Open questions

- Does the adapter need a `match` endpoint for Grout's workflow, or is matching entirely internal? The host supports resolve-time matching, but Grout never asks for it.
- Should `mode: "pack"` be a separate call rather than a field, given how differently sources implement it?
- How is a stale hydration entry detected without re-describing? A source-side revision marker would be ideal and probably does not exist for every source.
