# Delegating source search to Ether

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

A spike into `permissions.sources` (`ResolveSources`), asked because we built a provider contract without checking whether Ether already offered byte discovery. It does — but it solves a different problem than the one the contract solves.

**Verdict: a complement, not a replacement.** Providers stay primary. An indexer fallback is worth offering behind an explicit setting, off by default.

## What the service actually is

`plugins/host_kinds.go:315` gates it; `adapters/kindresolver.go:261` implements it.

```go
ResolveSources(ctx, SourceQuery{Kind, Query, Category, InfoHashes, InfoHash, Magnet}) ([]SourceCandidate, error)
```

| Query kind | Permission | What Ether does |
|---|---|---|
| `indexer_search` | `sources: "search"` | `indexer.Search(core.SearchRequest{Title: query})` — the owner's newznab/torznab/site/Stremio indexers |
| `debrid_check` | `sources: "search"` | `debrid.CheckCached` over the info hashes given |
| `debrid_acquire` | `sources: "acquire"` | `debrid.Acquire` one torrent, returns it as `cached: true` |

`SourceCandidate` is `{infoHash, magnet, nzbUrl, fileIndex, title, size, seeders, cached}`.

Gating is `permissions.sources` — `acquire` implies `search`, `search` allows only the first two — plus the `kind_resolver` capability, and it is revocable through `Grants.Revoked`. **It is reachable from a remote sidecar** (`sdk/go/host.go:432` posts to `/ether/plugin-host/sources/resolve`), so this is not a hosted-only service and does not touch [ADR-0003](../adr/0003-runtime-remote-sidecar.md).

## What it gives, and what it does not

It supplies **bytes**, not **identity**. Four specifics, each verified:

1. **No checksums in a candidate.** Nothing in `SourceCandidate` is a hash of the content. A torrent `infoHash` identifies the torrent container, and `fileIndex` points into a multi-file torrent — neither says what the extracted file contains. So a candidate cannot be verified. It can only be *downloaded* and then hashed, which is precisely the pipeline we already have.
2. **`indexer_search` passes only a title.** `Category` is accepted in the query struct and then ignored — the implementation reads `Title: strings.TrimSpace(q.Query)` and nothing else. There is no way to ask for a platform, a region, or a ROM category.
3. **The indexers are media-release indexers.** Ether's release matching is built for scene naming and quality profiles (resolution, codec, source). It has no notion of `Tetris (World).gb`.
4. **`debrid_check` and `debrid_acquire` need an info hash first.** They are only useful *after* a search, so they cannot bootstrap discovery.

So it cannot populate a catalogue, cannot identify a file, and cannot rank our candidates for us. It can turn "no provider could supply this" into "try the owner's indexers".

## Why it cannot replace the provider contract

The contract exists because ROM sources are name-and-hash specific: No-Intro naming, per-ROM verification, container members, multi-file sets. An indexer search answers a much weaker question — "is there a torrent anywhere whose name looks like this?" — and returns something we must still verify and must still assemble if it is a multi-file set.

Replacing the contract with it would mean serving whatever the first torrent matched, on title evidence alone. That is the one rule the project does not bend.

## Proposed integration, if we want it

A setting, off by default:

```
resolution.indexerFallback: "off" | "search"
```

Then in `resolve`, after every provider has declined:

1. `ResolveSources(indexer_search, title)`.
2. Score candidates on title and size only, and require a `search`-level confidence before offering one.
3. Return the best as a `release` playable source — Ether's own debrid/Usenet pipeline then acquires it, which means the owner's `Debrid.CachedOnly` still decides whether an uncached torrent may be acquired. That is consistent with [ADR-0002](../adr/0002-provider-agnosticism.md) and keeps the cache decision where it already lives.
4. Verify after download, unchanged: hash against the DAT, and the item stays unverified if it fails.

What it buys: a second chance for titles a provider cannot serve. What it costs: `.torrent` bulk sets, long downloads, and a real chance of the wrong file, which the DAT check will reject — so the failure mode is wasted bandwidth, not a wrong game.

## Risks worth stating before shipping it

- **Bulk sets.** A "full No-Intro set" torrent satisfies the search and is not what a viewer asked for. A size ceiling would have to be part of the filter, and a set's `fileIndex` selection is Ether's to make.
- **Indexer budget.** Searches consume the owner's daily new-release budget (Ether meters indexers), so an automatic fallback on every unresolved item is a poor citizen. It should be on demand, or rate-limited by us too.
- **Freshness.** A ROM set seeded in 2013 may have no seeders; `cached` is false and the acquire fails after the viewer has chosen.
- **Consistency.** Two paths to the same title can disagree about which file is right. The DAT check resolves it, but a viewer may see a different failure depending on which path ran.

## Decision

**Do not implement in Phase 3.** Record it as an optional fallback, behind a setting, after providers and verification work end to end. The value is real but second-order, and the failure mode is burnt indexer budget rather than a broken library.

Revisit if measurement shows a meaningful share of DAT titles that no provider can resolve. That number is the only thing that decides whether this is worth its complexity, and we do not have it yet.

### Update 2026-11-14 — the failure is stronger than budget

Read at `16053c6`, and measured by running a Cardigann definition through Ether's own engine against the live service. The indexer route is not merely a poor trade; for anything that is not a video it cannot deliver at all:

- A candidate carries **no digest**, and a `release` source gives the plugin no later access to bytes, so the DAT check can never run.
- `debrid.ChooseFile` accepts only `videoExts`, so an acquired torrent holding `.gb`/`.iso`/`.cbz`/`.flac` fails with `errNoVideo`. Measured on four live IA items: `files=5, videos=0`.
- Cardigann definitions are torrent or usenet only; there is no DDL protocol, and `FetchNZB` refuses torrents, so each release has exactly one route.

Drafted as [upstream/11](../upstream/11-source-query-fields-ignored.md) and [upstream/12](../upstream/12-release-source-non-video.md); the verified shapes are in [contract #07](upstream-contract-history.md#07--the-built-in-source-surface-as-a-plugin-sees-it). The hosted plan does not change this: it uses `debrid_check` for cache status and verifies its own fetches ([hosted-plan](hosted-plan.md) step 4), so the indexer fallback stays closed on its own merits rather than waiting on the port.

## Related

- [providers.md](providers.md) — the contract this complements.
- [sources.md](sources.md) — Ether's built-in source surface.
- [ADR-0002](../adr/0002-provider-agnosticism.md) — why the cache decision stays upstream.
- [ADR-0004](../adr/0004-catalogue-universe-and-availability.md) — the gate this would feed.
