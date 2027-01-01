# What each client does with what it is served

How Argosy and Grout treat a download, read from their source and seen on a device. Check here
before changing what a listing or a download looks like: the two clients want opposite shapes for
the same game. The frozen route-by-route inventory of Argosy 2.31.0 is in
[archive/client-landscape.md](archive/client-landscape.md).

A fact here names the client file it was read in. Argosy paths are under
`app/src/main/kotlin/com/nendo/argosy/`. Read again at the client's current release before relying
on one for a new decision.

## Telling them apart

Ether passes an adapter the client's `User-Agent` and six other headers, nothing else
(`docs/upstream/contract.md`). Argosy's RomM client is OkHttp with its default agent
(`okhttp/<version>`); Grout's is Go's (`Go-http-client/1.1`). `romm/discs.ts`,
`wantsDiscEntries`, is the one place that reads it.

## A platform's slug (read at Argosy 3.8.0 `68d5883ed` and Grout `a01f68c`, 2026-12-18)

Argosy finds a platform's emulator, BIOS folder and extensions by the platform's `slug`
(`data/platform/PlatformDefinitions.kt`, `getCanonicalSlug`: an exact slug or alias, else the
longest known prefix before a `-`, so `snes-sufami-turbo` is a Super Nintendo sub-platform). Grout
reads `fs_slug` for its ROM folder, artwork, saves and BIOS (`cfw/`, `ui/download.go`). So a
platform is served Argosy's spelling as `slug` and a game's `platform_slug`, and the plugin's own
as `fs_slug` and `platform_fs_slug` (`rommSlug` in `sources/platforms.ts`).

## Arcade's core (read at Argosy 3.8.0 `68d5883ed` and Grout `a01f68c`, 2026-12-19)

| | Argosy | Grout |
|---|---|---|
| Core | The built-in FinalBurn Neo by default for `arcade`, `fbneo`, `cps1`, `cps2`, `cps3` and `neogeo`; `mame` defaults to MAME 2003-Plus (`data/emulator/EmulatorRegistry.kt`) | Saves arcade for `FBN` alone on MinUI and NextUI; FinalBurn Neo among MAME and FB Alpha cores on Allium, Koriki, Leaf, muOS, Onion, Spruce and TrimUI (`cfw/*/data/save_directories.json`) |
| A ZIP | Kept packed for `arcade`, `cps1`–`cps3`, `neogeo*` (`data/download/ZipExtractor.kt`, `ZIP_AS_ROM_PLATFORMS`) | A one-file `.zip` is saved packed unless *Archived Downloads* is on *Uncompress* (`UnzipDownloads`) |

So arcade lists FinalBurn Neo's sets, each its full non-merged ZIP, parent and BIOS chips inside
([ADR-0099](adr/0099-arcade-from-finalburn-neo.md)).

## Argosy's sync filters (read at 3.8.0 `68d5883ed`, 2026-12-19)

A library sync keeps or drops each game it is listed (`data/remote/romm/RomMSyncFilter.kt`,
`shouldSyncRom`; the switches in `data/preferences/SyncFilterPreferences.kt`), and files a kept one as
a hack or a translation among its siblings (`RomMSiblingIdentity.kt`). A dropped game is never a row;
one already downloaded stays linked. Grout has no such filters. "Before" is what the plugin served
until [ADR-0102](adr/0102-a-games-kind-told-in-its-tags.md), "after" is now; counts are of
`catalogue-37` (346,085 games, every kind) and RetroAchievements' scan at RAPatches `343c58e7`.

| Filter (default) | What Argosy reads | Before | After |
|---|---|---|---|
| Working files (always) | The extension of `fs_name`: RomM's excluded ones (`db`, `ini`, `log`, …) or a save or state | None served | Unchanged |
| Bad dumps (always) | `[b]`, `[o]` or `[p]`, digits allowed, in `name` or `fs_name` | Every listed game passes; bad dumps and overdumps are off by default (ADR-0076). `[b1 Foo]` is not read as one | Unchanged: the rule reads names only |
| Regions (none chosen; include or exclude) | `regions`, any equal to a chosen one; a rom naming none passes | 208,318 named none, among them `(Poland)` 702, `(Czech)`, `(Finland)`, `(Scandinavia)`, and FinalBurn Neo's `(Europe 940412)`, so "include USA" kept them | 2,651 more name their region; a DOS, computer or RetroAchievements hack title still names none and passes |
| Exclude Beta (on) | `beta` in `revision`, at a tag's start, or `(beta` in `name`/`fs_name` | 4,161 plain games; missed `(…, beta 7)` | 4,168 |
| Exclude Prototype (on) | `proto` or `debug`, the same way | 1,841; missed `Asterix (NTSC, prototype)` | 1,860 |
| Exclude Demo (on) | `demo` or `sample`, the same way | 5,238 of 57,668 demos: missed `(Kiosk)`, `(Trial)`, `(Preview)`, TOSEC's demo category | All 57,668 (tag `Demo`) |
| Exclude ROM Hacks (off) | `hack` in `revision` or a tag; in `name` alone `[h…]` (letters, digits, spaces), `[…hack…]`, `(…hack…)` | 8,565 of 16,225 hacks (TOSEC's `[h FLT - Zombie Boys]` missed); 18 of RetroAchievements' 1,939 | All (tag `Hack`) |
| Exclude Unlicensed (off) | `pirate`, `unl` or `aftermarket`, as Beta | 1,246 of 2,870 pirate copies (1,453 are dropped as bad dumps by `[p]` whatever is chosen); missed `(Chile, pirate)` | All 2,870 (tag `Pirate`) |
| Hack or translation variant (class) | A tag `Translation`; else a tag `Hack` or `patched-…` | None filed as either | Every hack and translation, RetroAchievements' among them |

What the filters do on each kind of game the plugin lists (`hosted/test/argosy-sync-filters.test.ts`
re-expresses the rules; `compat/argosy` runs Argosy's own on the fixture library):

| Game | Dropped by |
|---|---|
| A RetroAchievements hack, `SMW - World's Hardest Hack (Sweetdude)` | Exclude ROM Hacks; one its author calls `(Beta)` or `(Demo …)` (26 and 17 of 1,939) also by the default Beta and Demo filters, as RomM would serve it |
| A translation, `Mother 3 (Japan) (En) (v1.3) (…)` | Only a region list leaving Japan out; Exclude ROM Hacks keeps it (5 of 967 RetroAchievements translations name a hack and are dropped) |
| A beta, a prototype, a demo | The filter naming it, by default |
| An unlicensed or aftermarket game, homebrew among them (`(Aftermarket) (Unl)`) | Exclude Unlicensed. Homebrew named only `(Homebrew)` is none of Argosy's three, and kept |
| Several regions, `(USA, Europe)` | Any region chosen, in either mode |
| A 1G1R-dropped release | Never listed, so never seen |
| A DOS game (`Commander Keen 1 v1.31 (1990)(Apogee Software)`) | Nothing: no region, and its publisher and year are tags no filter reads |
| An arcade set (`(Europe 940412)`, `(beta 3.28)`) | The region list by its dated region; Exclude Beta |

Argosy also reads the name text, and misread some of it until
[ADR-0103](adr/0103-romms-name-for-an-identified-game.md): `[HD]` (Amiga WHDLoad), `[Homecomputer]`
(VIC-20) and `[hard levels]` as hacks; a credit or phrase starting with a keyword after `(` as a
release it is not (`(Pirate Software Ltd)`, `(Pirates)`, `(Demonware)`, `(betajaen)`,
`(Unlimited Lives)`); and an arcade `(bootleg)` was not unlicensed to it. Now such a group is served in
the other brackets, in `name` (100 listed games on `catalogue-37`) and in `fs_name` (40), with its text
kept, and left out of `tags`; a bootleg's tags add `Pirate` (35 games). A hack its title names in
brackets (`[Space Invaders hack]`) is still one.

## A game's `name` (RomM 5.5.2 `5c58486`, Grout 5.4.1.0, Argosy 3.8.0 `68d5883ed`; 2026-12-19)

RomM names a game a metadata provider matched by the provider's name, the bare game
(`handler/scan_handler.py`), and any other by its file name without the extension and the trailing
`(…)`/`[…]` groups (`fs_rom_handler.get_file_name_with_no_tags`, `TAG_GROUP_REGEX` in `models/base.py`).
Its tags, regions, languages and revision come from those groups (`parse_tags`); `fs_name_no_tags` is
the same stripped file name. The plugin serves ([ADR-0103](adr/0103-romms-name-for-an-identified-game.md),
`nameOf` in `hosted/src/romm/payload.ts`):

| Game, asked by | `name` |
|---|---|
| With an IGDB id, any client but Grout | The title without its trailing groups, standing for IGDB's name, which the build does not hold: `Super Mario World` |
| With none, any client but Grout | The full title, `Super Mario World (USA)` (RomM would strip it) |
| Any, asked by Grout (`Go-http-client`) | The full title |

Every tag stays in `tags`, `regions`, `languages`, `revision`, `fs_name`, `fs_name_no_ext` and now
`fs_name_no_tags`, which RomM serves and the plugin did not (two parity lines gone).

Where each client reads `name`:

| Client | Reads | What a clean name would do |
|---|---|---|
| Argosy | Title, sort title and search title (`RomMGameMetadata.withRomMetadata`, `RomMLibrarySyncService`); art cache labels; music and soundtrack folders, play sessions (display) | Releases sharing a sibling key (`groupKey`: IGDB, then ScreenScraper, MobyGames, RetroAchievements, Hasheous, LaunchBox… ids) are one game row anyway, each release labelled from its file name's tags (`SiblingMemberUi`). A game with none is its own row, shown by `name` alone, with regions only as a filter |
| Argosy | Disc siblings join only when `sibling.name` equals the rom's (`RomMModels.sameGameSiblings`) | The plugin's disc siblings now carry the entry's own name |
| Argosy | Hack rule `[h…]`, keywords after `(` (`RomMSyncFilter`) | As above |
| Argosy | Saves, local matching | Not by name: file names, ids and hashes |
| Grout | List row: `textmatch.PrepareRomName` drops every `(…)` group, keeps `[…]`, adds regions | A clean name loses the trailing `[…]`: a translation `[T-En by X]` would show as its original |
| Grout | Detail title, QR screen, synced games and save-sync names, raw | A clean name loses the region |
| Grout | Download plan keys (`download/plan.go` `RomLocation`, `ui/download.go` arrived map, `download/art.go`) | Two releases of one name in a batch collide: the wrong unzip and arrived state |
| Grout | Search (`FilterByName`, SQL `LIKE`), sort, PSP save lookup (`GetRomByNameLookup`), lenient save match | Ties and wrong matches between releases |

Measured on `catalogue-37` (190,220 listed games of the default kinds), rows Argosy would show under the
same title as another: 5,594 with full titles, 24,777 with the clean name for every game, 5,677 with it
for the 105,116 games holding an IGDB id. Hence the split.

## Signing in (read at Argosy 3.6.0-beta.1 and Grout 5.4.1.0, 2026-12-12; Argosy's sign-in unchanged at 3.6.0-beta.5)

Both clients pair by RomM's device flow or a pairing code, and both ask the heartbeat with no token
first. The adapter carries both flows through Ether's pairing (`romm/pairing.ts`), declares the
heartbeat a public path Ether relays uncredentialed, and asks Ether for 8-character one-time codes
(v0.4.1-beta.1, ether#1387; [ADR-0084](adr/0084-adopt-ether-v0.4.1-beta.1.md)). Neither client asks
any other path without a token, and neither has a field for a pasted token, so Ether's app sign-in
(a Server address and a token) does not suit them.

| Situation | Argosy | Grout |
|---|---|---|
| Before pairing | `GET /api/heartbeat`, no token; gives up on a non-2xx (`RomMConnectionManager.kt`, `beginDeviceAuth`, `exchangePairingCode`) | The same, in `auth/auth.go`, `Connect`; the version decides whether device pairing is offered |
| At every launch | `GET /api/heartbeat` with **no token** before connecting (`connectAt`, `createProbeApi`), then signed-in requests | `GET /api/heartbeat` with **no token** (`app/setup.go`, `ValidateConnection` in `romm/auth.go`); a non-2xx is a connection error |
| Device flow | Polls at the `interval` it is told; reads `detail` (`authorization_pending`, `expired_token`, `access_denied`) | The same (`auth/pairing.go`, `romm/device_auth.go`); the approval URL is the address it was given plus `verification_path_complete` |
| The token's `device_id` | **Kept as its registration; it never registers while its version is unchanged**, and negotiates saves with it (`finalizeDeviceAuth`, `registerDeviceIfNeeded`). Re-registers only after a heartbeat 404 "device not found" (`RomMActivityReporter.kt`) | Kept as `Host.DeviceID`; registers only when it has none (`ui/device_registration.go`) |
| Pairing code | Exactly **8** characters, grouped in fours (`PairingCodeInput.kt`) | Free text |
| After a code | Registers a device (`POST /api/devices`) | Registers when save sync is turned on |

So the device id answered with a token must name a device the first time it is used: the plugin
writes the record on the first signed-in request that names it (`intake/pairing.ts`).

## Argosy (read at 2.31.0, 2026-11-29)

| Situation | What Argosy does | Read in |
|---|---|---|
| A game with `has_multiple_files` true and one listed file | Downloads `/api/roms/{id}/content/<fs_name>.zip`, unpacks it into a folder, launches the cue. Its size check is skipped, so the ZIP may be smaller than `fs_size_bytes`. | `data/download/DownloadManager.kt`, `processDownloadedFile` |
| A game whose folder lists a file per disc (`(Disc N)` in a file name) | Registers the discs, then downloads **one file per disc** by `/api/roms/{fileId}/files/content/<name>` and **never unpacks it**. A cue-and-track disc arrives as its cue alone. | `data/remote/romm/RomMLibrarySyncService.kt`, `promoteFolderDiscsToDiscModel`; `DownloadManager.kt`, `finalizeCompletedFile` |
| One entry per disc, linked by `siblings`, each tagged `Disc N` | Joins them into one game, fetching each sibling by `GET /api/roms/{id}`. Each disc is its own download; a ZIP with several entries is unpacked; a playlist is written and handed to the core. **This is the shape that works for cue-and-track discs** (ADR-0062). | `RomMLibrarySyncService.kt`, `consolidateMultiDiscGroup`; `domain/usecase/download/DownloadGameUseCase.kt`, `downloadMultiDiscGame` |
| One ZIP holding every disc | Unpacks, writes a playlist, renames the folder `<title>.m3u`, but does not know the game is multi-disc: the built-in core is handed disc 1's cue from inside that folder and fails to open it. | `data/download/ZipExtractor.kt`, `extractFolderRom`; `data/emulator/GameLauncher.kt`, `backfillDiscModel` |
| A disc download smaller than the size it was told | Refused as incomplete. | `ZipExtractor.kt`, `validateArchive` |
| Disc entries (`siblings`) each a `.chd` (read at 3.13.0) | **Every disc fails as it finishes.** Each is saved in the platform's folder, then moved into the game's folder, which is named after disc 1's file (runs of spaces made one, cut to 80 characters) and so cannot be made beside it. Play then reports every disc missing. Seen on the owner's device, 2026-12-28. Fixed in 3.16.0: a new folder drops the disc's extension (`resolveForDisc`, read at 3.17.0-beta.2; not seen on a device). | `DownloadManager.kt`, `organizeDiscFile`; `GameFolders.kt`; `FileNames.kt`, `gameFolderName` |
| One game whose folder lists a `.chd` per disc (read at 3.13.0; what the plugin lists since 2026-12-28, ADR-0062 amended) | Shows the file picker with every disc chosen, downloads each into the game's own folder by its file id, and writes the playlist. Launches the playlist. **Not yet seen on a device.** | `RomMLibrarySyncService.kt`, `promoteFolderDiscsToDiscModel`; `DownloadGameUseCase.kt`, `downloadMultiDiscGame`; `DownloadManager.kt`, `resolveAddonFolder`; `GameLauncher.kt`, `launchMultiDiscGame` |
| A one-file disc game that is a `.chd` (PlayStation, ADR-0070 amended 2026-12-17, read at 3.6.0-beta.5; Saturn, Dreamcast, PC Engine CD, Neo Geo CD and 3DO since 2026-12-18, read at 3.8.0; PSP since 2026-12-18, a DVD CHD in place of the ISO, read at 3.8.0) | Saved as it is and handed to the player: the size check and `requireZip` are for a ZIP. The built-in player's PlayStation cores (Beetle PSX HW, PCSX ReARMed, SwanStation) and DuckStation read CHD; so do Beetle Saturn, Flycast, Beetle PCE, NeoCD and Opera, zstd included (the ADR's table); PSP's PPSSPP, built-in or external, reads a zstd CHD from 1.17.1 (the ADR's PSP section). **Not yet seen on a device.** | `DownloadManager.kt` (`requireZip`); `libretro/LibretroCoreRegistry.kt`; `GameLauncherTest.kt` (a `.chd` handed to DuckStation) |
| Naming a game's folder | After the file name of the game's own entry, extension included: a split game's folder is `<disc 1 name>.zip`. | `DownloadManager.kt`, `romFileFolderName` |
| Disc records from an earlier listing shape | Kept through a sync. Only purging the platform (or clearing app data) removes them. | `RomMLibrarySyncService.kt`, `syncRom` |
| The name it asks a file by (read at 3.13.0) | The listed name cleaned as it is saved: without `\ : * ? " < > \| /`, runs of spaces made one, trailing dots and spaces dropped; not URL-encoded, so a `%` arrives bare. RomM ignores the name. The plugin lists names this leaves as they are (`fileSafe`) and matches by letters and digits (`sameFileName`). | `FileNames.sanitize`, `DownloadGameUseCase.kt`, `RomMApi.kt` |
| BIOS files | Learns a platform's files only from the platform's `firmware` field, and drops every row marked `missing_from_fs`. | `BiosRepository`, `reconcilePlatformFirmware` |
| A file's listed files (`files`) in the game's detail screen | Shows the game's own entry's files. A split game shows disc 1 there; the discs are tracked apart. | seen on the owner's device |

### PlayStation 3, Xbox and a set's launched file (read at 3.8.0 `68d5883`, 2026-12-18)

| Situation | What Argosy does | Read in |
|---|---|---|
| A PS3 game | Takes `iso`, `chd`, `pkg`, `zip`, `7z`, and unpacks a ZIP. Launches it in an external player: ARMSX3 (`com.armsx3`, `com.armsx3.play`) is handed the file's path as `path`, or the installed title's id as `title_id` when the file (or its folder) is a package; aPS3e (`aenu.aps3e`) is handed the path as `iso_uri`. The built-in player's `rpcs3` core does not exist. | `data/platform/PlatformDefinitions.kt`; `app/src/main/assets/emulators.jsonc`; `data/emulator/EmulatorRegistry.kt`, `pathOrInstalledTitle`; `data/download/ZipExtractor.kt`, its list of platforms always unpacked |
| An Xbox game | Takes `iso`, `xiso`, `zip`, `7z`; does not always unpack a ZIP. Its one player is the external app hakuX (`com.rfandango.haku_x`), started with a view intent carrying the file's URI. hakuX v1.3.0 hands a frontend's URI straight to its core, which reads an XISO or a full dump (`LauncherActivity.kt` `externalGame`, `native/core/xdvdfs.c`, in `github.com/rfandango/hakuX`). | `emulators.jsonc`, `hakux`; `PlatformDefinitions.kt` |
| A set unpacked into a folder | Launches the **first top-level file, in the ZIP's order, of a form it takes for the platform**. Its 3DS forms include `cia`, which Azahar does not boot, so a 3DS set lists its `.3ds` first (ADR-0091 decision 18). | `ZipExtractor.kt`, `classifyExtractedFile` |

### The changes pass (read at 3.3.0, 2026-12-05)

Argosy 3.3.0 has two library passes. The full pass pages each platform by `platform_ids`. The
changes pass asks the whole library once for what changed since its watermark. Every file below
is under `data/remote/romm/` unless named otherwise.

| Situation | What Argosy does | Read in |
|---|---|---|
| When the changes pass runs | Only from the home screen's automatic sync, once the last sync is over 7 days old, and only while an error-free full pass ran in the last 14 days and the sibling full pass is done. A manual sync, and every pass the changes pass fails, is a full pass. | `ui/screens/home/delegates/HomeSyncDelegate.kt`, `initializeRomM`; `domain/usecase/sync/SyncLibraryUseCase.kt`, `isChangesPassAllowed` |
| What it asks for | `GET /api/roms?updated_after=<watermark − 1 h>&order_by=id&order_dir=asc&limit=100&offset=N&with_char_index=false&with_filter_values=false&with_files=true`, **no `platform_ids`**. `updated_after` is `Instant.toString()`: UTC, `Z`, with 0, 3, 6 or 9 fractional digits. | `RomMLibrarySyncService.kt`, `doSyncLibraryChanges` (its hour of overlap); `RomMApiClient.kt`, `buildRomsQueryParams` |
| When it stops paging | At an empty page, a page shorter than 100, or once it has fetched `total` items. `total` therefore has to be the count of the filtered set. | `doSyncLibraryChanges` |
| The order it asks for | `order_by=id`, which it does not read back: each item is applied by its own id, so a stable order is all paging needs. | `doSyncLibraryChanges`, `syncRomPage` |
| An item's `created_at` and `updated_at` | **Not read.** `RomMRom` declares neither field. Only the server's filter uses the time. | `RomMModels.kt`, `RomMRom` |
| An item whose platform sync is off | Skipped. | `doSyncLibraryChanges` (`enabledRemoteIds`) |
| `rom_user` on a changed item | Applied, unless the device has an unsent change of its own for that game. | `syncRomInBatch`; `SyncScope.unsentUserProps` |
| The watermark | Set to the pass's start time (device clock) only when no item failed. A failure keeps the old watermark, so the next pass asks from the same time. | `doSyncLibraryChanges`, `setRommChangesWatermark` |
| Deletions | Not from the changes pass's items. With delete-orphans on, it asks `GET /api/roms/identifiers` once and removes the local games whose id is absent, keeping those with local files. An error or an empty list deletes nothing. | `reconcileDeletedRoms`, `missingServerRoms`; `ServerRomIds` |
| Multi-disc games among the changes | Grouped as in a full pass, and each sibling fetched by `GET /api/roms/{id}`. | `consolidateMultiDiscGames` |

"Couldn't back up this save" appeared when a game crashed at launch; no upload reached the server.
Its trigger in Argosy's source was not found.

### Deleting what the server no longer lists (read at 3.3.0, 2026-12-05)

All in `data/remote/romm/RomMLibrarySyncService.kt`. Deletion runs only with the `deleteOrphans`
sync filter on and `/api/permissions/me` answered (`RomMVisibility.Known`). "Removed" below means
`settleServerRemovedGame`: a row with no local ROM file is deleted; a row with one is kept under a
synthetic id and cut from the server, its save sync rows and remote save links dropped
(`preserveOrphanedGame`). Downloaded files are never deleted.

| Situation | What Argosy does | Read in |
|---|---|---|
| A full pass, per **listed** platform | Marks the platform's rows dirty, pages `/api/roms?platform_ids=<id>`, then removes each row the pages did not return unless `/api/roms/identifiers` names its id (`stillListed`). The list is fetched at most once a pass, lazily. | `syncOnePlatformOfPass`, `processPostPlatformSync`, `reconcileOrphans`, `ServerRomIds` |
| That platform's page answers non-2xx | The platform's sync is failed; its rows are not reconciled, and the pass skips the library-wide reconciliation below. | `syncPlatformRoms`, `processPostPlatformSync` (`result.error == null`), `doSyncLibrary` (`errors.isEmpty()`) |
| That platform's page answers 200 and empty | Every row of the platform is unseen, so each is removed unless the delete list names it. | `syncPlatformRoms`, `reconcileOrphans` |
| `/api/roms/identifiers` fails during a full pass | Per-platform reconciliation falls back to the pages alone: a row unseen in the pass is removed. Logged "deletions fall back to pass evidence". | `resolveSyncScope`, `reconcileOrphans` |
| Library-wide reconciliation (end of a full pass with no errors, and every changes pass) | Removes every server-backed row whose id is not in `/api/roms/identifiers`. A failed call withholds ("withholding"); an empty list withholds. | `reconcileDeletedRoms`, `missingServerRoms` |
| A platform missing from `/api/platforms` | Not synced in a pass, so not reconciled per platform; its local platform row and games stay (`cleanupLegacyPlatforms` only migrates a row that confidently matches a listed platform). Its rows are still subject to the library-wide reconciliation. | `doSyncLibrary`, `cleanupLegacyPlatforms` |
| One platform synced by id | `GET /api/platforms/{id}` first; a non-2xx ends the sync with nothing deleted. | `doSyncPlatform` |
| `rom_count` | Used as the page loop's expected total when above 0, and as the local platform's game count until the rows are counted. | `syncPlatformRoms`, `RomMPlatformEntity.kt` |

So a platform whose games cannot be read is safe only when it is not listed (or its page fails) **and**
the delete list either names its ids or fails. [ADR-0073](adr/0073-a-lost-platform-is-unlisted-everywhere.md)
leaves it out and fails the list. Grout's handling of a missing or empty platform was not read.

### Xbox and hakuX (read at Argosy 3.8.0 `68d5883ed` and hakuX `a7cdb5a97`, 2026-12-18)

Argosy plays Xbox only in hakuX (`com.rfandango.haku_x`), an external app it starts with a `VIEW`
intent on the file it saved (`assets/emulators.jsonc`, no `launch` block, so `LaunchDefinition`'s
defaults). Grout runs no Xbox emulator.

| Situation | What happens | Read in |
|---|---|---|
| A one-file game that is a ZIP of one file, no folder | Kept packed: Xbox is not in `ALWAYS_EXTRACT_ZIP_PLATFORMS`, so `shouldExtractArchive` asks whether the ZIP holds several files or folders, and it does not. hakuX is handed the `.zip` and cannot open it. | `data/download/ZipExtractor.kt`; `DownloadManager.kt`, `processDownloadedFile` |
| Unpacking at launch | Only for Argosy's built-in player (`isInProcess`); never for hakuX. | `data/emulator/GameLauncher.kt`, `extractArchiveIfNeeded` |
| When a game is downloaded as a set to unpack | When it lists more than one file (`needsServerBuiltZipExtraction`, `files.size > 1`); `has_multiple_files` is not read for this in 3.8.0, unlike 2.31.0's row above. | `data/remote/romm/RomMModels.kt`; `domain/usecase/download/DownloadGameUseCase.kt` |
| What hakuX opens | An XISO or a full disc image, the game partition found at 0, `0x18300000`, `0xFD90000` or `0x2080000`; its library lists `iso`, `xiso`, `cso` and `cci`. No ZIP or 7z reader. | `native/core/xdvdfs.c`, `nc_disc_open`; `android/.../data/GameScanner.kt` |

So an Xbox game is listed as its image, never a ZIP (ADR-0070, amended 2026-12-18): an XISO from one of
the owner's XISO sets where one is confidently the game (a third of the size; hakuX finds the game
partition at 0), else the catalogue's full Redump image. Either is one `.iso`, saved and handed over as it is.

### DOS and DOSBox Pure (read at Argosy 3.8.0 `68d5883ed`, Grout `a01f68c` and DOSBox Pure `9f82967`, 2026-12-18)

A DOS game is one Total DOS Collection ZIP, listed and served as it is
([ADR-0096](adr/0096-dos-from-the-total-dos-collection.md)). Here both clients want the same shape.

| Situation | What happens | Read in |
|---|---|---|
| Argosy, a one-file `dos` game that is a `.zip` | Kept packed: `dos` is in `ZIP_AS_ROM_PLATFORMS`, so `shouldExtractArchive` answers no and `extractArchiveIfNeeded` hands the ZIP over as it is. The default core is the built-in DOSBox Pure. | `data/download/ZipExtractor.kt`; `data/emulator/GameLauncher.kt`; `libretro/LibretroCoreRegistry.kt`; `data/emulator/EmulatorRegistry.kt` |
| Grout, the same game | Saved packed (*Archived Downloads*, its `UnzipDownloads`, does nothing by default) into the firmware's DOS folder: `DOS`, `dos` or `pc` by firmware. Allium, MinUI, NextUI and TrimUI have none. | `download/extract.go`; `cfw/*/data/platforms.json` |
| DOSBox Pure, a ZIP | Mounted as `C:`; the first disk image inside mounted as `A:` or `D:`. One executable is run at once; several are listed in its start menu, and the one picked can be kept as the auto start. No `.conf` needed. | `README.md`, "Load Games from ZIP", "Auto Start" |

So a DOS game is never listed as another archive (`listed-copy.ts`): Grout would be sent a folder set,
unpack it and launch its first file.

## Grout (read at 5.4.1.0)

| Situation | What Grout does |
|---|---|
| A game with `has_multiple_files` true | Downloads `/api/roms/{id}/content/<fs_name>` and unzips it into a folder named `fs_name_no_ext`. A real ZIP is required. |
| A multi-disc game whose every disc is a trusted CHD (ADR-0070, amended 2026-12-19; read at 5.4.1.0 `14841163`) | Listed that folder set, a ZIP of the CHDs and `<title>.m3u`; unpacked as above, then launches `<fs_name_no_ext>.m3u` in the ROM folder or the first `.m3u` in the folder (`download/extract.go`, `multiFileGamePath`); muOS lifts the playlist a level and prefixes its lines (`cfw/muos/rom_organizer.go`). **Not yet seen on a device.** |
| A one-file game that is a `.chd` | Saved under `fs_name` and never unpacked (`IsArchive`, `download/extract.go`, takes `.zip` and `.7z` only). The firmware's PlayStation emulator opens it: PCSX ReARMed on every firmware Grout knows, and Beetle PSX, DuckStation or SwanStation on some (`cfw/<firmware>/data/save_directories.json`); for Saturn, Dreamcast, PC Engine CD, Neo Geo CD and 3DO the firmwares' cores are those ADR-0070's 2026-12-18 table checks. **Not for PSP**: a PSP game is never listed to Grout as a CHD, since which PPSSPP a firmware ships (zstd CHDs need 1.17.1) is not in Grout's source (ADR-0070, "PSP, to Argosy"). **Not yet seen on a device.** |
| A one-file game that is a `.zip` | Left packed unless its `UnzipDownloads` setting is on (off by default, `ui/download.go`). So a game listed as a trusted ZIP is shown to Grout as a folder set, which it always unpacks (ADR-0070, amended 2026-12-18). |
| Launching a folder with no `.m3u` | Launches the first file in the folder, which for a disc with tracks is a track, not the cue. **Not yet seen on a device.** |
| Ids | Must fit a 32-bit `int`. A disc entry's id does not, which is one reason Grout is never shown one. |

## What to do with a client report

1. Read the plugin log for what the device asked for: `hosted/scripts/db.sh logs '[download]'`.
   Ether's calls log keeps 200 rows and is no use for this.
2. Find the row above that matches, or read the client's source for the case and add a row.
