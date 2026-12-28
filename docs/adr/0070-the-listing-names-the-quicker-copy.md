# ADR-0070: A game served as a trusted set's archive is listed as that archive

- **Status:** Accepted
- **Date:** 2026-12-01
- **Supersedes:** [ADR-0069](0069-the-quicker-copy-is-the-same-file.md) (a quicker trusted copy only
  when it holds the catalogue's file)
- **Amends:** [ADR-0050](0050-quickest-load-first.md), decision 2 (`quickerTrusted`, now
  `quickerArchive`): the choice stands, and the RomM listing follows it
- **Related:** [ADR-0049](0049-trust-r-roms-sets-by-name.md), issue #4, `intake/quicker.ts`,
  `intake/resolve.ts` (`quickerArchive`), `romm/payload.ts`, `romm/routes.ts`,
  `CODING_STANDARDS.md` ("What a client is told must be what it gets")

## Context

ADR-0050 lets a trusted set's archive on archive.org take a checksum-proven file's place when it is at
most `QUICKER_TRUSTED_RATIO` of its size: same host, same rate, so the smaller loads sooner. The RomM
listing still described the catalogue's file. Seen on the test instance, 2026-12-01 (#4): a
GameCube game was listed as `….iso`, 1,459,978,240
bytes, and served as a 198,714,354-byte zip holding an `.rvz`. Argosy refuses a disc smaller than it
was told (`docs/client-landscape.md`, `ZipExtractor.validateArchive`); Grout saves a one-file game
under its `fs_name`, so the zip landed named `.iso`.

ADR-0069 fixed this by giving up the quicker copy whenever it held another format. **The owner
decided otherwise**: the quicker load is the rule, and the listing is what was wrong. ADR-0069
rejected listing the archive on the grounds that the listing is fixed at sync while what is served is
only known after the archive is read. That holds for what the archive *contains*, but not for which
copy is *chosen*: `quickerTrusted` decides from local state alone (the platform's index, the r-Roms
set list, the absent record, the owner's settings), so the listing can make the same decision.

## Decision

1. **ADR-0050's choice is restored.** The resolve no longer reads the quicker archive and then falls
   back to the proven file (ADR-0069's change to the index lookup is reverted). An archive already
   read without the game (`knownAbsent`) is still passed by.
2. **One decision, `quickerArchive`** (`intake/resolve.ts`), asked by the resolve (`streamFromDigest`),
   by every RomM route that lists a game (`/api/roms`, `/api/roms/{id}`, the checksum lookup) through
   `listedArchives` (`intake/quicker.ts`), and by the content route. It is ADR-0050's rule, with the
   checksum-proven file found by the catalogue's SHA-1 and the archive.org source on.
3. **The listing names the archive.** For a one-file game the decision chooses an archive for, every
   field a client reads is the archive's: `fs_name` and `files[0].file_name` its own name (without its
   set's folders), `fs_name_no_ext` that name without `.zip`/`.7z`, `fs_size_bytes`, `size` and
   `files[0].file_size_bytes` its size as the index holds it, `full_path` under the platform folder,
   and no checksum (the catalogue's are the file inside's).
4. **The download is that archive, whole.** The content route answers to the archive's name alone and
   mints a source-scoped ticket, `source: "quicker"` (`QUICKER_SOURCE`), whose resolve answers that
   archive and nothing else (Ether opens only the ticket's source): the remembered copy at once, or
   pending while `prepare-item` fetches it. Whole even when its member is the catalogue's own file, so
   the bytes always match the listing. The fetched archive is kept as `trusted:v1:quick:<sha1>`.
5. **The archive must hold the game.** The job keeps it when its size is the index's and exactly one
   member passes the confident-name rule (`confidentMatch`, ADR-0049); a ZIP's members are read from
   its own directory, so this costs no hashing. Otherwise it is noted absent (`noteAbsent`), so the
   decision passes it by and the game is listed and served as the proven file from the next listing.
6. **Ether's own player** resolves the game unscoped, as before: ADR-0050 and ADR-0049 unchanged (the
   quicker archive is read first; its member is served as itself when it is the catalogue's format or
   checksum, the whole archive otherwise).
7. Multi-file games (ADR-0016, ADR-0058, ADR-0059) and Argosy's disc entries (ADR-0062) are unchanged:
   this is for a game of one file.

## Amended 2026-12-01: the absent note, and a remembered copy, bypassed the decision

**Seen on 0.60.15.** A GameCube game was still listed as its ISO (1,459,978,240 bytes, `files` the ISO),
and `/content/<the ISO's name>` answered 200 with the 198,714,354-byte zip in 0.26 s, from the remembered
`trusted:v1` record. The disagreement had turned the other way round. Two faults:

1. **"No member with the checksum" was written as "not this game".** The game's own job
   (`lookupIndex`, `intake/resolve.ts`) read the trusted zip, found no member with the ISO's SHA-1,
   noted it absent (`noteAbsent`) and *then* chose its RVZ as the trusted copy. Every trusted copy in
   another format is noted absent this way, by definition, so once Ether's player (or any unscoped
   resolve) had read the archive, the decision passed it by and the listing named the ISO. On the test
   instance eight GameCube games held both a `trusted:v1` record and an absent note for its archive;
   that game's were both written at 01:23 UTC, before ADR-0069.
2. **A remembered trusted copy answered whatever the listing said.** `fromVerified` serves
   `trusted:v1:<sha1>` first, so the ISO's own ticket was answered by the zip.

**The fix.**

- An archive is noted absent only when it holds no copy of the game: no member with the checksum
  and, for a trusted set's archive, no member confidently the game by name (`chooseTrusted` refused
  it). The record's meaning changed, so `remote:v1` became `remote:v2` and rebuilds.
- **One decision for all three answers**, `oneFileDownload` (`intake/resolve.ts`): the quicker archive,
  the proven file, or no proven file (ADR-0049's ground). `quickerArchive` is its first answer. A
  remembered trusted copy of a one-file game answers the game's own resolve only where the decision
  serves it (`trustedCopyServes`): when there is no proven file, or when it was taken from the chosen
  quicker archive. Otherwise the game is listed and served as the proven file and the record is passed
  by, not forgotten. One part of a multi-file set is unchanged.
- The quicker archive's ticket takes the game's `trusted:v1` copy when it is that archive whole
  (`heldQuicker`), so a download after a play fetches nothing again.

Tests (`test/trusted.test.ts`): after the player's job the game is still listed and served as the zip,
not noted absent, and fetched once; a remembered copy whose archive is noted absent, or is no longer
the quicker load, is passed by and the ISO is served at the listed size; with no proven file the
remembered copy still answers. Both failed before the fix the way the instance did (listed 4,160
bytes, served the 226-byte zip).

**Not covered** then, and covered by the next amendment: a game with no proven file (ADR-0049) was
still listed as the catalogue's file and could be served a trusted archive of another name and size. A
Minerva release offered after the proven file failed was the same case.

## Amended 2026-12-01: a game with no checksum-proven file (#5)

**The gap.** With no loose file in the index holding the catalogue's SHA-1, the decision answered
`unproven`, the listing named the catalogue's file (an ISO, its size), and the game's own resolve
served what ADR-0049 found: a trusted set's zip, whole, when its one confident member was another
format (an RVZ). On the test instance every GameCube and Wii game served so (three GameCube games and a Wii game) was listed as its ISO. A Minerva release matched by name on a disc platform
was offered whole too, from a search the listing never saw.

**The rule widens; the decision is still `oneFileDownload`.**

1. **No proven file, on a disc platform** (`media: "optical"`): the trusted set's archive is chosen
   whenever ADR-0050's conditions hold apart from the size comparison, which has nothing to compare
   with: the index's name lookup finds an archive (`.zip`, `.7z`, `.rar`), r-Roms names its set, its
   name is confidently the game's, it is not noted absent, and the job may download it (the owner's
   download limit; over it the index tier refuses it anyway). `QuickerArchive.proven` is then null.
   The listing, the `quicker` ticket, its job and the remembered copy behave exactly as decisions 3 to
   5 say, so the archive is listed and served whole, its own format or another.
2. **Not on a cartridge platform.** There a trusted set's archive holds the catalogue's file by
   checksum almost always (No-Intro's per-game zips); that file is extracted and served as the listed
   file, and listing every cartridge game as a zip would hand the clients another shape for no gain.
   Such a game stays `unproven`.
3. **A trusted copy served whole is served only under a listing that names it.** Where the decision
   does not choose the archive (`proven`, or `unproven`: a cartridge platform, a set r-Roms does not
   list, an archive over the download limit), the game's own resolve does not serve a trusted
   archive whole: `chooseTrusted` refuses it with the reason, without noting it absent (it holds the
   game) or remembering it, and a remembered copy in another format than the catalogue's file is
   passed by (`trustedCopyServes`). A trusted member in the catalogue's own format is still served as
   itself.
4. **A Minerva release is not served under a listing that does not describe it.** Minerva is found by
   a search when the game is played, and offered only when archive.org has nothing: the listing cannot
   know it. Of the two answers (refuse it, or list it once known), refusing is the one that keeps
   "a stale client gets a refusal, never other bytes": the resolve cannot tell a client's download
   ticket from Ether's own player (both resolve unscoped, `docs/upstream/contract.md`), so a release
   listed only after it was found would first reach every client that synced before under the old
   name. On a disc platform `trustedSource` (`providers/minerva.ts`) therefore offers no archive (it
   would be served whole) and no loose file of another format than the catalogue's; the reason names
   the file, and the play falls to the next source or is refused. A cartridge's file inside its zip is
   offered as before. A Minerva release that declares the catalogue's checksum is unchanged.

**What a client sees.** One that synced while the decision named the catalogue's file (the platform's
index not yet built, or the archive noted absent since) and asks for that name is answered as above:
a copy in the catalogue's format, or a refusal naming the archive, never the archive's bytes. One that
synced the archive and asks for it after the job found it is not the game gets the ticket's refusal
("listed as … again"), and its next sync lists the catalogue's file, which, with no proven file and the
archive absent, is refused with the reason. The index built after a client's sync remains a race: a
download of the catalogue's name started before the index exists may be answered, once the job has
built it, by the archive the decision now names.

**Cost.** No new kind of read. A disc platform's page with no proven files now also reads the name
buckets, the r-Roms index and the absent shards, each once (`readOnce`); measured on the in-memory
host for 120 such games (`test/trusted.test.ts`): within the same bound as above, at most the lookup
record, the r-Roms pointer and 64 absent shards from KV, and 16 + 16 + 1 blobs. A cartridge platform
still stops at the lookup record when its sets publish no loose checksum, and otherwise at the digest
bucket.

**Tests** (`test/trusted.test.ts`, #5): a game with only a trusted archive, holding an RVZ or the ISO
itself, is listed as the archive and downloads exactly its bytes; an archive read without the game
lists the ISO again and is refused with the reason; the listing and the resolve agree, through the
content, resolve and job routes, for the no-proven shapes; a remembered copy is served with no proven
file only where the listing names its archive; a cartridge game's trusted zip holding another format
is not served whole under its listing. `test/minerva.test.ts`: a disc platform's trusted zip or loose
RVZ is not offered.

## Amended 2026-12-01: the debrid's copy, and a game only Minerva holds

[ADR-0071](0071-the-debrids-copy-of-the-listed-archive.md) widens the decision (`oneFileDownload`). A
`quicker` archive's download takes a held copy, then Minerva's file of exactly that name and size
(by the set's torrent) through the debrid, then archive.org's; and on a disc platform a game with no
copy on archive.org is listed as Minerva's archive at the torrent's exact size, served by the debrid
or refused with the reason. Point 4 of the #5 amendment stands for a listing that names the
catalogue's file.

## Amended 2026-12-02: the listed copy, one module, decided once a call

The decision moves out of `intake/resolve.ts` into **`intake/listed-copy.ts`**, the **listed copy**
(GLOSSARY.md), with everything that obtains its archive (the former `intake/quicker.ts`): `decideCopy`
and `decisionFor` decide, `listedArchives` lists, `listedCopySource`, `prepareListedCopy` and
`debridAnswer` serve and fetch. Decision 2's "one decision" now also means one per call: Ether's play
route makes one (`decisionFor`) that the debrid answer and every local tier share, and the tiers take
it as their input instead of asking again. A remembered copy answers, and an archive is served whole,
by two rules read off that decision (`servesCopy`, `servesWhole`), not by deciding a second time after
the archive is read; a one-file game's index tier reads the archive the decision chose.

**A play's decision is bounded by its deadline; a listing's never is.** Out of time, the play answers
*pending* and the job, which has no deadline, decides. A listing always finishes, so what a page names
is what its download serves. Decision 6 stands: Ether's player still serves the member as itself where
it is the catalogue's format. The play, the ticket, its job and the listing read the game's title by
one rule (`requestTitle`, `intake/request.ts`).

Nothing is stored: "Cost" below still holds, and `readOnce` still serves a listing page.

## Amended 2026-12-17: a disc game may be listed as one CHD (owner decision)

The owner decided on 2026-12-17 that a disc game may be listed and served as a single CHD from a
trusted Redump CHD set (r-Roms names one for PlayStation, and `chd-zstd` sets for 3DO, PC Engine CD,
Neo Geo CD and Jaguar CD). One file is smaller and quicker to fetch than the cue sheet and tracks, and
spares the clients' multi-file handling: speed first, as in ADR-0050.

1. **This amends point 7** for these sets: a multi-file disc game whose trusted set holds it as one CHD
   is a game of one file for the listed copy, named as that CHD. Other multi-file games are unchanged.
2. **And amendment 4 above**: on a disc platform a CHD from such a set is not "another format than the
   catalogue's", because ADR-0049 already accepts CHD for these platforms by name.
3. **PlayStation first.** Its usual cores in Grout and Argosy have read CHD for years. Each other
   platform is enabled only once its clients' usual cores are checked to read that set's CHD
   (zstd-compressed for the `chd-zstd` sets), with the check recorded here.
4. **The listing names it before a client can ask for it**, so "a stale client gets a refusal, never
   other bytes" holds: switching a platform to CHD changes its listing, and the existing rules for a
   changed decision apply.

### How it is built (2026-12-17, #44)

**The sets.** r-Roms' PlayStation page (`Sony/sony-playstation`) names five Redump CHD items beside the
five ZIP parts (`example_playstation_part1`…`5`): `example_psx_chd` (USA, 2,016 CHDs), `example_psx_chd_eur` (2,057),
`example_psx_chd_jap` (4,161), `example_psx_chd_jap_p2` (683) and `example_psx_chd_misc` (1,740), each a folder of one CHD a
disc named as Redump names the disc. All are restricted to signed-in accounts, like the ZIP parts; the
plugin's fetches carry the account. `example_psx_chd` also holds a `CHD-Improvements/` folder of patched
games under other names, which the exact-name rule below never takes. The test instance's PlayStation
index already read all five; it filed their CHDs only by SHA-1, which no catalogue file has.

**Measured on archive.org (2026-12-17), CHD against the trusted ZIP of the same disc:**

| Game | CHD (`example_psx_chd`) | ZIP (`example_playstation_part4`/`5`) | CHD / ZIP |
|---|---:|---:|---:|
| PlayStation game 1 | 324,574,199 | 504,126,499 | 64 % |
| PlayStation game 2 | 310,331,854 | 405,509,395 | 77 % |
| PlayStation game 3 | 311,639,500 | 422,128,691 | 74 % |
| PlayStation game 4 | 477,447,016 | 602,357,532 | 79 % |
| PlayStation game 5 | 438,441,786 | 643,217,032 | 68 % |

Every one is multi-track (CD audio). The uncompressed cue sheet and tracks are larger still.

**The decision** (`discChd`, `intake/disc-chd.ts`), from local state only, so the listing, the ticket and
its job make the same one:

- the platform is in `CHD_PLATFORMS` (`psx` alone);
- the game is one disc with one cue sheet (`wholeSheet`, as ADR-0059), or one disc of a multi-disc
  game's Argosy entries (below);
- the set index files a CHD under the disc's lookup key (`discImages`: a set's loose `.chd` files,
  kept in their own buckets beside the digest buckets, `collections:lookup:v1` `images`), in a set
  r-Roms names, **named exactly as the cue sheet** (case aside), the newest set's when several hold it;
- it is not noted absent for the sheet's SHA-1 (`knownAbsent`), the archive.org source is on, and the
  owner's download limit lets a job fetch it (`jobFetches`).

**Identity: trusted set and exact name, not a checksum.** The catalogue's checksums are the sheet's and
the tracks', and a CHD's SHA-1 is its own, so as ADR-0049 trusts a set's archive, the copy is trusted
because r-Roms names its set and its name is the release's. The rule is stricter than ADR-0049's
`confidentMatch`: Redump CHD sets name each disc exactly as Redump does, so anything else under the same
title (a preview, a patched copy, another region) is not it. The one check after the fetch costs
nothing: its size must be the index's and it must begin with a CHD's tag (`MComprHD`). A copy that fails
is noted absent and discarded, so the decision passes it by and the game is listed as its ZIP again
(the ADR-0059 archive or the built ZIP); a client that synced the CHD is refused with the reason.

**The listing and the download.** Every route that lists a game (`listedArchives`) names the CHD as a
one-file game's listed archive is named: `fs_name` and `files[0].file_name` the CHD's own name,
`fs_name_no_ext` without `.chd`, its size from the index, `has_multiple_files` false, no checksum. The
content and file-content routes answer to that name alone, with a source-scoped ticket `chd`
(`CHD_SOURCE`); its resolve (`chdSource`) answers the held copy, or pending while `prepare-item` fetches
it (`prepareChd`), kept as `trusted:v1:chd:<sheet sha1>`. Ether's own player still resolves the game's
files unscoped (decision 6). The PlayStation index is rebuilt once to file its CHDs (index revision 6);
the built catalogue does not change, so `INGEST_FORMAT` does not.

**What the clients do with it** (`docs/client-landscape.md`): a one-file game that is not a ZIP. Argosy
saves it and hands it to the core; its archive size check is for a ZIP (`ZipExtractor.validateArchive`,
`DownloadManager.kt` `requireZip`). Grout saves it under `fs_name` and does not unpack it (`IsArchive`,
`download/extract.go`, takes only `.zip` and `.7z`).

**A multi-disc game (owner decision, 2026-12-17; since 2026-12-28 the CHDs are listed as the files of one game, ADR-0062's
amendment).** When a trusted CHD set holds **every** numbered
disc under its exact name, Argosy's disc entries (ADR-0062) are those CHDs: the game's own id is disc 1
listed as `<disc 1>.chd` (`fs_extension` `chd`, the CHD's size), each later disc's derived id lists its
own CHD, linked as siblings, and each download is a ticket scoped `chd:<disc>`, answered by that disc's
CHD alone (`chdDiscs`, `romm/discs.ts`; the plan is remembered as `discs:v2`, its old shape dropped).
CHDs come before the discs' trusted ZIPs. **The playlist is Argosy's own**: it joins the siblings and
writes `<title>.m3u` from the discs' files, CHD among the formats it takes
(`data/emulator/M3uManager.kt`, `generateM3u`), as it does for the ZIP entries. A game with any disc no
CHD set holds keeps its current shape (the discs' ZIPs, else one ZIP). A disc's CHD found not to be
one is noted absent and the game's disc plan forgotten, so its next listing is planned again.

**Grout is still shown one ZIP of every disc's cue sheet and tracks, with its playlist** (ADR-0058,
ADR-0059 decision 6): it needs a ZIP for a multi-file game (`ExtractMultiFile`), and Ether streams a
multi-file game's ZIP from the item's published parts, laid out by their sizes and CRC-32s
(`sources/zip-layout.ts`); the plugin cannot build a ZIP of CHDs in the cache (ADR-0062). Giving Grout
the CHDs and a playlist in that ZIP needs the item republished with the CHDs as its parts (each with
the CRC-32 archive.org publishes, which the index does not keep yet), and the listing sized from them:
a separate change, not made here. **Made on 2026-12-19** (#68, "Grout, a multi-disc game as a ZIP of its
CHDs", below).

**The cores checked** (2026-12-17; Argosy v3.6.0-beta.5 `6acf05dc`, Grout v5.4.1.0 `14841163`, cores at
libretro's current sources):

- **Argosy's built-in player** offers Beetle PSX HW (`mednafen_psx_hw`, the default), PCSX ReARMed and
  SwanStation for `psx` (`libretro/LibretroCoreRegistry.kt`, "Sony PlayStation"), libretro's Android
  builds. Its recommended external players are DuckStation, ARMSX1 and RetroArch
  (`data/emulator/EmulatorRegistry.kt`, `recommendedEmulators`), RetroArch with PCSX ReARMed preferred
  (`preferredCores`) or SwanStation or Beetle PSX (`retroArchCorePatterns`). `psx` lists `chd` among its
  extensions (`data/platform/PlatformDefinitions.kt`), and Argosy's tests hand a `.chd` to DuckStation
  (`GameLauncherTest.kt`).
- **Grout** has no player: it saves into the device's firmware folder, whose PlayStation emulators
  (`cfw/<firmware>/data/save_directories.json`) are PCSX ReARMed everywhere (MinUI and NextUI's `PS`
  pak, Onion, TrimUI, Koriki, Allium, Leaf, Spruce, muOS), and Beetle PSX, DuckStation and SwanStation
  on muOS, Spruce and Leaf; Batocera and Knulli use their own libretro builds.
- **Each reads CHD**: PCSX ReARMed's Android build compiles libchdr with its LZMA and zstd decoders
  (`jni/Android.mk`, "libchdr"); Beetle PSX builds with `HAVE_CHD = 1` and libretro-common's CHD reader
  with zlib, LZMA, FLAC and zstd (`Makefile`, `Makefile.common`); SwanStation's `cd_image_chd.cpp` links
  libchdr (`src/common/CMakeLists.txt`). DuckStation (SwanStation's upstream) lists CHD among its
  formats; its source was not read here. ARMSX1 is closed source and not checked. The PlayStation
  sets' compressors are read from each fetched CHD's header and written in the job's line.

**Seen on the test instance** (0.60.118, 2026-12-17, by `curl` through the RomM API): after the
PlayStation index was rebuilt (139 sets), PlayStation game 1 (above) was listed as its CHD, 324,574,199
bytes, `has_multiple_files` false, and arrived as that file; PlayStation game 5, never prepared before,
arrived whole as its 438,441,786-byte CHD in one request in 129 s (the trusted ZIP is 643,217,032
bytes). Both headers read CHD v5 with `cdlz`, `cdzl` and `cdfl` (LZMA, zlib and FLAC for CD), which
every core above reads; no zstd. Not yet seen on a device. On 0.60.120 a three-disc PlayStation game, asked for as Argosy asks
(OkHttp), was listed as three sibling entries, its discs' CHDs (482,492,749, 465,431,282 and
420,211,722 bytes), and each downloaded as its CHD by its `chd:<disc>` ticket, fetched in about 1.5 to
2 minutes each; asked for as Grout asks, it was the one ZIP of every disc's files, 2,881,609,472 bytes.

**An evicted CHD bucket rebuilds the index.** Seen on the test instance the same evening: after two
CHD downloads the cache evicted the PlayStation index's buckets, and PlayStation game 1 was listed as its
ZIP again, with nothing due to rebuild the index for a week. `discImages` now drops the platform's
lookup record when its bucket is gone, as the archive lookup does, so maintenance builds the index
again and the CHDs are listed once it has; in between the game is listed in its earlier shape.

**Other platforms**, each added to `CHD_PLATFORMS` only after this is checked and written here. Saturn,
Dreamcast, PC Engine CD, Neo Geo CD and 3DO were added on 2026-12-18 (below); still out:

- **Jaguar CD** (a `chd-zstd` set): which core each client uses for it at all, then its CHD reader;
  not read yet.
- **Sega CD, PS2**: r-Roms names no CHD set on archive.org for these. Sega CD's `example_segacd_chd` is dark
  (no files), and Minerva's mirror of it reaches a client only through the debrid; PS2 has none.
  (Written first as "Sega CD, PSP, PS2"; PSP's sets were there, and were added on 2026-12-18, below.)

### Saturn, Dreamcast, PC Engine CD, Neo Geo CD and 3DO (2026-12-18)

**The sets**, each trusted (r-Roms names it) and each disc named exactly as Redump names it: `example_saturn_chd`
(2,387 CHDs, in `CHD/<region>/` folders), `example-dc-chd-zstd` (1,396), `example-pcecd-chd-zstd`
(545), `example-ngcd-chd-zstd` (111) and `example-3do-chd-zstd` (639). **Their compressors**, read from one
CHD's v5 header in each (by a 64-byte range read): Saturn `cdlz`, `cdzl`, `cdfl` (as PlayStation's, no
zstd); Dreamcast `cdzs`, `cdzl`, `cdfl`; PC Engine CD and Neo Geo CD `cdzs`, `cdfl`; 3DO `cdzs` alone. So
every core but Saturn's must decode CD zstd (`cdzs`).

**The cores** (Argosy 3.8.0 `68d5883ed`; Grout's `cfw/<firmware>/data/save_directories.json`; each core
at its default branch on 2026-12-18; `supported_extensions` from libretro-core-info `949b1ff9db`):

| Platform | Argosy (built-in; RetroArch's preferred core) | Grout's firmwares | CHD reader, and its zstd |
|---|---|---|---|
| Saturn | Beetle Saturn; YabaSanshiro, then Yabause, Beetle Saturn, Ymir | Beetle Saturn, YabaSanshiro, Yabause | Beetle Saturn `0094b49fc0`: libretro-common's `rchd` (`Makefile.common`, `HAVE_CHD`, the four `HAVE_RCHD_*` codecs; `jni/Android.mk` `HAVE_CHD := 1`). YabaSanshiro (`libretro/yabause@yabasanshiro` `848ad362e9`): libchdr with LZMA, FLAC and zlib (`yabause/src/libretro/Makefile.common`). Kronos (`@kronos` `3791ffb222`): libretro-common's libchdr. All list `chd`. The set needs no zstd |
| Dreamcast | Flycast; Flycast | Flycast on every firmware that has one (MinUI and NextUI `DC`, TrimUI `reicast`: folder names only) | Flycast `af8f31fbb6`: `rchd` with `-DHAVE_RCHD_ZSTD -DHAVE_RZSTD` (`Makefile`, `jni/Android.mk`); lists `chd` |
| PC Engine CD (`tgcd`) | Beetle PCE; Beetle PCE Fast, then Beetle PCE, Geargrafx, Mesen | Beetle PCE Fast, Beetle PCE | Beetle PCE Fast `2e08e70fdb` and Beetle PCE `974fe085a9`: libchdr with its zstd decompressor (`Makefile.common`, `deps/zstd`; `cdzs` in `libchdr_chd.c`). Geargrafx `da22698d80`: libchdr with `cdzs`. Mesen 2 has no CHD reader (its third pattern only) |
| Neo Geo CD (`neogeocd`) | NeoCD (FBNeo the fallback); NeoCD, then FBNeo | NeoCD | NeoCD `b1e04c738c`: `rchd`, `HAVE_RCHD_ZSTD` in `LIBRETRO_COMMON_FLAGS`, shared by `jni/Android.mk`; lists `cue|chd`. FBNeo `88957b22ab`: its own libchdr with `libchdr_codec_zstd.c` (`INCLUDE_CHD_SUPPORT = 1`), though its `.info` lists no `chd` |
| 3DO | Opera; Opera | Opera (muOS) | Opera `ad9d717a44`: `rchd` with `HAVE_RCHD_ZSTD` (`Makefile.common`; `jni/Android.mk` `HAVE_CHD = 1`); lists `chd` |

Batocera and Knulli build their own cores, not read. Neo Geo CD's and Saturn's BIOS files are served
as before; a CHD changes nothing about them. Argosy writes its playlist (`M3uManager.kt`) only for
`psx`, `saturn`, `dreamcast`, `dc` and `amiga`: a multi-disc 3DO game in CHDs (23) is its sibling entries
with no playlist, as its disc ZIPs already were.

**The index.** Those platforms' set indexes were built before revision 6 filed loose CHDs, so their
search revision is raised to 8 and maintenance rebuilds them once.

**Measured offline** (2026-12-18, catalogue-30, real set discovery against archive.org, the plugin's own
`discChd` per game and per disc): listed as CHDs, single-disc and multi-disc games whose every disc has
one: Saturn 1,919 + 120 of 2,904, Dreamcast 1,424 + 72 of 2,599, PC Engine CD 269 of 727, Neo Geo CD 119
of 243, 3DO 608 + 23 of 931 (4,554 games). Against the trusted ZIP each single-disc game was listed as
before: Saturn 168.7 GB smaller, Dreamcast 119.4, PC Engine CD 31.9, 3DO 18.4, Neo Geo CD 17.9 (about
356 GB).

For every platform the same three things: the set r-Roms names and its folder naming (exact Redump
names), the cores each client uses (Argosy's registries above, Grout's `save_directories.json`), and
each core's CHD codecs against the set's (`zstd` for the `chd-zstd` sets).

### PSP, to Argosy (2026-12-18)

**The sets.** r-Roms names `example-psp-chd-zstd-part1` and `part2` (2,856 CHDs), both trusted. Each is
named exactly as the Redump ISO, and one header read by range is a CHD v5, codec `zstd`, hunk 2048: a
DVD CHD (`chdman createdvd`), about 7% under the Redump ZIP (an average of 635 MB against 680 MB). The
earlier reason above, that r-Roms names no PSP CHD set, was wrong.

**The shape.** A PSP game is one ISO, not a cue sheet and tracks, so `discChd` takes the game's one
`.iso` in the sheet's place (`IMAGE_CHD_PLATFORMS`, `chdStandIn`): the CHD named as the ISO, remembered
by the ISO's SHA-1 (`trusted:v1:chd:<sha1>`, noted absent under it). The listing names it as a one-file
game's CHD (`ListedArchive.chd`), and the download is the `chd` ticket, not the quicker archive's. The
PSP index is rebuilt once to file the CHDs (index revision 10).

**The clients.**

- **Argosy 3.8.0** (`68d5883ed`): `psp` takes `chd` (`PlatformDefinitions.kt`). Its built-in player
  is libretro's PPSSPP core (`LibretroCoreRegistry.kt`), and its external player is PPSSPP, Gold or
  Legacy (`assets/emulators.jsonc`). PPSSPP opens a CHD through `CHDFileBlockDevice`
  (`Core/FileSystems/BlockDevices.cpp`), and its libchdr submodule (`47d7941`) decodes zstd. Its
  history dates CHD to 1.17 ("now fully supported (use `chdman createdvd`!)") and zstd to 1.17.1
  ("Update libchdr with zstd support"). Argosy's player and the Play Store's PPSSPP are both newer.
- **Grout** (5.4.1.0): it saves a `.chd` and does not unpack it, and its firmwares' PSP player is
  PPSSPP (`cfw/<firmware>/data/save_directories.json`: Knulli, Batocera, MinUI, NextUI, muOS, Spruce,
  TrimUI). **Which PPSSPP each firmware ships is not in Grout's source**, and one older than 1.17.1
  cannot read these CHDs. So Grout keeps the shape it had (the ISO, or the trusted ZIP as a folder
  set), and only Argosy's listing (`wantsDiscEntries`) names the CHD (`listedArchives`'s `argosy`).
  Revisit when a firmware's PPSSPP version can be read.

**Not yet seen on a device.**

### Grout, a multi-disc game as a ZIP of its CHDs (2026-12-19, #68)

Grout was still listed that three-disc PlayStation game as the 2,881,609,472-byte ZIP of its discs' cue
sheets and tracks, where its three CHDs are 482,492,749, 465,431,282 and 420,211,722 bytes.

**What Grout does with it** (read at Grout v5.4.1.0, `14841163`): a game with `has_multiple_files` is
downloaded as one ZIP and unpacked into a folder named `fs_name_no_ext` (`download/extract.go`,
`ExtractMultiFile`); it then launches `<fs_name_no_ext>.m3u` in the ROM folder or the first `.m3u` in
the unpacked folder (`multiFileGamePath`). muOS moves the playlist up a level and prefixes each line
with the renamed folder (`cfw/muos/rom_organizer.go`), whatever the files are. So a ZIP of the CHDs and
a playlist naming them is launched as the playlist; the firmwares' PlayStation emulators (above:
PCSX ReARMed everywhere, Beetle PSX, DuckStation, SwanStation on some) each open an `.m3u` of discs, CHD
among the formats they read. The other `CHD_PLATFORMS` but PSP get the same (`CHD_SET_PLATFORMS`), on
the cores this section's 2026-12-18 table checked. **Not yet seen on a device.**

**The decision.** Ether streams a multi-part item's parts in order and cannot concatenate other files,
and a source-scoped open is one source for one part, so the ZIP must be the item:

1. **The game is published as the ZIP** (`intake/chd-set.ts`, `chdSetHints` in `intake/items.ts`):
   its parts are a header before each disc's CHD and a tail with `<title>.m3u` and the directory, each
   header written from the CHD's name, its size and **the CRC-32 archive.org publishes** for it, which
   the set index now keeps for each CHD (`DiscImage.crc32`; index revision 11 on the CHD platforms). The
   catalogue's cue sheets and tracks ride in the hints beside them (`catalogue`), so a disc's own
   ticket (Argosy's `chd:<disc>`, a disc's `archive:<disc>`) still finds its disc.
2. **When**: every file of the game is a disc numbered from 1 with no gap, each one sheet and its tracks,
   and each disc's CHD is in a set r-Roms names, named exactly as the sheet, with a size and a CRC-32,
   and not noted absent. A disc with no such CHD, or a bonus disc or second pressing filed with the game
   (which the CHD ZIP would leave out), keeps the cue/track ZIP.
3. **The listing reads what was published, not the index.** The publish records the ZIP's size by game
   (`chd-set:v1:game:<slug>:<id>`) before it writes the item, and the RomM listing lists that folder set
   at that size (`listedArchives`, `chdSet`), so a client is told the size of the ZIP the item streams
   even after the index moved. Argosy's disc entries are unchanged and come first; with none, Argosy
   is listed the same folder set.
4. **What republishes it**: the platform's publish fingerprint carries the index's build time and a
   count of CHDs found not to be one (`chdSetsToken`), so a new index, archive.org switched off, or a
   bad CHD plans the platform's games again.
5. **The download**: the whole item, unscoped (`serveContent`), as any set's ZIP. The first ZIP run is
   pending until every disc's CHD is held; `prepare-item` fetches them one disc a call, kept by each
   sheet's SHA-1 (`trusted:v1:chd:<sha1>`), the same copy Argosy's disc ticket serves. A CHD found not
   to be one is noted absent and the download refused with that reason until the republish.

**Cost.** The publish reads the platform's CHD buckets and the r-Roms list once a window holding a
multi-disc game, and one KV read a multi-disc game (a write when its record changes); the listing one KV
read a multi-disc game on these platforms. Ether's own player gets the same ZIP of CHDs. Ether keeps a
part's resolution up to 15 minutes, so for that long after a republish a part may still be answered as
it was laid out before.

**Seen**: tested only (`test/chd-set.test.ts`: the three CHDs and the playlist read back from the
streamed parts). To check on the test instance once installed and the PlayStation index rebuilt: the
same three-disc game asked for as Grout asks.

## What a client sees when the decision changes after its sync

- **The archive turns out not to hold the game.** A client that synced the archive and downloads it
  gets the job's verdict: the ticket's resolve answers no source ("listed as its own file again; sync
  the library"), which Ether reports as `no_source` 409, and nothing is saved. Its next sync lists the
  proven file, which downloads. For the week the absent record lasts (`ABSENT_HOLD_MS`), the archive
  is not chosen again; after that it is, and is read again.
- **The index or the trusted sets change after a sync.** A client asks for the name it was told. If
  that name is no longer the game's download (the archive was dropped from the index or from r-Roms'
  list, or the proven file became the choice, or the other way round), the content route answers 404
  until the client syncs again. If another archive is chosen under the same name, the remembered copy
  is not believed (its origin differs) and the new one is fetched and served at its listed size.
- A size told to a client is still the size served; a stale client gets a refusal, never other bytes.

## Cost

The listing asks the decision for every one-file game on a page (up to a thousand). Each decision
reads the platform's lookup record, a digest bucket, one or two name buckets, the r-Roms index, an
absent-record shard and the owner's settings. `listedArchives` gives the decision a host whose reads
are remembered for the page (`readOnce`), so each is read once per page: at most the lookup record,
the r-Roms pointer and 64 absent shards from KV, and 16 digest buckets, 16 name buckets and the r-Roms
index as blobs, whatever the page holds. Measured on the in-memory host (`test/trusted.test.ts`, 120
GameCube games each with both copies): **51 KV reads and 33 blob reads**, against 480 and 360 without
the memo. A platform whose sets publish no loose file with a checksum (most cartridge platforms) stops
at the lookup record. Not computed at index build: the decision also depends on the absent record and
the r-Roms list, which change apart from the index, so a stored answer would go stale. Not measured on
a live listing.

## Consequences

- That GameCube game is listed as its zip, 198,714,354 bytes (the
  index's size), and downloads as that zip.
- **Argosy** unpacks a disc platform's zip whatever its name (ADR-0049) and launches the file inside;
  its size check now passes. Its folder is named after the entry's file, so a game synced under the
  ISO name and then under the zip name may land in a second folder (`romFileFolderName`). Not yet seen
  on a device.
- **Grout** leaves a one-file `.zip` packed unless its `UnzipDownloads` setting is on
  (`docs/client-landscape.md`), so Dolphin on Grout gets the zip unless that setting is on. Not yet
  seen on a device. **The owner's choice (2026-12-01): leave it.** A Grout user turns on "Unzip
  downloads"; the game is not listed in the multi-file shape (which both clients unzip, but shows a
  folder), and a trusted copy of another format is still chosen (`docs/operating.md`, "When something
  looks wrong").
- ADR-0069's `test/trusted.test.ts` cases are rewritten: "the listing names what is served" drives the
  listing, content, resolve and job routes, and shows the listing and the resolve agree.

## Amended 2026-12-18: an Xbox game is never listed as an archive

**Seen on the test instance** (0.60.123, by `curl` as Argosy asks, OkHttp): once the Xbox set index was
built, an Xbox prototype was listed as a `.zip`, 102,956,160 bytes,
`has_multiple_files` false: a trusted set's ZIP (`example_xbox_l`) holding one member, the
178,716,672-byte ISO. Offline, the same decision lists 2,068 of the 2,759 Xbox games as such a ZIP.

**What the client does with it** (Argosy 3.8.0 `68d5883ed`, hakuX `a7cdb5a97`): Argosy unpacks a ZIP of one
file with no folder only on the platforms it lists as never playing a ZIP (`ALWAYS_EXTRACT_ZIP_PLATFORMS`,
`data/download/ZipExtractor.kt`), which Xbox is not among, or when the game lists more than one file
(`needsServerBuiltZipExtraction`, `RomMModels.kt`: `files.size > 1`, not `has_multiple_files`). It
unpacks at launch only for its built-in player (`extractArchiveIfNeeded`, `GameLauncher.kt`); Xbox's
player is hakuX, an external app given the file it saved by a `VIEW` intent. hakuX opens an XISO or a
full Redump image (`nc_disc_open`, `native/core/xdvdfs.c`: the game partition at 0, `0x18300000`,
`0xFD90000` or `0x2080000`) and nothing else; it has no ZIP reader. So no listing shape makes Argosy
3.8.0 hand hakuX the image inside a one-file ZIP.

**The decision.** On Xbox (`NEVER_WHOLE_ARCHIVE`, `intake/listed-copy.ts`) the decision never names a
trusted set's archive or Minerva's: the game is listed as the catalogue's image, and the job takes that
image out of the trusted ZIP by its checksum, as for any game listed as its own file. The quicker load
is given up because it would not boot. A ZIP on archive.org is 5.6–6.8 GB against a 7.83 GB image
(`7,825,162,240` bytes, every retail XGD1 disc), so a client downloads about a fifth more, and the job
holds the image as well as the ZIP for a while.

**Seen the same day**, before the index was built, so with the game listed as its image: the ISO arrived in
one request in 60.7 s, 178,716,672 bytes, SHA-1 and CRC-32 the catalogue's, "verified from
example_xbox_l/…zip"; its volume descriptor (`MICROSOFT*XBOX*MEDIA`) at sector 32. Not yet seen
on a device, and not timed for a retail image, whose ZIP at archive.org's 3–7 MB/s takes 15–35 minutes
against the 30-minute download wait.

**Revisit** when Argosy unpacks a one-file Xbox ZIP (adding `xbox` to `ALWAYS_EXTRACT_ZIP_PLATFORMS` would)
or hakuX reads one; the quicker ZIP can then be listed again.

## Amended 2026-12-18: Grout is listed a trusted ZIP as a folder set; only a ZIP is listed whole

The owner asked that no client be listed a packed ZIP its cores cannot open. Read per client, per
platform (Argosy 3.8.0 `68d5883ed`, Grout `a01f68c`):

- **Argosy** unpacks every trusted archive this decision lists. On ps2, psp, 3ds, nds, wii, wiiu, gc,
  dc, saturn and psx it always unpacks a ZIP (`ALWAYS_EXTRACT_ZIP_PLATFORMS`); elsewhere it unpacks a
  ZIP of several files or folders (`ZipExtractor.shouldExtractArchive`), and every trusted ZIP listed
  on 3DO, CD-i, PC-FX and TurboGrafx-CD holds a cue sheet and its tracks (read from each ZIP's
  directory: 3DO 13 of 13, CD-i 30 of 30 sampled, PC-FX 1 of 1, TurboGrafx-CD 8 of 8). Neo Geo CD and
  Sega CD have none listed. A 7z it always unpacks.
- **Grout** keeps a one-file game's `.zip` packed unless its `UnzipDownloads` setting is on, which is
  off by default (`ui/download.go`), and no firmware's disc emulator it names opens a packed ZIP of a
  cue sheet and tracks, nor Dolphin one of an RVZ. A game with `has_multiple_files` it always unpacks
  into a folder and launches from it (`ExtractMultiFile`). So **Grout is listed a trusted ZIP as a
  folder set** (`asFolderFor`): `fs_name` the archive's name without `.zip`, one file, the archive,
  downloaded by either name and served whole by the same `quicker` ticket. This replaces the owner's
  choice of 2026-12-01 to leave GameCube packed for Grout. It unpacks only a ZIP, so **only a ZIP is
  listed whole**: a trusted 7z or RAR (57 games in `catalogue-30`: GameCube 32, Dreamcast 18, PS3 6,
  Wii U 1) and Minerva's copy in either format are passed by, and the file is taken out by checksum.

A CHD stays one file for both clients. A cue sheet and tracks unpacked by Grout still launch the first
file in the folder (Known limits).

## Amended 2026-12-18 (later): an Xbox game listed as its XISO (owner decision)

**The owner's decision:** speed over the catalogue's exact bytes, so a trusted smaller copy wins. Four
archive.org sets hold Xbox games as XISOs, the game partition alone, trimmed: "XEMU Ready Software
Collection" parts 1–3 and "XISO redump" part 1 (`XISO_SETS`, `sources/xiso.ts`; ADR-0049, amended the
same day). r-Roms names none of them; the owner trusts them. Left out: a set
whose names carry no region, and one in 7z, which hakuX cannot open.

**Measured offline** (catalogue-30, the sets' `/metadata`, no game downloaded): 931 of the 2,743
one-file Xbox games have an XISO confidently the same release by name (`confidentMatch`: title,
region, revision, disc, special tags), 704 of them under exactly the catalogue's name. Their median is
2.05 GB against the 7.83 GB image the game was listed as, so the download is about a quarter of it.
Each was then read by range as the job reads it (`checkXiso`, three or four reads of a few KiB): 928
pass; three, of 61–200 MB, have no `default.xbe` in their root and would not boot (truncated uploads),
and are passed by.

**The decision.** On Xbox (`NEVER_WHOLE_ARCHIVE`) a game is listed as an XISO of these sets when the
index files one under its name (`discImages`, the set index now reads the four sets, `xbox` at search
revision 7), it is confidently the release, it was not found wrong before (`knownAbsent`), a job may
fetch it, and, beside a checksum-proven file, it is at most `QUICKER_TRUSTED_RATIO` of its size
(`xisoCopy`, `intake/listed-copy.ts`). It is a `quicker` listed copy like a trusted archive, served by
the same ticket, but a loose image: `.iso`, `application/octet-stream`, and no members to read. Without
one the game is listed as the catalogue's image, taken out of the trusted ZIP as before, which stays the
fallback.

**How it is checked**, as a trusted CHD is (amended 2026-12-17) but more, since a range read is cheap:

1. *Before the download, by range* (`checkXiso`): the volume descriptor at 0x10000 carries
   `MICROSOFT*XBOX*MEDIA` at both ends; its root directory lies inside the file and lists `default.xbe`,
   which begins `XBEH`; the XBE certificate's game regions include one the catalogue names, where every
   region named is one the three flags decide (USA and Canada, Japan, Europe's countries and Australia);
   and the file is no larger than the catalogue's image. One that fails is noted absent and the game is
   listed as its image again, without a 2 GB download.
2. *After it*: its size is the index's and its SHA-1 the one its set publishes, so the bytes are the
   set's file, and its descriptor is at 0x10000.

Not the catalogue's dump: an XISO's checksum is never the Redump image's, so the trust is in the sets
and the name, as for any trusted copy. hakuX reads it as a full image (`nc_disc_open` tries the game
partition at 0 first).

**Not done:** the play path of Ether's own player (an unscoped resolve) reads the trusted ZIP as before;
no client plays Xbox there.

## Amendment, 2026-12-25: the ticket says the size, and a copy that fails is passed by

A listed copy that could not be fetched was remembered nowhere, so its download stayed *pending* until the client
gave up, and a fallback could serve a file of another size than the listing's. The ticket is now
`quicker:<size>`, refused when the copy chosen now has another size, and a copy that fails to fetch is passed by for the
growing wait of [ADR-0119](0119-a-failure-that-may-pass-waits-and-grows.md). A CHD, alone or in a set's ZIP, follows the same rule, and one over the
owner's download limit is no longer chosen. `remote:v2` became `remote:v3`: one file can pass by several copies, and an
offered stream no longer forgets them.
