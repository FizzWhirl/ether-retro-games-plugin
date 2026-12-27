# Filters and the UI

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Asked and answered: **yes, filters can live in Ether's UI.** Which surface to use depends on whether the filter prunes what enters the catalogue, or only what the browser shows, and on who owns the decision.

> **Verified against Ether v0.3.10** (`16053c6`), 2026-11-14. Owner-level rules on plugin libraries and envelope keys as facets both shipped; the shapes below are read from the source at that tag. The one thing that did **not** ship as described is the field vocabulary available to rules — see [§4](#4-what-the-rules-editor-actually-offers-us).

## The surfaces

| Surface | Declared in | Rendered by | Owner | Use it for |
|---|---|---|---|---|
| **Kind browse** | `ether.contributes.mediaKinds[].browse` | Ether's plugin-library browser | plugin | Facets, sorts, search over ingested items |
| **Library rules** | nothing: host-owned per library | Ether's Rules tab | owner | Show/hide at browse time, with preview and reasons |
| **Plugin settings** | `ether.settings` (fields or `$ref`) | The plugin's settings page | plugin | What gets ingested: platforms, regions, floors, gate policy |
| **Plugin page** | `ether.contributes.pages` + a `view` route | Ether's ViewSpec renderer at `/p/{plugin}/{page}` | plugin | A richer editor when settings fields are not enough |

The distinction that decides everything: **settings and ingest decide what exists; facets and rules decide what is shown.** A plugin cannot reach the owner-level surface, and the owner cannot reach the plugin's own.

## 1. Browse filters come free

Ether's console renders a native browser for plugin libraries (`PluginBrowse.tsx`): breadcrumbs, search, **declared sorts and facet pickers**, with values counted from the index. A plugin gets this by declaring fields and listing them:

```json
"browse": { "sorts": ["title", "index"], "facets": ["region", "language"], "search": true }
```

Three constraints, all enforced by Ether's validator:

- **A facet must name a declared field**, and **that field must be `indexed`** — "a facet field must be indexed". A non-indexed facet fails validation, not at runtime.
- **A sort must be one of** `title | added | released | year | rating | index`.
- **Envelope keys cannot be declared as fields.** `id`, `title`, `sortTitle`, `year`, `released`, `summary`, `rating`, `index`, `parentId`, `level` are host-owned, so they cannot appear in `fields[]`.

Until v0.3.10 that last rule also barred year and rating from being facets, which is why this repository once planned parallel `releaseYear` / `userRating` fields. **v0.3.10 removed that gap:** `browse.facets` may now name `year`, `released` and `rating` directly, reading the item store's own columns, and `manifest_kinds.go` bypasses the declared-and-indexed branch for exactly those three. `title`, `summary` and `parentId` stay refused.

So: **no duplicate fields, and `year` and `rating` are declared as facets** in `manifest.json`. `released` is legal but not declared, because our items do not publish a release timestamp to the item store — a facet over a column we never fill would be an empty picker.

## 2. Settings fields prune what enters

Browse facets filter what is already in the library. Deciding what enters is a different question, and it belongs in the plugin's own settings page, which Ether renders from `ether.settings`:

- `settings: {"fields": [...]}` with kinds such as `text`, `secret`, `folder`, `checkbox`, `select`
- or `settings: {"$ref": "settings.schema.json"}` for a larger form

Proposed fields for this plugin:

| Setting | Kind | Purpose |
|---|---|---|
| `platforms` | multi-select | Which platforms to ingest |
| `regions` | multi-select | Region preference and pruning |
| `languages` | multi-select | Prune by language metadata |
| `minRating` | number | Optional enrichment rating floor |
| `minPopularity` | number | Optional popularity floor (Ether's "Hide obscure titles" analogue) |
| `availabilityGate` | select: `hide` / `badge` | Whether unverified items are browsable. Our own marker, rendered by the adapter. It is not a shim for [#451](https://github.com/braedonsaunders/ether/issues/451) any more: that declaration is shipped but unusable here, because no rule can hide it ([ADR-0005](../adr/0005-adopt-ether-v0.3.10.md)) |
| `maxItemsPerPlatform` | number | Bounded ingest for a first run |
| `providers` | nested / `$ref` | Provider enablement and directories |

`secret` fields are the right kind for provider credentials: Ether seals them and never returns them.

## 3. A plugin page, if settings are not enough

A plugin can declare `pages: [{key, label, route}]` and serve that route from its `view` handler, returning `{spec, data}` — a ViewSpec 1 document that Ether renders natively at `/p/{plugin}/{page}`. Ether validates the document and rejects an invalid one with `invalid_view`.

**This works for a remote sidecar.** The console route calls the plugin through the same host call the tunnel uses, and the Python SDK registers `pages` and a `view` route. So a sidecar can offer a real page with tables, filter chips and action buttons, without a hosted runtime.

## 4. What the rules editor actually offers us

The release note says plugin libraries get "the same ordered show/hide rules … as other libraries". The tab and the enforcement are the same; **the vocabulary is not.** `LibraryVisibility.tsx` filters the editor's fixed field list down, for a plugin library, to:

- `year` and `rating` (envelope keys), plus
- a declared **indexed** field whose key matches one of these aliases:

| Offered as | Accepted field keys |
|---|---|
| Genre | `genre`, `genres`, `tags`, `tag` |
| Country | `country`, `countries` |
| Language | `language` |
| Studio | `studio`, `studios` |
| Keyword | `keyword`, `keywords` |
| Runtime | `runtime`, `duration`, `length` |
| Votes, popularity | the same key |

`contentRating` is never offered for plugin items. `released` is a legal facet but **not** in the rules editor.

Against our declarations (`platformSlug`, `region`, `format`, `language`, `genre`, `size`):

| Ours | In the rules editor? |
|---|---|
| `genre`, `language` | **yes**, directly |
| `region` | no — the alias is `country`, not `region` |
| `platformSlug`, `format` | no |
| `size` | no, and not indexed |

So owner-level filtering is free for **year, rating, genre and language**, and platform, region and format stay ours (ingest settings plus browse facets). That is the difference between "deletes our whole filter UI story" and "deletes most of it", and it is why [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md) records the delegation as four fields, not all of them.

## What a sidecar cannot do

`rule_condition` and `ranking_step` are **hosted-only**. Ether's own TypeScript sidecar example removes both from its manifest when switching to the remote runtime, with the comment that "hot-path contributions require the hosted runtime".

So this plugin **cannot contribute condition types to Ether's global rule engine**. That is a real constraint on "reuse Ether's rules", and it is why owner-level filtering belongs on the host's own Rules tab rather than in a plugin-declared surface. Worth recording next to [ADR-0003](../adr/0003-runtime-remote-sidecar.md), since it is the same runtime limitation biting in a different place.

## Which filter belongs where

| Filter | Surface | Why |
|---|---|---|
| Platform | Settings **and** browse facet | Chosen at ingest; also useful to narrow a view. Not offered to rules |
| Region | Settings **and** browse facet | Same: the rules alias is `country` |
| Language | Rules, browse facet, settings optional | Recognised by the rules editor |
| Genre | Rules and browse facet | Recognised by the rules editor |
| Release year | Rules and browse facet | Envelope key, now legal as a facet |
| User rating | Rules and browse facet | Envelope key, now legal as a facet |
| Popularity floor | Settings | It prunes ingest |
| Availability | Settings (gate policy) | Not a browse facet, and **not** a rules field |
| Installed | Not yet | Depends on local files, which are deferred |

## Open questions

- **Should `region` be renamed `country` to buy owner-level region rules?** Verified answer to the old question: `region` is *not* offered, and `country` would be. Renaming is a one-word change that works today; it also labels DAT region tokens ("World", "Europe") as countries. Not decided in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md); try it only if owners ask for region filtering.
- Should `availabilityGate` default to `hide` (Ether's behaviour) or `badge`? Undecided; it changes what a first run looks like.
- Does a `$ref` settings schema support multi-select, or must long lists be comma-separated text? The field kinds seen so far are text, secret, folder, checkbox and select; a 30-platform multi-select may need a page instead.

## Further reading

- [catalogue.md](catalogue.md) — what is being filtered, and why availability is a gate.
- [interfaces.md](interfaces.md) — the fields themselves.
- [ADR-0003](../adr/0003-runtime-remote-sidecar.md) — the hosted-only services, including this one.
