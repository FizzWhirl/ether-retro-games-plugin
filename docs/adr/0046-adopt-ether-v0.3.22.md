# ADR-0046: Adopt Ether v0.3.22

- **Status:** Accepted
- **Date:** 2026-11-26
- **Related:** [ADR-0045](0045-follow-ether-head.md) (follow the head; the previous pin, `efc59340f`),
  [ADR-0044](0044-usenet-and-indexers-as-a-source.md) (indexer search and usenet), `docs/upstream/contract.md`

## Context

`lab/0317-preview`, the branch ADR-0045 followed, stopped at `efc59340f`. Ether released v0.3.21
(2026-11-25) and v0.3.22 (2026-11-26, `37b6e0200`), both containing it, and `main` is v0.3.22. Following
the head therefore means following `main` again. 513 commits separate the two; 69 touch the plugin host,
most of them plugin screens, Recommendations rows and Sports.

## Decision

Pin to v0.3.22, built from source. Every change below was read at `37b6e0200`; the contract records each.

**Nothing in the plugin had to change.** What v0.3.22 changes at the plugin boundary:

- **`kv.get` rewrites stored release links.** A JSON value holding an `http(s)` NZB or torrent link, or a
  full magnet in a `magnet` field, comes back with an opaque reference or a bare magnet, re-encoded. The
  plugin's large values are `blob:` pointers, its item hints carry no links, and the Minerva listings
  that hold magnets live in the cache, so nothing it reads is rewritten.
- **Release links are opaque.** `indexer_search` answers `nzbUrl: "ether-nzb:<ref>"`, resolved through
  Ether's NZB vault. The usenet provider treats `nzbUrl` as a string it hands back, so it works as is.
- **A plugin may not fetch a configured indexer.** The plugin never does; it searches through
  `sources.resolve`.
- **A level change asks the owner** (409 `library_levels_changed`). This plugin's levels are unchanged.
- **#805 is fixed** (v0.3.21): `kinds.upsert` on a large library no longer passes its deadline on
  PostgreSQL.
- Debrid gains (unchecked torrents kept, a usable range wins the hedge, a 429 lowers the connection cap)
  need nothing from the plugin.

The manifest schema is re-vendored from the tag, and `manifest.json` validates against it.

## Consequences

- **Ether's logs redact release names and ids.** A failing play is traced through the plugin's calls log
  (`/ether/api/plugins/<id>/calls`), not Ether's stdout.
- **The credential key must travel with the data directory.** Swapping the test instance to v0.3.22
  failed: "encrypted credentials require the original credential key". `<data>/.credentials-key` had
  gone from the data directory between 2026-11-25 17:29 and 2026-11-26 08:53, by a cause not found; the
  running head build had read it at start and kept working, and only its scheduled backups failed
  ("encrypted config has no credential key"). The original key was restored from the clone taken before
  the head build (`backup-pre-head`), and v0.3.22 then started with every credential intact. A swap now
  checks that `.credentials-key` exists before stopping the old binary.
- The test instance's data before the swap is cloned beside it as `backup-pre-v0322`; v0.3.22 migrates
  the database, so the head build is not a rollback without that copy.
