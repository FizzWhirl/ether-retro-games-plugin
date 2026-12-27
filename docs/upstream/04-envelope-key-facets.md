---
labels: enhancement
---

> Filed: [#450](https://github.com/braedonsaunders/ether/issues/450) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`), for exactly `year`, `released` and `rating`.
> Verified shape and consequences: [contract #04](contract.md#04--envelope-keys-as-facets).

## Problem

A kind can **sort** by `year`, `released`, `added`, `rating` and `index`, but cannot **facet** by any of them.

`KindBrowseDecl.Sorts` and `.Facets` look symmetric; they are not:

- **Sorts** are mapped onto the item store's own columns — `mapBrowseSort`, `normalizeSortField` — so `year`, `released`, `rating`, `added` and `index` all work today.
- **Facets** must name a *declared* field, and that field must be `indexed` — `manifest_kinds.go`:
  > `browse.facets[%d]` — a facet field must be indexed

Envelope keys are host-owned and cannot be declared, so they cannot be facets. `pluginitems.Facets` then queries `plugin_item_fields` only, so even a relaxed validator would find nothing there.

The result: a plugin that wants "filter by decade" or "filter by rating" must declare a parallel indexed field (`releaseYear`, `userRating`) — on every item, kept in sync with the envelope value the host already stores. Two copies of one fact, one of which can silently drift from the other.

## Proposed change

Let `browse.facets` name envelope keys, restricted to the ones that make sense as facets: `year`, `released`, `rating`.

- `manifest_kinds.go`: accept an envelope key in `browse.facets`, bypassing the "must be a declared, indexed field" branch for that allowlist.
- `pluginitems.Facets`: add a column path for those keys — group and count over `plugin_items` columns rather than `plugin_item_fields`. The `attribute`/`v_text` union already exists in the field query; this is a second query, not a new concept.
- `resolveFacetFields` should pass the key through unchanged so the console's `FacetPicker` labels it from the kind, not from a field declaration.
- `title`, `summary` and `parentId` stay excluded — a facet over free text is a UI hazard, and `sortTitle` is a sort key rather than a filter value.

## Precedent

Sorting already treats these keys as first-class item properties, and `LibraryVisibility.tsx`'s built-in field list includes `year`, `rating` and `popularity` — so the console already knows how to present them. This is bringing plugin facets up to what both the sorter and the built-in rule editor already accept.

## What it unlocks

- Decade, era and rating filters on any plugin kind, with no duplicated storage.
- One fewer class of "why does this work for sorts but not facets?" for every content-kind plugin author.

## Fallback if declined

Plugins declare parallel indexed fields. It works, it costs an extra index entry per item and a sync obligation, and it is the reason our manifest carries fields it does not conceptually need.
