# Delivery phases

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Phase overview is in [plan.md](plan.md). The acceptance criteria below are gates, not claims that the relevant SDK or API behavior is already verified.

## Phase 0 — Foundation

- [x] Create and review the repository skeleton and focused documentation.
- [x] Choose the supported Ether SDK/version after inspecting the [Ether project](https://github.com/braedonsaunders/ether).
- [x] Use Ether v0.3.9's generic plugin-kind catalogue, library, resolver, cache, frontend-adapter, and kind-media contracts rather than reimplementing them.
- [x] Replace the YAML stub with a schema-checked `manifest.json` and a validator (`scripts/check_manifest.py`) wired into CI.
- [x] Document the `adapterOnly` `frontend_adapter` contract and v0.3.9 findings in [architecture.md](architecture.md), including transport limits and the `eth_token`/`basic`/`none_lan` modes.
- [x] Settle the Grout pairing/auth approach for v1 in [ADR-0001](../adr/0001-adapter-authentication-strategy.md): `none_lan`, LAN-only, remote deferred.
- [x] Reverse the source-integration position and record the DDL provider categories, order, and conditions in [providers.md](providers.md).
- [x] Confirm legal and contribution expectations for the [retrobios source](https://github.com/Abdess/retrobios). Answered in Phase 3: the tooling, schemas and generated manifest are MIT, the BIOS files they describe are explicitly unlicensed third-party material, and upstream calls its own redistribution position good-faith and untested in court. So reading the manifest is permitted and bundling content is not.

**Acceptance criteria:** SDK/version decision is recorded with verified source references; `manifest.json` passes Ether's own JSON Schema and the cross-field rules in `scripts/check_manifest.py`; no unverified SDK API is represented as fact. Source review confirms Ether's public adapter mount and ticketed kind-media handler; focused tests cover proxy forwarding and media ticket/range behavior, but not the complete public listener path. Repeated query values, 1 MiB request-body and 10 MiB hosted-response caps are documented. The adapter auth approach is specified before implementation.

## Phase 1 — Catalogue and adapter MVP

- [x] Implement the verified `Platform` → `Game` catalogue mapping.
- [x] Add artwork from libretro-thumbnails: one listing request per platform, no
  credentials, matched on parsed qualifiers ([metadata-sources.md](metadata-sources.md)).
- [x] Add the two extra image types Grout actually renders — gameplay screenshots
  and clear logos — and skip title screens, which Grout defines a getter for but
  never calls.
- [x] Exclude files a dump declares as applications rather than games, on evidence
  only ([catalogue.md](catalogue.md)).
- [x] Add LaunchBox's image index as a second art source: the region of the image
  decides which source wins, so a Japanese cartridge stops showing the American
  box. Game Boy box art 57% → 80%.
- [x] Add text metadata: descriptions, developer, publisher, genres, players,
  rating, ESRB and release date from LaunchBox's local database, matched on the
  same title normalisation the artwork matcher uses, with no credentials
  ([metadata-sources.md](metadata-sources.md)).
- [x] Hide titles that carry too little metadata to recognise, before pagination,
  with the same "measure nothing, hide nothing" guard as the availability gate
  ([catalogue.md](catalogue.md)).
- [ ] Record which provider supplied each field. Every field is currently
  LaunchBox's, so the provenance column has one value; it becomes necessary the
  day a second source arrives.
- [x] Add the availability gate: an item is browsable only when a provider can supply it, or the owner sets `availabilityGate: "badge"` ([ADR-0004](../adr/0004-catalogue-universe-and-availability.md)).
- [x] Build the curated platform mapping table between IGDB platform ids, DAT
  platform names, and client slugs; report a missing mapping instead of guessing
  ([platforms.md](platforms.md), `scripts/check_platforms.py`).
- [x] Ingest a trusted DAT per platform and gate all serving on it ([dat.md](dat.md)). Nothing is served while the DAT is absent; a title-only match never promotes an item. Built and exercised at scale: the setup job ingests all 92 sources in ~320 s, and both gates run before pagination so `total` is the visible count.
- [x] Remove `permissions.folders: "read"` from the manifest. The runtime cannot exercise it, so declaring it misrepresented the plugin ([ADR-0003](../adr/0003-runtime-remote-sidecar.md)).
- [ ] Add `permissions.sources: "search"` to the manifest, then wire `ResolveSources(indexer_search)` and confirm what a title-only search returns for a game title.
- [x] Ingest the catalogue at setup time, behind a wizard step that answers inside
  Ether's 20 s budget and reports per-source progress ([setup.md](setup.md)).
- [x] Implement the confirmed P0 endpoints from [romm-api-surface.md](romm-api-surface.md). All eight are live: heartbeat, `config`, the pairing-code exchange, `auth/device/init` and `auth/device/token`, platforms, a paged/filtered roms listing, detail and by-hash, and the content route. Grout's own client drives every one of them over a real socket.
- [ ] Wire ROM download requests to the Ether resolver and byte relay using documented contracts.
- [x] Serve save sync: devices, saves, content and the sync negotiation
  ([saves.md](saves.md)). Verified through Grout's own client.
- [~] Exercise browsing and one successful ROM retrieval with [Grout](https://github.com/rommapp/grout).
  **Validation is done**: `tools/grout-validation` drives Grout's own
  `romm.Client` (v5.4.1.0) against the adapter over a socket, including a binary
  download hashed against the DAT record. Both fixtures report **0 failures**.
  It found four defects unit tests could not: SQLite connections created on the
  main thread and read on request threads, a double-encoded heartbeat body, and
  `load_providers` handing the resolver a `LoadResult` instead of provider units —
  which crashed every content request in a default build. What remains is a real
  handheld.
  `scripts/validate_client.py` covers everything that can be checked without a
  handheld: the routes, the shapes, paging with no gaps or repeats, by-hash agreeing
  with the listing, and the 501 contract. What remains is the real client's own
  behaviour and the binary body, neither of which a script can substitute for.
- [x] Verify version-string compatibility against the targeted Grout release. Read from the client rather than guessed: `romm.HeartbeatResponse.SupportsDeviceAuth` takes `SYSTEM.VERSION`, strips the `v`, and parses the **major** number — 5 or more turns device authorization on, and that is the only place any version is consulted (there is no updater map and no other feature gate). Reporting `5.4.1` therefore promised a flow the adapter did not have: Grout's login screen opened on "pair with another device", which posts to `/api/auth/device/init`. Both device routes are now implemented and the pairing-code exchange stays, so either path on that screen completes. Verified through Grout's own client: 43 checks, 0 failures.
- [ ] Exercise the connection/auth flow through the configured public `pathPrefix` using the `none_lan` mode from [ADR-0001](../adr/0001-adapter-authentication-strategy.md); confirm the unauthenticated exchange reaches the plugin and that the placeholder token is accepted by the host on later calls. **Adapter half done:** `romm.ExchangeToken` and `InitDeviceAuth`/`PollDeviceToken` both return a token through a real socket, and that token is accepted on later calls, including a token carrying every scope `romm.SyncRequiredScopes` names. The `pathPrefix` half needs a running Ether, which is not part of this repository's test surface.
- [ ] Exercise ROM retrieval through Ether's public kind-media route, including ticket authorization and supported range behavior. **Range half done on the adapter:** a `Range: bytes=0-9` request answers `206` with exactly 10 bytes and a `Content-Range` naming the whole size, so a resumed download behaves. Ticket authorization and the kind-media route are Ether's, and remain untested here.
- [ ] Run a Grout `v5.4.1.0` integration test against the actual Ether listener covering pairing, browse queries, selected-file download, redirect handling, and final response status. **Everything except the transport hop is now covered:** the same harness runs clean against the adapter over a real socket (43 checks, 0 failures) with a genuine two-disc set — pairing both ways, paging, by-hash, a byte-for-byte download, a `206` range, and a multi-file set arriving as a ZIP whose playlist is first at the root. What is still unproven is Ether's hop in front of it.

**Acceptance criteria:** Grout `v5.4.1.0` can complete pairing/authentication through the configured adapter path, enumerate platforms, browse games, and request a ROM through an eligible resolver source. Response, error, auth, stream-ticket, range, redirect, and version behavior match verified client expectations. Ether's route/stream primitives exist and were rechecked in v0.3.10; successful end-to-end Grout behavior remains unverified until this test passes. The adapter is LAN-only in v1 and must not be documented as remotely reachable.

## Phase 2 — Matching

- [ ] Add bounded pack/title discovery for configured sources, with category tolerance.
- [ ] Validate search behavior against test content before generalizing the query abstraction.
- [ ] Add a provider abstraction with bounded parallel search.
- [ ] Define `search`/`cache_check`/`resolve` outcomes, including explicit `not_applicable` cache checks for configured DDL providers.
- [x] Implement the provider contract and registry: separate units, one bundled general provider, operator-named directories, explicit enablement. Verified live for search, metadata hashes, 206 range responses, and transfer integrity.
- [ ] Normalize candidate and file selection so a source that stores content directly is preferred over a wrapper, and a wrapper is never offered as a served source without member verification.
- [x] **DAT ingestion before provider work:** `providers/dat.py` streams the Logiqx XML, stores normalized records with provenance, and indexes by sha1/md5/crc32 and by platform+title+size ([dat.md](dat.md)). 25 offline tests. One transaction per DAT, so a malformed file leaves the previous revision in force, and several DATs can share an index so a disagreement surfaces instead of being resolved by load order.
- [x] Hash-once cache keyed by `(path, size, mtime)` (`providers/hashcache.py`), and DAT-backed identity decisions (`providers/identity.py`): hash identity, evidence, unverified, with a `weak` flag for CRC-only records.
- [x] Verified one real DAT end to end: two dialects (Logiqx **and** clrmamepro), optional sizes, CRC-only records, paging and by-id — see [dat.md](dat.md).
- [x] Exercise the SHA-1 path with a full set: 1,041 NES records, all with SHA-1 and size, 200/200 identity round trips, and a corrupted CRC correctly rejected ([dat.md](dat.md)).
- [x] Multi-file assembly (`providers/assembly.py`): verified parts in, one ZIP with a root playlist out, ZIP64 and STORED, greedy refusal on a bad part ([assembly.md](assembly.md)).
- [x] Expose multi-file sets through the API: group part records into one item with `has_multiple_files` and a stable `fs_name` ([multi-file.md](multi-file.md)). Now verified against a real 92-platform catalogue: **11,733 of 126,629 items have several parts**, but only **3,807 of them are sequential media** — multi-disc, multi-disk or multi-face sets that need an `.m3u`. The other 7,926 are one cartridge stored as several chips, and they are archived *without* a playlist. That distinction was missing: `10-Yard Fight (USA)` is `nes-ty-0 prg.u1` plus `nes-ty-0 chr.u2`, and because neither name carries a disc number the parts fell back to alphabetical order, producing a playlist that opened on the character ROM. `providers.assembly.sequential_media` now requires every part to be numbered (`Disc 1`, `(disk 2 of 3)`, `(face 1a)`, `(Side B)`), and `group_records` orders parts by that number rather than by name, so a ten-part set is no longer sorted as text.
- [x] Binary adapter bodies work, and the ceiling is 10 MiB. The endpoint refuses at 8 MiB with a reason, and the limit applies to bytes returned rather than file size ([content-serving.md](content-serving.md)).
- [ ] Local file support. Both upstream prerequisites **shipped in v0.3.10** ([#447](https://github.com/braedonsaunders/ether/issues/447), [#448](https://github.com/braedonsaunders/ether/issues/448)) but both are hosted-only, so neither changes this runtime: a sidecar still hashes a mounted path itself. See [sources.md](sources.md) and [contract #01](upstream-contract-history.md#01--foldershash). The remaining question is the runtime, not the service.
- [ ] Add a per-provider scheduler and backoff for quotas/429 responses before increasing provider concurrency. Every provider declares its own request delay; there is no global default that is safe for an unknown source.
- [ ] Consider declarative provider descriptors for sources with a uniform listing shape, with code kept for the rest, and version the format with a schema and CI validation ([provider-landscape.md](provider-landscape.md)).
- [x] Adapter catalogue from the DAT index: `/api/platforms`, `/api/roms` (filtered, paged), `/api/roms/by-hash`, and `/api/roms/{id}/content/{filename}` served only after verification ([content-serving.md](content-serving.md)).
- [ ] Add a catalogue store so a pull sync describes a provider item once rather than on every cycle, and take ownership of item ids from the index row ids.
- [ ] Report observed debrid cache status per candidate and defer the acquisition policy to Ether's `Debrid.CachedOnly` setting. Do not duplicate that policy.
- [ ] For instant-play debrid sources, order matching as search → Ether `debrid_check` → report observed cache status → hash-verify survivors → serve. Whether an uncached item may be acquired is the owner's `Debrid.CachedOnly` setting, not a rule reimplemented here.
- [ ] If enabled, add a separate DDL fallback path: search → fetch to temporary storage → verify trusted size/hash → serve; never treat `not_applicable` as a cache hit.
- [x] Ingest versioned DAT data and record provenance. The `dat` table keeps name, version, date, source, `dat_hash`, platform, `ingested_at` and `record_count`, so every record can be traced to the revision that produced it.
- [x] Implement format-aware hash verification and conservative scoring. Parts are re-hashed against their DAT record per algorithm before assembly, and the resolver only returns a candidate whose *declared* evidence is strong, leaving the bytes to be verified before serving.
- [ ] Manual match selection: let an operator choose between competing matches instead of taking the resolver's first strong answer. Not built — the resolver refuses to guess rather than offering a choice, and no route surfaces candidates.
- [ ] **Not now:** an optional indexer fallback through `permissions.sources`. It supplies bytes, not identity — no candidate carries a checksum — so it is a second chance at resolution, worth adding only if measurement shows many DAT titles no provider can resolve ([source-delegation.md](source-delegation.md)).
- [x] ~~**Deferred, not to-do:** Hasheous and ScreenScraper are not used.~~ **Superseded, and the reason matters.** ScreenScraper is still unused. Hasheous is now the DAT source for **17 of the 97 platforms**, because those platforms have no maintained No-Intro, Redump or MAME list of their own — the PS2 is a Redump dump, the NDS a 17,178-game Hasheous set, and the Wii U, Wii, 3DS, PS3, PSP, VIC-20, Xbox, Enterprise and 64DD catalogues come from it entirely. That is exactly the condition the note allowed: "a second one is added only if a platform turns out to have no maintained DAT". Its per-hash lookup remains opt-in (`catalogue.hasheous`) rather than default, at 261–886 ms per ROM.

**Acceptance criteria:** fixtures cover matches, false positives, missing metadata, provider errors, cache misses, `not_applicable`, and unknown provider results; only verified candidates can be automatically selected, and only debrid candidates with positive cache status can use the instant-play path. Candidates are not served before complete verification, a provider failure yields an unresolved candidate rather than a substitute, and a wrapper is not offered as content without member verification. Ambiguous candidates remain unresolved/manual. Live provider and Grout validation remain blocked until suitable credentials, a debrid account, and a handheld are available.

## Phase 3 — BIOS

Built on **RomM's own manifest**, not a mapping table of ours, after the retrobios check showed the pack has no platform field and a loose name match mis-assigned PS2, PS3 and Vita all to `psx`.

- [x] Confirm the [retrobios](https://github.com/Abdess/retrobios) pack and manifest schema and terms. Checked 2026-11-14: there is no `known_bios_files.json` in retrobios — its manifest is `database.json` (28.8 MB, keyed by sha1, five hashes per file, seven prebuilt indexes). Its licence is MIT for the tooling **and the generated manifest**, while the BIOS files it describes are explicitly unlicensed third-party material; upstream calls its own redistribution claim good-faith and untested in court. Ingesting the manifest is permitted and bundling content is not.
- [x] Use the manifest that names the platform. RomM ships `backend/models/fixtures/known_bios_files.json`, keyed `<platform_fs_slug>:<filename>` — the same slug vocabulary this adapter serves. Pinned at tag `5.4.1`, the version the heartbeat reports: 373 entries over 52 slugs after `BIOS_CANONICAL` folds four RomM-only names into ours, giving **45 of 52** covered. Fetched by setup as its last step; a full 92-source run reports `bios: 373 files` in 322 s with the catalogue numbers unchanged.
- [x] Serve the `romm.Firmware` contract so the client's BIOS screen works. `GET /api/firmware?platform_id=`, `/api/firmware/identifiers` and `/api/firmware/{id}/content/{filename}`. Verified through Grout's own client: the `psx` screen offers 21 files and pairs them against `grout/bios`' device tables.
- [x] Verify before trusting. Content is served only after size and hash match the manifest — a verified copy answers `200` with a `sha1:` header, tampered bytes `503`, an unknown id `404`, a mismatched name `404`. Nothing is downloaded by the plugin: BIOS files are third-party software retrobios explicitly does not license, so the bytes come from a directory the operator fills.
- [x] Report the cache budget, per platform rather than globally. The 2–3 GB figure this phase started with was measured and rejected: retrobios' pack is 17.34 GB, and RomM's manifest — the one actually used — is **632 MB across 52 platforms** but wildly uneven, with `ps2` alone at 294 MB and most platforms under 1 MB. One global cap cannot express that, so `budget_report()` applies a 512 MiB per-platform limit plus a 2 GiB ceiling over the sum, names any platform over its own limit, and keeps the two checks separate because neither substitutes for the other. Setup reports it as `373 files, 632 MB`. It is a report rather than an enforcement: this plugin never writes a BIOS file, so there is nothing to evict.
- [x] Report BIOS coverage as missing rather than filling it by search. Seven RomM slugs (`64dd`, `mac`, `xbox`, `doom`, `wolfenstein`, `tvc`, `enterprise`) had no platform here. Five were added with real sources and enriched — LaunchBox names `Microsoft Xbox`, `Nintendo 64DD`, `Apple Mac OS` and `Enterprise`, and libretro publishes art for Xbox and 64DD — giving 3,711 games and **1,925 visible** on a scoped run. `doom` and `wolfenstein` stay out: no DAT exists for either, and an empty platform in the picker is worse than an absent one.

**Acceptance criteria:** a requested platform reports which BIOS files it needs and where they belong; verified content is deduplicated and survives transient cache cleanup; unknown or mismatched content is not marked trusted; missing requirements are reported rather than filled by search. All but the cache budget are met.

## Phase 4 — Client workflows

- [x] Add save upload/download keyed by `rom_id` + `device_id`; use last-write-wins for v1, with no versioning or conflict-resolution protocol. Built, and made **safer than the plan**: there is no blunt last-write-wins. Same hash is a `no_op`, a newer timestamp wins, and different bytes with no clock ordering is reported as a `conflict` rather than a coin flip — a silent overwrite of a save is the one failure a player cannot forgive. Verified through Grout's own client, including `optimistic=false` so a download that never landed is not marked synced.
- [x] Add device pairing with the client's verified authorization and lifecycle rules. Both flows on Grout's login screen complete: the pairing-code exchange and, because the heartbeat reports 5.x, device authorization. Approval is immediate — there is no web UI here and no credential of its own (ADR-0001) — and the issued token echoes the scopes the client asked for. Grout's own `MissingSyncScopes` finds none of its four required scopes absent.
- [x] Add `.m3u` generation for supported multi-disc titles with deterministic disc order. Built in `providers/assembly.py`, and corrected after measuring against a real 126,629-game catalogue: a playlist is written only when every part is numbered media. Of 11,733 multi-part items, **3,807** are sequential (discs, disks, faces, sides) and get a playlist; the other 7,926 are one cartridge stored as a PROG and a CHAR ROM, which were previously emitted as a playlist opening on the character ROM. Part order now comes from the sequence number, not the filename.
- [x] Map box art and other requested assets to verified RomM/Grout expectations. libretro and LaunchBox art go to `url_cover`, with screenshots and logos under `ss_metadata` because Grout joins `merged_screenshots[0]` against the host and an absolute third-party URL there would become `<host>/https://…`.
- [x] Add a setup wizard for connection, provider configuration, and status reporting. A single setup step reports live progress as what a viewer would see — `53,571 of 130,340 games ready to browse from 97 sources` — rather than a completion percentage, and failures are named rather than turned into a success-shaped zero.

**Acceptance criteria:** targeted Grout workflows pass end-to-end tests, authorization is enforced, last-write-wins save behavior is documented and verified, and the wizard reports actionable setup failures without success-shaped fallbacks.

## A second client: Argosy, minimum viable

Not committed scope. The delta is measured in
[client-landscape.md](client-landscape.md#argosy-inventoried-at-v2310): Argosy
declares about 65 calls and the adapter answers 17. These are the tasks if a second
client is pursued, in dependency order. The first two are not Argosy-specific — every
client read except Grout sends plural `platform_ids`, and every one but Grout uploads
saves as multipart — so they are worth doing on their own account, and a client that
asks for one platform and receives the catalogue is being given a wrong answer rather
than an incomplete one.

**Correctness fixes that come first**

- [ ] **Answer plural `platform_ids` on `/api/roms`.** Comma-separated, since Ether
  flattens repeated query keys to the first value. `Catalogue.page` takes a single
  `platformSlug`, so it must widen to a set (or be called per slug and merged) with
  `total` reflecting the filter. An unknown id is an error, not a reason to return
  everything.
- [ ] **Honour `order_by`/`order_dir` or refuse them.** Only id and name ordering can
  be served from the catalogue; anything else must be a named error rather than a
  silently different order. Check Grout's default value before choosing, because a
  400 on a parameter Grout always sends would break the working client.
- [ ] **Decide `updated_after` explicitly.** There is no changed-since notion in a
  DAT snapshot: either answer from a `builtAt` watermark (everything after a rebuild,
  nothing otherwise) or refuse with the reason. Silently ignoring it makes a client's
  incremental sync repeat a full one.
- [ ] **Multipart save upload.** `POST /api/saves` and `PUT /api/saves/{id}` with a
  `saveFile` part and optional screenshot. Our parser decides on body shape because
  the content type does not survive the hop; multipart is a third shape. Confirm what
  Ether forwards for a multipart body first, and re-check the 1 MiB adapter request
  cap against real save sizes before promising it.

**Routes Argosy calls that do not exist yet**

- [ ] `GET /api/platforms/identifiers`, `GET /api/roms/identifiers`,
  `GET /api/platforms/{id}`. These are diffing and detail calls, and they are cheap
  from the catalogue.
- [ ] `PUT /api/devices/{id}`. Argosy takes the device path because the heartbeat
  reports 5.4.1 and it gates on `MIN_DEVICE_API_VERSION = "4.7.0"`; today that call is
  a 405.
- [ ] `GET /api/users/me` with `id`, `enabled` and `role`, and `id` in the pairing
  response. Argosy's models decode missing non-null fields to null or 0, so the
  omission surfaces where the app reads them rather than at parse time. The synthetic
  id must be stable and documented as synthetic.
- [ ] `POST /api/sync/negotiate` and `POST /api/sync/sessions/{id}/complete`, matching
  the conflict rules in [saves.md](saves.md). Argosy expects the session-based flow;
  our hosted build has no `/api/sync/*` at all.
- [ ] Decide `GET /api/permissions/me`: a static permission set for the viewer, or a
  documented 404 if Argosy tolerates it. The answer decides whether admin-only screens
  appear.

**Only if Argosy's multi-file path is needed**

- [ ] `GET /api/roms/{file_id}/files/content/{file_name}`, plus the per-file
  `progress` GET/PUT. These are what a launcher uses to fetch one member of a set and
  to resume.

**Acceptance criteria:** a request for one platform returns only that platform's
games, with `total` equal to that count, asserted over a fixture with two platforms;
a multipart save round-trips through upload and download with the same bytes; a
device `PUT` is idempotent on repeated calls; `/api/users/me` carries every field
Argosy's model declares required; and the remaining routes answer a named error rather
than a 404 for a route that exists in the facade. None of this makes Argosy claimable
until it is driven against the adapter the way Grout was — a route inventory is a
reading, not a run.

## Adopting Ether v0.3.10

All six upstream requests shipped on 2026-11-14 (`16053c6`) and were verified against the tag, not the changelog: [upstream/contract.md](upstream-contract-history.md). The decisions they force are in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md). Work split below by whether it is done, blocking, or waiting on someone else.

**Done as part of this adoption**

- [x] Pin moved to v0.3.10; the findings in [architecture.md](architecture.md) re-checked against `16053c6`.
- [x] `schemas/plugin-manifest.v1.json` re-vendored from the tag. Our manifest validates against it with **zero errors**.
- [x] `scripts/check_manifest.py` split: JSON-Schema validation for structure, and a shrunk checker for the cross-field rules a schema cannot express. CI installs `jsonschema` and fails without it rather than skipping half the check.
- [x] `year` and `rating` added to `browse.facets`, and the checker taught that `year`, `released` and `rating` are legal facets. The `releaseYear`/`userRating` workaround is deleted from the plan, not deferred.
- [x] Owner-level filter plan cut back to four fields: the rules editor recognises `year`, `rating`, `genre` and `language` for us, and **not** `region`, `platformSlug`, `format` or `size`.
- [x] `unavailable` recorded as deliberately unused; the gate stays ours ([ADR-0004](../adr/0004-catalogue-universe-and-availability.md) amended).

**The next build: the kind store is empty**

- [ ] **Populate Ether's item store.** The manifest declares `catalog_provider`, `kind_resolver` and a `platform → game` kind, and `plugin.py` implements only the frontend adapter and the setup test. Nothing upserts, so the declared library is empty in the console: its facets have nothing to count and its rules nothing to hide. This is the same class of defect as a version string promising a flow the adapter did not have, and it is fixed the same way. v0.3.10 makes it cheaper, because owner filtering, year/rating facets and honest unavailability all arrive without plugin-side UI.
- [ ] **Then choose:** does the store become the source of truth the adapter reads, or does SQLite stay authoritative and the store become a projection? Not decided in [ADR-0005](../adr/0005-adopt-ether-v0.3.10.md), and the answer decides how much of `providers/` needs a second write path.
- [ ] Only after that: consider dropping `present.adapterOnly`, once a native presentation exists to fall back to.

**Blocked on something we do not control**

- [x] **Four requests filed 2026-11-14** for a hosted plugin with an on-the-fly
  catalogue, all **answered the same day for v0.3.11 — no tag carries them yet**:
  [07 jobs that span calls](../upstream/07-multicall-jobs.md),
  [08 fetch-to-cache with digests and ranged reads](../upstream/08-large-fetch-and-ranged-blobs.md),
  [09 manifest-declared limits](../upstream/09-manifest-runtime-limits.md),
  [10 host-side archive reads](../upstream/10-archive-read-hosted.md). Verified shapes, and
  the three things the answers left out, are in
  [contract](upstream-contract-history.md#v0311--the-six-later-requests-verified-in-the-release-branch).
  The two that decide the product — 08 for verifying provider content, 10 for reading
  an archive — are answered in full, but nothing may depend on them before they ship.
- [x] **Decide the runtime product before the runtime.** [hosted-runtime.md](hosted-runtime.md)
  measured what a hosted-only plugin could do at v0.3.10: it fit a local-file library
  and a packed hash index (1.0 MiB for 20,347 records), and it could not verify a
  provider download. **That objection is answered** — `http.fetchToCache` returns
  `crc32`/`md5`/`sha1` from the caching pass — so the decision is now "which library"
  rather than "which runtime". The remaining differences are built, not granted: no
  operator-supplied provider modules, and a 22k-line port with no test suite behind it.

- [ ] **The listener-level Grout test** (open in Phase 1). Still the only thing between "the adapter works" and "the plugin works".
- [ ] Re-check on the next Ether release whether `unavailable` gained an owner-side hide, or the rules editor gained a `region`-style key. Either one changes the availability or the filter decision.
- [ ] Decide `region` → `country` only if owners ask for region filtering; the alias is a vocabulary change made to satisfy a UI, and is recorded as an open question in [filters.md](filters.md).

## Building the hosted plugin

Started 2026-11-14. The shape is [hosted-plan.md](hosted-plan.md), the code is
[`hosted/`](../../hosted/README.md), and the blocking requests are answered in
[upstream/](../upstream/README.md).

**All four requests are answered in the v0.3.11 release branch, which has no tag yet.**
Verified shapes and the caveats that change the design are in
[contract](upstream-contract-history.md#v0311--the-six-later-requests-verified-in-the-release-branch).
Until a tag carries them, the shipped code keeps its v0.3.10 fallbacks.

- [x] **Skeleton: the RomM P0 surface in TypeScript.** `handle(request)`, prefix
  handling for both call paths, the nine P0 routes, the item payload, the packed
  index reader and an in-memory host. **198 tests**, no dependencies, no build step
  (Node strips types; Ether bundles the entry itself with esbuild). CI runs them and
  typechecks.
- [x] **Read sources through the host.** `fetchToCache`, 1 MiB ranged reads and
  `archive.open`. The 4 MiB chunker and the guest digester are deleted rather than
  kept alive beside the new path — two ways to get bytes is how the old one survived
  past its reason.
- [x] **Convert Hasheous dumps**, with parity measured against
  `providers/hasheous.py` rather than argued: 539 records over 539 games and
  identical digests on a real Arduboy dump.
- [x] **Declare the runtime limits**, generated from the repository manifest so the
  library cannot differ between runtimes. The heap is asked for by number, because
  the default stays 32 MiB however generous the owner's ceiling.
- [x] **Verify before serve**, in one host call, returning the cached blob so Ether
  serves bytes already proved instead of downloading them again.
- [x] **Publish the items**, batched, with removals computed from what we published
  last — Ether pages items and cannot filter them.
- [x] **Build and refresh**: `/ether/job/build-catalogue` for the owner's first build
  (continuation job, progress, cancellable) and `/ether/sync` on a schedule (one HEAD
  per source, re-ingest only what moved).
- [x] **Resolve**, over one provider: archive.org direct downloads, using the query
  shapes measured in [archive-search.md](archive-search.md). Bounded by the 30 s
  viewer budget: a cached blob is served at once, a small file is verified inline, and
  a larger one is declined with a reason.
- [ ] **The owner's button.** The job exists; the console entry point is a `pages`
  contribution and a ViewSpec, and the ViewSpec dialect is unverified. Not guessing it.
- [ ] **Prefetch for files above the inline limit.** Resolution declines them cleanly,
  so an optical platform is a catalogue entry that cannot be played yet.
- [ ] Run `tools/grout-validation` against `hosted/src/dev-server.ts`. The socket
  half works; the download check needs a stubbed byte source first.
