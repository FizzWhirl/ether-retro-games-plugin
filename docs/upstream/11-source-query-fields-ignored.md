---
labels: bug
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set with
> [12](12-release-source-non-video.md).
>
> 📌 **Filed:** [#478](https://github.com/braedonsaunders/ether/issues/478).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/adapters/kindresolver.go`: `category` is validated and reaches
> `SearchRequest.Category`, and `FileIndex` became `*int` so an omitted index is
> distinguishable from file 0. **`category: "console"` is the value this plugin
> cares about.** Stremio/add-on sources now reject a scoped search instead of
> ignoring it. Verified shape:
> [contract.md](contract.md#11--source-query-fields-gh-478).

## Bug

Two fields in the plugin-facing source contract are published in the SDKs and
**read by nothing**. A plugin that fills them in gets no error and no effect.

### `SourceQuery.category`

Declared in both SDKs:

```ts
// sdk/typescript/src/types.ts
export interface SourceQuery {
  kind: "indexer_search" | "debrid_check" | "debrid_acquire";
  query?: string;
  category?: string;
  ...
}
```

```go
// sdk/go/kinds.go
type SourceQuery struct {
        Kind       string   `json:"kind"`
        Query      string   `json:"query,omitempty"`
        Category   string   `json:"category,omitempty"`
        ...
}
```

`internal/plugins/adapters/kindresolver.go` reads `q.Kind`, `q.Query`,
`q.InfoHash`, `q.InfoHashes` and `q.Magnet`. `Category` is never constructed and
never read anywhere under `internal/`; an `indexer_search` becomes:

```go
rels, err := r.indexer.Search(ctx, core.SearchRequest{
        Title: strings.TrimSpace(q.Query),
})
```

And there is nowhere for it to land even if it were passed. `core.SearchRequest`
can express a media type (`movie`, `show`, `season`, `episode`) but no category,
and `cardigann.attempts` treats every request that is not `TypeEpisode` /
`TypeShow` as a movie: it builds `movie-search`, defaults `wanted` to Newznab
`2000`, and appends the year to the keywords.

### `SourceCandidate.fileIndex`

```ts
// sdk/typescript/src/types.ts
export interface SourceCandidate {
  infoHash?: string; magnet?: string; nzbUrl?: string;
  fileIndex?: number; title?: string; size?: number; ...
}
```

`internal/debrid/provider.go` `ChooseFile` decides which file of a torrent is
served from the target's name and, failing that, the largest video. `FileIndex`
has exactly two occurrences in the tree: the struct field (`internal/core/kinditem.go`)
and a name collision in `source_revision_windows.go`. Nothing consults it.

**Expected.** A documented field either works or is not in the SDK. A plugin
asking an indexer for a category gets a filtered search, and a plugin naming a
file in a candidate gets that file.

## Why this blocks content plugins generally

`docs/plugin-kinds.md` tells a resolver to "ask Ether to find bytes through the
owner's indexers and debrid via the `ResolveSources` host service, rank the
candidates yourself, and return a `release` source". That is the documented path
for **every** non-movie/TV kind, and the only input it can carry is a title.

- **Music** needs artist, album or catalogue number; a title search over the
  owner's media indexers returns scene album rips, and the plugin cannot ask for
  "Music" rather than "Movies".
- **Comics** need series, issue and volume.
- **ROMs** need platform, region and revision. Measured against a real indexer:
  the unscoped title query ranks the largest match first, so a SNES game's
  title returns a much later game with a similar title (3.1 GB) at rank 1, and
  `title:(playstation)` pulls in PS2/PS3/PSP.
- **Books** need author and series.

All four are reduced to a bare `q`. The one field that was added for the purpose
is discarded between the SDK type and the service.

**This is runtime-independent.** A hosted plugin reaches the same
`kindresolver.go` through the host service, so moving the plugin into the sandbox
changes nothing here. Hosted adds `folders.*` and `rule_condition`; it does not
change how indexer results are queried or shaped.

**Reproduction.** From a plugin with `permissions.sources: "search"`, call
`indexer_search` twice with the same `query` and different `category` values.
The two sets of results are identical, because the second call sends exactly the
same `SearchRequest`. Return a candidate with `fileIndex: 4` and a `release`
source; `ChooseFile` selects by size and name regardless.

## Proposed change

1. **Thread `Category` through.** Add the field to `core.SearchRequest` (or a
   new `Category`/`Media` on it), pass `q.Category` in `kindresolver.go`, and
   have `cardigann.attempts` and `newznab.searchAttempts` use it to select the
   mode and the category set instead of assuming `movie`.
2. **Honour `FileIndex`** in `debrid.ChooseFile` as the first choice, ahead of
   the name/size heuristics, refusing (not silently falling back) when it is out
   of range.
3. If either is deliberately out of scope for v1, **remove it from
   `sdk/typescript/src/types.ts` and `sdk/go/kinds.go`** so the surface stops
   promising it.

## Fallback

We do not call `indexer_search` at all: our providers search their own service
and return candidates with per-file checksums, which the indexer path cannot
supply in any case (see [12](12-release-source-non-video.md)). `debrid_check`
remains usable and is what the hosted plan uses ([hosted-plan](../archive/hosted-plan.md)
step 4) — it takes bare hashes and needs no category. The cost is that an owner's
indexers are unreachable to every content plugin, not just this one.

## Evidence

- `internal/plugins/adapters/kindresolver.go` — the `indexer_search` arm, the
  only constructor of `SearchRequest` on this path.
- `internal/core/kinditem.go` — `SourceQuery`, `SourceCandidate`.
- `internal/core/types.go` — `MediaType` is `movie`, `show`, `season`, `episode`.
- `internal/cardigann/search.go` — `attempts()` / `sanitizeTitle()`.
- `internal/debrid/provider.go` — `ChooseFile`, called from
  `internal/debrid/service.go` for every acquire.
- `sdk/typescript/src/types.ts`, `sdk/go/kinds.go`, `sdk/python` — public types.
