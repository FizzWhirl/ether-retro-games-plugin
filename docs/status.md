# Status

*As of 2026-12-27, manifest version 1.0.0, Ether pinned to **v0.4.2** (`651eb9587`, [ADR-0122](adr/0122-adopt-ether-v0.4.2.md)). Update this
page in the same commit as anything that changes it.*

The plugin makes Ether look like a RomM server to two handheld clients, Grout and Argosy. It builds a
catalogue of games from checksum lists (DATs), publishes it into Ether, and when a game is played
finds a copy, checks it and serves it. How it fits together is in [architecture.md](architecture.md);
where copies come from and what may be served is in [sources.md](sources.md).

## Working, and seen working on a real install

- **The catalogue** builds itself once the owner presses **Build the catalogue** in the guided setup, from pinned DATs, about 73 platforms, with LaunchBox
  and OpenVGDB metadata, libretro series and box art from the built catalogue ([operating.md](operating.md#the-first-run)).
- **Grout** (v5.4.1.0): pairing, browsing, downloads, saves and save-sync negotiation, driven by Grout's
  own client code (`tools/grout-validation`), now through Ether's pairing on the token adapter ([unseen-live.md](unseen-live.md),
  "Pairing through Ether"); the client code ran on a Mac, not a handheld, since the adapter changed.
- **Argosy**: browsing, downloads and play. Games were downloaded and played on a device, and the
  sync was checked on the server:
  - saves (a Dolphin `.gci`, byte-identical on download), now kept in Ether's durable storage;
  - play sessions and "now playing";
  - last played and status.
- **Copies from archive.org**: a job downloads on six connections, at 3.2–5.0 MB/s against 0.58 MB/s
  on one ([ADR-0048](adr/0048-follow-integration-0323.md)). Large files resume and finish. On the
  pin (2026-11-28) the six ran across two archive.org servers at once (#855), and a 635 MB PSP ISO
  was prepared and delivered in 67 s.
- **A download that needs preparing is held open and then arrives**, in one request with no retry
  ([ADR-0054](adr/0054-downloads-wait-for-the-file.md); test instance, 2026-11-28): a 121 MB 3DO set
  as its ZIP after 116 s, and a 635 MB PSP ISO after 67 s through Go's HTTP client set up as Grout's
  is. Both matched the catalogue's SHA-1.
- **A game over 2 GiB fetched by a job** ([ADR-0057](adr/0057-fetch-a-game-up-to-ethers-ceiling.md); test
  instance, 2026-11-28): a Wii game, a 3.64 GB trusted zip, held 9 min 30 s and then
  delivered whole in one request. The owner then downloaded it to a handheld and played it.
- **Saves and states served from durable storage**
  ([ADR-0055](adr/0055-adopt-what-the-pin-already-holds.md); same day): states of 3, 40 and 62 MiB
  and a 40 MiB save uploaded in under 0.5 s and downloaded byte-identical in under 0.1 s, with a
  thumbnail and a byte range; 65 MiB was refused by Ether. The catalogue and library report the
  plugin's icon with no `logo` in the manifest.
- **GameCube**: every set holds RVZ, not the catalogue's ISO. Copies from sets the r-Roms megathread
  names are served on a confident name match ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)), and three GameCube games were
  played this way.
- **Your indexers**: Ether's Usenet and torrent indexers are searched on every platform, and the
  results are filtered to releases that hold the exact file
  ([ADR-0047](adr/0047-every-indexer-on-every-platform.md)).
- **Saves and save states in durable storage**, uploaded on declared upload routes
  ([ADR-0051](adr/0051-adopt-ether-v0.3.23.md), [ADR-0052](adr/0052-follow-integration-0324.md)): Ether hashes each upload, so a 40 MiB state
  was stored in 0.3 s; states up to 24 MiB stored, downloaded byte-identical and deleted, through the API.
  That was with the download copied through the plugin; it is now Ether's own and the plugin sets
  no size limit.
- **A one-track cue sheet written by the plugin** (0.59.5, `sources/cue-sheet.ts`; test instance,
  2026-11-28): three sheets of a three-disc PlayStation game were written and matched in about 20 ms each,
  where the first two had been extracted in 375 s and 258 s. The 10-file, 2.88 GB set then downloaded
  whole in one request.
- **An incomplete disc refused** (0.59.10, ADR-0058; test instance, 2026-11-28): a PlayStation game
  answered `no_source`, its sheet naming 28 tracks the catalogue does not hold, while two other
  PlayStation games downloaded whole. Ether keeps a resolved item for about 15
  minutes, so a set served just before the check went on being served until that ran out.
- **A disc's own archive served whole** (0.59.11, [ADR-0059](adr/0059-a-discs-own-archive-served-whole.md);
  test instance, 2026-11-29): the same game, refused the day before, downloaded as
  its own ZIP in a PlayStation set: 481,199,960 bytes, its cue sheet and all 29 tracks,
  the ZIP sound. The first request took 336 s, all of it the fetch from archive.org (about 1.4 MB/s);
  the second took half a second from the cache. By `curl`, not a device.
- **A multi-disc set built from the discs' ZIPs** (0.59.12, ADR-0059; test instance, 2026-11-29):
  a two-disc PlayStation game never prepared before, downloaded whole in 149 s: both cue sheets
  written, each image taken from a PlayStation set's ZIP of its disc (99 s and 44 s, download
  included) and proved by SHA-1. The 634 MB ZIP held both discs and the playlist, and tested sound.
- **An incomplete multi-disc game completed and served in one request** (0.59.13,
  [ADR-0060](adr/0060-complete-a-disc-from-its-trusted-archive.md); test instance, 2026-11-29): a two-disc PlayStation
  game whose disc 1 lacked a track its sheet names. One `curl`, never
  retried, answered 200 after 331 s with a sound 907 MB ZIP of both discs, the added track and the
  playlist. The job took the track from a PlayStation set's ZIP of disc 1 and republished the
  game while the request waited, and Ether answered that same request from the new file list.
- **Updates and DLC** for PS3, Wii, PSP and 3DS, as extras of the game
  ([ADR-0042](adr/0042-updates-and-dlc-as-extras.md)). When Ether gets no answer from the debrid in the background,
  the owner's next Build asks ([ADR-0115](adr/0115-minervas-lists-in-a-jobs-own-time.md)).
- **A publish cut off part-way** (0.60.240, `pubopen:v1`; test instance, 2026-12-25): Ether stopped four times during a
  publish, a package installed during one, and Amiga (8,684 games) left out, 1,850 of them gone before it was put
  back. No game was missing afterwards, and once each publish finished all 82 platforms' records matched Ether's
  items (91,683), by id only. Put back 21:43, whole 21:57. Ether was stopped normally, never killed.
- **One file a game** ([ADR-0058](adr/0058-one-file-a-game.md); prototype on the test instance,
  2026-11-28): the owner downloaded two 3DO sets and a multi-disc PlayStation set in Argosy, each as
  one request with no file picker.

## Built and tested, not yet seen on a real install

In [unseen-live.md](unseen-live.md), one entry a change with its measurements. Add new ones there.

## Known limits, and why

| Limit | Cause | Ends when |
| --- | --- | --- |
| Wii U plays in Argosy only where the debrid holds the game's WUA, and not in Grout | Argosy launches Wii U from a WUA in Cemu, and the catalogue's Redump images are about 25 GB and need disc keys. Since 0.60.161 a USA Wii U game is listed as the r-Roms WUA set's file on Minerva (215 of the catalogue's 282 USA records match by name; 69 of the WUAs are over 8 GiB, the median 4.6 GB, the largest 25.4 GB), served by the debrid with its exact size and Minerva's SHA-1, never queued (`cachedOnly`). TorBox holds one copy per torrent, and of the uploader's 5,454-file torrent it held one game on 2026-12-18, so every other WUA answers "no playable source". No other region has a WUA set on r-Roms (7 Europe WUAs sit unlinked in the USA item). Grout has no Wii U emulator, so the listing does not help there. 67 USA records do not match (`&` for `and`, other titles, the catalogue's `&#x26;` titles) | A debrid that holds more of the torrent (other providers may; TorBox is only the test instance's), or a trusted WUA set on archive.org |
| "Now playing" (`/api/activity`) shows every viewer's devices to every viewer | RomM lists every user's, and is what Argosy expects; each entry names its own player ([ADR-0085](adr/0085-saves-are-each-viewers-own.md)) | Not planned: it is RomM's behaviour |
| Catalogue metadata, artwork, and the top-rated and themed collections are the same for every viewer | They describe the library, not a person ([ADR-0085](adr/0085-saves-are-each-viewers-own.md)) | Not planned |
| The screenshot budget (128 MiB, 500) is shared by every viewer, so one can fill it for all | It guards the room saves share; Ether has no per-viewer quota to divide it by | Not planned |
| A save or state over 64 MiB stays on the device until the owner raises the plugin's upload limit in Ether | The plugin sets no limit of its own ([ADR-0056](adr/0056-one-pool-for-saves-and-states.md)); 64 MiB is Ether's default | The owner raises it, to 512 MiB at most |
| All saves and states together, every viewer's, stop at 1 GiB until the owner raises it; states, every viewer's, at three quarters of it (768 MiB), and screenshots at an eighth (128 MiB) | Ether's default durable quota; the owner sets it under the plugin's Limits ([#891](https://github.com/braedonsaunders/ether/issues/891), in the pin). A full store answers 507 with Ether's figures | The owner raises it |
| A game over the owner's download limit (8 GiB unless raised) is fetched only from the debrid or a range stream | The limit is the owner's since 0.60.6: the manifest asks none, and a job downloads up to "Download" under the plugin's Limits ([ADR-0065](adr/0065-the-download-limit-is-the-owners.md)). 946 of 110,689 catalogue games are over 8 GiB, 26 over 40 GiB; three are hard-disk images of 149 to 466 GiB | The owner raises the limit and gives the media cache room |
| A game over about 10 GB outlasts the client's wait: Ether holds a download request 30 minutes, then answers 503 while the job carries on | archive.org gave 5.8 MB/s for 30 minutes and 2.1 MB/s over two hours (14.35 GiB, 2026-12-01). The job has the owner's deadline, 12 h by default, and resumes a partial file | The client asks again once the job is done; nothing tells it when |
| A game too large to cache streams at about twice one plain connection to archive.org, and half a job's download | Ether's range stream reuses its connections and overlaps windows since v0.3.29 (#1018, [ADR-0072](adr/0072-adopt-ether-d4e67b45d.md)). Measured 2026-12-04 on a slow archive.org day: one plain connection 0.93 MB/s, the range stream 1.5 to 1.9 MB/s, a job's download 3.0 MB/s. Only a game over the owner's download limit streams ([ADR-0067](adr/0067-the-fastest-first-download.md)) | archive.org's own rate; a client is told nothing when a download outlasts Ether's 30 minute hold |
| A set whose files only a solid 7z holds prepares slowly: about 6 minutes a file | Ether's `archive.extract` takes one member a call and decodes a solid archive from its start each time. A ZIP of the same name is now taken first (0.59.12), so this is left for games no ZIP set holds | An upstream request, not drafted; less needed now |
| A disc the catalogue holds incompletely is refused when no trusted set has its ZIP under a confidently matching name: roughly 436 single-disc and 53 multi-disc games of an estimated 2,446 and 316 incomplete (2026-11-29; an estimate from cue-sheet sizes, which overcounts 3DO badly) | r-Roms names no set for the platform (Amiga CD32 and CDTV, 219), or the set's name for the disc differs (Mac 132, CD-i 58, about 80 elsewhere, 17 of them PlayStation). TOSEC-named discs (`.iso` and `.wav` tracks) are whole in the catalogue and are not among these | Not planned |
| A disc ZIP from archive.org arrives at about 1.4 MB/s: 322 MB in 229 s and 481 MB in 336 s (2026-11-29) | archive.org's own rate that day, with Ether's parallel ranges in use (5 connections to one storage node, counted during the download; 6 connections measured 6 MB/s on 2026-11-27). The debrid's copy of the same ZIP is offered first when it holds one (0.59.16), but it holds almost none: of the 11,170-file PlayStation torrent, one file | None through the debrid: it will not fetch the rest (2026-11-29, see Next 0) |
| Grout would launch a track, not the cue sheet, of a disc served as its trusted ZIP | The ZIP has no playlist and Grout takes the folder's first file; read in Grout's source, not seen on a device | Seen on a device, then decided |
| A set's copy is found by name, and its identity known only when it is tried (by range for a ZIP of 16 MiB or more) | Reading each ZIP's CRC-32s into the set index is one ranged read a ZIP: measured 2026-12-19 at 90 ms each on archive.org's six slots, 9.3 hours for the 372,692 ZIPs of the test instance's cached indexes, every weekly rebuild ([ADR-0098](adr/0098-zip-member-crcs-not-indexed.md), #63) | A wrong copy by name costs a play real time, or a cheaper source of member checksums |
| One download uses one host, never two mirrors | Not built in Ether ([#851](https://github.com/braedonsaunders/ether/issues/851) closed with only `connections`) | Not asked again yet |
| Argosy retries a WebSocket about once a minute | A frontend adapter cannot accept one; draft [47](upstream/47-adapter-websocket.md), not filed | — |
| Argosy 3.12.0 has no emulator for Atari ST, X68000, ZX81, Galaksija or TV Computer | No core in its table (read in source at 3.11.0, `a92d170c1`, 2026-12-23; 3.12.0 adds none, 2026-12-27). Atari 8-bit, C16, PC-88, X1, TIC-80, Channel F, Mega Duck, Odyssey 2, Videopac, G7400, Sufami Turbo and Super Game Boy are served Argosy's slug (`rommSlug`, 2026-12-18) and resolve. Grout plays all but Enterprise, Galaksija and TV Computer | Argosy adds the cores |
| A multi-disk computer game plays only when every disk has a source, and many groups mix a tape and a disk release or several cracks | A set is prepared whole (`setprep` marks the missing file); the catalogue keeps TOSEC pieces with a Disk or Side marker as one set even when they are alternates. Offline, 2026-12-18 (with TOSEC packs read): every part found for C64 2,103 of 21,229 multi-file games, Amiga 2,866 of 6,878 (6,854 of 7,747 since its 2016 TOSEC pack is read, 2026-12-20), Atari ST 769 of 1,756, PC-98 1 of 1,798, ZX Spectrum 0 of 899; live, a two-disk Amiga game answered 409 with only disk 1 held | Alternates are grouped apart in the catalogue (owner decision) |
| Argosy launches the first disk of a multi-disk computer game with no swap list | Argosy unpacks the ZIP, drops its `.m3u` and writes one only for disc images; the parts are in disc order, so disk 1 is what it starts. Grout's X1, PC-98 (np2kai) and TIC-80 cores take no `.m3u`: their sets are served without one (`setArchive`), so Grout starts the first file by name (one X1 set: 655,897 bytes with the playlist, 655,702 without) | Upstream (swap list) |
| `hidden` is kept but does not hide | Argosy never sends a hide ([romm-api.md](romm-api.md#ratings-and-status)) | — |

## Next, in order

0. **Done: [#1018](https://github.com/braedonsaunders/ether/issues/1018), [#1024](https://github.com/braedonsaunders/ether/issues/1024) and [#1025](https://github.com/braedonsaunders/ether/issues/1025) were fixed in v0.3.29 and adopted with the pin at `d4e67b45d` (2026-12-04, [ADR-0072](adr/0072-adopt-ether-d4e67b45d.md)).** The range stream now reaches about twice one connection, still half a job's download, so ADR-0067 stands. Open: a client is told nothing when a download outlasts Ether's 30 minute hold.
0. **The fastest first download: measured and applied** ([ADR-0067](adr/0067-the-fastest-first-download.md), issue #1; 0.60.13). Measured on 0.60.12: a game of at most 8 MiB streamed by range took 7.7 to 17.3 s every time, repeats included, while the job route's overhead had fallen to 1 to 2 s, a 16 MiB job finished in 6.5 to 16 s and every repeat came from the cache in 0.11 to 0.13 s; the indexer search before a 32 MiB download cost about 20 s, more than the download. So every file a job may download now goes to the job (`fetchedByJob`, no lower bound; a range stream only over the owner's download limit or after a failed download), and the job downloads before searching the indexers up to 64 MiB (`DOWNLOAD_BEFORE_SEARCH_BYTES`). After the change, on 0.60.13 (five fresh GBA games, each twice): 4 MiB first downloads 4.4 and 4.6 s, 8 MiB 4.6 and 6.4 s, 32 MiB 13.1 s with no indexer search, every repeat 0.11 to 0.12 s from the cache; the first resolve 61 to 67 ms, and the rest the `prepare-item` job. Not yet measured after the change: a game between 32 and 64 MiB, and one archive.org cannot download (its indexers are searched after `prepareFile` gives up).
0a. **Closed: the debrid cannot fetch a disc ZIP the cache lacks** (2026-11-29). TorBox keeps one copy per torrent, and for every large disc set that copy is one game someone else fetched plus a `.<hash>.parts` file (PlayStation, GameCube, Wii, Wii U and PS3 alike), while every cartridge set is held whole (48 to 7,769 files). Asking for another file returns that same copy at once (`matched 0 files (2 files: …)` in Ether's log, about 0.3 s), so nothing is queued; TorBox's API has no file selection and refuses a torrent over the plan's size (200 GB, 1 TB on Pro). How the one-file copies came to exist is not known. archive.org stays the route for disc ZIPs.
0b. **Deepen four modules, from the architecture review of 2026-12-02**, in this order, each its own commit through the gate: the **listed copy** (`intake/listed-copy.ts`: the one-file download decision and how its bytes are obtained, taken by Ether's player too, bounded by the viewer's deadline in a play and never in a listing; an ADR-0070 amendment), the download scopes (one typed reader and one table for the resolve and the job, a held whole archive before a refusal everywhere; an ADR-0059 amendment), the play ladder (`intake/play.ts`, sources with a typed origin, two named pending answers), and, at any point, the maintenance slice as phases under a scheduler that owns each phase's budget and whether it did work. The platform-facts step landed first (0.60.22, above), then the listed copy (0.60.23), then the download scopes (0.60.24), then the play ladder (0.60.25), then the maintenance slice (0.60.26): all five done.
0c. **Maintenance overruns** (2026-12-05, [audit](audits/2026-12-05-maintenance-overruns.md)). The map phases the audit found are gone (ADR-0081), and the publish plan and its windows stop with the slice. Found live on 2026-12-23: updates and DLC (`extras`) matched a whole platform in one step, 190 s for PS3 and 25 s for PSP and Wii in a 20 s slice, and did so again every hour while the debrid could not be asked, which also emptied the lists it had. Fixed: the debrid is asked first and only the files it lists are matched (PS3: 1 of 38,816), in pieces that stop with the slice, and an outage keeps the last list. A set's fetch, parse, question and match are each a place to stop (0.60.201). The newest 30 overruns are now kept beyond the log's 200 rows (`hosted/scripts/db.sh overruns`): read them before changing anything more here. Choosing one release per game no longer reads a platform's whole set index in every call: checksums are matched a bucket at a time, once, against the files asked about, and names after (`askSources`, `intake/publish.ts`). In Ether's engine C64's questions went from 8 calls of 2.5 to 14 s to about 2 s in all, with the same releases chosen. Live on 0.60.202 (2026-12-23, a busy Mac) they took 5 calls of 9 to 17 s, which left two slices 2 to 3 s over, and the final call with the choice 2 s; all 12,938 games listed are the ones listed before. A platform's first publish window is one batch that measures the cost of a game, the read included (0.60.203): C64 from scratch chose in one call of 16 s and wrote its first games in calls of 15 and 17 s, where the call that did both had taken 38.6 s. Later in that run two calls took 40 and 71 s, one of them 62 s for a read that normally takes about one, as the Mac's load went from 13 to 31. Updates and DLC on 0.60.203, on a quiet Mac: PS3 7.1 s, PSP and Wii 0.3 s each, 3DS 0.1 s; the debrid still could not be asked about PS3's DLC set. The health census (0.60.204) stops between a game's files and between buckets of the set index: half the work in Ether's engine, about 9 s a maintenance call live. **Open, left as it is (owner, 2026-12-23):** a stall of 24 to 30 s now and then, in whichever phase is running (`setup`, `index` and the census on 2026-12-23). Very likely Ether's job priority on macOS, not the plugin: a scheduled job's thread gets Darwin's background policy (`hoststat.LowerWorkerPriority`, `internal/hoststat/worker_priority_darwin.go` at `0e9887a2e`), which on the test Mac (M1 Pro) kept it to the two efficiency cores while the eight fast ones were mostly idle. The same census work took 2.7 s at normal priority, 11 s at background priority and 29 s with four other background processes, which also cut the live job from about 90% of a core to about 5%. No stall was recorded happening by itself, so this is not confirmed. It is also why maintenance runs slower live than in a benchmark on a Mac; Linux only gets a nice of 10, not measured. Still one uncut step: the choice from every game's facts, about 2.5 s there for all 91,718 C64 games (about 8 s live), which now starts only in a call with room for it.
0d. **Cartridge platform audit, 2026-12-18** (38 cartridge and handheld platforms, catalogue-30, offline decision plus small live downloads as Argosy). Fixed: a cartridge a merged DAT lists in two forms (Jaguar `.j64`/`.rom`, Lynx `.lnx`/`.lyx`, 7800 `.a78`/`.bin`, N64 `.z64`/`.v64`, 90 games) was a two-file set no play could make whole (`no_source`); import format 31 keeps one form. Open, for the owner: only an untrusted name match for every Game & Watch game; Videopac G7400 had no source for 32 of 32 and Videopac for 157 of 201 (2026-12-19: G7400 has 31 of 32, Videopac, 38 carts since format 34, 2 of 38, both by identifier. Videopac's other 36 were searched for in about 800 archive.org Videopac and Odyssey 2 items: `nongoodvpac-finale` holds them on MAME's CRC-32 as loose `.bin` files in one zip (fixed, ADR-0100: a pack's loose members are indexed by the CRC-32 and size its ZIP directory gives, and a play reads one out of the pack by range; Videopac sourced 2 → 15 of 38, live build and lookup, one cart read by range with the catalogue's SHA-1; the zip's 16 hits on the list include the 2 already held and half of the two-chip Home Computer Module); the account-only `mame-sl` holds `videopac.zip` of per-cart zips named by MAME's short name (`backgamm.zip`), which no name lookup finds; no r-Roms, No-Intro or TOSEC set holds them, since neither DAT lists them); Argosy did not resolve the plugin's slugs `fairchild-channel-f`, `mega-duck-slash-cougar-boy`, `odyssey`, `videopac`, `videopac-g7400`, `sufami-turbo` (fixed: each platform is served Argosy's `slug`, Grout keeps `fs_slug`), and has no emulator for Arduboy, Satellaview, Supervision (still none at 3.8.0 `68d5883ed`, read 2026-12-19: each is in `PlatformDefinitions.kt`, none in `emulators.jsonc`, `EmulatorRegistry.kt` or `LibretroCoreRegistry.kt`); `videopac` was served no BIOS though O2EM needs `o2rom.bin`, and PC-88 none of QUASI88's (fixed: `hosted/data/plugin_bios_files.json` adds both, files retrobios holds; MSX's blueMSX `Databases` and `Machines` folders cannot be served, since Argosy saves a firmware file by its bare name, upstream); a 7z listed whole (Game Gear 303, Master System 158, 2600 30, 32X 17, 5200 4) stayed packed in Grout, whose MinUI/NextUI cores open only ZIP (fixed: only a ZIP is listed whole, a 7z's file is taken out by checksum); `odyssey` and `videopac` listed the same carts twice (fixed, import format 34: Videopac lists 38 carts neither Odyssey 2 nor G7400 lists, was 201); Genesis listed a 594 MB soundtrack CD (Pier Solar) and a PS2 karaoke disc, 32X a Sega CD 32X game and Jaguar 32 Jaguar CD games (fixed, format 34: a cartridge platform lists no disc and no file over 128 MiB); SNES Rock n' Roll Racing and Game Gear X-Men GameMaster's Legacy were each a set of two dumps named in different case (fixed, format 34: one file, the other a good copy). Minerva was not measurable (its `/rom` answered 500). 1G1R listed 412 games (of 21,747) whose release has no source while another in its group has one, NES 156 and Genesis 71 the most: NES Galaxian kept its Evercade re-release over `Galaxian (Japan) (En) (Rev 1)` (fixed, 387: a re-release ranks behind the original in a language the owner reads, and a release tagged in that language suits them whatever its region). Then 116 (offline, sources as the audit read them): a kept release the install's set index holds no copy of gives way to its best sibling the index holds, no less a release and in a language the owner reads (`preferSourced`); what is left is mostly a sibling in another language (`Popeye (USA)`, only `(Japan)` held) or a prototype.
0e. **Upstream drift, first run 2026-12-18** (`scripts/upstream-drift.sh`, CONTRIBUTING.md): Minerva's pages and r-Roms match what the code assumes; RomM 5.5.2 and Argosy v3.8.0 were newer than the pins (5.4.1, v3.6.0-beta.5), and against RomM 5.5.2 the plugin's replies lacked 12 fields. Done 2026-12-18: both adopted and the fields answered ([unseen-live.md](unseen-live.md), "RomM 5.5.2 and Argosy 3.8.0 adopted").
0f. **Catalogue publish guards, 2026-12-18** (CONTRIBUTING.md, "Building the catalogue on your Mac"): `build-catalogue-local.sh --publish` now runs the drift check for Minerva and r-Roms first and stops on drift (`--ignore-drift`), and after the build compares each platform's counts with the release it replaces (`hosted/scripts/catalogue-guard.ts`), stopping on a drop past its threshold or a platform gone (`--accept-drop`); the table goes into the release notes. Checked against catalogue-38 and a copy with GBA removed, GameCube's Minerva SHA-1s cut and PS1's metadata lowered: all four named, exit 1. Open: archive.org sets and Minerva listings are matched at play time and no catalogue file records them, so a failure like Minerva's lower-cased names shows in no count; the drift check's listing shape catches that one, and only a play per source on the test instance would catch the next kind. Since 2026-12-19 an `--accept-drop` whose slug is no platform of either build, or whose field the guard does not report for it, stops the guard (exit 2) with the close slugs or fields: on catalogue-41 `--accept-drop dreamcast` matched nothing (the slug is `dc`) yet the notes listed it as accepted.
1. **See a trusted disc ZIP unpack and launch on a device** (0.59.11, ADR-0059), in Argosy and in Grout. The solid-7z upstream request (ADR-0058) matters less now: draft it only if a multi-disc game still prepares slowly from the ZIP sets.
2. **See Argosy fetch a BIOS file** (0.59.7), and an arcade game launch once `catalogue-40` is published (ADR-0099).
3. **Done: the v1 save and state records** (`save:v1:*`, `state:v1:*`,
   [ADR-0051](adr/0051-adopt-ether-v0.3.23.md)) are gone from the test instance, the only install that had them.
4. **Exercise what has not been seen live** ([unseen-live.md](unseen-live.md)), starting with a save state from a device.
5. **Download a game that needs preparing on a real handheld**, on Grout and on Argosy, and try a
   wait that runs out (ADR-0054).
6. **Done (dropped, 2026-12-21):** the mirrors half of upstream Ether #851 will not be refiled (owner
   decision).

## Before declaring v1

Production set-up done on 2026-12-08: user README, `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`,
`CHANGELOG.md`, issue and PR templates, CI (gate, manifest, Ether's conformance kit on the packed
package), a tag-driven release workflow, Dependabot, and the daily **ether-watch** workflow that opens an
`ether-release` issue for each new Ether release with its conformance and schema results. Left, in order:

1. **End-to-end test on a clean Ether release**, not the test instance: the oldest supported release
   (`.github/ether-release`; v0.4.1 once it ships, ADR-0087) and the latest, a fresh data folder, default settings, installed
   from the CI-built `.etherpkg`. Install and grant; enable the RomM front end; the catalogue builds by
   itself; pair Grout and Argosy; browse, search; download a small game, a game over 2 GiB, a
   multi-disc game and one that needs preparing; a save and a state uploaded on one device and pulled on
   another; a BIOS file; then install a newer version over it and check settings, saves and the
   catalogue survive.

   **Run 1, 2026-12-19, as far as it goes without a handheld.** Ether v0.4.1 (`ddf83ae46`, the pin and
   `.github/ether-release`, so oldest and latest are one release) from a fresh data folder
   (`~/.ether-test/clean-e2e`, port 32640, an Owner from `POST /ether/api/setup/local`); 0.60.169 packed
   by `scripts/pack.sh` and rewritten to read the local built catalogue as `install-test.sh` does;
   default settings, no indexer, debrid or Internet Archive account. Clients: Grout v5.4.1.0's own
   client (`tools/grout-validation`) and Argosy 3.11.0's own Retrofit and Moshi (`compat/argosy`, its
   test given a real pairing code, the owner approving its device code, and RomMApiFactory's 60 s read
   timeout), plus requests with each client's User-Agent for the downloads.

   | Step | Result | Evidence |
   | --- | --- | --- |
   | Install and grant | pass | preview then install, health `ok` |
   | Catalogue builds | pass, **one press** | waits for the guided setup's *Build the catalogue* (by design; this list and operating.md said it needs none); 3DO in 1 min, 27 of 83 platforms in 15, 71 in 50, 168,834 games listed |
   | RomM app on | pass | `PUT /ether/api/frontends/<id>/enabled`; the setup's app step passes |
   | Pair Grout, Argosy | pass | both by one-time code and by the device flow approved on Connect apps; tokens carry the sync scopes |
   | Browse, search | pass | Grout: platforms, pages without overlap, metadata, detail; Argosy: a full library sync of 107,264 games in 23 min, the changes, Steam and delete passes; one title search 165 hits |
   | Small game | pass | an Atari 2600 game, 4,096 B in 1.2 s, SHA-1 the catalogue's |
   | Over 2 GiB | pass | a 3DS game, 2,147,484,395 B in one request after 4 min 34 s of preparing; ZIP CRCs good |
   | Multi-disc | pass after the fix | Grout: a two-disc 3DO game, 1.52 GB ZIP with its m3u; Argosy: a four-disc PlayStation game, 2,841,036,797 B after 9 min 20 s of preparing, from an open item |
   | Needs preparing | **failed, fixed** | 3DO and PSX disc games listed as CHDs or disc ZIPs in items only signed-in users may download: each job answered 401, was tried again, and the device waited out its whole download wait (Grout: 30 min 30 s, then 503). Fixed (below); after it a one-disc 3DO game came from an open set in 66 s and Grout's validator ran with 0 failures |
   | Save and state across devices | pass | Grout's token uploaded an 8 KiB save, a 64 KiB state and its screenshot; Argosy's token listed and pulled all three byte-identical (two devices of one viewer) |
   | BIOS | pass | `5200.rom` (Grout) and `panafz10.bin` (Argosy), SHA-1 the catalogue's |
   | Newer version over it | pass | 0.60.169, then this branch twice (scratch copies bumped to 0.60.172 and 0.60.173, not committed), mid-build: changed settings, 2 saves, 1 state, 4 devices and both client tokens kept; the build was cancelled by the update and resumed at the next 15-minute `maintain` (71 to 72 platforms). The retired `platforms` key stays stored beside `platformsLeftOut` |

   **Fixed in this run** (the second scratch install on the instance): a trusted set's CHD (`intake/disc-chd.ts`), a
   one-file game's quicker archive or XISO (`intake/listed-copy.ts`) and a disc's own archive
   (`sources/whole-archive.ts`) in an item only signed-in users may download is passed by when no
   account is saved (`beyondAccount`, `sources/restricted.ts`), for another set's copy or the game's
   files; a job's 401 or 403 notes the item restricted when no metadata read did (`noteRefusal`), and
   for a disc forgets the game's disc plan. A fresh install flagged 510 such items. A disc plan made
   before the update is kept up to its 6 hours, so until then Argosy's stale disc entry answers 409
   ("sync the library").

   **Found, not fixed** (each needs a decision or the catalogue build):
   - Fixed since ([unseen-live.md](unseen-live.md), "No game of sheets alone"): **Dreamcast TOSEC games of only their sheets**,
     265 of 2,236 listed as a ZIP of `.gdi` files with no tracks (one
     downloaded as 1,181 B after a 205 s wait), and **a 3DS entry that is two
     revisions**, 2 GiB for a 1 GiB game.
   - Fixed since: **listed and served sizes differed** for a one-disc set served as its trusted set's
     archive (the 3DO game above: listed 771,409,791 B, served 594,780,093 B). It is now
     listed at the archive's size (`wholeSizes`, `intake/listed-copy.ts`). Seen live on 0.60.200: 7 of 7 disc sets
     (CD-i, 3DO, Dreamcast, Sega CD, TurboGrafx-CD, Neo Geo CD) listed and served the same size.
   - **A listing page took 17.3 s** during the build (826 queries, 123 writes); most take 0.5 to 3 s.
   - Fixed since: **PlayStation's pages were slow with one release per game off**, the default (0.60.247). An instance
     kept 12 MB of a platform's set index and PlayStation's is 20.7 MB, so every page read most of it again
     (`PARSED_BUCKET_BYTES`, now 24 MB). On a fresh install with Ether v0.4.2-beta.11, 50 of 10,893 games went from
     3.5 s to 0.8 s and 250 from 8.7 s to 3.5 s, the same games. The first page after a restart still takes about 5 s,
     reading the index once.
   - `tools/grout-validation` downloads with Grout's artwork fetcher, whose timeout fails any game
     that needs preparing; Grout's own downloader waits.

   **Timed, 2026-12-24**: Ether v0.4.2-beta.10, a fresh data folder, 0.60.222, all 82 platforms, no Internet Archive
   account, the built catalogue read from this Mac. Catalogue built 95 min after *Build*, the last platform
   checked at 150 min, Minerva's lists read at 227 min, every platform's games counted at 384 min (200,600 listed).
   The run before it, on 0.60.221, had counted 35 platforms at 286 min: Xbox images it could not read took half of
   every slice. Downloaded: 465 MB of built catalogue and at least 725 MB from other sites (295 MB by the end of the
   build; most of the rest while Minerva's lists were read), about 1.2 GB; what closed before the counter started at
   16 min is not in it. The data folder ends at 5.6 GB, 3.0 GB of it Ether's database. Counted again on 0.60.223,
   which keeps apart the games only an Internet Archive account can download: 53 platforms in, 6,114 of 146,658 (3,232
   on PlayStation, 849 GameCube, 777 Mac, 454 PSP). The instance has been removed.

   **Run 3, 2026-12-25**, 0.60.224, the built catalogue read zipped: all 82 platforms from their zips, no failure, built
   120 min after *Build* on a Mac busy with other builds. The instance has been removed.

   **Run 4, 2026-12-25**, 0.60.238, run 1's conditions: the last platform listed 78 min after *Build* (95 before),
   Minerva's lists read at 144 min (227), every platform's games counted at 278 min (384), with no failure. Listed
   200,156 games; 146,701 can be downloaded with neither account nor debrid, and an Internet Archive account, a debrid
   service or both would add 27,567. No slice of the last two hours ran past 46 s, most of that counting. The data
   folder ends at 4.8 GB. The instance has been removed.

   **Run 5, 2026-12-27**, Ether v0.4.2, 0.60.254, run 1's conditions on a Mac busy with other work, with a stand-in
   language model that knew 15 platforms: every platform imported 42 min after *Build*, every game listed at 69 min
   (200,156), the ten themed shelves filled at 76 min and all 25 it could answer at 101 min. Downloads made meanwhile
   hold maintenance back, as Ether runs no background step while a play lasts and for about 3 min after it. An update
   over it (the same code under a new version) took under a second and kept settings, games, the paired device,
   shelves and a save; the stopped maintenance went on by itself. The first game of a platform whose sets are not
   indexed yet took 100 to 160 s (C64, ZX Spectrum). PlayStation gave none of four games without an Internet Archive
   account; the two whose reason was read need one. The data folder ended at 4.3 GB. The instance has been removed.

   **Needs a handheld**: launching each download in the clients' emulators (CHD, ZIP with m3u, GDI),
   Grout's and Argosy's screens and their own download and extraction, sync on a device, and pairing
   from the device's own screen.
2. **Done: the icon stays RomM's mark** (decided 2026-12-08). Ether ships the real logos of the apps it
   serves (`web/src/assets/brands/`: Plex, Jellyfin, Trakt, Xtream) and the Stash plugin uses Stash's,
   so the plugin shows the logo of the clients' server it stands in for. `LICENSE` and the README name
   it as RomM's (AGPL-3.0) and say the plugin is not affiliated; keep both.
3. **Done: the plugin id and name** (2026-12-26). `community.fizzwhirl.retro-games`, "Retro Games": named for
   what it adds, with the apps and protocol it serves in the description, since it may come to serve apps that
   do not speak RomM (it was `community.fizzwhirl.romm-apps`, "Retro game apps (RomM)", from 2026-12-08). Ether
   installs a new id as a new plugin, so the id is final from 1.0.0. The test instance was moved the same day:
   settings, devices, per-game data, play sessions and collections copied to the new id, the catalogue rebuilt.
   Secrets are sealed to the plugin id, so the owner enters them again, and each device pairs again.
4. **Pin to a release.** Done 2026-12-11: pinned to v0.3.35 (`54a8106a7`), the latest release, and
   `.github/ether-release` set to it ([ADR-0078](adr/0078-adopt-ether-v0.3.35.md)). The one break,
   Ether checking a `range` source's digests on every read, is handled (0.60.54). LaunchBox's images
   and libretro box art are enrichment integrations with a switch each (0.60.56,
   [ADR-0079](adr/0079-metadata-services-as-integrations.md); OpenVGDB's card went with ADR-0081); the catalogue and the Internet Archive
   account are not ([audit](audits/2026-12-08-plugin-integrations.md)). Decided 2026-12-13: v1
   follows finished Ether releases only, betas only on the test instance ([ADR-0087](adr/0087-follow-finished-ether-releases.md));
   the beta pin was the one exception until v0.4.1 shipped. Moved on 2026-12-12 to v0.4.0 (`0065701b6`,
   [ADR-0082](adr/0082-adopt-ether-v0.4.0.md)): `minEther` 0.4.0, CI's kit v0.4.0, the test instance
   upgraded (backup `~/.ether-test/romm/backups/before-ether-0.4.0`). Accepted digests are built (#23,
   [ADR-0075](adr/0075-one-catalogue-from-every-provider.md)'s amendment): a source lists every good
   dump's SHA-1, with a CRC32 and catalogue size only for a file with one dump. **Seen on the test
   instance** (0.60.65, 2026-12-12): a VIC-20 game whose record is TOSEC's 8,194-byte
   dump, downloaded through the RomM content route as No-Intro's 8,192-byte dump (the record's one alternate), streamed out of a No-Intro set's 7z with both SHA-1s declared; by
   `curl`, not played on a device. Twelve other games with alternates served their primary dump.
   Moved on 2026-12-13 to the beta v0.4.1-beta.1 (`696c0ba7d`, [ADR-0084](adr/0084-adopt-ether-v0.4.1-beta.1.md)),
   which ships [#1387](https://github.com/braedonsaunders/ether/issues/1387): `minEther` 0.4.1-beta.1, CI's
   kit and `ether-watch` on pre-releases, the test instance upgraded (backup
   `~/.ether-test/romm/backups/before-ether-0.4.1-beta.1`). Device pairing (#24) landed with it ([unseen-live.md](unseen-live.md)).
   Moved on 2026-12-15 to v0.4.1-beta.4 (`460655c6b`, [ADR-0088](adr/0088-adopt-ether-v0.4.1-beta.4.md)):
   downloads are redirected under `/romm` ([#1413](https://github.com/braedonsaunders/ether/issues/1413)),
   so a reverse proxy needs only that path; `minEther` and CI's kit 0.4.1-beta.4, the test instance on it
   since 2026-12-14 (backup `~/.ether-test/romm/backups/pre-beta4`).
   Moved on 2026-12-15 to the release v0.4.1 (`ddf83ae46`, [ADR-0089](adr/0089-adopt-ether-v0.4.1.md)),
   ending the beta exception: `minEther` 0.4.1, CI's kit v0.4.1, the test instance upgraded (backup
   `~/.ether-test/romm/backups/before-ether-0.4.1`). The 1G1R choices show only while 1G1R is on, and
   a malformed RetroAchievements key is refused at save. The setup's new pairing step does not fit
   Grout and Argosy ([#1446](https://github.com/braedonsaunders/ether/issues/1446), followed up).
   Moved on 2026-12-20 to the beta v0.4.2-beta.8 (`8f573d029`, [ADR-0106](adr/0106-adopt-ether-v0.4.2-beta.8.md)),
   a one-off exception to ADR-0087 the owner asked for, until v0.4.2 ships: `minEther` 0.4.2-beta.8,
   `.github/ether-release` v0.4.2-beta.8, the test instance upgraded (backup
   `~/.ether-test/romm/backups/before-ether-0.4.2-beta.8`; 0.60.179 loads healthy, lists and downloads
   there). It adopts [#1618](https://github.com/braedonsaunders/ether/issues/1618) (an En-ROMs disc, a
   file of a large ZIP or a pack is taken alone out of its ZIP by the host, never the whole ZIP) and
   [#1446](https://github.com/braedonsaunders/ether/issues/1446) ("Connect a device" is Ether's own
   pairing panel; the link to Viewers and the plugin's device test are gone), and meets one break: Ether
   refuses every source whose file name is an executable (`.exe`, `.com`, `.jar`), so DOS, Windows,
   Enterprise `.com` and J2ME games play only from the job's verified download, and one over the
   download limit not at all (asking Ether for an opt-out is the owner's call). The plugin's mirror
   of that rule (`sources/executable.ts`) also reads a `release` source as Ether does: the member it
   names inside the file (a Minerva Windows set's or Redump PC disc's `.exe`), the candidate's title
   and file, and password tags after the extension, so such a play waits for the job's download
   rather than answering no source. The beta's `checksums.txt` did
   not match its archives; v0.4.2's does.
   Moved on 2026-12-27 to the release v0.4.2 (`651eb9587`, [ADR-0122](adr/0122-adopt-ether-v0.4.2.md)), ending
   that exception: `minEther` 0.4.2, `.github/ether-release` v0.4.2, the test instance upgraded (backup
   `~/.ether-test/romm/backups/before-ether-0.4.2`). It meets one break: Ether reads a few games' names as 3D
   video and left their copies out of a download, so every reply now allows them.
   **The guided setup (#25) is built and seen on the test
   instance** (0.60.65, 2026-12-12): Ether lists its seven steps (build the catalogue, indexers and
   debrid, the Internet Archive account, IGDB, the RomM app, connect a device, download a game; none
   required, the middle three optional), and every test and the catalogue action answered through
   Ether's own setup API; the device and game steps passed after a `curl` download through `/romm`.
   That game step passed on the download's 302 alone, which a game with no source also gets; it now
   passes only when Ether's resolve of the asked game answers a source, or a device reports a play.
   Seen on the test instance (0.60.66, 2026-12-12): a VIC-20 game with no source (Ether
   409) left the step waiting; a Game Boy game (206) passed it.
   The device step names no address: a setup test carries no request headers and `frontend.streamURL`
   needs a viewer, so the plugin cannot know Ether's address there (contract, "Guided setup").
   Not yet walked in the console's drawer or with a real device. The device step is not an app
   sign-in: that hands out a token to paste, and neither client has a field for one. It links to
   Viewers, where the owner approves the device's code or makes a one-time code, and passes on the
   device's first signed-in request (0.60.67; listed and answered through the setup API on the test
   instance, 2026-12-13). Left for #21: Grout and Argosy paired on a real handheld against the instance.
4a. **One catalogue from every DAT provider** ([study and decisions](audits/2026-12-09-dat-sources.md)).
   Stage 1 built (0.60.41; above), to install and watch; the Ether request is draft
   [72](upstream/72-a-source-with-several-accepted-digests.md), filed 2026-12-10 as [#1331](https://github.com/braedonsaunders/ether/issues/1331). Stage 1 was: one junk filter and a per-platform extension filter in every reader, ScreenScraper and the
   other non-naming labels dropped at read time; pin FDS, Satellaview, Sufami Turbo, WonderSwan Color,
   Videopac+, PICO-8, TIC-80, Cave Story and Sega Pico; delete the "operator supplies" concept; ask Ether
   for a list of accepted digests. Stage 2: merge every provider per platform (dump by hash, release by
   canonical title, named by No-Intro, Redump, MAME, TOSEC), every good digest accepted, known-bad
   name-trusted copies refused, fixes and translations kept with the 1G1R translation rule (retool's
   language metadata), full TOSEC for Atari ST and 8-bit. The merge, the refusal and full TOSEC are built
   (0.60.44, [ADR-0075](adr/0075-one-catalogue-from-every-provider.md)), and the translation rule,
   folded homebrew builds and retool's lists for every platform it covers (0.60.45). Tables 3 and 4
   re-measured on the Node build of 0.60.50: 171,110 games listed by default on 82 platforms, none of
   them junk by the stored audit's test. C64 is pinned to the Hasheous dump with TOSEC's disks and tapes in 0.60.53 (owner, 2026-12-11), with the Software Library's items as its copies ([ADR-0077](adr/0077-the-software-library-as-copies.md)). A library audit of the published
   catalogue (2026-12-10: 96,770 games on 82 platforms) found 16 multi-piece games listed once per piece,
   20 FDS kiosk rewrites beside their game and one BIOS updater, fixed in 0.60.47.
4b. **Build the catalogue once and download it** ([ADR-0076](adr/0076-the-catalogue-built-once-and-downloaded.md),
   built in 0.60.50). One build with every release kind, each game marked; the owner's kinds act at
   publish. `.github/workflows/catalogue.yml` publishes release `catalogue-<INGEST_FORMAT>` weekly ([ADR-0117](adr/0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md); a
   manual run may name `platforms` to rebuild only those, every other platform kept from the release, in
   minutes rather than an hour; 2026-12-12); an
   install adopts each platform from it (`sources/prebuilt.ts`, hash-checked) and builds it itself when
   it cannot. Verified in Node: 247,501 games, 102 MB; filtered to the default kinds, identical to the
   default build's 171,110 games on every platform (7 ids moved by cross-platform collisions). First
   runs 2026-12-10/11: 82 platforms, 323,554 games, 135 MB in about 42 minutes. Hasheous refused the
   653 MB C64 dump to GitHub's runners (HTTP 429) on two runs running, so a platform whose source fails
   now keeps its last published build, and `catalogue-24` was built once on a Mac to restore C64.
   Left: an install can download the release only once the repository is public, so an end-to-end
   adoption on the test instance waits for that. The "Build the catalogue" switch that held back the
   first import was removed in 0.60.51: a later choice of kinds no longer costs an import.
4c. **The Software Library as copies** ([ADR-0077](adr/0077-the-software-library-as-copies.md), built in
   0.60.53). The catalogue workflow reads archive.org's one-item-per-game collections for C64, Amstrad
   CPC and Amiga (`scripts/software-library-scan.ts`, 35 minutes a run, kept in release
   `software-library`) and publishes `<slug>.library.json`, the files whose SHA-1 the catalogue holds;
   an install puts them in the platform's digest buckets. Measured: the library holds the exact file
   for 6,274 of C64's 13,550 titles (archive.org's sets about 2,600), 1,815 of CPC's 2,462 and 1,893 of
   Amiga's 12,019; by SHA-1, on a local scan of 3,643 of CPC's 3,808 items, 1,776 of its 2,551 default games. Scanned in full on 2026-12-11 (C64 102,322 items, CPC 3,808, Amiga 13,215); later runs
   read only new items. Published: C64 112,692 library files (68,843 distinct SHA-1s), Amiga 10,391,
   CPC 2,910. Left: the count of C64 titles with a copy, and a play from a library item on the test
   instance once the release can be downloaded.
5. **Legal review: done** (2026-12-24). No password, token, personal detail, home path or infohash of real
   content is in the tree.
   **Kept, by the owner's decision:**
   - **Every source the code names**: the archive.org sets, packs and items, r-Roms, Minerva,
     NoPayStation, the BIOS repositories, tic80.com, and the items in `dat-sources.json` and
     `hosted/scripts`. Removing one removes its feature.
   - **All copy sources on by default** in a fresh install (`settings.schema.json`, decided 2026-12-21).
   - Game titles as test data and as examples of DAT names: catalogue facts, not records of a download.
6. **Backward compatibility from v1: done** (2026-12-27). [ADR-0112](adr/0112-what-an-upgrade-keeps-from-v1.md),
   accepted 2026-12-24: the former ids published with the catalogue and read by the plugin, the gate's check for a
   dropped settings key or viewer record, `AGENTS.md`'s rule, and an upgrade fixture that a test puts under today's
   code (every setting and every kept record, two viewers). The fixture is 1.0.0's.
7. **Released as 1.0.0** (2026-12-27), in a new public repository that starts at the release's commit. An install
   downloads its catalogue from this repository's `catalogue-<INGEST_FORMAT>` release (`PREBUILT_REPO`,
   `sources/prebuilt.ts`), and the catalogue workflow reads the `software-library`, `rapatches-scan`,
   `romhacking-scan` and `minerva-pages` releases.
8. **Left after the release:**
   1. The workflows' secrets, which only the owner can enter: `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET`, `RA_API_KEY`,
      `IA_ACCESS`, `IA_SECRET` and Claude Code's token. Until they are there the catalogue workflow stops at once and
      installs go on reading the last build.
   2. Install the published release on a clean Ether with no local catalogue, and see the catalogue arrive.
   3. Then delete the local-catalogue block of `hosted/scripts/install-test.sh` and `~/.ether-test/catalogue`:
      installs then download the release itself.

## Later, after v1

- **Move CI and CD back to GitHub** (owner, 2026-12-14).
  Before the release, the Owner's own pull requests skip ci.yml and compat.yml and are checked on their Mac
  (`scripts/local-ci.sh`, which reports main's required `gate` status) to save Actions minutes. Public,
  Actions is free: remove the Owner skips and the skipped-job name in ci.yml and compat.yml, require
  `gate` from GitHub Actions again, and retire `scripts/local-ci.sh` and
  `scripts/build-catalogue-local.sh` (the catalogue built on the Mac, published with `--publish`).
  Run `scripts/upstream-drift.sh` from a daily workflow then, too (CONTRIBUTING.md, "Upstream drift").
- **Consider RAWG as an optional enrichment integration** (noted 2026-12-08,
  [audit](audits/2026-12-08-ether-games-plugin.md); IGDB's card is in, ticket #18). It could fill art
  for games LaunchBox, libretro and IGDB miss, but matches by title, not checksum, so it would only
  fill gaps; measure how many games lack art first.

## Working on it

- The gate is `cd hosted && npm run check`: typecheck, a check that the bundle is current, and the
  offline tests. `npm run build` writes `hosted/dist/plugin.js`, which is what Ether loads.
- A running install picks up a change only when `version` in `manifest.json` goes up
  ([operating.md](operating.md#updating)).
- **To test on a real Ether**, build Ether from source at the pinned commit and install the plugin
  from this checkout (`hosted/scripts/install-test.sh`, which packs with `scripts/pack.sh`). Point a client at the RomM adapter, and read the plugin's calls log
  (`/ether/api/plugins/<id>/calls`) to follow a play. The probes in [hosted/README.md](../hosted/README.md)
  measure sources against the live network without Ether.
- Every claim about Ether is checked in its source at the pin and written in
  [upstream/contract.md](upstream/contract.md) before code relies on it. Requests to Ether are drafted
  in [upstream/](upstream/) and filed only with the owner's agreement.
- Decisions go in a new ADR ([adr/](adr/)); the vocabulary is in [GLOSSARY.md](../GLOSSARY.md).
