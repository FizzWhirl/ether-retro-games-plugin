# How Ether's own Games plugin uses content integrations, and what it means for this plugin (2026-12-08)

*A decision document, companion to [2026-12-08-plugin-integrations.md](2026-12-08-plugin-integrations.md)
("the earlier report"). Read-only: no code, manifest or settings changed, nothing installed, no Ether
instance called, the Games plugin's code not run. Games was read at tag **v1.1.2** (`bca93fa`,
`github.com/braedonsaunders/ether-plugin-games`, `MIN_ETHER` 0.3.30); Ether at tag **v0.3.33**
(`ba88bfb`). Paths `games:` are in the Games repository, `ether:` in Ether's, the rest in this one.
Anything not read in source is marked **inferred** or **estimate**.*

## Summary and recommendation

**Stay with enrichment-only.** Games is the right model for a plugin with *several* catalogues that
an owner would really choose between (an encyclopaedic list, licensed homebrew, the owner's own
folders), played in Ether's own client (Vela). This plugin has one catalogue, built from DATs and
served to RomM clients that re-sync on change. Nothing in Games changes the earlier report's
conclusion. Two details of Ether's behaviour sharpen it (see "Corrections to the earlier report").

- **The two plugins coexist without conflict.** Kinds, libraries, catalogue source ids and item
  stores are all per plugin; Games serves Vela (and Plex/Jellyfin as photos), this plugin serves
  RomM clients. They share only the owner's indexers and debrid, and Ether's media cache.
- **Neither can feed the other.** A plugin reads only its own kind items, and `catalog: read` reads
  Ether's film-and-TV catalogue, not another plugin's.
- **What to copy from Games** is in "What Games does better": the enrichment fingerprint that starts one
  refresh pass when a service is switched, the per-service status written by the plugin, a
  verdict-only test that also records health, and the safe reading of secrets that were never saved.
  A local ROM-folders source is a separate feature idea, not part of this decision.

## 1. The manifest (`games:manifest.json`)

| Part | What it declares | Lines |
| --- | --- | --- |
| Kind | `games`, levels `system` (container, role `system`) and `game` (role `game`, **`launchable: true`**, not `playable`) | 56-123 |
| Fields | `system` (indexed), `developer`, `license`, `source`, `players` (indexed int), `genre` (indexed strings), **`catalogueSource`** (indexed string, `fact: false`, `rules: false`), `availability` | 124-171 |
| Library | `name: "Games"`, **`catalogueField: "catalogueSource"`**, `experience: "watch"`, tabs Games / Platforms | 60-80 |
| Present | Plex as `photo`; Jellyfin/Emby as `PhotoAlbum` (system) / `Photo` (game). Not `adapterOnly` | 178-189 |
| Sync, cache, search | `sync.mode: push`; `cache.maxBytes` 2 GiB; `searchCategories` 1000, 4000 | 200-209 |
| Integrations, catalog | `wikidata`, `homebrew-hub`, `nesdev`: all `role: catalog`, **one shared `job: /ether/job/discovery`**, `defaultEnabled: true`, with logos | 232-267 |
| Integration, local | `folders`: `catalog`, `defaultEnabled`, **`local: true`**, no job, no fields | 268-278 |
| Integrations, enrichment | `igdb` (`requiredFields: igdbClientId, igdbClientSecret`, `testRoute: /ether/v1/setup/test-igdb`), `rawg` (`requiredFields: rawgKey`, `testRoute: /ether/v1/setup/test-rawg`); not `defaultEnabled` (they cannot be, having required fields) | 279-307 |
| Schedules | four 15-minute calls: `scheduled-scan`, `scheduled-presentation-refresh`, `scheduled-enrichment`, `scheduled-discovery` | 310-327 |
| Permissions | `folders: read`; `viewers.watch_history: own_items`; network to GitHub release assets, IGDB/Twitch, RAWG, `hh3.gbdev.io`, `query.wikidata.org`; secrets `igdbClientId`, `igdbClientSecret`, `igdbAccessToken`, `rawgKey`; **`sources: acquire`** | 28-51 |
| Capabilities | `catalog_provider`, `ui`, `screens`, `kind_resolver`; no `frontend_adapter` | 9-14 |
| Settings | three secrets (all integration-owned, so they leave the drawer) and `scanInterval` (off / daily / weekly), the only field left in the plugin's own drawer | `games:settings.schema.json:1-39` |

## 2. How it behaves

### The shared discovery job knows what is on

- One route serves all three network catalogues (`games:src/discovery.ts:99-102`). `pending()` keeps
  the services that are **enabled** (`integration.<key>.enabled` from `ether.settings.get()`, read by
  `serviceEnabled`, `games:src/integrations.ts:3-6`) **and due**: not synced in the last 7 days, and
  not attempted in the last 3 minutes unless still loading (`discovery.ts:103-115`). Ether fills the
  enable key on every settings read (`ether:internal/plugins/content_integrations.go:191-209`,
  `host.go:140`), so the plugin's `fallback` is never used.
- Each job slice works on the first pending service only, keeps a per-service cursor in KV
  (`discovery/progress/<key>`), and writes the status card's KV key `integration.<key>.status`
  (`{count, lastSync, health, attemptedAt, failures}`, `integrations.ts:8-17`;
  `discovery.ts:157-186`): `loading` while importing, `ok` with `count` and `lastSync` when done, two
  retries 10 s and 20 s apart, then `error`, and it moves on to the next service.
- **Who starts it.** Ether queues the job when the console browses a library whose sources name an
  enabled catalogue (`content_integrations.go:311-349`). Games also starts it itself: its library page
  and its Vela screens call `requestCatalogue()` (`games:src/plugin.ts:188-198`,
  `games:src/screens.ts:80,93`), which sets `discovery/requested` and returns `{job}` while anything is
  loading; the 15-minute `scheduled-discovery` then answers `{job}` whenever, after that first request,
  a service is due (`discovery.ts:117-131`). So nothing is imported at install; the first look at
  Games starts it, and the schedule keeps the weekly refresh going.
- **Wikidata**: a SPARQL query per supported system (23 systems, `discovery.ts:8-17`), 100 games a
  page ordered by Q-id, one page a second (`:26-53`, `:96`). Each game becomes
  `wikidata-<system>-<Qid>` under `platform-<system>`, with `fields.catalogueSource: "wikidata"`,
  `source: "Wikidata"`, `hints.source: "indexed"` (`:70-83`). When IGDB or RAWG is on, each
  40-title batch is enriched inline (`:67-68`).
- **Homebrew Hub / NESdev**: fixed allow-lists of 38 and 6 slugs (`games:src/homebrew.ts:11-20`),
  each fetched from `hh3.gbdev.io`, kept only with an allow-listed licence, a playable ROM file and a
  developer (`:70-85`); `catalogueSource` is `homebrew-hub` or `nesdev` (`:115`), `hints.romURL`
  points at the ROM.
- **Existing items get the field first.** Before any import, the job pages every stored game once
  and writes a `catalogueSource` worked out from older hints (`recordExistingMembership`,
  `discovery.ts:133-144`, cursor `catalogue/sources/v1`): an in-plugin backfill for the version that
  introduced `catalogueField`. The library page shows "Loading catalogue…" until it is done.

### Turning a catalogue off

Games deletes nothing. A disabled service drops out of `pending()`, so it is no longer refreshed;
its items stay in the store. The only deletion is the folder scan's prune, which touches only the
`rom-` and `platform-` id ranges and skips homebrew and Wikidata items (`games:src/plugin.ts:41-62`).
On Ether's side the library filter reads the library's `sources`, not the enable state
(`ether:internal/pluginitems/visibility.go:180-205`), and the library-sources list still offers a
disabled catalogue (`ether:internal/app/catalogue_sources.go:165-167`), while the picker hides it. So
a disabled catalogue's titles **remain visible** in any library that still selects it. Hiding them
needs the owner to deselect it under *Titles come from*.

### The local `folders` catalogue

- Owner grants folders (`permissions.folders: read`); **Scan ROM folders** on the plugin page, or the
  `scanInterval` schedule (daily/weekly, `plugin.ts:224-230`), runs `/ether/job/scan`
  (`plugin.ts:64-138`): it walks each granted root 24 entries at a time, detects the system from
  folder names and extensions (`systems.ts`), hashes each file with `folders.hash` (SHA-1), or
  `folders.hashStart`/`hashPoll` above 256 MiB (`:105-117`), and upserts
  `rom-<hash of root+path>` with `catalogueSource: "folders"` and `hints.path` (`:127-133`). A final
  pass removes `rom-` items the scan did not see (`:41-62`).
- Being `local`, it is not on the Integrations page at all (no card, no switch;
  `ether:internal/plugins/content_integrations.go:375` refuses its settings route,
  `catalogue_sources.go:166`), only in the library's source list. Games never reads
  `integration.folders.enabled`.

### Enrichment: gated, re-applied, tested

- **Gate**: `serviceEnabled(settings,"igdb"|"rawg")` before any call (`games:src/metadata.ts:108-126`,
  `:153-162`). Ether forces the key off while a required field is empty
  (`content_integrations.go:201-208`).
- **Never-saved secrets**: `ether.secret.get` throws for a secret never saved
  (`ether:internal/plugins/host.go:190`, "secret … is not saved"), so Games wraps it (`saved()`,
  `games:src/enrichment.ts:24-27`; fixed in 1.1.2, `CHANGELOG.md`).
- **Re-application on a switch**: `enrichmentState()` is a string of the enabled services plus a
  one-way fingerprint of their keys (`enrichment.ts:15-36`). The 15-minute `scheduled-enrichment`
  compares it with `enrichment/applied` and, when it differs, runs one pass over every game lacking a
  poster, 10 items a slice (`:40-49`, `:71-117`). Turning a service off starts no pass and removes
  nothing already added.
- **Test routes** (`plugin.ts:199-200`) answer `200 {ok: bool}` after one cheap authenticated call
  (IGDB `platforms` with a fresh Twitch token; RAWG `platforms?page_size=1`), and also write
  `health: ok|error` into the status key (`metadata.ts:164-180`). Ether calls the route with no body
  and passes on only the verdict (`content_integrations.go:385-399`).

## 3. Items, scale, acquisition, launch

- **Model**: two levels, `system` containers `platform-<id>` and `game` leaves, in one kind `games`.
  Three id ranges tell origins apart: `wikidata-…`, `homebrew-…`, `rom-…`; `hints.source` is
  `indexed`, `homebrew` or absent (folder).
- **Scale** (**estimate**, nothing measured): homebrew ≤ 44; folders = the owner's files; Wikidata
  = every Wikidata item with platform (P400) among the 23 systems, unbounded by the plugin. Likely
  tens of thousands, the same order as this plugin's ~110,000 or below it.
- **Acquisition**: Wikidata titles carry no file. On Play, the runtime job searches the owner's
  indexers with `sources.resolve({kind:"indexer_search", mediaKind:"games"})`, checks debrid cache,
  lists release files, and picks a member by title, region and platform; packs and archives are
  inspected; cold torrents may be deferred with a file selector (`games:src/indexed.ts:161-381`).
  `permissions.sources: "acquire"` is what lets the launch resources hand Ether a `release` for
  debrid to fetch (`games:src/runtime.ts:294`; `ether:internal/plugins/host_kinds.go:776-786`). Homebrew
  ROMs are fetched from the Hub; folder ROMs are served from the grant.
- **Launch (Vela)**: the `game` level is `launchable`, so Vela shows Play and calls
  `POST /vela/v0/titles/{id}/launch`; Ether sends `POST /ether/v1/kinds/games/resolve` with
  `{item, clientLaunch: true, titleId}` (`ether:docs/plugin-kinds.md:1932-1948`). Games answers
  pending (a preparation job finds the release and extracts EmulatorJS and the core), then
  `{launch: {descriptor, script, resources, storage, …}}`: a browser player with SRAM, ten state
  slots and resume (`games:src/runtime.ts`, `resolve`). No file is ever handed to a device.
  `README.md:55` puts RomM out of scope.

## 4. Overlap and conflict with this plugin

| Question | Answer |
| --- | --- |
| Install both? | Yes. Different ids, kinds (`games` vs `platform`, `manifest.json:68`) and libraries ("Games" vs "Retro games"). Kind calls are checked against the caller's own manifest (`ether:internal/plugins/host_kinds.go:286-306`), and catalogue source ids embed the plugin id (`ether:internal/core/plugin_catalogue_source.go:6-8`). |
| Same clients? | No. Games has no frontend adapter and serves Vela plus Plex/Jellyfin photo views; this plugin is `adapterOnly` (`manifest.json:123-124`) and serves Argosy and Grout through the RomM adapter. |
| Same folders? | No. This plugin declares no `folders` permission. |
| Shared resources | The owner's indexers and debrid (both search; Games may also acquire), Ether's media cache, and global search, where the same game may show twice. Both run 15-minute schedules. Indexer load on Play is per play, not per catalogue. **Inferred**: no contention beyond that. |
| Integrations page | Games' three catalogue cards and two Metadata cards; this plugin's plain "Retro games" card stays (and, once adopted, three Metadata cards). No clash. |
| Could ours read theirs? | **No.** `kinds.items` is scoped to the calling plugin (`ether:internal/plugins/host_kinds.go:494-513`, backend called with `h.plugin`). `catalog: read` (which we hold, `manifest.json:54`) reaches only Ether's film-and-TV catalogue: `CatalogSearch` searches movies and shows, `CatalogGet` returns TMDB/IMDb ids (`ether:internal/app/plugins.go:212-249`). |
| Could theirs feed us, or we them? | Only by duplicating work: their Wikidata list has no checksums, so it could not drive our DAT-verified catalogue; our DAT catalogue is not exposed to them. |

### What Games does better, worth copying

1. **An enrichment fingerprint** (`enrichment.ts:29-49`): when the set of enabled services changes, run
   one pass. For us: fold the three switches into the publish fingerprint (as the earlier report
   proposes for `ART_SOURCE`), so a toggle republishes once and only then.
2. **Status written by the plugin**: `{count, lastSync, health}` per service, merged with diagnostics
   in the same ≤ 1 KiB key (`integrations.ts:15-17`).
3. **A test that also records health** (`metadata.ts:178`), so the card's badge matches the last test.
4. **Read secrets defensively**: a never-saved secret throws (`host.go:190`). Our `archiveOrgPassword`
   reads should be checked for the same.
5. **Owner ROM folders** as a source: hashing through `folders.hash`/`hashStart` makes a verified
   local library possible in the hosted runtime (the reason it was deferred, `docs/archive/sources.md:61`,
   was the Python sidecar). A separate idea for after v1; not part of this decision.

What we do that Games does not, and should not lose: checksum-verified catalogue, served files
proven by SHA-1, a device-facing API whose deletions purge devices.

## 5. Recommendation: enrichment-only

| | Enrichment only (recommended) | Full: catalogues + `catalogueField` |
| --- | --- | --- |
| What the owner sees | LaunchBox, OpenVGDB and libretro box art under *Metadata*, each with a switch and status; the "Retro games" card unchanged | Named catalogue card(s) with "N titles", a *Titles come from* choice |
| Install / first run | Unchanged | Unchanged, but the job runs only from a **console** browse of the library (one caller, `ether:internal/app/libraries_console.go:1077`); our library is `adapterOnly` and our 15-minute `maintain` already does this work |
| Update of an existing install | No item rewrite. Three new KV status keys | Every one of ~110,000 items rewritten for the new field; on the next library upsert Ether sets the library's sources to the default-on catalogues (`ether:internal/plugins/adapters/kindcatalog.go:261-273`), so unrepublished games are **hidden on devices** through `kinds.visible` until republished; Grout's purge reads that as deletions |
| Argosy | Unaffected by the declaration. **A switch toggle** republishes the affected fields; libretro art off/on touches nearly every game, so Argosy's next changes pass re-reads most of the library | Every `updated_at` moves: Argosy's changes pass re-reads the whole library once (`docs/client-landscape.md`, "The changes pass") |
| Every listing | Passive policy as today | Non-passive policy on every `kinds.visible` batch (`ether:internal/pluginitems/visibility.go:177-205`); unmeasured cost on 110,000 games |
| The switch | Clear: stop one metadata pass | No safe meaning for a sole catalogue; turning it off deletes and hides nothing (§2), so it only stops refreshes |
| Effort | 1–1.5 days after the pin move (earlier report) | 3–4 days plus a full republish and filter timing |

Full adoption becomes worth it only if the plugin offers catalogues an owner would really pick between
(e.g. separate cartridge, disc and arcade DAT families, or owner ROM folders as a `local` catalogue),
and then Games' pattern is the one to follow: one shared job, per-service cursor and status, an
in-plugin field backfill before anything else, and the field published one release before
`catalogueField` is declared.

**At the pin move to v0.3.33** (status "Next" item 4):
1. Re-verify the integration contract at v0.3.33 into `docs/upstream/contract.md` (this report's
   citations are at v0.3.33 and can seed it).
2. Declare the three keyless enrichment entries (earlier report's draft, `mediaKinds: ["platform"]`),
   gate each pass on `integration.<key>.enabled`, fold the switches into the publish fingerprint,
   write `integration.<key>.status`, add `kv-doc-baseline.txt` lines, an ADR, and `docs/operating.md`.
3. Warn in the changelog that turning libretro art or LaunchBox off republishes and makes Argosy
   re-read the affected games.
4. Do not add `catalogueField`, a `catalog` integration or the IA account integration.

## Corrections to the earlier report

- **Browse re-queues a catalogue job only once.** `PrepareLibraryCatalogues` skips a job whose last
  run ended `done`, for as long as Ether holds that job's record (in memory, up to 16 a plugin, oldest
  evicted, cleared on restart; `ether:internal/plugins/content_integrations.go:333-336`,
  `action_jobs.go:30`, `:205`). It re-queues only after a failure more than a minute old. The
  earlier report described a one-minute back-off and no re-queue while running. Effect: a `job` gives
  a first import, not a refresh; Games keeps its weekly refresh on its own schedule, and so would we.
- **Line numbers moved at v0.3.33**: the sole caller of `PrepareLibraryCatalogues` is now
  `libraries_console.go:1077` (was 1054-1057 at v0.3.32), and it runs only for the first page of an
  unfiltered browse (`cursor` and `ruleVisibility` empty, `:1075-1076`). `PrepareLibraryCatalogues` is
  `content_integrations.go:311-349`; the test handler `:385-399`; the library-source rules in
  `catalogue_sources.go:158-171`. No substance changed.
- No claim of the earlier report is contradicted by Games: Games turns nothing off by deleting, uses
  `local` only for owner folders, and pays the `catalogueField` rewrite with its own backfill.
