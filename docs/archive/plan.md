# Project plan

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

## Summary

Build an Ether plugin that presents a RomM-compatible API to Grout while keeping content off the Ether host. Catalogue data describes available content; requests resolve sources on demand and relay bytes only when required. Ether v0.3.10 supplies the generic plugin-kind architecture, publicly mounts configured frontend adapters, forwards methods and query values, and serves ticketed kind-media streams. Six changes requested against v0.3.9 shipped in it, and their verified consequences are in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md). Grout's unauthenticated pairing exchange is handled by mounting the adapter with `none_lan` auth, which resolves the viewer from the LAN and reads no credential; remote deployment needs an upstream credential-issuance change and is deferred. End-to-end Grout validation through a real Ether listener is still outstanding. See [ADR-0001](../adr/0001-adapter-authentication-strategy.md).

## Source apps

- [Ether](https://github.com/braedonsaunders/ether) — host platform and plugin system.
- [RomM](https://github.com/rommapp/romm) — API and retro-library behavior to emulate.
- [Grout](https://github.com/rommapp/grout) — primary client and compatibility target.
- [retrobios](https://github.com/Abdess/retrobios) — source for the RomM BIOS pack.
- [ROMarr](https://github.com/romarr/romarr), [Gamarr](https://github.com/gamarr/gamarr), [Igir](https://github.com/emmerich/igir), and [AIOStreams](https://github.com/Viren070/AIOStreams) — matching and library-management references, not implementation dependencies.

## Goals

- Expose a Grout-usable RomM REST surface, prioritizing catalogue browsing and ROM download.
- Model retro libraries as `Platform` collections containing `Game` items.
- Resolve content on demand from operator-configured providers. Cached instant-play sources remain distinct from optional direct-download fallback; do not make the plugin a media store.
- Use DAT-derived identity and format-aware verification, with conservative matching. Debrid cache policy is the owner's `Debrid.CachedOnly` setting in Ether; the plugin reports observed status honestly instead of running a second gate.
- Keep Ether responsible for plugin lifecycle, content catalogue, and resolution; keep compatibility behavior within an `adapterOnly` `frontend_adapter`.
- Define provider interfaces and generic deployment patterns. The repository names source categories and the evidence a candidate must carry, but ships no content, endpoints, accounts, or source list.

## Non-goals (v1)

- Becoming a general-purpose RomM replacement or implementing every administrative feature.
- Hosting or mirroring a complete ROM or BIOS collection.
- Automatically accepting weakly identified matches, or acquiring uncached debrid items in place of the owner's `Debrid.CachedOnly` setting.
- Supporting every emulator, client, archive format, or provider at launch.
- Reproducing unrelated RomM frontend functionality.

## Architecture

The proposed integration uses Ether's `Platform` → `Game` plugin-kind library, with its sync/store/search/match/resolver infrastructure, plus a `frontend_adapter` to translate the RomM API. Content is drawn from plugin providers first, then Ether's own indexer/debrid surface, as set out in [sources.md](sources.md); local files are deferred because the folder API cannot read bytes, so a hosted scanner could not verify them. Ether v0.3.9 mounts configured adapter prefixes and includes a public ticketed kind-media endpoint. Client authentication is settled for v1: the adapter declares `auth: "none_lan"`, so Ether resolves the viewer from a trusted-LAN request and never reads a credential, which is exactly the shape of Grout's unauthenticated pairing exchange. Remote use is a separate, deferred problem: Ether grants are surface-scoped and no console path mints a credential for a `plugin:<id>:<key>` surface. See [architecture.md](architecture.md), [romm-api-surface.md](romm-api-surface.md), and [ADR-0001](../adr/0001-adapter-authentication-strategy.md).

Ether's kind resolver SDK exposes `debrid_check` through `ResolveSources` and reports cached status for info hashes. Cache ranking is not a filter, and the acquisition policy is the owner's `Debrid.CachedOnly` setting, which the plugin reflects rather than duplicates. For raw ROMs, v1 will fetch to temporary storage and verify the complete file before serving, accepting slower startup to avoid exposing unverified bytes. Details are in [matching.md](matching.md) and [sources.md](sources.md).

The current target is Grout `v5.4.1.0` with RomM `5.4.1`, pinned from the stable release and updater map checked on 2026-11-12. This is a target, not an integration test result. Grout's runtime connection check does not enforce version lockstep; its updater maps an exact normalized `major.minor.patch` heartbeat version to a release. See [romm-api-surface.md](romm-api-surface.md).

## RomM endpoints to implement

Deliver a Grout-focused surface in tiers: P0 for connection, catalogue, and ROM retrieval; P1 for library details and common assets; P2 for saves and device-oriented workflows. Exact paths, payloads, and compatibility requirements must be checked against the [RomM API](https://github.com/rommapp/romm) and [Grout](https://github.com/rommapp/grout) source before implementation. The proposed endpoint inventory is in [romm-api-surface.md](romm-api-surface.md).

## Matching strategy

Operators configure providers at runtime and are responsible for provider use. Content comes from **plugin providers first, then Ether's own indexer/debrid surface**, ranked in [sources.md](sources.md); local files are deferred for a verified runtime reason. Providers are **separate units behind a contract** ([providers.md](providers.md), [ADR-0002](../adr/0002-provider-agnosticism.md)): this repository ships one general-purpose implementation and names no other source, and it carries per-source discovery knowledge inside each provider rather than in the core. The interface separates `search`, `describe`, `cache_check`, and `resolve`. Debrid candidates require a positive cache check before hash verification, while direct-download providers return `not_applicable` and must fetch to temporary storage and pass full DAT verification before serving. Within any provider, a source that stores content directly is preferred over a wrapper. Do not silently acquire uncached debrid items and never serve a candidate before verification.

## BIOS strategy

Treat the [retrobios RomM pack](https://github.com/Abdess/retrobios) as the BIOS source and use its `database.json` as a verification manifest (the earlier draft said `known_bios_files.json`, which does not exist upstream — see [bios.md](bios.md)). Fetch lazily by platform and retain verified files in a permanent content-addressed cache. A per-platform budget is required rather than one global figure: measured at `v2026.11.11`, the Nintendo DSi entry alone is 2.15 GB because a NAND image ships once per region. See [bios.md](bios.md).

## Phases 0–4

- [x] **Phase 0 — Foundation:** repository skeleton, SDK choice and contract verification, validated JSON manifest, documented adapter contract, and a settled adapter-auth decision.
- [~] **Phase 1 — Catalogue and adapter MVP:** P0 endpoints, catalogue, saves and device pairing are built and driven by Grout's own client; what remains is a run against a real Ether listener, and populating Ether's item store so the declared kind is not empty ([phases.md](phases.md#adopting-ether-v0310)).
- [~] **Phase 2 — Matching:** DAT ingestion, verification, assembly and the provider contract are built and exercised at scale; manual match selection, a catalogue store and the scheduler remain.
- [ ] **Phase 3 — BIOS (independent proof of concept):** verified manifest ingestion, lazy per-platform fetch, and bounded permanent cache.
- [ ] **Phase 4 — Client workflows:** save sync, device pairing, `.m3u`, box art, and setup wizard.

Detailed tasks and phase acceptance criteria are in [phases.md](phases.md).

## Open questions

- **Ether's item store is empty.** The manifest declares `catalog_provider`, `kind_resolver` and a `platform → game` kind, and `plugin.py` implements only the frontend adapter. The adapter serves its own SQLite catalogue, so users see content, but the native library has no items: its facets count nothing and library rules hide nothing. Populating it is the next build, and the open question inside that is whether the store becomes the source of truth or stays a projection of SQLite ([ADR-0005](../adr/0005-adopt-ether-v0.3.10.md)).

  **Checked 2026-11-16: this cannot be fixed by deleting a line.** `scripts/check_manifest.py`
  enforces the coherence — *"a content plugin needs catalog_provider or
  kind_resolver"*, and *"contributes.mediaKinds: needs the catalog_provider or
  kind_resolver capability"*. So a plugin that declares a library must declare a way
  to resolve its items. The two honest options are:

  | Option | Cost | What it removes |
  | --- | --- | --- |
  | **Implement it** — upsert items and answer `/ether/v1/kinds/…/resolve` in `plugin.py` | A build phase | Nothing; makes the existing declaration true |
  | **Reclassify** — drop `kind: content`, `contributes.mediaKinds` and both capabilities, leaving only `frontend_adapter` | One manifest edit | The native library, entirely: RomM users keep everything, but Ether's console shows no library |

  Neither is a refactor, which is why this stays an open question rather than a fix.
  What is *not* acceptable is the current state persisting silently: Ether will call
  `/ether/v1/kinds/…/resolve` on this plugin and reach no handler, so a title that the
  RomM adapter serves fine would fail to play through the native library — with an
  error that blames the source rather than the missing route.

  And pointedly: the hosted build **does** implement `kind_resolver` and **does** upsert
  items (`intake/publish.ts`), so this gap is the Python build's alone. **Neither build
  implements `catalog_provider`** — no `/catalog/` route exists in either — so that
  capability is overstated in both manifests. That one has no coherence rule forcing it;
  it is simply declared and absent.
- **DAT ingestion is the blocker for Phase 2.** Verification is the acceptance criterion everywhere, and the design is in [dat.md](dat.md): stream the Logiqx XML, store normalized ROM records with provenance, and look up by hash first and title+size second.
- **Where does game metadata come from?** Ether enumerates TMDB with owner filters; the equivalent is a DAT universe enriched from IGDB ([catalogue.md](catalogue.md)). IGDB has no free bulk export and its rate limit is 4 req/s, so enrichment is budgeted, cached, and refreshed on demand.
- **`permissions.sources: "search"` is not declared yet**, so Ether's indexer/debrid surface is unreachable. One manifest line, but it decides whether that path exists at all.
- `indexer_search` passes **only a title**, so ROM candidates come back as plain title searches. Can their release naming be parsed without inventing a scheme?
- **Local files are deferred because the folder API is hosted-only.** This plugin is a remote sidecar, and `FoldersList`/`FoldersStat` refuse to serve it. Going hosted, mounting a path instead, or splitting runtimes is a decision, not a detail. See [sources.md](sources.md). Both services that would change it shipped in v0.3.10 and are still unreachable from a sidecar, so the decision is unchanged; it is also no longer blocked on size, since background hashing jobs have no ceiling ([contract](upstream-contract-history.md#01--foldershash)).
- **Six upstream requests shipped in Ether v0.3.10**, and the consequences are decided in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md): facets for year and rating, owner filtering delegated for four fields, `unavailable` deliberately unused, runtime unchanged, checker split. Their verified shapes are in [the upstream contract](upstream-contract-history.md). The plan change that matters most is not one of the six: the native kind store is still empty, and filling it is now the next build ([phases.md](phases.md)).
- **A second pin is open and it is not a release.** Six further requests filed 2026-11-14 ([07](../upstream/07-multicall-jobs.md)–[12](../upstream/12-release-source-non-video.md)) are answered in the v0.3.11 release branch, **with no tag carrying them**. Two of them remove the reasons a hosted build was argued to be impossible — a download can be cached and digested host-side, and a ZIP member can be read by range — and one changes the manifest: `ether.runtime.limits`, whose `memoryBytes` defaults to 32 MiB and so must be declared. Nothing in shipped code may depend on any of it before a tag exists; the verified shapes and the caveats are in [the upstream contract](upstream-contract-history.md#v0311--the-six-later-requests-verified-in-the-release-branch), and the revised build order is [hosted-plan.md](hosted-plan.md).
- Should providers be declarative descriptors rather than Python modules? The strongest precedent covers 500+ sources with configuration, not code ([provider-landscape.md](provider-landscape.md)).
- `SearchRequest` carries query, platform, and title only. Region and revision are weighted in the matching rubric but cannot be passed to a provider; does that need widening before Phase 2?
- What catalogue store prevents a pull sync from re-describing thousands of files per provider every hour?
- What upstream change to Ether will let a plugin adapter surface receive a console-minted credential, so a remote (non-LAN) client can be supported?
- Can Grout be configured to use a pre-issued token instead of its RomM pairing-token flow? That would make `basic` viable without an upstream change.
- Do any Grout API endpoints require repeated query values? Ether v0.3.9 forwards only the first value for a repeated key.
- Are the 1 MiB adapter request-body cap and hosted-plugin response cap suitable for the planned workflows?
- Which providers, archive types, and DAT sources are available and permitted in the deployment?
- What storage lifecycle and eviction policy apply to transient data versus the permanent BIOS cache?
- What user controls are needed for legal ownership, provider credentials, and manual match selection?
- Which indexer credentials, debrid account, and Grout handheld can be used for live validation?

## Code verification needed before implementation

- Ether findings were rechecked against [`v0.3.9`](https://github.com/braedonsaunders/ether/tree/f1f6a6c93d2967158d4209e8d7abb65724afb6c3) at commit `f1f6a6c93d2967158d4209e8d7abb65724afb6c3`, then against [`v0.3.10`](https://github.com/braedonsaunders/ether/tree/16053c6572ff7c53d4ad5452458e4ec9af6573a4) at `16053c6572ff7c53d4ad5452458e4ec9af6573a4` on 2026-11-14, which is now the pin. The host modules adapter path prefixes, forwards methods and query values, and serves scoped `StreamURL()` tickets with range support. The adapter authenticates before plugin dispatch in one of three modes and does not forward credentials; query maps flatten duplicate values. Manifests are JSON, and since v0.3.10 Ether's own schema describes content kinds, so `manifest.json` is validated against it and then against the cross-field rules in `scripts/check_manifest.py`.
- Grout findings were checked against stable `v5.4.1.0` at [`1484116313cee19d12b92590c2057fa02bc3cba2`](https://github.com/rommapp/grout/tree/1484116313cee19d12b92590c2057fa02bc3cba2); its updater target is RomM `5.4.1`. The P0 flow uses heartbeat/config, pairing/token exchange, platform listing, paginated ROM listing with `with_files` and platform/offset/limit query values, and content download with a `file_ids` query. Grout follows redirects and requires final HTTP 200. This source trace is not a Grout-to-Ether integration test.
- Passed Grout `go test ./romm ./auth ./download -count=1` at `v5.4.1.0`; these package tests validate Grout behavior only, not Ether compatibility.
- Passed Ether `go test ./internal/plugins/frontendadapter ./internal/app -run 'TestProxy|TestMediaHandler|TestAdapter' -count=1`, `go test ./sdk/go -count=1`, and Python `python -m unittest test_kinds.FrontendDispatchTest -v` at v0.3.9. These exercise proxy identity/query forwarding, ticket expiry/range handling, app catalogue/ticket helpers, SDK dispatch methods, and Python query/HEAD behavior. They do not exercise the complete configured public listener path or constitute a Grout-to-running-Ether integration test.
- Grout's `ExchangeToken` at v5.4.1.0 creates a client without an Authorization header. Under `ether_token` or `basic` that request would be refused before plugin dispatch. Under `none_lan` it reaches the plugin and the RomM token Grout stores afterwards is never consulted. `none_lan` is a LAN-only option, so remote clients remain unsupported; Ether's grants are surface-scoped and `internal/admin/connect_apps.go` allows no plugin adapter surface, so no console path can mint the credential a remote client would need. See [ADR-0001](../adr/0001-adapter-authentication-strategy.md).
- Ether v0.3.9 retains a 1 MiB adapter request-body cap and a 10 MiB hosted-plugin response cap; test any upload workflow against these limits. Duplicate query values are reduced to the first value.
- Run a real Grout-to-Ether listener-level integration test for pairing, browse queries, selected-file download, stream ticket/range behavior, and final statuses. No handheld test has been performed.
- Inspect [ROMarr](https://github.com/romarr/romarr) before adopting its two-query search pattern; compare [Gamarr](https://github.com/gamarr/gamarr), [Igir](https://github.com/emmerich/igir), and [AIOStreams](https://github.com/Viren070/AIOStreams) only for relevant matching or catalogue precedents.
- Inspect [retrobios](https://github.com/Abdess/retrobios) to verify pack layout, release cadence, manifest path, hash fields, licensing, and the claim that the manifest is regenerated per release.
- Ether SDK `ResolveSources` supports `debrid_check`; confirm provider behavior, rate limits, and cache freshness before relying on it. Run the required pack-first searches against live indexers before building the full matching abstraction; see [matching.md](matching.md).

## Legal and packaging

The plugin ships no content, keys, or BIOS files; users supply provider accounts and credentials. Document the same owner-responsibility stance as Ether's [LEGAL.md](https://github.com/braedonsaunders/ether/blob/f1f6a6c93d2967158d4209e8d7abb65724afb6c3/LEGAL.md). README reflects that scope. A GitHub repository description is separate repository metadata and still needs updating to match the no-content/no-keys stance.

## Sequencing notes

- Validate real pack searches before designing a broad query abstraction. Live credentials and a handheld were not available during this verification pass.
- Add per-provider scheduling and backoff before expanding concurrent searches or acquisitions; provider quotas remain to be checked.
- BIOS discovery is an independent proof of concept and can proceed in parallel once its upstream manifest/license and Ether storage contract are confirmed.
- During development, publish the kind through an appropriate generic Ether presentation where possible to use native clients for debugging; set `adapterOnly` only when the Grout boundary is ready.
- Save sync v1 is per `(rom_id, device_id)` file with last-write-wins; omit versioning and conflict-resolution machinery.

## Further reading

- [Architecture and Ether adapter contract](architecture.md)
- [Content sources](sources.md)
- [End-to-end request flow](request-flow.md)
- [Proposed RomM API surface](romm-api-surface.md)
- [Matching interfaces](interfaces.md)
- [Titles and sets](titles.md)
- [Catalogue and metadata](catalogue.md)
- [Filters and the UI](filters.md)
- [Platform mapping](platforms.md)
- [Source delegation](source-delegation.md)
- [Content serving](content-serving.md)
- [Keeping DATs current](dat-sources.md)
- [How authenticity gets checked](authenticity.md)
- [The pipeline, end to end](pipeline.md)
- [Time to play, measured](time-to-play.md)
- [Multi-file and playlists](multi-file.md)
- [Assembly design](assembly.md)
- [Acceptance fixtures](fixtures.md)
- [Matching pipeline](matching.md)
- [DAT ingestion](dat.md)
- [Error contract](errors.md)
- [Provider contract](providers.md)
- [Provider landscape](provider-landscape.md)
- [BIOS handling](bios.md)
- [Phases and acceptance criteria](phases.md)
- [Upstream requests to Ether, and the contract each one resulted in](upstream-contract-history.md)
- [ADR-0001: adapter authentication strategy](../adr/0001-adapter-authentication-strategy.md)
- [ADR-0002: providers are separate units](../adr/0002-provider-agnosticism.md)
- [ADR-0003: runtime is a remote sidecar](../adr/0003-runtime-remote-sidecar.md)
