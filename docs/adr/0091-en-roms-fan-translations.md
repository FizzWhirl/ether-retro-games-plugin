# ADR-0091: En-ROMs' fan translations, read with the owner's archive.org account

- **Status:** Accepted
- **Date:** 2026-12-17
- **Related:** #53 (spec), #54, #55, #56, #57, #59, #43, `hosted/src/sources/enroms-disc-files.ts`, `hosted/src/sources/ranged-zip.ts`, `hosted/src/sources/enroms.ts`, `hosted/src/providers/enroms.ts`, `hosted/scripts/catalogue-enroms.ts`, [ADR-0031](0031-sign-sources-ether-streams.md), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md)

## Context

Fan translations are listed by default, but the catalogue held only the few Hasheous carries.
archive.org's English Translation ROMs Collection (item `En-ROMs`, 49 platform DATs) is the largest
curated source of pre-patched, checksummed translations. Verified 2026-12-17:

- The item is access-restricted: every file, its DATs included, answers 401/403 anonymously.
- With an archive.org login it answers only when the login is kept across the 302 to the storage
  server (`dn….ca.archive.org`); otherwise "Item not available". Node's fetch drops `Authorization` on
  that cross-origin redirect.
- Each DAT is a ZIP holding one Logiqx `.dat`; the Super Famicom one lists 525 translations, each named
  `<game> (Japan) [T-En by <group> <version>]`, which the kind rules already call a translation.
- The DATs name platforms their own way ("Super Famicom", "Famicom", "PC Engine").

## Decision

1. **One more source per platform, named `enroms`**, ranked after every other authority, so a dump
   another one lists keeps that name. Its records go through the existing kind rules; there is no new
   kind, so the "Fan translations" switch hides them. Only the files the platform plays are read: the
   Super Famicom DAT also lists a "Docs" entry of 342 readmes and six Satellaview `.bs` games. Measured
   on a local build (2026-12-17): 523 Super Nintendo games added.
2. **A hand-written table** (`ENROMS_COLLECTIONS`) maps each DAT, pinned by its dated file name, to the
   platform slug and the collection ZIP holding its games, with an `enabled` flag. A collection update
   is a reviewed change to the table. Super Nintendo is the first row; disc platforms wait for #44.
3. **A zipped DAT is read through the host's archive API**: the guest has no inflater, and the import
   in an install and in the catalogue build is the same code.
4. **Only with an archive.org account.** An install reads the DAT through its saved account (the
   BlobStore signs archive.org fetches, and Ether keeps the login on the same-site redirect, ether#688);
   without one the platform is built without En-ROMs and the log says why. The catalogue build reads
   the owner's keys (`IA_ACCESS`, `IA_SECRET`) and follows the redirect by hand, re-sending the login to
   archive.org hosts only; `build-catalogue-local.sh --publish` refuses without them.
5. **No account, no En-ROMs-only game** (#56). A game whose every file only En-ROMs lists (a game En-ROMs
   added in the merge, not one that merely gained an En-ROMs copy or name) is recorded by id in the
   platform meta's `accountOnly`, which ships with the built catalogue. A publish leaves those games out
   while no archive.org account is saved, before 1G1R chooses, and marks its selection fingerprint
   (`publishedSelection`), so saving or removing an account republishes the platform without a
   re-import. The shard layout is unchanged.
6. **`INGEST_FORMAT` 28 reaches the En-ROMs platforms only** (`FORMAT_PLATFORMS`), so no other platform
   is re-imported.
7. **Downloaded from the per-game ZIP inside the collection** (#55). The collection ZIP does not hold
   the DAT's rom names: measured on the Super Famicom one (2026-12-17), its 532 members are TorrentZips
   named `<machine>.zip`, each holding that machine's roms. archive.org's extractor serves a member of
   the collection alone but only one level deep (`…/<collection>.zip/<machine>.zip/<rom>` answers 404).
   So the `enroms` provider offers `…/En-ROMs/En-ROMs/<collection>.zip/<machine>.zip` as a wrapper for a
   file on a platform with an enabled row (decision 11); the resolver downloads it signed, takes the member the
   DAT names and checks its SHA-1, like any archive. It comes with Internet Archive (no toggle: same
   item host, same account), is asked first, and `En-ROMs` is always treated as restricted, so with no
   account it is passed over with the account reason. A member whose stored name is not UTF-8 is read
   by range instead (decision 15).

8. **Every platform with a catalogue and a collection ZIP** (#57). Each zipped DAT was checked against its
   collection's listing (2026-12-17): every member is `<machine>.zip`, one per DAT machine. 24 platforms
   read 29 DATs: NES (Famicom), Famicom Disk System, Super Nintendo, Game Boy, Game Boy Color, GBA, N64,
   64DD, DS (DS and DSi), Virtual Boy, Pokémon Mini, Mega Drive, Master System, Game Gear, SG-1000,
   PC Engine (`tg16`), WonderSwan, WonderSwan Color, Neo Geo Pocket Color, MSX (MSX, MSX2, MSX Turbo-R),
   X1, X68000, PC-8000 (PC-8001, PC-8801) and PC-98. Left out, each named in `enroms.ts`:
   - **Disc platforms, until #44** (since enabled, decision 17): PlayStation, PS2, PS3, PSP, Saturn, Dreamcast, Mega CD, PC Engine CD,
     GameCube, Wii, Xbox, PC-FX, 3DO and Neo Geo CD (folders of CHD, RVZ or ISO files, or a `Discs/`
     folder of CHDs in the collection ZIP), and 3DS, whose collection is a folder too. Listed, disabled.
   - **No catalogue here**: FM-Towns, PC-6001, N-Gage, Zeebo, Xbox 360, and J2ME (its catalogue is left
     out by the owner).
   `INGEST_FORMAT` 28 covers exactly the 24, written out in `FORMAT_PLATFORMS`; PS3 stays at 27.
9. **The ZIP is named by the game's title, then by its file** (#57). On most platforms the DAT machine is
   the rom's name without its extension; on MSX it adds `(Cartridge)` or `(Floppy)`, a floppy game's disks
   carry `(Disk 1)`, and some X68000 and PC-8801 games keep their untranslated disks untagged. A stored
   game's title is its machine's name, so the provider tries `<title>.zip` first, then `<rom stem>.zip`,
   in each of the platform's collections (MSX has three; nothing stored says which DAT listed the game,
   and a member a collection lacks answers 503 in about a second). The title is tried only when it
   carries `[T-En` (or `(T-En`, as two machines write it), the mark of a DAT machine's name; the file
   always is.

   Measured on a local build with the keys (2026-12-17): 2,065 games from En-ROMs over the 24 platforms,
   every one of them only En-ROMs' (`accountOnly`). NES 653, MSX 185, SNES 523, PC-98 97, Game Boy Color
   85, GBA 84, Famicom Disk System 65, Game Boy 59, DS 74, Mega Drive 50, N64 35, Game Gear 35, PC Engine
   33, WonderSwan Color 13, Master System 12, X68000 12, WonderSwan 9, PC-8000 9, Neo Geo Pocket Color 8,
   64DD 7, Virtual Boy 6, Pokémon Mini 5, SG-1000 5, X1 1. Of the 2,065, 2,048 name a member of their
   collection's listing through the provider's candidates.
10. **A translation is never matched by name to a release of another kind** (#57). The set index's name
    key drops the `[T-En by …]` tag, so `3x3 Eyes - Juuma Houkan (Japan) [T-En by Atomizer_Zero v1.01]`
    matched No-Intro's untranslated `(Japan).zip` with full region agreement. A play would offer it as a
    stream Ether refuses, and a job would try it before En-ROMs (409 `no_source`). A
    catalogue entry of some kind is now answered from the index only by a copy of that kind
    (`ofWantedKind`), so a translation falls through to En-ROMs; a plain game's lookup is unchanged.

11. **Every En-ROMs game is a fan translation, tag or not.** Eleven Super Famicom machines are English
    games' edition patches with no `[T-En` (*Final Fantasy IV (USA) (Rev 1) [Namingway Edition …]*, *Final
    Fantasy VI (USA) [Woolsey Uncensored Edition …]*), and two machines write `(T-En by …`. Every record an
    En-ROMs DAT lists is a translation unless its name already says it is worse (a hack, a bad dump:
    `asTranslation`), so the "Fan translations" switch governs them all. The provider names the ZIP from
    the file whatever its tag, on any platform with an enabled collection; a file the collection does not
    hold costs one refused request, and only after every cheaper tier found nothing.
12. **Re-imported once an account is saved.** A platform an install built itself without an account
    holds no En-ROMs record, so a publish has nothing to add. Its meta says `withoutEnRoms`, and the
    maintenance re-imports exactly those platforms once an account is saved (`reimportWork`). A built
    catalogue is never published without En-ROMs, so an adopted one is not re-imported for it.
13. **No lookup answers an account-only game without an account.** The index keeps every game, so the
    catalogue withholds the `accountOnly` games from every lookup while no account is saved: by SHA-1,
    CRC-32 and id, and from the pages, searches and identifiers of a platform not yet published (whose
    whole index would otherwise answer).
14. **A built platform has its translations or fails.** With the keys set, an enabled En-ROMs DAT that
    fails to download fails the platform (the build keeps its previous one or reports it failed), so no
    catalogue is published short of its translations.
15. **A member archive.org's extractor refuses is read from the collection ZIP by range.** A member
    whose stored name is not UTF-8 answers 503 from the extractor under any spelling (checked
    2026-12-17: `%E9`, `%C3%A9`, `%82`): three Super Famicom entries (an é in a
    patch author's name), one MSX entry (an á), one GBA entry (an en dash) and one Neo Geo Pocket Color
    entry (an ï). The collection ZIP itself
    answers signed ranged requests (206). For a machine whose name is not ASCII, the provider offers its
    ZIP a second time, after the extractor's: the plugin reads the collection's tail and central
    directory by range, finds the entry by its stored name read as CP437 or Latin-1, reads its compressed
    bytes, wraps them in a one-entry ZIP of its own and has the host extract it (the guest has no
    inflater), then verifies the DAT's file inside like any archive (`sources/ranged-zip.ts`). Measured
    with a prototype on 2026-12-17: all three Super Famicom games came out with the DAT's SHA-1s. The
    compressed member passes through guest memory, so one over `RANGED_MEMBER_MAX_BYTES` is not served.
16. **A translation borrows its original game's metadata** (#59). The build matches metadata by checksum,
    which a patched file never shares, and LaunchBox by a title key that keeps `[T-En by …]`, so no
    source's translation was described. In the build's metadata stage (`borrowFromOriginals`), a game of
    kind `translation` takes every field its original has and it lacks (cover, description, genres, year,
    IGDB's record, series), keeping its own name, files and checksums. The original is the platform's
    plain game titled as the translation is up to its first translation tag (`originalTitle` in
    `release-kinds.ts`, the same tag rule that makes it a translation), in any case, or failing that the
    one whose `squashedTitle` matches (GoodTools' `(J)`, TOSEC's `(1989)(Pub)(JP)`); none, or two, and it
    is left as it is. RetroAchievements' id and count are not borrowed: the patched file earns none of
    them. Measured on local builds and on `catalogue-27` (2026-12-17): 2,902 translations on 36 platforms
    borrow (NES 1,618, SNES 278, Game Boy 244, Mega Drive 235); against main's build, SNES gains 238
    descriptions and NES 1,239, while covers barely move (3 and 4: the box-art matcher already found
    most). DS's 74 find no original. `INGEST_FORMAT` 29 reaches exactly those 36 platforms, so installs
    adopt the catalogue that carries the borrowed metadata.
17. **Disc platforms: each file pinned, each disc its own CHD** (#43). Measured 2026-12-17:
    - **Layouts.** A disc collection is a folder, not a ZIP of per-game ZIPs. PlayStation, Saturn,
      Dreamcast and Mega CD hold per-game ZIPs of CHDs (PlayStation 117 ZIPs, 152 CHDs, 23 multi-disc);
      PS2, PSP and PC Engine CD (`Discs/`) hold loose CHDs; GameCube and Wii loose RVZs (and Wii WADs);
      3DS per-game ZIPs of `.3ds` files; PC-FX, 3DO and Neo Geo CD a `Discs/` folder inside the
      collection ZIP; Xbox and PS3 ISOs.
    - **What a disc DAT says.** One `Discs` machine of `<disk name sha1>`, the SHA-1 a CHD version 5
      header holds for its contents (offset 84), not the file's; no size, and nothing of where the file
      is. Every CHD is version 5 with `cdlz,cdzl,cdfl` (CD) or `lzma,zlib,huff,flac` (PS2's DVDs, PSP);
      no zstd.
    - **So the files are pinned** (`ENROMS_DISC_FILES`, written by `scripts/enroms-disc-files.ts`) by
      range reads, no file downloaded whole: for each DAT, where each file is and its size and CRC-32
      (archive.org's file list for a loose file, the ZIP's directory for a member), with archive.org's
      SHA-1 for a loose file and none ("") for a CHD in a ZIP. A CHD is pinned only where its header (by
      range; a deflated member's first chunk inflated) holds the DAT's SHA-1, a `<rom>` only where its
      checksums are the DAT's. All thirteen platforms pinned in minutes (2026-12-17; hashing the members
      whole had run at about 1.3 MB/s, a day for PlayStation's 45 GB). The import (`parseDat` with
      `disks`) joins each record to its pinned file; a file not pinned leaves its whole game out (every
      disc, and a 3DS game patched by `.arc` files beside its `.cia`). Pinned: PlayStation 152 of 152
      CHDs, PS2 68/68, PSP 96/96, Saturn 71/72 (one game's ZIP is named
      otherwise), Dreamcast 54/55, Mega CD 10/10, PC Engine CD 21/21, GameCube 14/14, Wii 18/18, 3DS 12
      (of 15 `.3ds` games, three needing an update or patch files), PC-FX 4/4, 3DO 4/4, Neo Geo CD 1/1. A
      collection update is a reviewed rerun of the script.
    - **Downloaded** signed: a loose file alone, checked by its SHA-1; a file in a ZIP (a per-game ZIP,
      or the collection ZIP of PC-FX, 3DO or Neo Geo CD, 288 MB to 1.76 GB) from that whole ZIP, the
      member taken out and checked by its CRC-32 and size like any archive member. archive.org's
      extractor served one member at 87 KB/s, or cut it off, where the ZIP came at 2.1 MB/s on one
      connection. The CHD's own header was checked against the DAT when it was pinned. Why the member is
      not read alone by range: the amendment below (every member is deflated).
    - **Clients.** A disc that is one CHD is its own Argosy entry (`ownDiscs` in `romm/discs.ts`), each
      redirected to its published part, so Argosy joins the siblings into its playlist as for the
      Redump CHD sets (ADR-0070); Grout gets the one multi-file ZIP of the CHDs with its `.m3u`.
    - **Enabled where the clients' usual cores read the files** (Argosy 3.7.1 `c869aa1`, Grout
      `a01f68c`, cores at their current sources): PlayStation (as ADR-0070); PS2 (ARMSX2's
      `ChdFileReader.cpp`); PSP (PPSSPP's `Loaders.cpp` and its libchdr); Saturn (Beetle Saturn
      `HAVE_CHD`, YabaSanshiro's libchdr); Dreamcast (Flycast's `chd.cpp`); Mega CD (Genesis Plus GX
      `HAVE_CHD`, PicoDrive's libchdr); PC Engine CD (Beetle PCE and PCE Fast `HAVE_CHD`); PC-FX (Beetle
      PC-FX `HAVE_CHD`); 3DO (Opera `HAVE_CHD`); Neo Geo CD (NeoCD's `chdfile.cpp`, zlib, LZMA, FLAC and
      zstd); GameCube and Wii (Dolphin's `WIABlob.cpp` for RVZ; Argosy lists `wad`); 3DS (Azahar reads
      `.3ds` as CCI). libchdr decodes every codec above, Huffman included. Grout's firmwares name the
      same cores (`cfw/*/data/save_directories.json`). Not enabled: **Xbox** (Argosy's one player is an
      external app, `hakux`, whose source was not found then; enabled for Argosy, decision 19) and
      **PS3** (ISOs and PKGs for RPCS3, which neither client was thought to run; enabled for Argosy,
      decision 18).
    - **Measured** on a scratch build with the keys (2026-12-17, the other platforms kept from
      `catalogue-29`): 467 games only En-ROMs lists (`accountOnly`), PlayStation 119, PS2 68, PSP 95,
      Saturn 55, Dreamcast 47, Mega CD 10, PC Engine CD 21, GameCube 13, Wii 18, 3DS 12, PC-FX 4, 3DO 4
      and Neo Geo CD 1.
    - **A proved copy is remembered by CRC-32 and size** when its file has no SHA-1 (`proofKey` in
      `intake/resolve.ts`), and a set's discs are proved the same way: remembered by SHA-1 alone, the
      copy a job proved was never found again (below).
    - **Seen on the test instance** (2026-12-17): On the test instance (0.60.122, a local `catalogue-30` built with the keys, through the RomM API):
      a translated PlayStation game arrived as its
      2,002,851-byte CHD in 3.5 s; a two-disc one, asked for as Argosy asks, was
      two entries, its discs' CHDs (213,832,831 and 249,847,913 bytes, 114 s and 5.5 s, the second from the
      ZIP the first fetched); each matched its pinned size and CRC-32, and its CHD header the DAT's SHA-1.
      A PS2 game (a loose CHD) arrived with archive.org's SHA-1. The first try found a
      proved copy remembered by SHA-1 only, so a file with none was downloaded again and the client waited
      30 minutes for a 503; a proved copy is now remembered by CRC-32 and size when it has no SHA-1
      (`proofKey`).
    - `INGEST_FORMAT` 30 reaches exactly those thirteen platforms; 28 and 29 name the cartridge
      platforms (`ENROMS_ZIPPED_SLUGS`).
18. **PlayStation 3, 3DS add-ons, and a fuller translation beside its localization** (owner, 2026-12-18).
    - **PS3 is read, for Argosy.** Argosy 3.8.0 (`68d5883`, `app/src/main/assets/emulators.jsonc`) lists
      three external PS3 players: ARMSX3 and its Play Store build (`com.armsx3`, `com.armsx3.play`),
      handed the file's path as `path`, or the installed title's id as `title_id` when the file is a
      package (`pathOrInstalledTitle`, `EmulatorRegistry.kt`), and aPS3e (`aenu.aps3e`), handed it as
      `iso_uri`. Its PS3 forms are `iso`, `chd`, `pkg`, `zip`, `7z` (`PlatformDefinitions.kt`), and it
      unpacks a PS3 ZIP (`ALWAYS_EXTRACT_ZIP_PLATFORMS`). Its built-in player names a libretro `rpcs3`
      core, which does not exist; the external ones are what runs. No firmware Grout knows runs PS3;
      PS3's other games are listed to both clients already, so these are too.
    - **The collection** (checked 2026-12-18): 16 per-game ZIPs of 1.07 to 18.7 GB, each holding one ISO
      named by its serial (`<serial>.iso`); one adds the
      translation's package (`(install this pkg).pkg`), one its v1.02 update and five DLC
      packages under `DLC\`, and one a save under `<serial>SAVE0\`. A game is its ISO and the
      packages beside it; a file in a folder of its game is left out (`leavesOutFolders`): DLC, and a save
      no player loads from the game's folder. Pinned by range reads like the rest: 18 of 18 files, every
      ZIP directory's CRC-32 and size the DAT's. A package is installed in the player by hand.
    - **3DS add-ons.** Three games hold a `.cia` beside their `.3ds`: two
      whose `.3ds` is the untranslated game (`(Japan).3ds`) and whose
      translation is a `(v1.x.0) (Update)` CIA, and one whose `.3ds` is
      translated and whose CIA is its DLC. Azahar boots a `.3ds` and installs a CIA from its menu, and
      boots no CIA (ADR-0042). So the 3DS row reads `cia` as an add-on form (`extras`): a game is its
      `.3ds` and its CIAs, one ZIP for both clients. Argosy launches the first top-level file of an
      unpacked set in a form it takes for the platform, `cia` among them (`ZipExtractor.kt`,
      `classifyExtractedFile`), so a game's files are ordered by form, the platform's own first. The CIA is
      installed by hand. A game of a CIA alone (one, whose `.arc` patches are also files of
      other forms) stays out. Pinned: the 15 `.3ds` files and 3 CIAs. Whether the CIAs are decrypted
      (Azahar refuses encrypted ones) is not checked: that needs the file, not its directory entry.
    - **One rule for both** (`enRomsDiscGames`), used by the pinning script and the import alike: docs
      are no game; a disk is its CHD and a `<rom>` is read in the platform's forms and the row's `extras`;
      a game with a file of any other form is left out whole, and so is one with none of the platform's
      own forms. The thirteen platforms of decision 17 read as before.
    - **Ace Combat 3** showed only its AppenDisc. Not 1G1R's grouping: the AppenDisc is a game of its
      own, while the two-disc translation groups with Ace Combat 3 - Electrosphere (USA), and a
      translation stands for a game only when no official release suits (`translationRank`). The USA
      release is one disc with most of the story cut. So a translation of more numbered discs than the
      official release 1G1R keeps stands beside it, the best one per group into a language the owner
      reads (`fullerTranslations`, `RANKING_REVISION` 19). Discs are counted from the files' `(Disc N)`
      tags; a translation of as many discs still yields.
    - `INGEST_FORMAT` 32 (31 went to the cartridge forms fix) reaches `ps3` and `3ds` only. The 1G1R change needs no import: it acts at publish.
19. **Xbox, for Argosy, and language first in 1G1R** (owner, 2026-12-18).
    - **Xbox is read, for Argosy.** Argosy 3.8.0 (`68d5883`, `emulators.jsonc`) has one Xbox player,
      hakuX (`com.rfandango.haku_x`, source at `github.com/rfandango/hakuX`), launched with a
      view intent carrying the file's URI (`FileUri`); its Xbox forms are `iso`, `xiso`, `zip`, `7z`
      (`PlatformDefinitions.kt`). hakuX v1.3.0 takes a frontend's file or content URI straight to its
      core (`LauncherActivity.externalGame`), whose XDVDFS reader finds the game partition of an XISO or
      of a full dump (`native/core/xdvdfs.c`). The collection is 7 per-game ZIPs, each one ISO (662 MB
      to 2.0 GB); read by range, every one is an XISO (`MICROSOFT*XBOX*MEDIA` at 0x10000), so the
      player takes it as it is. One game's ZIP also holds a save folder, left out
      (`leavesOutFolders`). Pinned: 7 of 7. No firmware Grout knows emulates Xbox; Xbox's other games
      are listed to both clients already. `INGEST_FORMAT` 32 reaches `xbox` too. Six are listed (OutRun
      2's yields to the USA release).
    - **A play starts the job for a file En-ROMs holds in a ZIP.** A play reads only the set index and
      cannot download; it reached En-ROMs' per-game ZIPs only through a job it started when something
      else was still pending (Minerva's listings). Once Xbox's were fetched, a cold play of one
      answered 409 `no_source` (0.60.124). Now the provider says which files it holds (`holds`: a disc
      platform's pinned file by name and CRC-32, or any fan translation on a platform of per-game ZIPs),
      and a play of one answers pending for `prepare-item`, the refusal given once the job finds nothing
      (`noSourceVerdict`). Live from cold as Argosy (0.60.125): an Xbox game, 734,265,344 bytes, in 77 s;
      a PlayStation game (a CHD in its ZIP) in 5 s; a PS3 game (a
      6.49 GB ISO out of a 2.79 GB ZIP) in 550 s. Each first answer was pending with that reason.
    - **1G1R reads language first** (ADR-0012, amended 2026-12-18): a release titled with no region is
      judged by its file's name, so Monster Hunter XX's English translation beats its untranslated
      Japanese release (Fire Emblem If - Byakuya Oukoku's does too, but retool's list joins the game to
      Fire Emblem Fates - Birthright, whose English Europe release is kept); an undub is a fan work in English; and
      the owner may prefer fan work to an official release in their language
      (`oneGameOneRomPreferOfficial`). With it on (the default), Monster Hunter Stories keeps its
      English Europe release and each PS3 undub yields to the release it redubs; off, the translation
      and the undubs are kept. Ace Combat 3's fuller translation stands beside the USA release either
      way (with the setting off it wins outright). Ranking revision 20.

**Accepted as is, against the spec's assumptions** (review of the branch, 2026-12-17):

- The PC-8001, PC-8801 and PC-9801, MSX Turbo-R and DSi DATs are read: the spec counted them as platforms
  with no catalogue, but `pc-8000`, `pc-9800-series`, `msx` and `nds` have catalogues here.
- `ofWantedKind` (decision 10) applies to every platform's set-index lookup, not only En-ROMs': a lookup
  of one kind answered by a copy of another was wrong everywhere.
- The kinds route names the verifying source in a job's progress, for En-ROMs and every other source.

## Consequences

- `catalogue-28` must be published, with the keys, for installs to adopt the 24 platforms' translations
  (the owner's call once the branch is merged), `catalogue-29` for the borrowed metadata (decision 16),
  `catalogue-30` for the disc platforms (decision 17), and `catalogue-31` for PS3, the 3DS add-ons and
  Xbox (decisions 18 and 19).
- A PS3 file is taken from its per-game ZIP, downloaded whole (up to 18.7 GB) under the plugin's fetch
  and archive limits, which are the owner's ([ADR-0065](0065-the-download-limit-is-the-owners.md)), as every in-ZIP disc file is today.
- A disc collection update needs `scripts/enroms-disc-files.ts` rerun for its platform (minutes, by
  range). A CHD in a ZIP has no SHA-1 in the catalogue, so a lookup by SHA-1 does not find it.
- Without an account an En-ROMs platform logs one more refused candidate for a game no tier found, and
  with one a game the collection does not hold costs a refused request per collection.

## Amendment (2026-12-18): a disc in a ZIP still downloads the whole ZIP

*Superseded on 2026-12-20 by [ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md): Ether v0.4.2-beta.7 takes one
member of a remote ZIP alone (`http.fetchToCache` with `member`, ether#1618), and a disc in a ZIP is now
its own bytes. Kept as the record of why it waited.*

A CHD inside a ZIP comes from downloading that whole ZIP: for PC-FX, 3DO and Neo Geo CD it is the
collection ZIP (288 MB to 1.76 GB) for one game, and asking for disc 2 of a multi-disc game downloads
every disc. Reading only the member by HTTP range (the technique of
[ADR-0092](0092-one-file-of-a-large-zip-by-range.md)) was tried and set aside, for two measured
reasons:

1. **Every member is deflated.** The pin script read each member's local header (2026-12-18):
   compression method 8 for all 307 CHDs and `.3ds` files held in a ZIP (PlayStation 152, Saturn 71,
   Dreamcast 53, Mega CD 10, 3DS 12, PC-FX 4, 3DO 4, Neo Geo CD 1); none is stored. The deflate output
   is within 0.4% of the CHD's size (one game's disc 2: 249,237,189 bytes for 249,847,913), so a
   range read would save only the other members. On the pin the host inflates a member only out of a
   whole ZIP blob (`archive.extract`). A blob that starts at the member's local header is refused,
   because Ether reads every member's local header while listing the directory and the earlier ones lie
   before the blob (`parseDataArchive`, `internal/plugins/host_archive.go`, at `ddf83ae46`). The guest
   has no inflater, and could not write the result anyway: `cache.put` takes one body, with nothing to
   append to a blob. At play time a `container` source over the URL decodes the member into the cache
   before its first byte, inside Ether's 30-second open (ADR-0033): 30 to 75 MB at archive.org's rates.
2. **A ranged download runs on one connection.** `http.fetchToCache` refuses an explicit `Range` with
   `resume` or `connections` above 1 (`httpFetchToCacheResumable`, `internal/plugins/host_data.go`).
   Measured from the Mac on 2026-12-18, the same 100 MB of that disc 2: 0.42 MB/s on one ranged
   connection (237.6 s) against 2.14 MB/s on six (46.7 s). Even a stored member would arrive more slowly
   by range than in its whole per-game ZIP on six connections: disc 2 alone in about 590 s against the
   whole 463 MB ZIP in about 215 s (114 s on the test instance on 2026-12-17).

So `enRomsHoldingZip` stays. Its cost is the other games or discs in the ZIP, paid once: the copy is
kept for an hour, so a game's other discs, or the collection's other games, come from it in seconds
(that disc 2 in 5.5 s after disc 1). Reading members by range needs from Ether either
`archive.extract` over a URL volume from a job (`kindstream` already decodes a member from ranged reads
for a `container` source), or `http.fetchToCache` with a byte range on several connections together
with a way to inflate it. Neither is asked for yet.

The same pass found a fault in the pin script: a name held in two ZIPs (one Saturn game)
was pinned to whichever ZIP's directory arrived first, and a rerun refused it. Every copy is now
kept and tried in a fixed order, and a rerun gives the committed table again (Saturn 71 of 72).
