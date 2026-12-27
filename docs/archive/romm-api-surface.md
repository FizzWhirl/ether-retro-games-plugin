# RomM API surface

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

This is a Grout-focused inventory, not a verified RomM OpenAPI contract. Paths below are taken from Grout `v5.4.1.0` at `1484116313cee19d12b92590c2057fa02bc3cba2`; payloads and server-side behavior still need confirmation against the [RomM source](https://github.com/rommapp/romm) and an end-to-end Grout run. P0 is the smallest useful browsing/download flow; P1 improves library completeness; P2 covers extended client workflows.

## P0 — Connection, catalogue, and downloads

| Endpoint | Purpose | Priority | Notes |
|---|---|---:|---|
| `GET /api/heartbeat` | Validate connection and read `SYSTEM.VERSION` | P0 | Grout checks HTTP success; version also drives feature detection. |
| `GET /api/config` | Read server feature/configuration data | P0 | Grout source declares this route; verify which fields the selected flow requires. |
| `POST /api/client-tokens/exchange` | Exchange a pairing code for a client token | P0 | This is the current Grout code flow, not `POST /api/token`. |
| `POST /api/auth/device/init` and `/api/auth/device/token` | Device pairing flow | P0 | Grout uses these for device authorization; support is version-dependent. |
| `GET /api/platforms` | List platforms | P0 | Supports an `updated_after` query. |
| `GET /api/roms` | Browse/search games | P0 | Query includes pagination, filters, and `with_files`; Grout expects a paginated `{items,total,limit,offset}` response. |
| `GET /api/roms/{id}` and `/api/roms/by-hash` | Fetch game details or identify by checksum | P0 | Hash lookup takes CRC32/MD5/SHA-1 query fields. |
| `GET /api/roms/{id}/content/{filename}` | Download a selected ROM file | P0 | Grout constructs this content URL; multi-file selection adds `file_ids` query. Confirm range/redirect behavior. |

## P1 — Library detail and assets

| Endpoint | Purpose | Priority | Notes |
|---|---|---:|---|
| `GET /assets/romm/resources/{path}` | Retrieve covers and other RomM resources | P1 | Grout resolves RomM resource paths against this asset prefix; confirm path normalization and required content types. |
| `GET /api/collections` | List collections | P1 | Confirm Grout dependency and RomM collection semantics. |
| `GET /api/collections/{id}/roms` | Browse collection contents | P1 | Verify actual route, filters, and pagination. |
| `GET /api/roms/{id}/siblings` | List related editions/regions | P1 | Implement only if the client requires it. |

## P2 — Sync and device workflows

| Endpoint | Purpose | Priority | Notes |
|---|---|---:|---|
| `GET /api/saves` | List save files | P2 | Confirm ownership, platform, and device scoping. |
| `POST /api/saves` | Upload or register a save | P2 | Verify multipart/body format, conflict handling, and limits. |
| `GET /api/saves/{id}/download` | Download a save | P2 | Confirm naming and authorization behavior. |
| `GET /api/devices` | List paired devices | P2 | Implement after verifying Grout pairing flow. |
| `POST /api/devices` | Register a device | P2 | Grout calls this as part of device workflows. |
| `PUT /api/devices/{id}` and `DELETE /api/devices/{id}` | Update or remove a device | P2 | Ether v0.3.9 forwards arbitrary methods; validate these workflows through the plugin. |
| `GET /api/roms/{id}/download?format=m3u` | Provide a multi-disc playlist | P2 | Provisional representation; verify RomM/Grout behavior and disc ordering. |

## Second client: Argosy

[Argosy](https://github.com/rommapp/argosy-launcher) is the RomM project's native Android
launcher, so "support" means its Retrofit interface. Read from
`app/src/main/kotlin/com/nendo/argosy/data/remote/romm/RomMApi.kt` on 2026-11-16.

Its **hard-required** DTO fields are small — `id`, `slug`, `name`, `rom_count` on a platform;
`id`, `platform_id`, `platform_slug`, `name` on a rom — and this adapter already produced all of
them, so browse and launch worked against the endpoint surface as it stood. Three routes were
missing and are now served:

| Endpoint | Why it is load-bearing |
|---|---|
| `GET /api/permissions/me` | **Without it, the device never deletes anything.** `RomMVisibilityService` maps a failed call to `Unavailable` and withholds every deletion, because an empty hidden set would read as "nothing is hidden" and license deleting a library that was merely unreachable. That is the right default for a server it cannot ask — and it means a 404 here silently defeats the 1G1R setting, which works by *not* publishing variants. |
| `GET /api/roms/identifiers` | The list the client diffs to decide what to remove. Served from the **published records**, not the catalogue, because those differ once 1G1R is on; a variant the server stopped publishing must be absent here or it is kept for ever. One KV read per platform, where paging the catalogue would be a request per 500 games. **A platform with no published record contributes its whole index**, because identifiers is a delete list: leaving a platform out removes every title on it. That is the same rule `/api/roms` applies, so the two cannot disagree — measured live, `snes` had 3,677 items and no record while its publish was being retried. |
| `GET /api/platforms/identifiers` | The platform listing's ids, sorted. |

Deliberately not answered: the streaming, collections, states, screenshots, music, play-session
and sync-session families. Argosy degrades on each without breaking the browse or launch path, and
every one is a larger change than an endpoint rather than a gap that hides a defect.

## Compatibility note

Grout's README says the required RomM version matches the first three components of the Grout version; the fourth component is for Grout-specific patches. Its `Match RomM` updater separately reads `SYSTEM.VERSION` from `/api/heartbeat`, parses one to four numeric components (optional leading `v`, with a prerelease suffix accepted), reduces that to `major.minor.patch`, and does an exact lookup in `versions.json`'s `romm` map. This is not a starts-with string check. Grout's connection validation itself checks the heartbeat endpoint's HTTP success; it does not reject a server solely for a version mismatch. The heartbeat version also controls feature detection such as device pairing.

Pinned v1 target: Grout `v5.4.1.0` with RomM `5.4.1` (current stable target as checked 2026-11-12; the Grout updater map maps `5.4.1` to `v5.4.1.0`). This is a compatibility target, not a claim that the facade has been tested. Report `5.4.1` only if the implementation actually provides the target API behavior; do not spoof the version to bypass missing endpoints or auth requirements.

## Ether adapter findings

Findings were checked against Ether v0.3.9 at commit [`f1f6a6c93d2967158d4209e8d7abb65724afb6c3`](https://github.com/braedonsaunders/ether/tree/f1f6a6c93d2967158d4209e8d7abb65724afb6c3) and Grout v5.4.1.0 at commit [`1484116313cee19d12b92590c2057fa02bc3cba2`](https://github.com/rommapp/grout/tree/1484116313cee19d12b92590c2057fa02bc3cba2), then rechecked against Ether v0.3.10 at `16053c6572ff7c53d4ad5452458e4ec9af6573a4` on 2026-11-14, which is now the pin. Nothing in this section changed; the adapter proxy, ticket handler and transport caps are the same.

Ether closes the previously identified host-routing and streaming gaps:

- The enabled adapter advertises its configured `pathPrefix` to the frontend listener.
- The proxy forwards the HTTP method and query values to the plugin, including methods beyond GET/POST. Repeated query values are flattened to the first value, so this is not byte-for-byte preservation of the raw query string.
- `StreamURL()` produces a short-lived, scoped ticket served by Ether at `/ether/v1/kind-media/{ticket}`. The handler rechecks the viewer/item and supports byte ranges.
- Ether authenticates the viewer before dispatch and supplies viewer identity headers without forwarding the Ether credential. Adapter modes include Ether-token, Basic, and trusted-LAN authentication.

**The authentication model is settled for LAN deployment.** Grout v5.4.1.0's `ExchangeToken` posts to `/api/client-tokens/exchange` without an Authorization header, then sends the returned RomM token on every later call. Ether's adapter auth runs before plugin dispatch, in one of three modes:

- `ether_token` and `basic` would refuse the unauthenticated exchange before the plugin sees it.
- `none_lan` resolves the viewer from Ether's trusted-LAN classification plus the owner's chosen viewer and reads no credential, so the exchange reaches the plugin and the later RomM token is simply not consulted.

v1 therefore declares `auth: "none_lan"` and is LAN-only. Remote use is unsupported for now: Ether's grants are surface-scoped, an adapter's surface is `plugin:<pluginID>:<adapterKey>`, and `internal/admin/connect_apps.go` mints credentials only for a fixed list of built-in surfaces, so there is no way for an operator to obtain a credential for this adapter. See [ADR-0001](../adr/0001-adapter-authentication-strategy.md).

Other transport limits to account for:

- Adapter request bodies are capped at 1 MiB. Validate expected upload sizes and body formats before implementing save sync.
- Hosted-plugin response bodies are capped at 10 MiB; ROM bytes must use the Ether kind-media stream path.
- Grout's P0 query fields are scalar in the inspected client, but repeated-value query behavior has not been validated against all endpoints.

Ether v0.3.9 focused adapter proxy/media tests and app catalogue/ticket-helper tests passed, as did Go SDK tests and Python frontend-dispatch tests for arbitrary methods, query propagation, and HEAD behavior. These are unit/package-level checks; the complete configured public listener path was not exercised with Grout. No handheld test was performed.

## The exact routes Grout calls

Read from `romm/endpoints.go` in [Grout](https://github.com/rommapp/grout)
v5.4.1.0. This is the whole surface a client needs, which makes it the checklist
for what an adapter must answer — and the measure of what a RomM passthrough would
have to rewrite.

```go
const (
    endpointHeartbeat = "/api/heartbeat"
    endpointConfig    = "/api/config"

    endpointPlatforms           = "/api/platforms"
    endpointPlatformByID        = "/api/platforms/%d"
    endpointPlatformIdentifiers = "/api/platforms/identifiers"

    endpointRoms           = "/api/roms"
    endpointRomByID        = "/api/roms/%d"
    endpointRomsByHash     = "/api/roms/by-hash"
    endpointRomIdentifiers = "/api/roms/identifiers"

    endpointCollections           = "/api/collections"
    endpointCollectionByID        = "/api/collections/%d"
    endpointSmartCollections      = "/api/collections/smart"
    endpointVirtualCollections    = "/api/collections/virtual"
    endpointCollectionIdentifiers = "/api/collections/identifiers"

    endpointFirmware            = "/api/firmware"
    endpointFirmwareIdentifiers = "/api/firmware/identifiers"

    endpointSaves          = "/api/saves"
    endpointSaveByID       = "/api/saves/%d"
    endpointSaveSummary    = "/api/saves/summary"
    endpointSaveContent    = "/api/saves/%d/content"
    endpointSaveDownloaded = "/api/saves/%d/downloaded"

    endpointDevices    = "/api/devices"
    endpointDeviceByID = "/api/devices/%s"

    endpointSyncNegotiate       = "/api/sync/negotiate"
    endpointSyncSessionComplete = "/api/sync/sessions/%d/complete"

    endpointTokenExchange = "/api/client-tokens/exchange"
    endpointCurrentUser   = "/api/users/me"

    endpointDeviceAuthInit  = "/api/auth/device/init"
    endpointDeviceAuthToken = "/api/auth/device/token"
)
```

Two things follow that are easy to miss:

- **`/api/roms/by-hash` is a client route**, not an internal one. Hash-first
  identification is how the client already thinks, which is why the catalogue can
  be hash-verified rather than title-matched.
- **`path_cover_small`/`path_cover_large` are tried before `url_cover`**
  (`romm/roms.go`, `ArtKindDefault`). A plugin that serves no path covers falls
  through to `url_cover`, which is what [metadata-sources.md](metadata-sources.md)
  makes use of.
