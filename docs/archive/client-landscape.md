# Which other clients could this support

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The plugin declares one `frontendAdapter` (`romm`, `pathPrefix: /romm`) and its
`clients` list names exactly one app: Grout. This page asks what it would take to
answer a second client, and which second clients are worth the work.

It is a scope comparison, not a plan. Nothing here is implemented. One of the two
questions that decide it has been answered at the pin: Ether **does** publish plugin
kinds to WebDAV, and the result is not usable for a two-level kind (see
[what the pin says](#what-the-pin-says-about-webdav-and-silo)). The other, whether
the item store scales, is still unmeasured.

## Two ways a client arrives

A client can attach in one of two shapes, and their costs differ by an order of
magnitude:

| Route | What the plugin writes | What gates it |
|---|---|---|
| Another **RomM-API client** | More routes, or more fields on existing ones, in the same adapter | That client's own route inventory |
| Another **protocol** — Plex, Jellyfin/Emby, Stremio, silo, WebDAV | Declarative: `present.adapterOnly` plus presentation keys | Ether's item store, which is empty today |

The second row is the important one. `present.adapterOnly` only suppresses the
Plex, Jellyfin and Stremio presentations; the console renders plugin libraries
either way. Ether's **item store** is what all of them read, and nothing upserts to
it yet — that is step 6 of [hosted-plan.md](hosted-plan.md), deliberately deferred
and unmeasured at 126,629 games under 92 platform containers. A protocol client
added today would browse an empty shelf.

## Candidates

| Candidate | Marginal cost | Realistic | Sensible |
|---|---|---|---|
| Another RomM-API client — Argosy is already named as one in [provider-landscape.md](provider-landscape.md), RomM's own web UI is the large one | Inventory its routes; add the missing subset and payload fields. Same adapter, same verification, same `none_lan` auth. Argosy's inventory is below and it is not small | High, but client-dependent | Yes, if validated against client source the way Grout was |
| Newer Grout, or a newer RomM version it targets | Not a new client, but the maintenance axis that never goes away | Certain | Yes, unavoidable |
| Plex game/library client, Jellyfin/Emby clients, Stremio | Declarative in the plugin; the expensive part is Ether's | Low until the item store exists | Mixed. These are video ecosystems; a ROM appears as a file to download, not a game to launch |
| `silo`, Ether's own app family | Declarative: `present.silo.type` takes any label | Low until the item store exists | Yes, and the first protocol surface worth doing: first-party clients with Android, Apple and Apple TV conformance profiles |
| WebDAV (a file share the device mounts) | Verified at the pin: **the plugin cannot declare it into usefulness** | Ruled out for this kind shape | No. See [what the pin says](#what-the-pin-says-about-webdav-and-silo) |
| OPDS (`protocolHint` permits it) | A small Atom or JSON catalogue with acquisition links | Medium; cheap to build | Weak. Reader apps browse and download; nothing launches a game |
| A RomM passthrough, or RomM's admin surface | Most of what this repository refuses to be | — | No; [romm-delegation.md](romm-delegation.md) argues this already |

### Remote clients are not on this list

Every candidate above is equally blocked off-LAN. Ether's grants are surface-scoped,
a plugin adapter's surface is `plugin:<pluginID>:<adapterKey>`, and
`internal/admin/connect_apps.go` mints only for a fixed allowlist, so no console path
issues a credential a remote client could present. Adding a client does not move
that; only the upstream change in [ADR-0001](../adr/0001-adapter-authentication-strategy.md)
does, and it unblocks all of them at once.

## Another RomM client: measurable, not necessarily small

Grout's surface is 30 routes, recorded in [romm-api-surface.md](romm-api-surface.md),
and the adapter answers the P0 set plus saves and devices. A second client of the
same API reuses every part of that: catalogue read, DAT identity, verification,
ticket-minted media, `none_lan` auth.

What it costs is the delta, and the delta is knowable before writing code. Read the
client's own source at a pinned commit, list the routes it calls, diff against the
implemented set, and record the answer where this doc can point at it. That is the
method Grout was validated with, and it is the reason the Grout claim is defensible:
a hand-written route list would have missed the pairing flow entirely.

The risk is version drift, and it is not hypothetical. Grout's `Match RomM` reads
`SYSTEM.VERSION` from `/api/heartbeat` and does an exact lookup on
`major.minor.patch`, and feature detection (device pairing, for one) keys off that
string. Supporting two clients therefore means two compatibility matrices, because
each client pins its own RomM release and neither reads the other's notes. The
honest response is per-client recording, never a version bump that covers a gap —
the rule in [romm-api-surface.md](romm-api-surface.md) already says not to spoof a
version to bypass a missing endpoint.

### Argosy, inventoried at `v2.31.0`

`rommapp/argosy-launcher`, tag `v2.31.0`, commit `29e350f` (released 2026-11-10,
the same org that ships Grout). Its whole surface is declared in one Retrofit
interface, `app/src/main/kotlin/com/nendo/argosy/data/remote/romm/RomMApi.kt`: 74
annotated methods, roughly 65 distinct method-and-path pairs. The adapter answers
**17** of them.

| Area | Argosy calls | What we answer |
|---|---|---|
| Connection | `heartbeat`, `client-tokens/exchange`, `auth/device/init`, `auth/device/token`, `users/me`, `permissions/me` | all |
| Catalogue | `platforms`, `platforms/identifiers`, `platforms/{id}`, `roms`, `roms/identifiers`, `roms/{id}` | `platforms`, `roms`, `roms/{id}` |
| Content | `roms/{id}/content/{fileName}` (with `file_ids`), `roms/{fileId}/files/content/{fileName}`, per-file `progress` GET and PUT | the first, with `file_ids` ignored |
| Collections | list, virtual, smart, create, update, delete | none |
| Saves | list by `rom_id`/`platform_id`/`device_id`, get, multipart POST, multipart PUT, bulk delete, content, downloaded, `states` (five routes) | list by `rom_id`/`device_id`, get, JSON upload, content, downloaded |
| Devices | POST, GET, PUT, install `claim` and update | POST, GET, GET/DELETE one |
| Sync | `sync/negotiate`, `sync/sessions/{id}/complete`, list and get sessions | none |
| Activity | `play-sessions` POST/GET, `activity/heartbeat` POST/DELETE | none |
| Library extras | `firmware/{id}/content`, `music/*` (five), `snapshots` (four), `screenshots` (two), `channels` (three), `users/{id}/ra/refresh`, `search/cover`, `roms/{id}/props` | none |

Four findings decide whether it is worth it, and they are all structural rather than
a long tail of endpoints:

1. **`platform_ids` is ignored by our `/api/roms`.** Argosy syncs one platform at a
   time (`buildRomsQueryParams` sends `platform_ids`, `updated_after`, `order_by`,
   `order_dir`, `with_char_index`, `with_filter_values`; we read `limit`, `offset`,
   `search_term`, `platform_slug` and a singular `platform_id`). Without the filter
   the query is the whole catalogue: Argosy pages at 100 (`SYNC_PAGE_SIZE`) and stops
   only on a short page, so one platform's sync becomes about 1,267 requests and
   every platform repeats it. The same silent ignore applies to `platform_id` on
   `/api/saves`, which returns everything rather than that platform's saves.
2. **Saves are multipart, and we parse by shape.** Both `POST /api/saves` and
   `PUT /api/saves/{id}` are `@Multipart` with a `saveFile` part and an optional
   screenshot. Our adapter accepts JSON with base64 or a raw body named in the query,
   and explicitly decides on shape because the content type does not survive the
   hop. **Multipart is now parsed too** (`parseMultipart` in `romm/saves.ts`): it
   claims only a body that starts with a boundary, so the JSON and raw paths are
   untouched, and it works on bytes rather than decoded text because a save is
   arbitrary data — decoding first replaces every invalid sequence with U+FFFD and
   corrupts the file. `rom_id`, `emulator` and `slot` are read from their own text
   parts; the file part wins for the name.
3. **`GET /api/users/me` was `{username}` only — fixed.** Argosy's `RomMUser` needs `id`,
   `enabled` and `role`; its models use Moshi codegen, and the repo's own
   `RomMModelToleranceTest` only proves that keys *with defaults* may be absent. A
   missing non-null field decodes to null or 0, so the failure appears where the
   app reads it, not at parse time. The route now answers `{id, username, enabled,
   role}` and the pairing responses (`access_token` on the device flow, `raw_token`
   on the exchange) carry `id` too, for the same reason. `role: "admin"` is
   truthful rather than decorative: `permissions/me` already answers
   `is_admin: true`, and withholding it here would make the two routes disagree.
4. **The reported version changes which code path it takes.** `heartbeat` is 5.4.1
   and Argosy gates the device API on `MIN_DEVICE_API_VERSION = "4.7.0"`, so it will
   use devices. `PUT /api/devices/{id}` **now updates the row** instead of answering 405 —
   the path id is forced onto the body so an update cannot create or overwrite another
   device. The install routes still fall through to a 404, and it expects the newer
   session-based save sync (`sync/negotiate`) while our saves flow is the older one.
   The negotiate shapes are now **read and recorded** (`docs/upstream/contract.md`,
   "Argosy's save-sync contract"), including the fact that reporting `5.4.1` puts this
   adapter on the negotiate path — a 404 there makes the client log "Server did not
   answer negotiate, retrying later" for ever. The routes are still not implemented:
   the action semantics are a server behaviour with no published spec, and the client's
   own `AGENTS.md` requires live proof for this area.

A minimum-viable Argosy is therefore about ten pieces of work: `platform_ids` and
`updated_after` on the listing, `platforms/identifiers`, `roms/identifiers`,
multipart save upload and update, `PUT /api/devices/{id}`,
`sync/negotiate` plus session completion, and a decision about `permissions/me`.
They are written up as tasks in
[phases.md](phases.md#a-second-client-argosy-minimum-viable).
Collections, activity, music, snapshots and states can stay absent if the app
degrades feature by feature — which is a question about Argosy's error handling, and
has not been read.

The ecosystem is wider than one candidate, which matters for choosing: a GitHub
search finds Argosy (735 stars), Grout (253), `romm-ios-app` (196), RommPS (123),
`chaun14/romm-client` (54), Ludo (45), SwitchRomM (31), RommBrowser (30), RommDeck
(25), RetroVault (23), `vita-romm` (20), `rommulus` (19), `romm-cli` (6) and
`rommlet` (5). A launcher like Argosy carries install, play-session and activity
endpoints that a simple downloader does not, so the rank by stars is not the rank
by cost. Five of them are read below.

### The lighter candidates, and why none of them is cheap either

Four more were read at their release tags. The hypothesis was that a small client
would be a small delta. It is not, and the reason is the same every time.

| Client | Read at | Distinct calls | Auth | Upload shape | Blocking difference |
|---|---|---:|---|---|---|
| `derekprior/rommlet` (3DS) | `main` `b02d352` | 4 (`platforms`, `roms`, `roms/{id}`, `roms/{id}/content`) | HTTP Basic | none: download only | Basic has no issuance path for a plugin surface ([ADR-0001](../adr/0001-adapter-authentication-strategy.md)), and `platform_ids` is ignored |
| `chaun14/romm-client` (desktop) | `main` `3e90c82` | 13 | **Session cookie**: Basic `POST /api/login`, then requires `romm_session` and a CSRF token, and reads the web root `GET /` | multipart `saveFile` + `csrf_token` | The adapter answers no `/api/login`, cannot set a cookie the client will accept, and serves no web root |
| `rommapp/argosy-launcher` | `v2.31.0` `29e350f` | ~65 | pairing code | multipart | as above |
| `patricksmill/romm-cli` | `romm-tui-v1.5.0` `3383973` | 86 path strings, test fixtures included | pairing code | multipart | **fetches `/api/openapi.json`** and also calls `tasks`, `stats`, `notes`, `filters`, `sync/devices/{id}/push-pull` |
| `rommap/ludo` (Decky + desktop) | `main` `d6ae7e4` | 62 path strings | pairing code **and** Basic `POST /api/login` | multipart | collections, virtual/smart, firmware, installs, channels, play sessions |

Two clients were not readable at all: `smurflabs/RommBrowser` at `v1.9` publishes a
packaged Electron build with no source in the tree, and `denkacn/vita-romm` at
`v0.8.1` carries a skeleton client plus a vendored `romm-openapi.json` rather than
the app. A repo whose releases are binaries cannot be inventoried, which is worth
knowing before picking a client to target.

**The cost is set by the auth and upload shapes, not by the route count.** Grout
was tractable because its first call needs no credential (`none_lan` handles it) and
its saves arrive as JSON. `rommlet` is four calls and still blocked, because its
credential model is Basic. `chaun14/romm-client` is thirteen calls and still blocked,
because it wants a session cookie and a CSRF token from a server that has no web
root. Both are smaller problems than Argosy in routes and none of them is smaller in
kind.

One cheap fix is common to every client read here except Grout: **all of them send
`platform_ids`, and our listing reads only the singular `platform_id`.** Answering
the plural is a small change that improves every candidate at once, and it is worth
doing on its own account because a client that asks for one platform's games and
receives the whole catalogue is being lied to, not merely underserved.

## What the pin says about WebDAV and silo

Read at `cd93361` and recorded in
[the upstream contract](upstream-contract-history.md#frontend-presentations-of-plugin-kinds-verified-at-cd93361).
The short version, because it changes two rows above:

- `adapterOnly: true` is what hides the kind from **every** frontend, not just
  Plex, Jellyfin and Stremio.
- WebDAV will publish a kind, but only as `movies` or `tvshows`, and it reads
  `present.plex.base` to decide. Its tree is fixed to `Movies`, `TV` and
  `Collections`, a movie is exactly one `.mkv`, and GET goes through the playback
  planner rather than the kind resolver.
- A two-level `platform → game` kind cannot be shown usefully, and each shape fails
  its own way. `plex.base: "movie"` makes every level a `Movie`, so each platform is
  listed as one `.mkv` and its games never appear. `collectionType: "movies"` with
  the default projection is worse: the view is a movie library while the items are
  `Show`/`Episode`, so the folder filters down to nothing. `tvshows` lists a platform
  as a folder, but a show's children are listed only when they are `Season`, and ours
  are `Episode`s, so that folder is empty. This is a mapping dead end, not a tuning
  problem.
- `silo` accepts any type label, so it is the protocol surface with no mapping
  objection — only the item-store one, which it shares with everything else.

## The expensive unlock: every protocol client at once

The plugin-side work for Plex, Jellyfin, Stremio and Silo is a manifest edit. The
work that is missing lives in Ether: populated items with stable ids, artwork roles,
and enough scale to render. That is one body of work that serves all of them, which
is why these are grouped and why the order matters: build the store once, measure
the console, then decide which presentations to expose.

Two things to hold separate when evaluating them:

- **Browse is the win, play is not.** Plex and Jellyfin clients are built to hand a
  stream to a video player. A verified `.sfc` or `.iso` has no launch path there, so
  the realistic value is discovery and download on a TV or tablet, not a game
  starting. The one path that would have put files on a device that only understands
  a share, WebDAV, is excluded above by its tree shape rather than by intent.
- **The verification claim does not change, but its audience does.** Ether relays
  what the plugin resolved, so a Plex client is served the same verified bytes. What
  it cannot say is "this is the right game for that emulator", because the client
  never asks.

## What is deliberately not here

- **SMB and FTP.** Not Ether surfaces at all, and the plugin cannot bind
  verification to a path it does not serve. An operator can mount a share; that is a
  deployment choice, not a client this plugin supports.
- **Frontends that scrape rather than download** — EmulationStation, Skyscraper and
  the like. They consume local files and metadata, not a catalogue API; the file
  share is their integration point.
- **Anything that needs this plugin to become RomM.** Users, permissions, scanning,
  and the admin UI are the parts [plan.md](plan.md) lists as non-goals, and emulating
  them would put the verification claim behind somebody else's code.

## Order of work

1. Two changes serve every client read here and are worth doing on their own merit:
   answer plural `platform_ids`, and parse multipart save uploads. Doing them makes
   Argosy, `romm-cli` and Ludo block on their remaining routes instead of on a wrong
   answer to a correct request.
2. A second client after that, chosen on auth and save shape rather than stars. None
   of the five read has Grout's combination, so the honest options are to target one
   and accept its surface, or to wait.
3. Nothing else until step 6 is built and measured. `silo`, Plex, Jellyfin and
   Stremio are then manifest edits; WebDAV stays ruled out by its tree shape.
4. OPDS last, and only if a real client asks for it.

## Not verified

- Which RomM version Argosy expects, beyond the one gate that was read
  (`MIN_DEVICE_API_VERSION = "4.7.0"`). No version pin in its docs was checked.
- How Argosy behaves on a 405 or a 404 from a missing route. Whether it degrades
  feature by feature or fails the whole screen decides how much of the missing
  surface above actually has to exist, and that logic was not read.
- `chaun14/romm-client` and `rommap/ludo` were read on `main`, not at a release tag;
  `derekprior/rommlet` publishes no releases at all. The counts are those commits,
  not those products.
- What RomM's own web UI calls beyond the Grout set, and how much of its payload
  shape the adapter already matches.
- What a multi-file game would look like to a protocol client, since none of the
  presentation paths above carries a set of files. WebDAV's one-file-per-title rule
  was verified; the assembly question behind it was not.
- Whether the item store stays usable at 126,629 items. That measurement is the
  go/no-go in [hosted-plan.md](hosted-plan.md) and it has not been run.
