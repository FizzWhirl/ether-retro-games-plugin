# Architecture

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

**Implemented, and one build.** This document was written as a design; the code now exists in
`hosted/` and is the whole plugin ([ADR-0009](../adr/0009-hosted-only.md)). It is kept because the
boundary it describes — what the host provides, what the plugin must not do itself — is still
the reason the code is shaped the way it is. Sentences that read as intentions are history: the
behaviour they describe is in the code and covered by `hosted/test/`.

Findings below were rechecked against Ether `v0.3.9` at `f1f6a6c93d2967158d4209e8d7abb65724afb6c3`
on 2026-11-12, the sections the v0.3.10 release touches against `v0.3.10` at
`16053c6572ff7c53d4ad5452458e4ec9af6573a4` on 2026-11-14, and the whole contract re-read at
`v0.3.11` (`cd93361`) on 2026-11-15 — see
[ADR-0008](../adr/0008-adopt-ether-v0.3.11.md) and [the upstream contract](upstream-contract-history.md).
Grout behavior was checked against `v5.4.1.0` at `1484116313cee19d12b92590c2057fa02bc3cba2`.

**The pin is v0.3.11** (`cd93361`). At v0.3.10, six changes that this document previously listed as pending are now shipped and verified, each recorded in [the upstream contract](upstream-contract-history.md): `folders.hash` (hosted-only, with uncapped background jobs), a `file` playable-source pattern (hosted-only), library rules on plugin libraries (four of our fields), envelope keys as facets, declared-unavailable items (shipped, deliberately unused here), and a manifest schema that covers content kinds. Where the text below still describes v0.3.9 behaviour, it is because that behaviour did not change.

## What Ether provides

The plugin-kind system supports plugin-defined media kinds, library creation and storage, catalogue sync, live search, match persistence, setup validation, resolver source patterns, per-library blob caching, and generic protocol presentations. The `kind-library` example and plugin-kind docs remain the implementation baseline; reuse these host capabilities rather than duplicating them.

Ether also implements the public custom-protocol adapter path and kind-media handler. Source inspection confirms the frontend listener uses the adapter's configured prefix and the app mounts the ticket handler. Focused tests cover internal adapter dispatch and media ticket/range behavior, but no test in this verification pass exercised the complete public listener path with a Grout client.

**The pin is v0.3.11.** All of the above was true in v0.3.9 and is unchanged in v0.3.10; what the release added is recorded in [the upstream contract](upstream-contract-history.md), and what it changes here in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md).

## Adapter boundary

The content kind can declare `present.adapterOnly` and a `frontend_adapter`. The adapter's `pathPrefix` is now supplied as a frontend listener path and routed by Ether when the adapter is enabled. Requests are translated to the plugin route `/ether/v1/frontend/{key}/…`.

The adapter proxy forwards the HTTP method and query values, so GET/POST browse and protocol methods such as PROPFIND, HEAD, PUT, and DELETE can reach the plugin. Query handling is not byte-for-byte: repeated values for a key are flattened to the first value in the plugin request map. Grout's identified P0 query fields are scalar, but repeated-value behavior should be checked for every endpoint that needs it. Inbound adapter request bodies are capped at 1 MiB. Hosted-plugin responses are capped at 10 MiB; media bytes should use the kind-media URL, not a buffered adapter response.

Ether authenticates each adapter request before dispatch, in one of three modes declared by the adapter (`ether_token`, `basic`, `none_lan`). Under the two credential modes Ether resolves the caller's credential, strips it, and passes viewer identity (`X-Ether-Viewer`, name, and visible libraries) to the plugin; the plugin cannot mint or validate Ether credentials. Under `none_lan` Ether instead resolves the viewer from a trusted-LAN classification plus the owner's chosen viewer and reads no credential at all. This project uses `none_lan` for v1, which matches the shape of Grout `v5.4.1.0`'s flow: its `POST /api/client-tokens/exchange` is sent without authentication, and the RomM token it receives is never consulted by the host. Remote (non-LAN) use is not solved by this. Ether's grants are surface-scoped, an adapter's surface id is `plugin:<pluginID>:<adapterKey>`, and `internal/admin/connect_apps.go` only mints for a fixed list of built-in surfaces, so no console path issues a credential a remote client could present. See [ADR-0001](../adr/0001-adapter-authentication-strategy.md).

The adapter owns RomM request/response compatibility and maps ROM requests to Ether resolution. Sources are drawn in a fixed order — verified provider results first, then Ether's own indexer/debrid candidates — documented in [sources.md](sources.md). Local files are deferred because the folder API cannot read bytes, so a hosted scanner could not verify ([ADR-0003](../adr/0003-runtime-remote-sidecar.md)); v0.3.10 shipped both services that would change that, and both remain hosted-only, so a remote sidecar still needs a mounted path ([upstream contract](upstream-contract-history.md#01--foldershash)). `StreamURL()` now mints a short-lived ticket scoped to viewer, item, and adapter; Ether's public `/ether/v1/kind-media/{ticket}` handler rechecks the viewer and item and supports byte ranges. This closes the v0.3.8 missing-route gap at the source level. Verify the whole route and ticket lifecycle with a real Grout request before claiming end-to-end compatibility. Unknown or unavailable results must map to verified RomM-compatible errors.

The inspected content-kind examples use `manifest.json`, `ether.contributes.mediaKinds`, and `frontendAdapters`; the repository's `manifest.json` follows the `kind-library` example. `local-folders` is a traditional source plugin example, while `easydebrid` shows a native `debrid_provider`, not a content-kind cache helper.

Ether also ships `schemas/plugin-manifest.v1.json`, which this repository vendors unmodified from `v0.3.10` under `schemas/`. **Since v0.3.10 it describes content kinds**, so this repository's manifest validates against it with zero errors, and CI runs `scripts/check_manifest.py` in two passes: JSON-Schema validation for structure, then the cross-field rules a schema cannot express (a facet must name an indexed field, a field may not shadow an envelope key, and so on). The hand-written checker no longer re-implements the structural half — that was the drift the schema request existed to remove.

## Content kinds

Proposed hierarchy: `Platform` → `Game`. A platform is a browsable grouping and a game is a resolvable title. The SDK's `levels`, `fields`, and `present` declaration shapes are confirmed; the RomM-facing kind keys and field values below remain proposed and need validation against the client contract.

| Entity | Proposed field keys | Purpose |
|---|---|---|
| Platform | `slug`, `name`, `display_name`, `short_name`, `generation`, `company` | Stable platform identity and client-facing metadata. |
| Game | `name`, `slug`, `platform_slug`, `region`, `revision`, `format`, `size`, `release_date`, `developer`, `publisher`, `summary`, `genres`, `dat_id`, `rom_hashes` | Browse, filter, identify, and resolve a title. |

These are conceptual keys, not confirmed Ether SDK field declarations. Verify required types, indexing/filter support, nullability, and naming rules.

### Artwork roles

Proposed roles are `cover` (front cover), `screenshot` (in-game image), `logo` (title mark), and `background` (fanart/backdrop). Map them to RomM/Grout expectations only after checking both source projects and Ether's art-role contract. Missing art must remain an explicit absence rather than a fabricated asset.

### Hints payload

Resolver hints should carry only compact identity and routing context needed at resolution time, for example:

```json
{
  "platform_slug": "snes",
  "dat": {
    "name": "Super Metroid",
    "size": 3145728,
    "crc32": "d63ed5f8",
    "sha1": "21f3e98df4780ee1c667b84e57d88675c5cdce9f"
  },
  "format": "sfc"
}
```

This is an illustrative payload, not a confirmed DAT record or SDK schema. Validate the example identity before use. Keep serialized hints at or below 16 KiB, avoid credentials and transient provider tokens, and include only fields supported by the verified resolver contract.

## Resolution flow

```text
Grout
  | RomM-compatible catalogue / download request
  v
frontend_adapter (adapterOnly)
  | (Ether v0.3.9 mounts configured pathPrefix when enabled)
  | translate request; resolve catalogue item
  v
Ether Platform -> Game catalogue
  | pass compact DAT/platform/format hints
  v
Ether resolver
  |-- Instant-play: search -> positive debrid cache gate -> verify
  |      cached source (range/container access where supported)
  |
  `-- Configured DDL fallback: search -> full temporary fetch -> verify
         (slower; never an instant-play or cached result)
  |
  v
Ether byte relay
  | (Ether v0.3.9 public kind-media route with scoped ticket)
  | stream requested bytes / verified content
  v
frontend_adapter -> Grout
```

The v0.3.9 source implements the public adapter mount and kind-media route, but no Grout-to-Ether listener-level integration has been run. For development, the kind can also be presented through an existing generic Ether protocol to validate catalogue and resolver behavior. Adapter authentication is settled for LAN deployment by [ADR-0001](../adr/0001-adapter-authentication-strategy.md); test it along with selected source patterns, ticket behavior, ranges, and verification.

An optional direct-download provider is a verified fallback, not an instant-play backend. Providers are separate units behind a contract, so the plugin names no source and ships one general-purpose implementation; selection and use are the operator's responsibility. The contract distinguishes `cache_check: not_applicable` from a positive cache result, and a candidate must pass trusted size/hash verification before serving. A source that stores content directly is preferred over one that wraps it, because a wrapper's checksum does not establish the content's identity. See [matching.md](matching.md) and [providers.md](providers.md).

The SDK does expose a host-mediated cache check: a kind resolver with `permissions.sources: "search"` can call `ResolveSources`/`resolveSources` with `kind: "debrid_check"` and one or more info hashes. Ether checks its configured debrid accounts and returns candidates with `cached` status. This avoids direct provider API implementations for basic cache eligibility; it does not supply provider credentials or guarantee availability will remain unchanged until playback.

Ether's cache-aware ranking adds a score bonus for cached candidates, and its source routing prefers cached torrents only within an equivalent quality group. Neither is the policy: the owner's **`Debrid.CachedOnly`** setting is, and its value is part of the resolver's cache key, so toggling it invalidates cached search results. The plugin therefore reports observed cache status honestly and does not maintain a parallel gate. What it must never do is present `unknown` as `cached` or claim instant play for a candidate it never checked.

Raw ROM verification policy for v1: fetch the complete raw candidate to temporary storage, verify its full expected size/hash, then expose it. This deliberately gives up instant-start streaming for raw files; never begin serving bytes that may later fail hash verification. Container formats may use safe member-level verification before serving the member.

## Operational constraints

- Kind hierarchy: 1–5 levels; this design uses two.
- Resolver hints: at most 16 KiB.
- Live search: approximately 2 seconds budget; favor bounded parallel provider searches and cached catalogue metadata.
- Pull sync: minimum interval of 15 minutes.
- Default cache: 2 GiB per library.
- Ether frontend-adapter request body: 1 MiB maximum; hosted-plugin response body: 10 MiB maximum. Use Ether's stream URL for media.
- Query values are forwarded, but repeated values are reduced to the first value.
- Public adapter mounting and kind-media ticket/range handling are present and unchanged in v0.3.10; full Grout integration is unverified.
- Adapter auth is `none_lan` in v1, so the adapter is LAN-only by design and fails closed when Ether cannot classify the LAN.

The limits above were rechecked against Ether v0.3.10 (`16053c6`) on 2026-11-14 and are unchanged from v0.3.9.
