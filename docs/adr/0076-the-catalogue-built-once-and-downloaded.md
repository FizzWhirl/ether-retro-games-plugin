# ADR-0076: The catalogue is built once, with every kind, and downloaded

- **Status:** Accepted (2026-12-10); amended the same day to one build with every kind, the kinds acting at publish; amended 2026-12-12 by [ADR-0081](0081-metadata-built-into-the-catalogue.md): the build also holds each platform's metadata file, adopted with the index; amended 2026-12-25: the release holds each file zipped (at the end)
- **Date:** 2026-12-10
- **Related:** [ADR-0021](0021-dump-read-and-convert-formats.md) (the kept read),
  [ADR-0024](0024-index-in-the-blob-cache.md) (the index in the blob cache),
  [ADR-0075](0075-one-catalogue-from-every-provider.md) (every provider merged),
  `hosted/src/sources/ingest.ts`, `hosted/src/sources/dump-pile.ts`, `hosted/src/sources/release-kinds.ts`

## Context

Every install builds the whole catalogue itself. It downloads 141 source files (1.1 GB: 58 Hasheous
dumps, the libretro DATs, MAME lists) and parses them in Ether's QuickJS guest, which is about 75 times
slower than Node. On the test instance a full re-import at 0.60.49 (every dump read again) took about
5½–6 hours, shared with publishing, cover maps and choosing one release per game. Most of an import is
parsing: NES's dump slices logged `read 94, parse 5027, store 113` ms.

None of that work depended on the install, except one setting: the kinds of release the owner lists
(`listedKinds`: bad dumps, hacks, pirate copies, demos and the rest, one toggle each). Region, language
and readable-only choices act later, when one release per game is chosen and published.

**Prototype (2026-12-10).** The plugin's own `Ingest` run in Node on a `MemoryHost`, every platform in
one host so ids are assigned across platforms as on an install, sources downloaded fresh:

| | |
| --- | --- |
| Download, 141 files, four at a time | 1,106 MB in 15 s |
| Build, 82 platforms, 171,110 games | 802 s (Amiga 345 s, PS3 134 s, Atari ST 96 s, NES 53 s) |
| Finished indexes (meta and blob), all platforms | 75 MB, **47 MB gzipped** (NES 1.4 MB, PlayStation 5.7 MB) |

The indexes are the install's own. Of the 51 platforms the test instance had re-imported at format 22,
41 Node-built blobs were byte-identical to the stored ones (NES included). The other 10 held the same
game counts and differed only where the day's dumps renamed a title (*GameMaster's* and *Gamemaster's*,
*TnTANK* and *TNTANK*) and in one id collision on 3DO settled in a different order.

**Release kinds were applied before merging, so they could not be filtered out afterwards.** A record
of an unlisted kind was dropped as it was read, before the providers were merged (`mergeProviders`),
builds folded and games grouped, and the stored index did not record a game's kind. A catalogue built
with every kind could not be filtered into an owner's on a device.

## Decision

**1. One build, with every kind, each game marked with its kind.** The import keeps every record but
BIOS files and programs (`isKept`). The kinds listed by default (plain games, fixes and fan
translations) are converted, merged, folded and grouped together, as every import made them before;
each other kind is then converted, merged and grouped on its own (`KIND_GROUPS`, `convertKinds`,
`byKind`), and takes its ids after the default games have theirs. A game carries its kind in the index
(`StoredGame.kind`, shards `gp3:`). So the default games are those a build of only the default kinds
makes, and a hack or a bad dump never names a plain game, takes its source or its id.

**Verified (2026-12-10).** Every platform built in Node with every kind: 247,501 games. Filtered to the
default kinds, they are the 171,110 games of the default build at format 22, the same titles, files and
order on all 82 platforms. 7 ids differ, each a cross-platform collision now settled against another
platform's hack or demo. Every kind of the build: plain 167,659, demos 27,027, cracks 14,855, hacks
13,013, bad dumps 12,294, modified 4,735, pirate 2,862, translations 2,654, trainers 860, fixes 797,
overdumps 745. Indexes: 102 MB, 63 MB gzipped (the default build's: 75 MB and 47 MB).

**2. The owner's kinds act at publish.** Like regions and readable-only, `listedKinds` filters the
games when one release per game is chosen and published (`isListed` in `publish.ts`), and is part of
the selection's fingerprint, so a changed toggle republishes and imports nothing. A platform not yet
published lists every kind its index holds until its first publish.

**3. A scheduled CI build reads every source once.** `.github/workflows/catalogue.yml` runs
`hosted/scripts/build-catalogue.ts`, the plugin's own `Ingest` on the in-memory host with every
platform in one host, so ids are chosen across platforms as an install chooses them. It runs weekly
and on every change to the import, and replaces the assets of one release per import format,
`catalogue-<INGEST_FORMAT>`: `catalogue.json` (the format and each platform's blob SHA-256, size and
counts), and per platform `<slug>.meta.json` (its meta and ids) and `<slug>.idx` (its blob).

**4. An install adopts the build, and parses no source** (`hosted/src/sources/prebuilt.ts`). Before
reading a platform's sources the import fetches `catalogue.json` of its own format, downloads the
platform's blob with `fetchToCache`, and writes its records as `writePlatform` would
(`IndexStore.adoptPlatform`). The download is trusted by its hash: a cache ref is `blob:<sha256>` of
its bytes, so a blob whose ref is not the one `catalogue.json` names is deleted and not used. A
platform already holding the build's blob is not downloaded or published again.

**5. The daily check asks the build.** A platform adopted from the build is marked
(`source.prebuilt`); its freshness check is a HEAD of `catalogue.json` rather than of its sources, and
a change adopts it again. Since 2026-12-28 maintenance asks for that file at every run (15 minutes), one HEAD
for all platforms, so an install starts on a new build within 15 minutes rather than within a day.

**6. Building on the device stays, as the fallback.** It is the code CI runs, not a second path. It
runs for a platform when the build cannot be had: no release for this import format (a plugin
released before its build, or a build that failed), a platform the build lacks, a hash that does not
match, or an id the build chose that a platform this install built itself holds and the build cannot
replace.

**7. The build's ids win (2026-12-11).** Ids are hashes, and where two platforms' games hash alike the
platform imported first keeps the id, so an install that built one platform itself can hold an id the
build gave another: measured on the test install, a local Genesis held one of the build's Amiga ids
and MSX one of 3DO's, and both large platforms fell back to building on the device for one id each.
The platform holding it is now adopted from the build too, first, which leaves both as the build has
them; only a holder the build lacks, or cannot give, still sends the platform back to its sources.

## Consequences

**Accepted:**

- A fresh install downloads about 100 MB of indexes instead of parsing 1.1 GB of sources. Choosing one
  release per game, publishing and the cover and media maps still run on the install.
- Changing which kinds are listed republishes in minutes on any install, built or adopted; no toggle
  re-imports.
- The index holds every kind, so it is about a third larger than the default one and lookups by
  hash find a hack's or a bad dump's game too. A file is matched to the game it is; whether that game
  is listed is the publish's decision.
- Every install trusts the project's build. A broken or tampered build reaches every install at once.
  Hash checking covers corruption in transit, not a bad build; the build runs only from the
  repository's own workflow.
- New installs depend on the project's CI and GitHub. The fallback keeps an install working when they
  fail, at the old speed.
- Release downloads redirect from `github.com` to `release-assets.githubusercontent.com` (checked
  2026-12-10); both are in the manifest's network list, and `fetchToCache` checks each hop against it
  (`docs/upstream/contract.md`). The release can be fetched only once the repository is public; until
  then an install builds every platform itself, as before.
- The project republishes data derived from the dumps and DATs. Each source's licence is recorded in
  `pinned.ts`; this is part of the legal review before v1 (`docs/status.md`, "Before declaring v1").

**Rejected:**

- **A default index plus a read with every kind**, converted on the device for an owner off the
  defaults (this ADR's first version). Every toggle change would still convert on the device, and the
  build would publish two things per platform.
- **A finished index per combination of kinds.** Ten toggles are 1,024 combinations.
- **Merging every kind together and filtering the result.** A hack or bad dump would then name plain
  games and change their grouping and ids; merging each kind apart is what keeps the default games the
  ones a default build makes.

## What this does not do

It does not prebuild the choice of one release per game, or the cover and media maps. The choice
depends on the owner's regions, languages and readable-only setting, but could be prebuilt for the
defaults the same way; the maps look the same for every owner. Each is a later decision, made when
this is built.

## Amendment, 2026-12-25: the release's files are zipped

With metadata, copies and patches added, a whole catalogue had grown to 471 MB, all of it downloaded plain. The
release now holds each file but `catalogue.json` and the metas as a ZIP of that one file (`<name>.zip`): 176 MB.
An install downloads the ZIP as a temporary, has the host take the file out (`archive.extract`) and deletes the ZIP
(`prebuiltFile`). What it keeps, and every hash in `catalogue.json`, is the plain file, so nothing that reads the
catalogue changed. `PREBUILT_VERSION` is 3; a plugin reads only its own version.

Only publishing packs and only `catalogue-release.sh fetch` unpacks: the build, guard and review work on plain files.

Rejected: the host's `member` download, which unpacks as it downloads but needs every range to come from one final
URL, which nothing promises of the signed, expiring address GitHub redirects to; zstd, about half the size again, which Ether's ZIP reader refuses;
one ZIP a platform, which a play that needs only the patch list would download whole.
