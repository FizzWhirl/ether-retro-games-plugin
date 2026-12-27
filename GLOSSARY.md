# Glossary

Project vocabulary. Use these terms exactly; several of them are Ether SDK names whose meaning is not the obvious one.

## Ether and plugin system

- **Ether** — the host platform. Owns plugin lifecycle, libraries, catalogue, resolution, caching, and the public listeners.
- **frontend adapter** — a plugin-provided protocol surface that Ether mounts on its own listener and proxies to the plugin. Declared in a manifest under `ether.contributes.frontendAdapters`.
- **`adapterOnly`** — a presentation flag on a content kind meaning the library is not published to Ether's built-in app protocols (Plex, Jellyfin/Emby, Stremio) and is reachable only through the adapter.
- **`pathPrefix`** — the URL prefix Ether serves an adapter under, for example `/romm`. Must be a path below the listener root.
- **auth mode** — one of `ether_token`, `basic`, `none_lan`. This plugin uses `ether_token`: every request but the heartbeat and the pairing paths carries an Ether token a signed-in person approved. See [ADR-0083](docs/adr/0083-pair-through-ether.md).
- **kind** — a plugin-declared media type with its own library. This project declares `kind: "content"`.
- **media kind** — one entry in `ether.contributes.mediaKinds`: a key, a level tree, fields, browse/sync/match settings, and presentation.
- **level** — one tier of a kind's hierarchy. A level may be `container` (browsable parent) or `playable` (resolvable item). A kind may declare 1 to 5 levels; this project uses 2.
- **resolver / kind resolver** — the plugin-side implementation that turns a catalogue item plus hints into playable sources.
- **kind-media URL** — `/romm/.ether-media/{ticket}` (the adapter's mount, Ether v0.4.1-beta.2 on; also served at `/ether/v1/kind-media/{ticket}`), served by Ether for plugin media. The ticket is short-lived, scoped to viewer and item, and the only credential the route needs.
- **ticket** — the scoped token behind a kind-media URL. Minted by `StreamURL()`, not by the plugin's own auth.
- **viewer** — a household member Ether has authenticated. Passed to the plugin as headers (`X-Ether-Viewer`, name, visible libraries); an Ether credential is never forwarded.
- **lane / gateway** — Ether's serving path that relays bytes the plugin resolved. The plugin never buffers media into an adapter response.
- **debrid_check** — the host-mediated cache check (`ResolveSources` with `kind: "debrid_check"`) that returns a `cached` flag per info hash.

## Grout and RomM

- **Grout** — the primary client. Speaks the RomM REST API and is version-pinned to a RomM release.
- **RomM** — the API and retro-library behaviour being emulated.
- **pairing code** — the one-time code a signed-in person makes on Ether's Connect apps and types into the client, exchanged at `POST /api/client-tokens/exchange` (a pairing path) for an Ether token with `frontend.exchangeCode`. The exchange itself carries no credential.
- **device pairing** — the RomM 5.0+ flow where the client shows a code, a signed-in person approves it in Ether (Quick Connect, at `/ether/me` or Connect apps), and the client polls `/api/auth/device/token` until it is handed an Ether token. Its `device_id` is registered on the device's first signed-in request.
- **pairing path** — a route the adapter lists in `pairingPaths`: Ether relays an uncredentialed POST to it under `/.pairing`, with no viewer, and the request may make one pairing call and nothing else.
- **`with_files`** — the Grout query flag that asks `/api/roms` to include each ROM's file list, needed for multi-file selection.
- **paginated envelope** — the `{items, total, limit, offset}` shape Grout expects from list endpoints.

## This plugin

Sources ([ADR-0014](docs/adr/0014-indexers-and-providers.md), [docs/sources.md](docs/sources.md)):

- **source** — somewhere games are found or delivered from: Internet Archive, NoPayStation, Minerva, the r-Roms megathread, and the owner's own indexers set up in Ether. Each has its own toggle. Named in code; the indexers are the only ones the operator supplies, in Ether.
- **your indexers** — the Usenet and torrent indexers set up in Ether, searched for a game on every platform; a release counts only when it is complete on the Usenet provider or already held by the debrid ([ADR-0047](docs/adr/0047-every-indexer-on-every-platform.md)).
- **indexer** (set finder) — a source that answers "which sets exist for this platform". Internet Archive search, the r-Roms index, NoPayStation's catalogue, Minerva's listings.
- **expander** — what lists the files a set holds: Internet Archive item metadata (with published digests), or Minerva's listing of one torrent.
- **provider** — a source that delivers the bytes for a file. Internet Archive and NoPayStation over HTTP; Minerva through Ether's debrid as a `release`. Role types are in `hosted/src/providers/roles.ts`.
- **r-Roms index** — the set list the plugin builds at runtime from the r-Roms megathread's pages (`sources/rroms.ts`), refreshed weekly. It names Internet Archive items and Minerva sets and delivers nothing itself.
- **set index** — per platform, which trusted Internet Archive sets hold which files, read from their metadata without downloading. Found by searching for the set, because a game's title never finds the set that holds it.
- **durable blob** — bytes in Ether's durable namespace (`durable:<sha256>`), never evicted: where saves, save states and their thumbnails live, with only their records in KV ([ADR-0051](docs/adr/0051-adopt-ether-v0.3.23.md)).
- **wrapper** — an archive that contains the wanted file, so its published checksum describes the archive, not the file. Served only after the member itself is verified.

Identity and verification:

- **DAT** — a checksum manifest (No-Intro, Redump, MAME software lists, Hasheous dumps) that establishes file identity. The proof that a file is the right one; the only other accepted answer is a trusted copy matched by name.
- **verified** — a file whose DAT checksum and size match, either by a provider's published digest or by hashing the bytes in Ether. Verification is the core's job (`sources/verify.ts`); no source vouches for itself.
- **trusted** (by name) — a copy from a set r-Roms names, an archive.org item or any Minerva set, served without the catalogue's checksum on a **confident match**: same title, region, revision, disc and special tags, in a format the platform plays. GameCube's RVZ sets are served this way ([ADR-0049](docs/adr/0049-trust-r-roms-sets-by-name.md)).
- **quickest load** — of the accepted copies (checksum-proven and trusted), the one served is the one that loads soonest, not the strongest proof: all go in one tier for Ether to order by measured speed ([ADR-0050](docs/adr/0050-quickest-load-first.md)).
- **unverified** — a name match outside a trusted set that no check confirmed. Not offered from archive.org ([ADR-0121](docs/adr/0121-no-archive-org-file-on-its-name-alone.md)); from Minerva offered last, for Ether to check against the catalogue's checksum.
- **one game, one ROM (1G1R)** — showing one release per game, chosen by region and language preference; the others stay resolvable ([ADR-0012](docs/adr/0012-one-game-one-rom.md)).

The catalogue and playback ([docs/architecture.md](docs/architecture.md)):

- **catalogue** — what exists, from the DATs: games, their files and checksums, per platform. Never the content itself.
- **platform** — one console or system: a row in `sources/platforms.ts` with its extensions, DAT source and metadata names.
- **import / publish** — reading a platform's DAT into the packed index in KV, then upserting its games as Ether kind items. Each is resumable, one platform per call.
- **maintain** — the scheduled job slice that imports, publishes, re-checks sources and builds set indexes a bounded step at a time. While an owner's Build runs, it also imports the Build's platforms ([ADR-0022](docs/adr/0022-parallel-build-with-maintenance.md)).
- **seat** — permission for one background job call to run: three at once, at most two for owner and maintenance work, so a play's preparation always finds one (`intake/lease.ts`).
- **platform claim** — which job is importing or publishing a platform right now, so two jobs never work on the same one (`intake/build-run.ts`).
- **hint** — what the plugin publishes on an item for its own resolver: identity and routing, no credentials.
- **prepare** — the background work a first play may need (build a set index, download and verify a file), run as a job while the resolve answers pending.
- **whole archive** — a single disc's own ZIP from a trusted set, served as it is with no file of it checked ([ADR-0059](docs/adr/0059-a-discs-own-archive-served-whole.md)).
- **added file** — a file a disc's cue sheet names that the catalogue lacked, taken from the disc's whole archive and published with the game ([ADR-0060](docs/adr/0060-complete-a-disc-from-its-trusted-archive.md)).
- **listed copy** — the copy a one-file game's listing names and its download serves: the checksum-proven file, a trusted archive, or Minerva's archive. Decided once from local state, never the debrid, so the listing and the download cannot disagree ([ADR-0070](docs/adr/0070-the-listing-names-the-quicker-copy.md), [ADR-0071](docs/adr/0071-the-debrids-copy-of-the-listed-archive.md); `intake/listed-copy.ts`).
- **disc entry** — one disc of a multi-disc game as Argosy is listed it: its own download, linked to the others as siblings. A game's **disc plan** is its disc entries, or the fact that it has none ([ADR-0062](docs/adr/0062-a-disc-an-entry-for-argosy.md)).
