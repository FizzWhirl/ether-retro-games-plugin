# ADR-0011: Bulk metadata comes from downloadable databases, not per-request APIs

- **Status:** Accepted; amended 2026-12-12 by [ADR-0081](0081-metadata-built-into-the-catalogue.md): data the build fetches needs no owner credential (the build may use the project's keys), and an install may call a keyed service only with the owner's own keys, on demand, behind that service's card. IGDB direct is adopted that way (ADR-0081, the IGDB card)
- **Date:** 2026-11-16
- **Related:** [ADR-0002](0002-provider-agnosticism.md),
  [metadata-sources.md](../archive/metadata-sources.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

An operator asked for metadata from LaunchBox, OpenVGDB, IGDB, ScreenScraper, Hasheous and
EmuMovies, "as long as they can be relieved without credentials". The console's browse facets
(`year`, `rating`, `genre`, `language`) are declared and empty, so the requirement is real: the
plugin needs a bulk source it can index locally.

The existing precedent is LaunchBox: one archive, downloaded on request, parsed once, matched
locally by name. It works, it needs no key, and it costs one deliberate download.

Each candidate was measured on 2026-11-16 against the actual service rather than its
documentation. What was found:

| Source | Credential-free? | Shape | Verdict |
|---|---|---|---|
| **OpenVGDB** `v29.0` | **Yes** — GitHub release, 8.7 MB | SQLite, 51,742 ROMs, 53,871 releases, 43 systems | **Adopt** |
| LaunchBox | Yes — already adopted | 520 MB XML in one zip | Already shipped |
| **Hasheous** hash lookup | **Yes** — `GET /api/v1/Lookup/ByHash/sha1/{sha1}` → 200 | JSON of external ids per game | **Adopt as the identity bridge** |
| Hasheous metadata proxy | **No** — the IGDB / ScreenScraper / TGDB proxy routes answer `401 Unauthorized` (`X-API-Key`) | — | Not adopted |
| IGDB direct | No — Twitch client id + secret | — | Not adopted here; adopted 2026-12-12 with the owner's own keys, per opened game ([ADR-0081](0081-metadata-built-into-the-catalogue.md)) |
| ScreenScraper direct | No — developer account, per-user quotas | XML API | Not adopted |
| EmuMovies | No — paid membership | — | Not adopted |
| TheGamesDB direct | Key required for the API | — | Not adopted |

So three of the six named sources are unreachable without credentials, and the one route that
would have proxied them (Hasheous' `MetadataProxy`) is itself keyed. That is not a limitation of
this plugin; it is what those services require.

## Decision

**A metadata source must be a bulk artifact this plugin can download once and index locally, and
it must need no credential. Anything else is not adopted, and the console says the facet is
empty rather than pretending a source exists.**

OpenVGDB is adopted as the second bulk source, and the first one that is **hash-keyed**:

- `ROMs` carries `romHashCRC`, `romHashMD5`, `romHashSHA1`, so a lookup is by the identity this
  plugin already stores for every game — no title matching, so no matching error.
- `RELEASES` carries `releaseTitleName`, `releaseGenre`, `releaseDate`, `releaseDeveloper`,
  `releasePublisher`, `releaseDescription` and `releaseCoverFront`, which are exactly the fields
  the empty facets name.
- `ROMs.romParent` carries the parent/child relation, which is what makes
  [ADR-0012](0012-one-game-one-rom.md) possible without a second source.

Hasheous is adopted for the one thing it does without a key: mapping a hash to the external ids
other databases use. That is the bridge that would let an operator's own keyed source find the
same game later, and it costs one request per game.

**LaunchBox stays first for text.** It has a longer description, developer, publisher and a
release type that OpenVGDB lacks, and it is already wired. The two are ordered, not merged:
LaunchBox answers first because it is richer, OpenVGDB fills gaps and provides the parent
relation.

## Consequences

**Accepted:**

- One more deliberate download (8.7 MB — small next to LaunchBox's 446 MB), behind the same
  operator action as the existing one.
- Coverage is whatever OpenVGDB covers: 43 systems, so most of the 63 platforms this plugin holds
  games for are outside it. This is reported, not hidden — a platform with no OpenVGDB rows says
  so.
- `releaseDate` is a year string of varying length, so `year` is parsed leniently and left 0 when
  it cannot be read. `0` means unknown, which is what Ether's envelope already means.

**Rejected:**

- Bundling a keyed service's client id, or shipping a key as a default. Both would make this
  repository a distribution point for a credential it does not own.
- Scraping the keyed services' public web pages as a workaround. That is the same act as using
  their API without a key, with more fragility.
- A per-request metadata provider. Every browse route has a deadline, and a metadata fetch inside
  one turns a listing into a slow listing. The bulk artifact is read locally, so a listing stays
  a local read.

## What this does not do

It does not fill the facets on its own. `Publisher` maps a stored game to an item, and adding a
field there is a separate change; the absence today is recorded in `metadata-sources.md` and is
not a missing-source problem.
