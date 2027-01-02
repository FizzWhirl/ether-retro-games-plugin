# Built and tested, not yet seen on a real install

*Split out of [status.md](status.md), which says where the project stands. One entry a change, with its
measurements: search it for the feature or platform you are working on rather than reading it through.
Move an entry to status.md's "Working" list once it has been seen on a device, and delete it here.*

- **One Internet Archive sign-in for both plugins** (2027-01-01, [ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md),
  decision 12). Seen on the test instance, with the account saved in the library only: 25 of 26 patched games
  downloaded with the right checksum, and the Internet Archive answered the other with a 503. One takes 5 to 9 s, and
  eight asked for at once took 1 to 21 s. The members' TOSEC set's packs for Master System were read in 36 s, and a game only it holds downloaded.
  The Internet Archive refuses logins with a 429 after about eight in half a minute, which stopped the first try, so none is tried for a minute after one.
  Not yet seen: a handheld.
- **The Marketplace version searching the Internet Archive** (2026-12-31, [ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md),
  decisions 10 to 12). Alone on a new install of a test Ether, with no account and nine platforms: a game could be downloaded within
  minutes, and each platform's sets took 3 to 25 minutes to read (15,773 archives for Game Boy, 109,557 for Mega Drive). Of 70 games picked at
  random on eight platforms, 61 downloaded with the listed size, and the right checksum where one is compared; the nine others were five Game Boy homebrew
  games and four translations, hacks or prototypes. With the source plugin beside it, on the test instance with an account, 50 of 61 games
  on 29 platforms downloaded: eight of the others are in no source's list, two are in a 7z with a compression Ether cannot read, as in the full plugin,
  and one waited for ever (a file with no SHA-1, fixed the same day). On the finished Ether 0.4.2 by itself (2027-01-01) a new install
  built its catalogue and downloaded cartridge games, checksums matching. Not yet seen: a source plugin's first list
  replacing the library's own index, and a handheld.
- **The Marketplace version and Retro Games Sources** (2026-12-30, [ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md)).
  On the test instance, an Ether v0.4.2 with braedonsaunders/ether#2158 added, the pair took the full plugin's place with its
  settings and records kept. Downloaded there with the listed size, and the right checksum where one is known: cartridge,
  arcade, DOS and Commodore 64 games, a patched game, PlayStation Store games with a licence, BIOS files, a disc's CHD, a
  game of three CHDs, a set's own ZIP, an XISO, a disc completed with tracks from another set, and an update of a 3DS and of
  a PlayStation 3 game. With every list in (2026-12-31), all 82
  platforms list as many games as the full plugin did, 99,420 in all, and 81 hold copies of as many: 90,463 against 90,449,
  the 14 more on PSP, where it prefers a USA release only a torrent has. Working the lists out took a night, with fixes made
  meanwhile; at the end Commodore 64's 231,487 games went by at 200 a second, where one bucket too many for the budget had
  held it to 4. How long a new install takes for all of them has not been timed. Of 68 games
  then picked at random on 21 platforms, 63 downloaded with the listed size and an accepted checksum where one is known, and
  5 have no copy at any source. A copy only signed-in users can have, and a game downloaded twice within minutes, first came
  back as errors; both now wait for the source plugin's job. On Ether's own test build of 0.4.3-beta.2, with
  a source plugin whose kind has no library, copying was refused until allowed, and the lists and games then came. The published 0.4.3-beta.2 does the
  same (2027-01-01): asked once in the plugin's menu, and the lists came by themselves at the next scheduled run. Updated to it with all 82
  platforms in place, the test instance kept its lists, and patched games came through the shared sign-in once copying was allowed for
  both plugins. A game refused before that is tried again within about two minutes. With three downloads at once a patched game could fail,
  because Ether had no place for the job that gets its file; fixed 2027-01-02, and seven of eight patched games asked for at once came (the
  eighth's base game was not to be had). Ordinary games also came on 0.4.3-beta.3. Not yet
  seen: a handheld using them, a finished Ether that has the change, the Marketplace's own install, and the source plugin
  installed from its release address (a local one worked, its update too).
- **The clone lists' exceptions, complete editions and RetroAchievements' releases** (2026-12-28, ranking revision 30,
  [ADR-0012](adr/0012-one-game-one-rom.md)). Measured offline on the built catalogue: 78,838 games listed before and 78,866
  after, 361 releases swapped for the one RetroAchievements supports; 78,687 with complete editions on. Choosing takes about
  20% longer, and 2.5 times as long with editions on. Each platform's list is fetched before its
  first choice, so an upgrade lists no extra copies meanwhile. Seen on the
  test instance and on a fresh install upgraded from 1.0.3 (six platforms, 11,746 games before and 11,753 after, never more
  than 55 above): lists fetched in about a second each, a save, a state and every setting kept. Not yet seen: a device
  whose downloaded release is no longer the one listed.
- **The catalogue names the clone lists' commit** (2026-12-28, [ADR-0124](adr/0124-the-catalogue-names-the-clone-lists-commit.md)).
  The step was run by hand on the published catalogue, from two earlier commits. Not yet seen: a build on GitHub naming one,
  and an install moving to it.
- **Listed file names are ones a device can save, and a download is found by the name Argosy cleans** (2026-12-28,
  `fileSafe`, `sameFileName`). Found by comparing the plugin with RomM 5.5.2: of 91,337 listed games, 112 answered 404 to
  the name Argosy 3.13.0 asks and 12 held a `%`. On the test instance all 167 games with such a name, or one shared with
  another game, now answer 302 to Argosy's name on both routes, to Grout's, and to the name listed before; six were
  downloaded whole at their listed size. Not yet seen: a handheld downloading one, and one downloaded under its old name
  keeping its save.
- **A multi-disc game of CHDs is listed to Argosy as RomM lists one, a folder of a file per disc** (2026-12-28, ADR-0062
  amended, `asDiscFolder`): listed as sibling games, all three discs of a game failed on the owner's device as they
  finished (Argosy 3.13.0). Not yet seen: such a game installed and started on a device, and a device that joined the discs
  as siblings moving to the new shape at its next sync (read in Argosy's source: only once the game is not downloaded).
- **The 1G1R choice is kept between builds of the same games** (2026-12-28, `Publisher.publish`): a plan is keyed by the index
  blob's hash instead of when the catalogue was built. Before, on the test instance: PlayStation 2 8 min 40 s to write 4 games,
  Nintendo DS 10 min 30 s. Four builds in two days moved up to 52 platforms' metadata and no index.
  Seen: five platforms a new build left alone, with a kept choice, were settled at once (16:51). Those published before this
  version, with none, each spent 11 to 16 s beginning a choice they did not need; a platform the record already describes is
  now settled first. Not yet seen: a new build that moves a platform's metadata after its choice is kept.
- **A newer built catalogue is taken at the next maintenance run** (2026-12-28, [ADR-0076](adr/0076-the-catalogue-built-once-and-downloaded.md)
  point 5): one HEAD of its list a run, for every platform from it. Seen on the test instance: PlayStation 2 adopted at the first run
  after a new build. Not yet seen: every platform moved in one go, timed.
- **History names a source by where it came from and how it was checked** (2026-12-28, `sources/source-label.ts`). Not yet
  seen: an indexer's torrent or NZB, and an update.
- **The first disc of a game published as its CHDs downloads in Argosy** (2026-12-28, `content` in `romm/routes.ts`): it
  answered 404 from 1.0.0 on, seen on the owner's device; reproduced and fixed on the test instance. Not yet seen: a handheld
  downloading one.
- **Disc games that share a track keep their own ids** (2026-12-28, [ADR-0081](adr/0081-metadata-built-into-the-catalogue.md)):
  seen in Argosy 2026-12-28 as Dreamcast games listed as variants of another. Not yet seen: Argosy taking them apart
  on the sync after the rebuilt catalogue.
- **A platform reaches a device once it is published, and Ether needs no language model** (1.0.1, 2026-12-27,
  [ADR-0073](adr/0073-a-lost-platform-is-unlisted-everywhere.md)). Seen on two installs with Ether v0.4.2 and no model. The clean
  install of 1.0.0, updated part-way through its build, went from 339,614 games on 82 platforms to 156,313 on the 76
  published; a clean 1.0.1 listed each platform first with its final count, and `/api/roms/identifiers` answered 503 meanwhile.
  Not yet seen: a handheld syncing during a first build.
- **Checked on 0.60.254 with Ether v0.4.2 (`651eb9587`, the pin), 2026-12-27**, on the test instance itself: answering
  6 s after the start, its database update finished a minute later, settings and all 91,337 games kept, no error in
  Ether's log. 13 of 14 random games of eight platforms downloaded at their listed size, two PlayStation, a Saturn
  and a Sega CD disc and two ZX Spectrum games among them; the other has no copy in any source. A streamed game whose
  name Ether reads as 3D video answered 409 before the update and downloads after it. A save sent, read back and deleted;
  a second search takes 1.4 to 2.0 s, as before. Not seen: a range answered by another mirror, a handheld. The first
  PlayStation page after eleven idle minutes took 4.9 s on a busy Mac, 0.6 s after. A fresh install and an update over it:
  `docs/status.md`, run 5.
- **New shelves are filled one after another** (2026-12-27, `aiBudget`), not one an hour: once every game is listed,
  maintenance asks for a shelf a slice until all are filled, within the day's limit (50 by default, from 24). Seen on a
  fresh install (2026-12-27): 25 shelves in 32 min, a slice that overran among them. Not yet seen: the monthly refresh
  spread over the day.
- **Searches and shelves find a game by its words** (2026-12-27, `searchWords`). The Essential PlayStation Portable shelf was
  empty: the model writes `God of War: Chains of Olympus`, the library `God of War - Chains of Olympus`, and language tags
  such as `(En,Fr,Es)` made even equal names differ. A search nothing holds as typed is now tried by its words, so "zelda
  ocarina" finds the game where it found nothing, and `matchOf` compares names without tags or punctuation. Of 300
  well-known games on 15 platforms, looked up in the test library's own titles, 279 are found, from 136. Every list is
  asked again once, the emptiest first. Not yet seen: the shelves in Argosy.
- **A source for one platform is off and hidden while that platform is left out** (2026-12-27, `idleSources`): NoPayStation
  with PlayStation 3, the TIC-80 website with TIC-80, on the Game catalogue page and in the Test button's list. Their
  switches stay in Settings: Ether's `visibleWhen` compares a whole value and cannot ask what a list holds. The Essential
  picker leaves out the same platforms. "Main platforms" is now every console that sold more than about five million, 23 of
  them, and arcade; it was 16. Not yet seen: the added Essential shelves in Argosy.
- **Automatic pull requests merged, and releases asked for, by workflow** (2026-12-29, [ADR-0127](adr/0127-automatic-pull-requests-merge-themselves.md)).
  Tried against a stand-in for GitHub, and on GitHub that the `gate` status unblocks a pull request a workflow opened. Not yet
  seen: a review, a merge, an accepted count or a release pull request there.
- **A home computer's releases told apart by publisher** (2026-12-29, [ADR-0126](adr/0126-a-computers-releases-are-told-apart-by-publisher.md)).
  Compared on the captured sources of 66 platforms: twelve home computers change, no other platform does. The test install took the new Commodore 64 list by itself in about 13 minutes.
  Not yet seen: saves following the games whose file changed.
- **Commodore 64's dump read whole, and judged** (2026-12-29, [ADR-0125](adr/0125-a-computers-dump-is-judged-for-what-is-not-a-game.md)).
  Hasheous's dump has 169,300 members and the build read 65,535; the other 82 dumps have 43,015 at most, so no other platform
  changes. Built on a Mac in 262 s: 228,913 games (was 91,742), 26,299 listed (was 15,377), 21,189 with one version per game on
  (was 13,066). 7,535 files' games are left out as not games, and 3,180 that were listed stop being. Nine listed titles have no file
  left, none of them a game's. The guard refuses the build until `accept_drop: c64`.
  Tried on a fresh Ether v0.4.2 on a Mac holding the published build, C64 alone: taken over in about 9 minutes, a save and a
  state kept, and for about a minute at the end the platform showed 14,102 games. Pages, searches and sync answered as
  fast as before (0.5 s an Argosy page, 4.7 s a Grout page of 1,000). Choosing one version per game took two calls of a minute.
  Finishing the set index took 2 to 3 minutes and Ether held 4.3 GB, with three downloads waiting on it at once. 15 of 16
  random games downloaded, one of them in the wrong form ([status.md](status.md), "A computer game listed in one form").
  Not yet seen: a slower server, and a handheld.
- **Argosy 3.17.0-beta.2 adopted** (2027-01-01). The adoption run against the plugin passed; the diff was read as changing no RomM call (its one `data/remote` change is a Jellyfin sync service) and adding no emulator core. Not yet seen: the app itself on a handheld, and against the test instance.
- **Argosy 3.16.2 adopted** (2026-12-31). Its one RomM change: on an app update it sends `PUT /api/devices/{id}` with `platform`, `client`, `client_version` and `sync_mode` and no `name` (RomM keeps the name); the plugin merges the body over the stored device, so the name stays (`saves.test.ts`). Art and variant-picker changes are in the app only. Not yet seen: the app itself on a handheld.
- **Argosy 3.16.0 adopted** (2026-12-30). Its diff since 3.15.0 touches no file under `data/remote/romm/` and no core table; it changes Home sections, self-update, save-path and snapshot-sync handling inside the app (a snapshot save that cannot be placed now asks how to launch), with no new RomM call. Its own client code passed against the fixture server. Not yet seen: the app itself on a handheld.
- **Argosy 3.15.0 adopted** (2026-12-29). Its diff since 3.13.0 touches no file under `data/remote/romm/` and adds no emulator core for the platforms `status.md` lists as unsupported; its own client code passed against the fixture server. Not yet seen: the app itself on a handheld.
- **Argosy 3.13.0 adopted** (2026-12-29). It changed no RomM call; it now fetches the artwork of the game on screen ahead of
  the rest. Its own client code passed against the fixture server. Not yet seen: the app itself on a handheld.
- **Argosy 3.12.0 adopted** (2026-12-27; [romm-api.md](romm-api.md#argosy-3120)). Its own client code ran against the
  fixture server: sign-in, sync, download, a save, and a save state updated and read back. On the test instance (0.60.248)
  its page sizes of 100 and 50 mixed listed whole platforms with no game twice or missing. Not yet seen: the app
  itself on a handheld.
- **A platform is counted again only when something it is counted from changes** (2026-12-26, `basisOf`): its
  catalogue, published games, set index or Minerva lists, an account, a debrid service or a source. It was every
  platform every day, 40 minutes and more of maintenance for figures that had not moved. An index that could not be
  read whole is still asked again after an hour. Seen live on 0.60.245 (2026-12-26): all 82 platforms were counted once,
  in about an hour, and the maintenance runs after it, a restart and an update of the plugin among them, counted none.
  Not yet seen: a week's catalogue update counting again only the
  platforms it changed.
- **The setup's first step counts listed games** (2026-12-25, `catalogueStep`). It said how many versions were imported,
  several times what the Game catalogue page and the devices list. Tests only: watch the step during a build.
- **No archive.org file on its name alone** (2026-12-25, [ADR-0121](adr/0121-no-archive-org-file-on-its-name-alone.md)).
  Tests only: play a game no source has, and its job should say what was looked for and end without a source.
- **Nine faults found by the last review** (2026-12-25), each with a test that fails on the code before. Seen live on
  0.60.242: series name only listed games, and Amiga put back with 2,847 of its 8,684 games left in Ether was unlisted
  with `roms/identifiers` at 503 for ten minutes, then whole. Not yet seen: a device syncing in that time, and a source
  turned off, whose games should leave the Game catalogue page's counts within a few maintenance runs.
- **1G1R turned on and off while a platform is being republished** (2026-12-25, `pubopen:v1`). Tests only. The other ways
  to cut a publish off have been seen: [status.md](status.md), "A publish cut off part-way".
- **A faster first setup** (2026-12-25, amendments to [ADR-0023](adr/0023-set-index-built-by-build-and-resumable.md) and
  [ADR-0027](adr/0027-publish-only-what-changed.md), which hold the measurements). Every platform is listed before
  any is indexed, best-selling first, eight games a call; counting waits for both. Seen on a disposable Ether
  v0.4.2-beta.10 with eight platforms, against 0.60.224 turn about. All 82 platforms took 78 min to list and
  278 to count, from 95 and 384 ([status.md](status.md), "Run 4"). Not yet seen: a handheld browsing while they are listed, and a game
  played before its platform is indexed, which now happens for longer.
- **Reading a game for 1G1R takes half the time** (2026-12-25, `lately`). Each game asked its title's languages five
  times and folded its file's name twice. In Node all 82 platforms' keys and ranks are the same for two selections
  (739,114 compared), in 6.8 s for 13.2. In Ether's engine the whole choice took 10.1 s for 13.8 on NES and 8.7 for
  11.9 on PlayStation, the reading of the games included.
- **1G1R asks the set index's names a bucket at a time** (2026-12-25, `heldNamed`; it asked
  one release at a time, for at least 2 s in each call). The releases chosen are the same on NES, Amiga, PlayStation, PlayStation 2 and Saturn. It is
  not less work in all: in Ether's engine, with calls cut as short as a live one, NES took 17.9 s for 13.8, Amiga
  23.5 for 20.3 and PlayStation 2 27.7 for 19.1, because each call reads its state again. What it buys is the longest
  call: 3.0 to 3.5 s before, 0.8 after. Live on 0.60.235, PlayStation 2's calls took about 20 s of their 20, where one
  of NES's had taken 70. Two still ran over: reading the checksums' buckets (46 s) and the choice itself (30 s).
- **Six maintenance bugs** (2026-12-25). Tests only: a platform left out part-way and put back, one left out before it
  was first complete, imports made for a Build and imported again, one failing index search holding back the rest,
  platforms counted before they were listed, and a first daily check that found every platform changed. An
  independent review found five more in the fixes, each now with a test that fails on the code before. On a real
  install, watch the daily check the day after setup: it should re-import nothing.
- **A job asks the debrid whether it holds a set's file** (2026-12-25, `heldByDebrid`). The question was given only the
  time a lookup keeps back, so it was over before it began and a set the debrid could complete was refused. Not yet
  seen: a set with a file only the debrid holds.
- **A disc lacking tracks never hides a whole one** (2026-12-25, `lacksTracks`, ranking revision 29). TOSEC's dumps on
  Hasheous often list a disc's data track and sheet without its audio: 798 games of `catalogue-45`, 488 of them Saturn's.
  With one release per game on, each game's `v1.001` read as newer than the plain release and hid it. Three of three
  tried on the test instance had no copy. Offline on `catalogue-45` with the default regions, 272 games now show a
  whole release instead (Saturn 199, Neo Geo CD 39, Mega-CD 32, Amiga 1, CD-i 1); no whole release is dropped and no
  platform's count changes. 68 games known only without all their tracks stay listed.
  Live on 0.60.240: Saturn's 400 games became 399, 74 of them new, and names from such dumps fell from 66 to 9. Six of the 74
  were downloaded: four arrived at their listed size, two were refused as incomplete. Those are plain releases whose shared audio
  Hasheous files under another region's release: 760-odd listed discs have a gap in their track numbers, and all but about 37
  are offered as a CHD or their own archive instead (counted from the listings, not downloaded). About eight of the 37 have
  a whole sibling. Left as it is: ranking such releases down would swap hundreds that do download for an older revision.
- **Faster listings** (2026-12-25, `remembered.ts` and [architecture.md](architecture.md), "What an instance remembers").
  Measured outside Ether, in QuickJS on a copy of the test instance's data, as processor time on a busy Mac: 170 pages
  sampled over 80 platforms put a full Argosy sync at 402 s, from 992 s. Warm pages of 100: SNES's first 0.8 s, from 1.6 s;
  PS2's 1.1 s, from 2.6 s; C64 at 1,000 0.2 s, from 0.7 s. A game's page 0.2 s, from 0.4 s; a search of everything 1.8 s, from 5.2 s.
  264 requests by both clients, with and without an archive.org account, answered the same bytes before and after.
  Slowest left: a platform's first page on a fresh instance (PS3 5.9 s, PS2 2.7 s, C64 2.4 s), which reads its set index
  and Minerva's list. On the test instance, warm and on a busy Mac:
  Argosy's PS2 pages of 100 took 1.5 to 2.5 s, from 4 s; Grout's of 250 took 3.6 to 5.5 s, from 9 s; a game's page 0.05 s, from 0.3 s.
  PS3's first page after a restart still took 15 s. Look for: a full sync by a handheld.
- **Saves kept through overlapping requests** (2026-12-25, [ADR-0118](adr/0118-a-record-is-one-key.md)). On the test instance 24 uploads at once,
  from two devices to four games, took 1.1 s and every save kept its own bytes; an upload alone takes 0.03 s. Look for: the durable bytes shown in Ether falling after a save is deleted and ten minutes and a maintenance pass have gone by;
  a handheld whose device was deleted syncing again.
- **A ZIP save hashed as its clients hash it** (2026-12-25, `intake/zip-hash.ts`). On the test instance a zipped folder negotiated
  again is `no_op`; 200 small files were stored in 0.2 s once they were read together, from 15 s with a cache write each. Look for: a PSP or 3DS folder
  save sent by Grout or Argosy itself.
- **Saves, states, devices and names, after an audit** (2026-12-25, [ADR-0118](adr/0118-a-record-is-one-key.md)). On the test instance two handhelds of one
  name were two devices, one was offered the other's newer save, and a save named with `%`, `?` and `#` came back whole. Look for: a game with such a name downloading; Grout's
  save sync over many games; the series shelves in Grout.
- **No two files of a game under one name** (2026-12-25, `INGEST_FORMAT` 45, `distinctFiles` in `ingest.ts`). Counted over
  all 82 platforms of `catalogue-44`: 277 games of 369,580 had such files, 89 of them only the same bytes listed twice.
  With the change none has, 369,658 games are listed, no unchanged game's id moves, and 265 of the 277 keep theirs; the others are
  followed by the build's former ids. Two Dreamcast games of two dumps each, whose sheets name the same tracks, are now a game a dump.
  `catalogue-45` also leaves out the raw flux tracks a floppy dump lists one file each, in every source's list. Not yet seen: a set whose second version of a disc is renamed, unpacked on a handheld.
- **A failure that may pass waits, and grows** (2026-12-25, [ADR-0119](adr/0119-a-failure-that-may-pass-waits-and-grows.md)).
  Tested on the memory host with a 503, a 429, a 404, a locked database, a full cache and an evicted copy, for a one-file
  game, a set, a disc's own archive, a listed CHD and a listed archive. Counted there: a one-file game's first tap makes
  14 host calls, from 28, a 99-file set's 5, from 103, and its job lists its archive once, from 99 times. Not yet seen:
  any of these failures on a real install, an archive passed by as damaged, a set of CHDs published as its tracks after its server stayed down, a client asking for the listing again after a ticket is refused for its size, and two large
  sets prepared at once with each archive downloaded once.
- **A bad answer keeps the old list** (2026-12-25). An error page or a cut torrent in place of a set's torrent leaves its updates and
  DLC as they were; Minerva's index built while a server failed is built again after half an hour. Tests only.
- **The Game catalogue page, setup and wording redone** (2026-12-25). Seen in the console on the test instance (0.60.226):
  the three tabs, the status line, sorting by games, and the setup opening at a linked step in its new order. To see: the
  page moving by itself after Build is pressed; the fourth number column while games need an account or a debrid, and
  Minerva's own games moving to it once the debrid is off and the platforms are counted again; the search box and a
  phone's width; the jobs' names.
- **Waits after a failed source** (2026-12-24, 0.60.223). Extras and clone lists wait six hours after a failed step
  instead of being asked again in every slice. Tests only: no source has been down since.
- **DOS from Minerva's folders** (2026-12-24, `gamesFolder`). r-Roms' one DOS set lists no file on its first page, only
  folders, so its index was never built and the owner page showed a problem every six hours. The item's `Games/Files/`
  has 17 year folders; each is now a set of its own. Measured: they list all 7,595 of the catalogue's
  ZIPs under the same paths, and 15 of 15 sampled pages name the catalogue's SHA-1, so a play is served on its checksum.
  On 0.60.221 the test instance read the 17 folders in one maintenance run and the problem cleared. Not yet seen: a DOS game
  served by a debrid from Minerva, which needs archive.org's copy to fail or be switched off.
- **Automated builds checked, looked at and undone** (2026-12-24,
  [ADR-0117](adr/0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md)). Tested here: publish, the
  pruning of kept builds and restore, on a throwaway release; the rise checks and the review on the build that listed Amiga
  floppy tracks, both of which name them; the pull request script against a stand-in for `gh`. Not
  seen: any of it on GitHub, where no job starts yet, and Claude Code's own run.
- **A platform that got worse is held, and names no longer follow a dump's order** (2026-12-24,
  [ADR-0116](adr/0116-a-platform-that-got-worse-is-held.md)). Tested on the build that Hasheous's change damaged: the guard holds
  `amiga`, `atari5200`, `sega32` and `wii` by itself, and with the import fixed 32X keeps every file and region it
  had. A full build then lost no region on any platform but where a fan-translation set was not read. Not yet seen: the workflow on GitHub holding a platform and opening its issue (paused until v1).
- **A game's former ids** (2026-12-24, [ADR-0112](adr/0112-what-an-upgrade-keeps-from-v1.md)): a save, state, rating or
  collection follows a game whose id a catalogue build moved. Tested between `catalogue-43` and `-44`: 670 of
  373,130 ids gone, every one followed, in 5 s. Not yet seen: a handheld still holding an old id syncing its save.
- **Minerva's large lists, pack-held games in the count, and updates and DLC asked by Build** (2026-12-24,
  [ADR-0115](adr/0115-minervas-lists-in-a-jobs-own-time.md)). Checked on 0.60.216 on the test instance: 40 platforms have a Minerva
  index, from 27, and one failure is left, from 9 (a Total DOS Collection page that lists no files). The
  count went from 67,714 to 83,140 of 95,125 games: Game Boy 733 to 1,607 of 1,704, Game Boy Color 782 to
  1,131 of 1,323, C64 9,273 to 12,737 of 12,938. On 0.60.214 maintenance stuck on PlayStation 3 for 90 minutes; fixed in 0.60.215.
  The recount took about two hours beside the other work. Slices still pass 20 s, by up to two minutes on a
  first read of the largest lists. Not yet seen: a fresh install timed from the start, the reread after 30 days,
  the shared torrent of 0.60.216 read once on a fresh install, and a Build that finds updates or DLC.
- **Limits that follow the owner's storage, and a people table** (2026-12-24,
  [ADR-0114](adr/0114-limits-follow-the-owners-storage.md)). Checked on 0.60.210 on the test instance: with the durable
  quota at 6 MiB a 1 MiB screenshot was refused with 507, and at 2 GiB it was kept; the table offered Ether's two
  viewers, refused a malformed username in red and stored the viewer's id; the owner's question about updates and DLC (then a button, now Build) got an answer for
  all four platforms in 4 s, where maintenance had got none. TorBox holds part of the 3DS set, now listed, and
  none of the PS3 DLC, PSP or Wii sets. Not yet seen on a handheld: two people each seeing their own
  achievements in Argosy.
- **Argosy 3.11.0's missing capabilities** (2026-12-23, [ADR-0113](adr/0113-a-slot-keeps-its-earlier-saves.md)): a slot's
  earlier saves, full-screen screenshots, RetroAchievements progress, and a 3DS game asked for as `.cci`.
  Checked on 0.60.208 on the test instance as Argosy sends them: twelve uploads to a slot left the newest ten, the oldest
  of them read back whole, and sending an older one again made it the newest; a 5 MiB screenshot uploaded in
  0.3 s and came back byte for byte; a player with 754 games and 6,822 achievements was read whole in
  two refreshes (10.5 s, then 2.5 s), the counts agreeing with RetroAchievements'; a `.3ds` answered as `.cci` too. Not yet seen on a handheld: going back to an earlier save from Argosy's save screen, and
  earned achievements marked on a game's page.
- **The health census keeps to its 5 s (0.60.204, 2026-12-23): two of seven platforms seen live.** It
  looked at the clock every 64 games, decoded each 256-game shard four times and read a platform's whole
  set index in one go. It now stops between buckets of the index and between a game's files. In Ether's
  engine all 82 platforms took 175 s, from 338 s, with the same counts on every one. Live, PlayStation and
  Dreamcast were counted again with the same counts, in whole maintenance calls of about 9 s. One census
  piece took 29 s. A stall of 24 to 30 s also hit the `index` phase (on 0.60.203) and the `setup` phase
  (0.60.204) that evening, so it is probably not the census's own work: very likely
  macOS's background priority (`docs/status.md`, 0c). Check that Saturn (400/221 listed/playable), NES (2578/1719),
  Wii (1507/1385), PC-8000 (1436/554) and Sega CD (191/141) count the same.
- **Checked on 0.60.245 with Ether v0.4.2-beta.11 (`ce65b53bad`, 2026-12-26; the pin stays at v0.4.2-beta.8).** Its notes say it is meant to become 0.4.2. `ether
  plugin check` passes. A copy of the test instance's data (91,337 items) opened, its database update carrying
  on in the background. That copy had no credential key and pointed at the test instance's cache folder, so it
  says nothing about sign-ins or listings after an upgrade. A fresh install imported and listed eight platforms;
  pairing, search, and a save sent and read back worked, with no error in Ether's log. Without an Internet
  Archive account 14 of 26 games downloaded, each at its listed size (Game Boy, SNES, Atari 2600, 3DO,
  TurboGrafx-16). Of the other twelve, ten need the account, one had no copy, and
  one PlayStation game's reason was not read. Listing pages took as long as on beta.10 with the same two platforms (PlayStation 4.8 s against
  5.1 s, Sega CD 1.2 s against 1.3 s, on a busy Mac). [#1882](https://github.com/braedonsaunders/ether/issues/1882) is fixed in its source
  (`host_data_ranges.go`); no redirected range was seen live. Not tried: a debrid alone, a handheld.
  **Then the test instance itself** (backup `~/.ether-test/romm/backups/before-ether-0.4.2-beta.11`): answering 4 s
  after the start, all 91,337 games and every setting there, listing times unchanged. With its Internet Archive account
  12 of 14 games downloaded at their listed size, three discs and a ZX Spectrum game out of a large remote ZIP among
  them; the other two had no copy that matches.
- **Live check on 0.60.203 with Ether v0.4.2-beta.10 (2026-12-23, test instance only; the pin stays at
  v0.4.2-beta.8).** The release build (`0e9887a2e`), called the candidate for 0.4.2, over the instance's own
  data (backup `~/.ether-test/romm/backups/before-ether-0.4.2-beta.10`): answering after 12 s, its database
  update finished in the background a minute later, and the database went from 4.0 to 2.3 GB. Settings and
  every stored key the same, `ether plugin check` passes, listing times unchanged. Of 22 small games from 11
  platforms 20 downloaded at their listed size; the other two had no copy matching the catalogue's checksum.
  Three disc images (3DO, Saturn, Dreamcast) too. Its `checksums.txt` matches its files, unlike beta.8's.
  [#1882](https://github.com/braedonsaunders/ether/issues/1882) is not in it. The health census took 44 s in
  the one slice that ran during the database update, and 7 to 18 s in a slice before it.
- **Live check on 0.60.196 with Ether `preview-0.4.2-beta.9.1` (2026-12-23, test instance only; the pin
  stays at v0.4.2-beta.8).** The test instance ran that preview (`c96e16f8c`, built from source) because
  it was the first build that opens `zstd` ZIP members; the pin moves when a release holds it.
  - **`zstd` packs download.** Of the six games that failed on 0.60.190, four now answer 200
    (two on ZX Spectrum, one on C64, one on Videopac). Of 24 random
    ZX Spectrum and C64 games, all 15 single-file games downloaded with the catalogued SHA-1 in 2.5 to
    11 s. Of the 9 multi-file ZX Spectrum sets, 3 downloaded (39 to 40 s), 3 were still being prepared
    at 55 s, 2 were refused because a part had no verified copy, and 1 met Ether's limit of four
    preparation jobs.
  - **A member download failed when archive.org changed mirror** (3 seen; 5 of 80 probed requests went
    to another copy with the same ETag), which refused one ZX Spectrum game as a set for six hours. Repeating
    the download (0.60.197) still failed 1 of 16 random ZX Spectrum games (15 downloaded), so it is now
    started again from the item's own server, which does not redirect (`fromOneServer`, `sources/blob.ts`).
    On 0.60.198, 26 more random ZX Spectrum games met no such fault: all 16 single-file games matched
    their SHA-1, and of 10 multi-file sets 4 downloaded in 29 to 61 s, 3 on a second request, 1 was still
    being prepared, 1 kept its earlier refusal and 1 met the four-job limit.
  - **Multi-file sets are read out of their pack together** ([ADR-0111](adr/0111-a-sets-pack-files-read-together.md),
    seen on 0.60.199, 2026-12-23): 10 of 10 random ZX Spectrum sets downloaded on the first request in 4
    to 25 s with three running, every file's CRC-32 matching. Before, 4 of 10 did, in 29 to 61 s. 8 of 8 C64 and Amiga sets took 5 to
    29 s.
  - **Listing pages are fast since ADR-0110** (first / second read, as Argosy, 50 games): Amiga offset 0
    3.5 / 0.9 s and 5,000 1.9 / 0.8 s (were 11.4 / 8.3 and 5.7 / 4.5); C64 5.7 / 1.1 and 1.9 / 1.0 s;
    Game Boy 2.6 / 1.4 and 1.4 / 1.4 s.
  - **Cave Story had no source** (one game, held by no set and no indexer), so the platform was removed
    on 2026-12-23.
- **Live check on 0.60.190 (2026-12-21, test instance, `catalogue-44`, Ether v0.4.2-beta.8).**
  Checked as Argosy (`okhttp/4.12.0`) and Grout (`Go-http-client/1.1`) after every pack platform's index
  rebuilt to `query: 15`. Findings:
  - **Listing-page timing (slow on Amiga):**

    | Platform (listed) | Offset | Argosy cold / warm | Grout cold / warm |
    |---|---:|---:|---:|
    | `amiga` (11,882) | 0 | **11.401 s / 8.269 s** | **8.298 s / 8.223 s** |
    | `amiga` (11,882) | 5,000 | **5.692 s / 4.510 s** | **4.590 s / 4.509 s** |
    | `c64` (12,938) | 0 | 5.371 s / 1.853 s | 1.840 s / 1.863 s |
    | `c64` (12,938) | 5,000 | 2.271 s / 1.870 s | 1.859 s / 1.870 s |
    | `gb` (1,704) | 0 | 2.025 s / 0.948 s | 0.932 s / 1.009 s |
    | `gb` (1,704) | 500 | 0.873 s / 0.866 s | 0.861 s / 0.890 s |
    | `vectrex` (62) | 0 | 0.813 s / 0.609 s | 0.616 s / 0.600 s |
    | `vectrex` (62) | 12 | 0.509 s / 0.520 s | 0.514 s / 0.530 s |

    Amiga's 55.8 MB name buckets against the 12 MB parse cache make every Amiga page take 4.5–11.4 s.
  - **`catalogue-44` language fix — pass:** NES Romhacking.net games RHDN 6661, 6662 and 6665 all list
    their `T+Eng` variant (`English`), not `T+Fr`, to both Argosy and Grout.
  - **Checksum-verified downloads:**
    - An Amiga TOSEC `.exe` game (Argosy): **pass** — 200, 74,460 B, SHA-1 and CRC-32 match, 2.68 s,
      streamed from TOSEC's 2016 Amiga pack
      (`container` source; listed `fs_name` was `.adf` while the part is `.exe`).
    - Three C64 games (Grout): **pass** via verified download (174,848 B in
      2.89 s, 2,047 B in 3.78 s, 2,577 B in 1.88 s, SHA-1/CRC-32 match). A fourth (from
      `ef_tosec_backup_2024`): **fail**, HTTP 422 (below).
    - A PC-98 disk image via MAME's software list (Argosy): **pass** — 200, 1,135,952 B, SHA-1 and
      CRC-32 match, 1.95 s, streamed from a per-game ZIP inside
      `MAME_0.202_Software_List_ROMs_merged/pc98.zip`.
    - Two ZX Spectrum games (Grout): **fail** — HTTP 422 `playback_unavailable`
      after 3.91 s and 4.24 s (below). A third: **fail** — HTTP 409
      `no_source` after 11.89 s (`[packed]` single-member fetch faulted on `ef_tosec_backup_2024`).
    - A Videopac game, early pack (Argosy): **pass** — 200 on first request with
      no 503, 8,192 B, SHA-1 and CRC-32 match, 2.58 s, served at once from `nongoodvpac-finale`'s one
      ZIP. Another Videopac game:
      skipped by `early-pack` (`names no region`), then its job's single-member fetch faulted with
      `ZIP directory not found`, HTTP 409 after 26.76 s.
    - Executable-named games: an Enterprise `.COM` game (Grout) **pass** — skipped
      by `early-pack` (`an executable name, which Ether refuses`), verified by the plugin's own job
      download (200, 11,776 B, SHA-1/CRC-32 match, 4.83 s; `[packed]` single-member fetch faulted on
      `ef_tosec_backup_2024` first and fell back). The Cave Story platform's `.exe`
      (Argosy) **fail** — HTTP 422 `playback_unavailable` after 1.17 s (`releases found but rejected:
      release cannot be streamed`).
  - **Systemic bug — `ef_tosec_backup_2024` `zstd`-compressed ZIP members refused by Ether's
    `container` stream:** 3 of 3 `early-pack` attempts against `ef_tosec_backup_2024` (two ZX
    Spectrum games and a C64 game) failed with HTTP 422: Ether reported
    `archive: zip member ... method zstd: archive: unsupported archive feature`, re-asked the plugin,
    got `"item is still being prepared"`, and stopped instead of handing off to the job download.
    Verified root cause: `ef_tosec_backup_2024`'s sampled ZIPs use compression method 93 (`zstd`:
    ZX Spectrum Games `[TZX]` 1,303/1,303, C64 Educational `[T64]` 1,474/1,474), whereas `tosec-main`
    and `tosec-2025-03-13-update-pack-commodore-amiga` use method 8 (`deflate`), and Ether
    v0.4.2-beta.8 supports only `store` (0) and `deflate` (8) (`docs/upstream/contract.md`).
  - **Internet Archive sign-in — pass:** zero `[archive]` lines in the log window across all reads.
  - **Health census loop on `c64`:** `health:v1:census-run` stays at `at: 0` because every `[maintain]`
    slice spends 36.3–63.8 s in `health census` against a 20 s budget (`c64 part-counted`).

- **Multi-system TOSEC items and MAME's software lists read as packs** (2026-12-20,
  [ADR-0108](adr/0108-multi-system-dat-zips-read-as-packs.md), `SET_QUERY_REVISIONS` 14,
  `ITEM_VALUES_REVISION` 7). `DAT_PACKS` names, per platform, the items of one ZIP per DAT across every
  machine and the start of the ZIP names that are the platform's; each matching ZIP is its own set entry,
  read as a pack from its own directory by range, its loose members held by CRC-32 and size (ADR-0100).
  TOSEC 2024's public backup (`ef_tosec_backup_2024`) on 41 platforms; TOSEC 2025 (`tosec-main`,
  signed-in users only, read only with an account, after the public item) beside it on the 12 where it
  adds more (CPC, Atari ST, Atari 8-bit, C128, C64, Game Boy, GBA, GBC, Jaguar, NES, Master System,
  VIC-20). C64 reads every TOSEC C64 DAT since ADR-0109 (below); ZX Spectrum its Games DATs alone. MAME 0.202's merged software lists (public)
  for MSX, PC-98 and C64: a per-game ZIP (`msx1_cart/animllnd.zip`) is the game whose short name
  (`setName`, then `cloneOf`) it is, for 1G1R, the census and a play (the names ride in the part's hints);
  sampled, 9 of 10 MSX and 10 of 10 PC-98 members held every part's CRC-32. Measured with the plugin's own
  build against archive.org (r-Roms list and Software Library on, no Minerva, `tosec-main` with the
  owner's account), `catalogue-44` games with a source, all 41 platforms: 129,869 → 181,460; listed by
  default 69,349 → 89,521. Without an account the TOSEC 2025 platforms keep nearly all of it (Game Boy
  4,827 → 4,702, NES 11,407 → 11,342, GBC 3,018 → 2,803, Master System 1,525 → 1,292).

  | Platform | With a source (all kinds) | Listed by default with a source | Packed buckets |
  |---|---:|---:|---:|
  | C64 (Games DATs) | 50,166 → 75,634 of 91,722 | 10,405 → 13,810 of 15,414 | 0 → 63.1 MB |
  | NES | 7,777 → 11,407 of 18,009 | 4,791 → 6,162 of 8,863 | 0 → 3.9 MB |
  | Atari ST | 16,742 → 20,163 of 20,266 | 7,201 → 7,964 of 8,063 | 10.5 → 19.8 MB |
  | Game Boy | 1,976 → 4,827 of 5,678 | 1,926 → 3,527 of 3,924 | 0 → 1.4 MB |
  | ZX Spectrum (Games DATs) | 0 → 2,490 of 2,498 | 0 → 2,490 of 2,498 | 0 → 17.0 MB |
  | PC-98 | 341 → 2,722 of 2,990 | 341 → 2,709 of 2,971 | 0 → 2.6 MB |
  | Mega Drive | 3,822 → 6,103 of 7,607 | 2,893 → 4,115 of 4,901 | 0 → 2.0 MB |
  | Enterprise | 462 → 1,442 of 1,522 | 233 → 341 of 375 | 0 → 1.5 MB |
  | Master System | 641 → 1,525 of 2,006 | 627 → 1,156 of 1,522 | 0 → 0.4 MB |
  | X68000 | 920 → 1,736 of 1,760 | 840 → 1,651 of 1,666 | 0 → 1.1 MB |
  | VIC-20 | 2,523 → 3,339 of 3,390 | 2,192 → 2,942 of 2,990 | 0 → 1.3 MB |
  | GBC | 2,225 → 3,018 of 3,757 | 2,019 → 2,590 of 3,018 | 0 → 0.8 MB |
  | GBA | 3,551 → 4,314 of 6,170 | 3,498 → 4,181 of 4,924 | 0 → 0.4 MB |
  | PC-88 | 616 → 1,352 of 1,547 | 559 → 1,295 of 1,490 | 0.5 → 1.5 MB |
  | MSX | 900 → 1,409 of 2,429 | 898 → 1,389 of 2,397 | 0 → 2.2 MB |
  | C128 | 97 → 409 of 409 | 55 → 309 of 309 | 0 → 0.4 MB |
  | NDS | 12,681 → 12,980 of 16,651 | 12,117 → 12,385 of 15,903 | 0 → 0.2 MB |
  | Game Gear | 881 → 1,141 of 1,408 | 733 → 977 of 1,227 | 0 → 0.3 MB |
  | Lynx | 528 → 784 of 804 | 353 → 544 of 553 | 0 → 0.1 MB |
  | CPC | 4,131 → 4,379 of 4,379 | 2,385 → 2,580 of 2,580 | 0 → 1.8 MB |
  | X1 | 14 → 189 of 195 | 14 → 183 of 188 | 0 → 0.1 MB |
  | Jaguar | 265 → 425 of 426 | 225 → 306 of 307 | 0 → 0.1 MB |
  | Atari 8-bit | 9,195 → 9,339 of 9,363 | 5,873 → 5,942 of 5,966 | 4.7 → 4.7 MB |
  | TurboGrafx-16 | 398 → 526 of 720 | 397 → 524 of 698 | 0 → 0.2 MB |
  | PET | 26 → 151 of 153 | 24 → 127 of 128 | 0 → 0.1 MB |
  | 32X | 59 → 180 of 214 | 58 → 137 of 149 | 0 → 0.1 MB |
  | SG-1000 | 135 → 249 of 305 | 135 → 244 of 298 | 0 → 0.1 MB |
  | Intellivision | 223 → 293 of 302 | 223 → 293 of 302 | 0 → 0.1 MB |
  | Arduboy | 122 → 179 of 573 | 122 → 176 of 570 | 0 |
  | N64 | 1,317 → 1,368 of 1,535 | 1,272 → 1,315 of 1,388 | 0 → 1.0 MB |
  | 5200 | 149 → 198 of 219 | 149 → 191 of 210 | 0 → 0.1 MB |
  | ZX81 | 1,167 → 1,212 of 1,212 | 1,151 → 1,196 of 1,196 | 0 → 0.3 MB |
  | Sega CD | 485 → 517 of 818 | 441 → 461 of 671 | 0 |
  | Macintosh | 990 → 1,015 of 1,750 | 983 → 1,004 of 1,738 | 0 → 1.7 MB |
  | Vectrex | 45 → 65 of 78 | 44 → 63 of 76 | 0 → 0.1 MB |
  | 7800 | 229 → 247 of 258 | 223 → 239 of 250 | 0 → 0.1 MB |
  | Neo Geo Pocket Color | 109 → 126 of 159 | 108 → 120 of 144 | 0 → 0.1 MB |
  | FDS | 377 → 392 of 486 | 375 → 390 of 467 | 0 → 0.2 MB |
  | Supervision | 74 → 87 of 89 | 74 → 83 of 85 | 0 |
  | 3DS | 3,476 → 3,485 of 5,272 | 3,358 → 3,367 of 5,096 | 0 |
  | Channel F | 34 → 43 of 43 | 34 → 43 of 43 | 0 |

  C64 (Games DATs): name buckets 1.57 → 1.81 MB, so a listing page reads what it did; the packed buckets
  (63.1 MB; read whole in 310 ms in Node here, the guest is slower) are read whole only by `holdings` (1G1R's sourced pass, the census) and one at a time
  by a play. Every TOSEC C64 DAT, not added: 91,178 games with a source (listed 14,883), 139.3 MB of packed buckets read in 671 ms, 828 ZIPs and 858 s to build. Open: whether C64's packed buckets need a
  smaller entry before the full set. ZX Spectrum's catalogue names are now matched against TOSEC's (next
  entry). Not yet built on the test instance.

- **A TOSEC name against a catalogue of another convention** (2026-12-20, `RANKING_REVISION` 25,
  `confidentMatch` in `sources/trusted.ts`). libretro's ZX Spectrum DAT names a game `10th Frame (US Gold
  Ltd)` and its tape `10th Frame.tzx`; TOSEC names it `10th Frame (1986)(U.S. Gold)`. Read whole, TOSEC's
  year and publisher made every copy "not the same title", so no ZX Spectrum game was held by name. Now,
  where neither catalogue name is TOSEC's (`tosecName`), a TOSEC copy is compared by its title before the
  date, letters and digits only, and the publisher the catalogue names must be TOSEC's, the file's own
  first (`1994 (Currys).tzx`), company words dropped (`US Gold Ltd` and `U.S. Gold`): `180 (CCS)` is not
  `180 (1983)(Mikro-Gen)`. TOSEC's country codes are regions for name matching (`nameRegions`: `(JP)` is
  `(Japan)`, `(GB)` is `(UK)`), but refuse nothing where the catalogue names no region, since Spain's ZX
  games are TOSEC's `(ES)`. A TOSEC-named catalogue still compares whole names. Measured offline on the
  set indexes of the plugin's own build (catalogue-44, games whose every part the name lookup accepts,
  before → after): ZX Spectrum 0 → 966 of 2,498 (with a source 2,490 → 2,494), NES 7,777 → 10,464, Mega
  Drive 3,822 → 4,895, CPC 4,126 → 4,181, VIC-20 2,523 → 2,559, Enterprise 462 → 491 (with a source
  1,442 → 1,450), MSX 1,313 → 1,316; unchanged on PC-88, X1, PC-98, X68000, Atari 8-bit and Game Boy.
  NES's and Mega Drive's gains are their TOSEC-named entries (`(Japan)` titles over `(JP)` files) whose
  copies the CRC-32 already found. A trusted set's TOSEC-named copy of a No-Intro game with the same
  title and region counts as a source, but is served only on its checksum (next entry).

- **A trusted TOSEC copy of a game named another way waits for its checksum** (2026-12-20, owner
  decision, [ADR-0049](adr/0049-trust-r-roms-sets-by-name.md) amended; `trustedMatch` / `trustedArchive`
  in `sources/trusted.ts`). TOSEC and No-Intro dump some games differently, so a TOSEC-named copy matched
  to a catalogue game of another convention is no longer served unchecked: the job downloads it and
  serves it when a member's checksum is the catalogue's, and a play's stream out of the archive (or
  Minerva's last resort) declares the catalogue's checksum for Ether to check. It still counts as a
  source for holdings, 1G1R and the census (`confidentMatch`, unchanged, so no `RANKING_REVISION` bump).
  TOSEC copies of TOSEC-named games and non-TOSEC copies are served by name as before. Measured offline
  on set indexes built with the plugin's own code (catalogue-44, games with no part proven by SHA-1 or a
  pack's CRC-32 whose name lookup's archive is a trusted set's and confident by name, by the archive's
  base name), moved from served-by-name to the job: Dreamcast 2 of 445, PSP 6 of 1,333, 3DO 2 of 785; none
  on Saturn, Mega-CD, PC-FX, CD-i, Neo Geo CD, PC Engine CD, NES, Mega Drive, Game Boy or PC-98.

- **A TOSEC-ISO archive is judged by its own name** (2026-12-20, owner decision, ADR-0049 amended;
  `ownName` in `sources/trusted.ts`, `RANKING_REVISION` 26). The set index keeps a TOSEC-ISO item's
  archive under its folder path (`Saturn/Games/[ISO]/…`), and `isTrusted` in `intake/resolve.ts` and the
  listed copy's decision read the path as part of the title, so those sets were never trusted there.
  `confidentArchive` / `trustedArchive` now read it by its file name, only in the platform's own folder and
  only when that name is TOSEC's. Against a game named another way it still waits for its checksum.
  Measured offline on the same snapshots (catalogue-44; games with no part proven by SHA-1 or a pack's
  CRC-32 whose name lookup's archive is a trusted set's, judged by its full indexed name as those paths
  pass it), one-file games now served by name at once, before → after: PSP 1,232 → 1,284, Dreamcast 8 → 23,
  Saturn 0 → 2, Mega-CD 0 → 1, PC Engine CD 7 → 8, Neo Geo CD 0 → 1, CD-i 165 → 166, PC-FX 1 → 1, 3DO
  1 → 1 (73 games). Multi-file games whose every part's archive is now trusted: PC Engine CD 2 → 67, Mega-CD
  19 → 53, PC-FX 0 → 27, Neo Geo CD 5 → 29, CD-i 2,080 → 2,093, Saturn 47 → 54. These were already served
  whole by `sources/whole-archive.ts`, which reads every archive by its base name, so what they serve does
  not change; what changes for them is the job's size check (`isTrusted`). Games held by name (1G1R, the
  census) rise by 9 on Saturn, 60 Mega-CD, 19 Dreamcast, 66 PC Engine CD, 27 PC-FX, 65 Neo Geo CD, 14 CD-i
  and 59 PSP. Waiting for their checksum as TOSEC copies of games named another way: PSP 7, Dreamcast 2.
  Not yet seen live. Generalised the same day (next entry).

- **An archive in its system's set folder is judged by its own name** (2026-12-20, owner decision, ADR-0049
  amended; `ownName` in `sources/trusted.ts`, which absorbed the TOSEC-ISO rule; `RANKING_REVISION` 27). An
  archive is read by its file name when its folders are the platform's TOSEC-ISO folder (TOSEC name only, as
  before) or its No-Intro/Redump set directory (`libretroName`: `Sega - Saturn/`, `Sega - Saturn/Sega - Saturn/`),
  and by its path in any other folder (another system's, a look-alike, one below or above the set's).
  `sources/whole-archive.ts` now asks the same rule instead of the archive's base name. Measured offline
  (catalogue-44; the tx-* snapshots of PR #149 for the disc platforms, and snapshots of the test instance's
  current indexes for every platform whose archives the new rule reads differently: Saturn, 32X, C64, Game
  Gear, PC-98): **games served by name at once are unchanged on every platform (0 more)**, and so are the
  disc games whose whole archive is found (Saturn 2,044, PC-FX 22, Neo Geo CD 124, 3DO 695; none changed
  archive), because no set r-Roms names keeps its archives in a set folder today: the foldered sets the
  rule reads (`2024-sega-saturn-hearto-1g1r-collection` under `Sega - Saturn/Sega - Saturn/`, 1,197
  archives; the No-Intro 32X, Game Gear, C64 and PC-98 rompacks under their system's folder) are not
  trusted. Held by name (1G1R, the census) rises on 32X 45 → 84; Saturn 1,958, Game Gear 547, C64 2,487
  and PC-98 605 unchanged. Open: what a trusted set in a set folder serves is untested on live data until
  r-Roms names one. Not yet seen live.

- **Packed buckets without names, and every C64 DAT** (2026-12-20, [ADR-0109](adr/0109-packed-buckets-without-names.md),
  `SET_QUERY_REVISIONS` 15 on every platform whose index may hold packed buckets). A packed bucket now
  stores its ZIPs once and a row per member (`[zip, size, crc32]`). The members' names are a blob of their
  own beside it, read only by a play, and TOSEC's `Game/Game.ext` is stored as `/Game.ext`. This answers
  the open question above. C64 now reads every TOSEC C64 DAT. Measured with the plugin's own build
  against archive.org:
  - C64 games with a source went 75,634 → 91,178 of 91,722, and listed by default 13,810 → 14,883 of
    15,414.
  - C64's packed blobs are 13.4 MB of buckets plus 29.7 MB of names, against 63.1 MB for the Games DATs
    in the old shape and 139.3 MB for every DAT. `holdings` read in 412 ms cold in Node (310 ms Games DATs
    old shape, 662 ms every DAT old shape).
  - ZX Spectrum: 17.0 MB → 1.5 MB, plus 3.8 MB of names.

  The 15,544 games every DAT adds, by DAT: Demos 11,783, Educational 2,058, Cracktros 924, Applications
  232, Music 167, Compilations - Games 133, the rest under 60 each. By kind: demo 12,476, crack 1,546,
  plain 1,067, overdump 264, hack 124, bad 54, fix 6, trainer 6, pirate 1. So 1,073 are listed under the
  default kinds. Not yet built on the test instance.

- **A pack member found by name counts as held** (2026-12-20, `RANKING_REVISION` 24). 1G1R's
  `heldInIndex` and the health census judged the set index's name match by a pack member's whole path
  (`<zip>/<folders>/<member>`), so no pack member read as the game: pack-held games counted as
  unsourced and `preferSourced` swapped kept releases for loose-held siblings. Both now ask one rule,
  `heldByName` in `intake/sourced.ts`, which judges the member's own name (`memberBase`), as
  `nameScore` ranks it. Measured offline on `catalogue-44` with the plugin's own index build against
  archive.org (set index only, no Minerva), games held: NDS 2,668 → 12,597 of 16,651, NES 4,900 →
  7,777 of 18,009, VIC-20 70 → 2,514 of 3,390, Atari ST 1,081 → 11,101 of 20,266, Mega Drive 2,152 →
  3,820 of 7,607, CPC 7 → 3,824 of 4,379, Enterprise 0 → 453 of 1,522, PC-98 110 → 200, X1 0 → 4,
  G7400 0 → 30; none lost. 1G1R with the default selection (no curated clone list): releases kept
  that the index holds NDS 1,909 → 4,608 of 5,430, Atari ST 124 → 5,416 of 7,392, CPC 7 → 2,124,
  VIC-20 62 → 1,750, Mega Drive 1,093 → 1,318, NES 2,435 → 2,533; picks changed NDS 937, Atari ST 82,
  NES 32, Mega Drive 22, VIC-20 20, CPC 10, Enterprise 8, PC-98 2. Mostly the first-ranked release
  kept where a sibling used to replace it (NDS swaps 971 → 485; Mega Drive `Populous (USA)` over
  `(Europe)`, NES `Airwolf (USA)` over its Acclaim re-release). Not yet published on the test instance.
  A play's trust check (`isTrusted` in `resolve.ts`) and the listed copy's trusted archive still judge a
  pack member by its whole path, by decision: a pack member is never chosen on its name alone (ADR-0107,
  below).

- **A pack's loose member served at once** (2026-12-20,
  [ADR-0107](adr/0107-a-packs-member-served-at-once.md), owner decision). A play no longer waits
  for the job when the pack ZIP's directory gives the catalogue file's CRC-32 and size, the member's own
  name passes `confidentMatch`, the file is at most 8 MiB and no name is an executable's, whether or not
  r-Roms names the pack (Ether's whole-member check is the guarantee): it answers a `container` source over the pack naming the member's exact path and
  declaring the catalogue's SHA-1, CRC-32 and size, which Ether checks before serving a byte (contract,
  read at `8f573d029`). A failed open hands the file to the job; a member the job finds not to be the
  file is remembered (`packbad:v1:`) and never offered again; an evicted bucket is not believed; a set
  is never served this way. Adversarial tests in `test/early-pack.test.ts`, a forged CRC-32 collision
  among them. **On the test instance's indexes (read-only, against `catalogue-44`): Videopac 5 of 36
  one-file games served at once** (15 have the evidence; 10 fail the name rule and stay with the job);
  Amiga none (`amigaromset`'s 3,161 loose members match no catalogue file); no other platform has packed
  buckets. Not yet installed or seen on a device. The open's reads, replayed against archive.org for an
  8 KB Videopac member: 3.9–5.5 s cold; the gain is the pending round trip (Ether's retry, up to 5 s, and
  the job's start).

- **A game's `name` is RomM's where a client can bear it** (2026-12-19,
  [ADR-0103](adr/0103-romms-name-for-an-identified-game.md), [client-landscape.md](client-landscape.md#a-games-name-romm-552-5c58486-grout-5410-argosy-380-68d5883ed-2026-12-19)).
  A game with an IGDB id is named without its trailing tags for Argosy and other clients (105,116 of
  190,220 listed on `catalogue-37`); the rest, and every game for Grout, keep the full title.
  `fs_name_no_tags` is served. `[HD]`, `[Homecomputer]`, `(Pirate Software Ltd)`, `(Unlimited Lives)`
  and the like no longer trip Argosy's hack and unlicensed rules; a bootleg is tagged `Pirate`. Checked
  by Argosy's and Grout's compat suites and RomM parity; not yet seen on a device. On the test instance
  (0.60.173, 2026-12-19, by `curl`): as Argosy, an SNES game and two PlayStation games listed without
  their region tag; as Grout, with it; a game without an IGDB id
  (an arcade set, a No-Intro `[T-En …]` translation) keeps its full title for both; arcade bootlegs
  carry `Pirate` in `tags` (107 listed: the Pirate copies switch did not cover a FinalBurn Neo
  `(bootleg)`, which was a plain game; fixed in format 42, below).
- **An arcade bootleg is a pirate copy, an arcade hack a hack; an arcade set's region is read** (2026-12-19,
  import format 42, `RANKING_REVISION` 23). Seen on 0.60.174 with `catalogue-41`: 107 arcade bootlegs
  listed with the Pirate copies switch off, and 1G1R keeping Tower of Doom's Japan set though the owner
  ranks USA first, FinalBurn Neo's `USA 940125`, `Euro 940412` and MAME's `US` read as no region. Now
  `releaseKind` calls a title tagged a bootleg (`(bootleg)`, `(Chinese bootleg)`, `[bootleg]`; not
  TOSEC's publisher `(Bootleg Software)`) the pirate kind, and one with `hack` anywhere in a tag
  (`(Hack, v1.4)`, `(Playable Boss, Hack)`, `(hack of …)`, `(Font Hack)`; not `(Hack 'n' Trade)`) the
  hack kind; the payload's `Pirate` tag comes from that kind rather than a rule of its own. Regions are
  read by one rule, `regionOf` in `sources/titles.ts`, for 1G1R, the RomM payload and source matching
  alike: a tag leading with a region's name (the payload's wider list, now the only one) or `US`,
  `Euro`, `Hispanic` (as Latin America), followed by nothing but what MAME and FinalBurn Neo write
  there (a date, `set 1`, `ver 1.05`, `revision 3`, `TW`, `?`, `and Canada`, …), each part of a
  `World/US` split at its slash. TOSEC's publishers `(US Gold)`, `(World Wide Expressive)`, `(Euro-Byte)`
  are not regions. Measured offline on `catalogue-41`'s arcade (7,661 games) with the owner's kinds and
  default regions: games listed before 1G1R 7,612 → 6,193 (954 bootlegs and 465 hacks out), kept by 1G1R
  2,379 → 2,375, of them bootlegs 63 → 0 and hacks 39 → 0, read as USA 26 → 420 and as no region 1,808 →
  1,498; Tower of Doom, Street Fighter II, Cadillacs and Dinosaurs, The Punisher, Alien vs. Predator and
  X-Men COTA each now keep their USA set (before: Japan, a bootleg, a hack, World, Hispanic, Japan).
  **No source lost:** the plugin's `heldInIndex` over the test instance's 50 set indexes holds 130,418
  games before and after. The wider regions first refused 15 copies named with no region (`Buzz! The
  Hollywood Quiz.7z` for its `(Scandinavia)` release, PS2 13, Wii U 1, Xbox 1); a copy naming no region
  is now refused only for a main region (`REGION_TOKENS`, ADR-0049's rule as it was), and when both
  names give one the copy names none the catalogue does not. No two titles on any platform share a
  release key (`merge.ts`) that did not. **Needs `catalogue-42` published** (kinds change on arcade,
  TurboGrafx-CD, SNES 3, Atari 2600, GBA, Genesis and Vectrex 1 each; no other platform): until then an
  install of this version builds those platforms itself. Still a plain game: two arcade hacks whose tag
  nests a parenthesis (`(hack of 'Galaxian (Namco set 2)')`). **Seen on the test instance** (0.60.177,
  `catalogue-43`, whose arcade is format 42's, 2026-12-20): with the owner's kinds (fixes, translations)
  arcade lists 2,116 games to Argosy, none a bootleg or a hack and none tagged `Pirate` or `Hack`;
  one CPS2 game by its USA set (regions `USA`) for Argosy and Grout, and 17 more likewise. As Argosy,
  that set's ZIP answered 200 in 5.7 s, 10,765,026 bytes, SHA-1 the catalogue's, from
  `fbnarcade-fullnonmerged`.
- **Argosy's sync filters act on what they name** (2026-12-19,
  [ADR-0102](adr/0102-a-games-kind-told-in-its-tags.md), [client-landscape.md](client-landscape.md#argosys-sync-filters-read-at-380-68d5883ed-2026-12-19)).
  A game's `tags` end with its kind (`Hack`, `Translation`, `Demo`, `Pirate`), a group is split at its
  commas, and `regions` names every region a title gives. On `catalogue-37`, Exclude ROM Hacks now drops
  all 16,225 hacks (8,565 before) and all of RetroAchievements' (18 of 1,939 before), Exclude Demo all
  57,668 demos (5,238), Exclude Unlicensed all 2,870 pirate copies (1,246); 2,651 more games name a
  region. Tested offline (`argosy-sync-filters.test.ts`) and with Argosy's own filter in the compat suite
  (`ArgosySyncFiltersTest`). Not yet seen on a device. Still misread by Argosy's name rules: `[HD]` and
  `[Homecomputer]` as hacks (126 games).

- **Romhacking.net's hacks and translations, made and hashed by a scan, patched again at play**
  (2026-12-19, format 43, [ADR-0105](adr/0105-romhacking-net-patches-made-by-a-scan.md)). A scan
  (`scripts/romhacking-scan.ts`, the owner's archive.org login, by hand in CI as
  `romhacking-scan.yml`) reads the frozen item `romhacking.net-20240801` by range (the 12.6 GB ZIP's
  directory once, then each patch archive), ties each row's base to a catalogue game by its No-Intro
  checksum, applies the IPS, BPS or UPS patch (copier header and N64 byte order honoured) and records
  the result's CRC-32, SHA-1 and size; it skips itself while archive.org's SHA-1s of the ZIP and SQL
  dump are unchanged. The catalogue build reads the `romhacking-scan` release, lists only verified
  results as hack or translation games with Romhacking.net as their source, and writes
  `<slug>.romhacking.json`; a download reads the patch archive by range, patches the base and serves it
  only when Ether's CRC-32 and SHA-1 are the scan's. Scan of 2026-12-19 (rules 5): 12,749 candidates, 11,414
  verified on 23 platforms (NES 4,242, SNES 2,806, Mega Drive 1,299, GBA 827), 10,711 new games, 2,732
  of them variants and 46 hacks of hacks; before and after by reason in the ADR. Tested offline
  (`patch.test.ts` IPS, xdelta, PPF; `romhacking.test.ts`; `romhacking-scan.test.ts`). Not yet seen:
  needs the scan published as `romhacking-scan` and `catalogue-43` (owner publishes), and
  `IA_ACCESS`/`IA_SECRET` secrets for the CI scan. Left out, counted in the ADR: disc patches (about
  330; a job cannot keep a patched track: whole-blob `cache.put` only), arcade (59), NES bases not in
  No-Intro's 2025 sets (639). **Seen on the test instance** (0.60.177, `catalogue-43`, 2026-12-20, by
  `curl` as Argosy, `okhttp/4.12.0`): with the owner's kinds (fixes, translations) NES lists 70
  Romhacking.net translations, SNES 83 and Mega Drive 4 after 1G1R, and no hack; with Hacks switched on
  for the check (then off again), SNES listed 1,226 hacks, two of them hacks of hacks. Each download
  below answered 200 and its CRC-32 and SHA-1 were the scan's, each job noting "patched from … with
  Romhacking.net's …, checksums matched": an SNES translation (IPS, 17 s); another for a headered base
  (IPS, on its second request, 13 s); an NES translation (form `header: -16`, iNES header kept, 8 s); a
  Mega Drive translation (SMD layout, 7 s); and two hacks of hacks, each made from its base hack in 23 s
  and 12 s, after which the base hacks served in 0.2 s. The payload names
  each by the scan (`(RHDN n)`), with `RHDN n` and `Translation` or `Hack` in `tags`; no other credit
  field. **Three of five SNES translations answered 503 on the first request** (fixed in a pull request
  of its own): the play offered No-Intro's archive of the same title (another translator's `[T-En by …]`, or a
  `[T-Pt …]`), which Ether refused; the second request was patched as above. A variant's language
  was its row's, so NES RHDN 6661 and 6662's `(Unl T+Fr).ips` were listed as `(En)` and 1G1R chose them
  over the `T+Eng` variant: fixed below (format 44).

- **A Romhacking.net variant is named by its own patch file** (2026-12-20, format 44,
  [ADR-0105](adr/0105-romhacking-net-patches-made-by-a-scan.md)). The build now names each game
  (`rhdnTitle`) from the scan's row and its base, so no rescan: a variant's language and version come
  from its patch file's name when it names them (`T+Fr`, `(French)`, `FOTNS_ENG`, `v1.1`;
  `languageNamed`), else the row's, and a game in a known language drops its base's language tags.
  Measured on the published scan against `catalogue-43` (10,106 Romhacking.net games): 241 change
  language (64 variants by their file name, 177 translations whose base's tags said other languages,
  `(En) (Es)` → `(Es)` the most, 75), 298 change version; no other name changes. 1G1R (default regions,
  the owner's kinds) keeps 3 other games, the `T+Eng` variants of NES RHDN 6661, 6662 and 6665 instead
  of `T+Fr`; with Hacks on, 35 (the rest hack variants now ranked by their own file's version). Tested
  offline (`titles.test.ts`, `romhacking.test.ts`, `romhacking-scan.test.ts`); not yet seen live: needs
  `catalogue-44` (owner publishes; stays local until the repository goes public, since GitHub Releases
  are blocked while private). Seen live on the test instance (0.60.190, 2026-12-21): NES RHDN 6661,
  6662 and 6665 all list their `T+Eng` variant (`English`), not `T+Fr`, to both Argosy and Grout.

- **RetroAchievements' hacks and translations, patched at play** (2026-12-19, format 41,
  [ADR-0101](adr/0101-retroachievements-patches-applied-at-play.md)). The catalogue build reads
  RetroAchievements' hashes and the RAPatches ZIPs they link (`scripts/rapatches-scan.ts`, kept in the
  `rapatches-scan` release) and lists each BPS or UPS patch whose base No-Intro holds as a game of the
  hack or translation kind (off and on by default, the existing switches), with its RetroAchievements id;
  `<slug>.rapatches.json` says how to make each. A download fetches the base as any file, applies the
  patch in the job (`sources/patch.ts`) and serves the result only when its CRC-32 is the patch's. Scan
  of RAPatches `343c58e7`, bases held: SNES 1,352, GBA 557, Mega Drive 391, Game Boy 165, Game Boy Color
  130, Master System 37, Game Gear 33. In Ether's QuickJS a 32 MiB patch applies in 114 ms, and the
  base64 for `cache.put` takes 8.8 s (unloaded). Tested offline (`patch.test.ts`, `rapatches.test.ts`,
  `rapatches-scan.test.ts`, an SNES build end to end). **Seen on the test instance** (0.60.173–174,
  `catalogue-41`, 2026-12-19): with the owner's kinds (fixes and translations), SNES lists 168 of the
  scan's 356 translations after 1G1R and none of its hacks (Game Gear: translations listed, 0 hacks).
  Argosy's download of an SNES translation answered 200 in 31 s: the job patched it from the No-Intro base, "CRC-32 matched, in 6370 ms"; the file's CRC-32
  and MD5 are the patch's and RetroAchievements'. The payload carries its `ra_id`,
  `Translation` in `tags`, and its full title as `name` (no IGDB id). A Game Gear translation
  took 7 s. Not yet seen: a hack downloaded patched,
  a 32 MiB GBA hack within a job's deadline, achievements in Argosy. Hacks stay behind the off-by-default
  switch because most users won't want them, not because of licensing (owner decision, 2026-12-21).

- **A Romhacking.net file is never answered by another archive of its title** (2026-12-20,
  [ADR-0105](adr/0105-romhacking-net-patches-made-by-a-scan.md)). Seen on the test instance (0.60.177,
  `catalogue-43`): Argosy's first download of three of five SNES Romhacking.net translations answered 503
  in 5 to 18 s. The play offered the archive the set index files under the game's title alone
  (`looseKey`): No-Intro's `[T-En by …]` of a different SHA-1 twice, and for an English
  translation a 6.9 MB `[T-Pt …]`; Ether refused it, and the job that patches the file started only on the next
  request (which then answered 200 in 13 s, checksums the scan's). Now `indexedArchive` and the holdings'
  `named` skip the title-alone lookup for a name carrying `(RHDN n)` (`titleAloneMayAnswer`); its own name
  key and SHA-1 still find a set's copy, and the play goes straight to the job. Tested offline
  (`collections.test.ts`, "a Romhacking.net file by name"); not yet seen live.

- **Argosy's save states and named save slots download** (2026-12-23). Every one was a 404 on a device:
  Argosy resolves the `download_path` we sent past `/romm`. It is now sent without its leading slash.
  Checked against Argosy 3.8.0's source, and on 0.60.207 a state and a slot fetched the way it resolves them
  came back byte for byte. To see on a device: make a state, clear it
  locally, restore it; restore a named save slot.

- **Health panels on the owner page** (2026-12-18). The Game catalogue page now shows, per kept platform,
  games listed, how many a source the install holds has every file of, which sources (archive.org,
  TOSEC, TDC, Minerva, NoPayStation), the set and Minerva indexes' age, and the catalogue release; and
  the recent failures and skipped sources, grouped by platform, source and reason with counts, last
  seen and when the source is retried. Failures are noted where they happen into one bounded KV key
  (`health:v1:failures`); maintenance's last phase counts one platform at a time from local state
  (`health:v2:census`). The page reads two keys and asks nothing of the network. Ether's own drawer
  already shows recent calls, jobs and KV totals, so none of that is repeated. Not counted: what the
  indexers or the debrid's own search hold, which only a play asks. Upstream drift is checked
  outside it (`hosted/scripts/upstream-drift.ts`), so the install cannot show it. On large pack platforms
  (`c64`), the census no longer loops at `at: 0` when loading holdings overruns the slice budget: it
  skips unused packed buckets (`holdings(..., { packed: false })`), reuses loaded holdings across
  slices until `setIndex.builtAt` changes or the platform finishes, and advances at least one batch
  per slice.

- **Platforms added later are kept** (2026-12-19, [ADR-0097](adr/0097-platforms-stored-as-the-ones-left-out.md)).
  The platform setting is now `platformsLeftOut` (default none) instead of `platforms` (a saved list
  of platforms to import), so a platform a later version adds, as DOS was, is imported rather than in
  no one's saved list. Tested (`settings.test.ts`, `maintain.test.ts`, `page.test.ts`); not yet seen on
  the test instance, whose stored `platforms` key is to be cleared by hand after install.

- **Arcade, from FinalBurn Neo's full non-merged set** (2026-12-19, format 40,
  [ADR-0099](adr/0099-arcade-from-finalburn-neo.md)). Arcade was MAME's Neo Geo list alone; it is now
  each `<short name>.zip` of `fbnarcade-fullnonmerged`, the set r-Roms names, by archive.org's SHA-1 and
  titled by FinalBurn Neo's DAT (pinned to a `libretro/FBNeo` commit), BIOS sets left out. FinalBurn Neo
  is Argosy's default arcade, CPS and Neo Geo core and MinUI's and NextUI's only one; each ZIP holds its
  parent's and BIOS's chips, so it plays alone. Local build (no IGDB): **7,661 games**, LaunchBox
  metadata for 6,838, and all 7,661 ZIPs' SHA-1s harvested from Minerva's mirror in one read of the
  item. The item is limited to signed-in accounts (200 with the owner's keys, SHA-1 matched); MAME's
  public full set holds 5,535 of its ZIPs byte for byte, and its ZIP of a BIOS game (Neo Geo) is the
  game's alternate (`alternates`). By the plugin's own index: every game has a direct archive.org copy,
  5,447 open to anyone, 2,215 with an account; of the 281 Neo Geo sets with a public copy before, 276
  keep one (`mslug` the same file). Minerva is a further copy, served whole on its SHA-1. The CPS1/2/3 and AES/MVS platforms now say truly that their games are in arcade. Not
  measured: whether the debrid holds the uploader's torrent, and which of the 306 ZIPs holding fewer
  files than the DAT's roms a current FinalBurn Neo refuses. Needs `catalogue-40` published; not yet
  seen on the test instance or launched.
  On the test instance (0.60.173, `catalogue-41`, 2026-12-19) arcade adopted 7,661 games and listed
  2,150 after 1G1R, but one CPS2 set's ZIP had no source: the arcade set index, built 2026-12-17 when arcade
  was the Neo Geo list, held none of the item's ZIPs in its digest buckets (`zipGames` files them there),
  so the play looked the game up by name and read MAME's ZIP of that name, a different file. Arcade's set
  search revision is now 4 (`SET_QUERY_REVISIONS`), so its index rebuilds once. **Seen after the
  rebuild** (0.60.174): the index rebuilt in maintenance (67,961 archives), and Argosy's
  download of that ZIP answered 200 in 6.7 s, SHA-1 the catalogue's, from
  `fbnarcade-fullnonmerged` on the owner's account ("verified by downloading it"). Not launched. 1G1R
  picked Japan 940113 over the USA sets for this game: `regionsIn` read no region from FinalBurn Neo's
  dated ones (`USA 940125`, `Euro 940412`), so the region order did not apply to arcade (fixed, format
  42 above; not yet seen on the test instance).

- **DOS, from the Total DOS Collection** (2026-12-18, 0.60.165, format 39,
  [ADR-0096](adr/0096-dos-from-the-total-dos-collection.md); brought forward from after v1 by the owner).
  The catalogue is archive.org's file list of `Total_DOS_Collection_Release_16_March_2019`: 7,595 game
  ZIPs under `Games/Files/`, each a game of one file with archive.org's SHA-1, served as it is. Local
  build: 4,551 games carry metadata (LaunchBox 3,041, Hasheous ids 3,285, IGDB 2,222); with 1G1R on,
  5,211 are listed and 2,738 of them carry metadata. Argosy 3.8.0 keeps a `dos` ZIP packed for its
  built-in DOSBox Pure; Grout saves it packed into the firmware's DOS folder (none on Allium, MinUI,
  NextUI or TrimUI). Of 40 sampled ZIPs, 19 hold one program, which DOSBox Pure runs at once; the rest
  show its start menu once. Seen on the test instance from a local catalogue build, as Argosy: DOS listed
  with 7,595 games, a 1999 game downloaded (76,015 bytes, 2.9 s, one redirect to Ether's
  stream), SHA-1 as archive.org's, a ZIP of one `.EXE` and its data at the root, so DOSBox
  Pure would start it without its menu. While the platform was still publishing, a search also answered
  releases 1G1R left out, and their download was a 404 naming that. Needs the catalogue published as
  `catalogue-39`; not yet launched on a device.

- **Minerva's Internet Archive mirrors, the torrent's own names, and Wii U as its WUA** (2026-12-18,
  0.60.161). r-Roms links 81 Minerva `Internet Archive/<uploader>/<item>/` paths the plugin dropped; 73
  list files now (GameCube 7 sets, Wii U 12, Wii 3, Sega CD 4, PS3 14, PSP 3, PS1 5, Saturn 6,
  Dreamcast 3, arcade 6, others 10), most of their archive.org items dark or restricted, so Minerva is
  their only route. They are kept as sets, and one listing only the item's own files is refused. A
  listing's `data-name` is lower-cased since late 2026, which made every Minerva file name lower-case
  and unmatched by Ether's case-sensitive file choice; the name is now the link's text. Each file keeps
  its `/rom?id=` page id: a play reads the page's SHA-1 (at most two pages, 3 s each), serving a loose
  file without a DAT on the catalogue's checksum and declaring Minerva's SHA-1 on a file served whole.
  Seen on the test instance as Argosy: a Wii U game listed as its 1,489,764,491-byte WUA and
  downloaded through the debrid in 43 s, SHA-1 the page's, ZArchive footer magic present. A zipped
  set's page SHA-1 is the ZIP's, which adds nothing a DAT does not.
- **Minerva's page SHA-1s read in the catalogue build** (2026-12-18, import format 38,
  [ADR-0095](adr/0095-minerva-page-sha1s-read-in-the-catalogue-build.md)). Of 95 r-Roms Minerva sets
  listed, only Ghostware's European and Asian GameCube ISOs hold loose files that are the catalogue's
  dumps (20-page samples: 17/20 and 20/20; Wii WBFS, CHDs, NKit, WUA 0/20; every No-Intro and Redump set
  is zipped). Read whole: 674 of the European set's 745 ISOs are catalogue dumps, 645 games, **204 with
  no source before** and 441 that had only a trusted archive.org archive by name; the 289 Asian games
  were already loose archive.org copies by SHA-1. `minerva-page-scan.ts` reads their pages once (only new or changed rows later; a
  mirrored archive.org item in one `/metadata` call), the build publishes `ngc.minerva.json`, and a play
  serves such a file on its checksum with no page read; 1G1R counts it as held. Not yet seen: a build
  publishing it and a play from it on the test instance.
  Not yet seen: a game from another mirror. GameCube's are Europe and Australia sets (1G1R lists
  the USA release) and America ZIPs archive.org already serves; Sega CD's CHDs are for cue/bin games,
  which a play asks Minerva for track by track, not as one CHD.
- **A Wii game archive.org holds no archive of is listed as its WBFS** (2026-12-18). The
  three USA WBFS sets r-Roms links hold 1,255 `.wbfs` (1,228 with an `E` disc ID), in one
  uploader torrent of 3,979 files and 5.32 TB with that uploader's GameCube and Dreamcast sets. Argosy
  3.8.0's Wii platform takes `.wbfs` (Dolphin); Grout files Wii under `wii`. Matched by title and the
  disc ID's region (`confidentLoose`), 1,036 WBFS are 1,513 one-file catalogue games, but 1,406 of those
  already list a trusted archive.org ZIP and 19 an untrusted archive. On the test instance's 1,507
  listed Wii games (`catalogue-38`), 80 are listed as their ISO and 33 of those match a WBFS (all USA
  games whose archive.org copy is another region's), but all 33
  are also in Minerva's Redump NKit RVZ set, whose ZIP wins by name (the WBFS is smaller for 8): **no
  game gains a first source**. The WBFS is listed only where archive.org has nothing, because archive.org downloads directly
  while Minerva goes through the debrid. Both torrents (RVZ 6.58 TB, WBFS 5.32 TB) are over
  TorBox Pro's 1 TB cap; that is a note about the test instance's debrid, not a rule, since other
  debrid providers may hold them.
  Not seen live: the Wii Minerva index was not built on the test instance in 15 minutes after install.
- **r-Roms' TOSEC-ISO items are read by platform folder** (2026-12-18, `rroms:v2:index`). Measured
  offline against `catalogue-38` by archive name: of 2,082 TOSEC-named disc games on Saturn, Dreamcast,
  Sega CD, PC Engine CD, PC-FX, Neo Geo CD, CD-i and PSP, 1,802 had no copy by name before; the
  TOSEC-ISO folders hold 1,761, of which 1,546 had none (Saturn 532 of 545) and 27 get a smaller one.
  Live as Argosy on 0.60.165: a Saturn prototype served whole from a TOSEC-ISO Sega item, both
  members' SHA-1s the catalogue's. Two other Saturn sets
  found their TOSEC archive and stopped at archive.org's HTTP 500 for that file, which a
  signed-in `curl` got too. Before the fix in that build a TOSEC disc's cue was never looked for in its
  `[ISO]` folder, and the title's key found the 1G1R Redump archive instead. No new catalogue is needed.
- **A PSP game is listed to Argosy as its Redump CHD** (2026-12-18, ADR-0070): 488 of the test
  instance's 1,300 PSP games; one downloaded as a 29.7 MB
  zstd CHD whose SHA-1 is archive.org's. Grout keeps the ISO.
- **No Ghostware-only GameCube game is listed on the test instance** (2026-12-18): 896 catalogue games
  have a Ghostware Europe ISO, 19 are listed and all 19 as a trusted archive.org ZIP; 1G1R picked
  another region for the rest. The GameCube sets are in the uploader's one 5.32 TB torrent (Europe
  1,088 GB, Asia 442 GB, Australia 964 GB), so none was played.
- **No DS beacon or PSP update, DLC or theme listed as a game** (2026-12-18, import format 35): the
  NDS dump's Download Play beacons (`.bcn`, which no emulator loads) were 342 games of nothing and the
  second file of 206 more, and PSP's files under a product id's folder (updates, DLC data, themes; no
  `EBOOT.PBP`) 343 games. Both are left out at import; NDS 17,148 games to 16,856, PSP 6,219 to 5,876,
  measured by importing each dump before and after. Not listed as add-ons: no beacon is one, and the
  PSP files name no game Argosy or Grout could install them to. Not yet seen on an install.
- **A trusted set's archive before an untrusted one of the same name** (2026-12-18, ADR-0070): the
  listed-copy decision took the name lookup's one archive and then asked whether its set was trusted,
  so a trusted Redump ZIP lost to an untrusted set's archive of the same name and size. It now takes
  the smallest trusted archive confidently the game when the lookup's choice is untrusted. Measured
  offline on the test instance's sets: PlayStation 2 lists 8,613 more games as their trusted ZIP (66
  before; 26.7 TB of catalogue images against 17.3 TB of ZIPs), TurboGrafx-CD 245, Wii 82, PC-FX 65,
  PlayStation 45, GameCube 29, PSP 145, Dreamcast 15, Saturn 10. Argosy unpacks a PS2 ZIP
  (`ALWAYS_EXTRACT_ZIP_PLATFORMS`), and Grout is listed it as a folder set it unpacks; the trusted
  archive must be a ZIP. Not yet seen live.
- **TurboGrafx-CD and CD-i list their BIOS** (2026-12-18): RomM's manifest files the CD System
  Cards under `tg16` alone and names no CD-i file, so neither CD platform offered one and their games
  could not boot (Argosy requires `syscard3.pce` on `tgcd` and `cdimono1.zip` on `cdi`). The CD
  platform now also lists the console's cards, and `cdimono1.zip`/`cdimono2.zip` are added from
  retrobios by SHA-1 (`hosted/data/plugin_bios_files.json`), fetched and checked like every other BIOS.
- **Grout is listed a trusted ZIP as a folder set** (2026-12-18, ADR-0070 amended): Grout keeps a
  one-file `.zip` packed by default, and its firmwares' disc emulators open no packed ZIP, so a game
  listed as its trusted ZIP (about 9,000 on catalogue-30: Wii 4,704, GameCube 2,049, PSP 1,191, 3DS
  867, CD-i 170, PS3 197) is shown to Grout with `has_multiple_files`, which it always unpacks.
  Argosy, which unpacks each of these (checked per platform), is still listed the one archive. Only a
  ZIP is listed whole now; 57 games with a trusted 7z alone are listed as their file. Not seen live.
- **A TOSEC disc listed whole, not as its sheet** (2026-12-18, import format 33): merging the dumps
  took a TOSEC disc's `X.ccd`, `X.img` and `X.sub` (or `X.cue` and `X.iso`) for one file, and the
  Dreamcast dump's GDI tracks (`track01.bin`, `track02.raw`) each became a game of their own, so
  1,322 games in `catalogue-30` were listed as a sheet of about 120 bytes (CD-i 74 and 3DO 40 on the
  test instance, as Argosy). Measured by importing every pinned dump before and after: sheet-only
  games fall from 3DO 203 to 1, CD-i 216 to 1, PC-FX 53 to 0, TurboGrafx-CD 263 to 26, Sega CD 69 to
  22, Dreamcast 479 to 266; 175 CD-i and 215 Dreamcast entries that were duplicates or lone tracks
  go. Left: a Hasheous game holding several TOSEC GDIs with `trackNN` files, whose tracks cannot be
  told apart; since gone (next item). Needs a catalogue publish.
- **No game of sheets alone; a numbered 3DS name read as its title** (2026-12-19, import format 41,
  found by the clean end-to-end run). Hasheous files 3,133 TOSEC Dreamcast records under one unrelated
  game (`Deep Fighter`), sheets and `trackNN` files with nothing saying whose track is whose, so the
  sheets reached the merge alone: a merged game whose every file is a sheet (`.cue`, `.ccd`, `.gdi`)
  is now not listed (`gamesOf`, `merge.ts`); the Redump entry of the game stays. And Hasheous files
  twelve 3DS games under a release number (`x040 - …`) whose
  files carry the title alone, so they did not read as the game's alternates and each region was one
  game of its release and revisions (`unnumbered`, `hasheous.ts`); a file two Hasheous games name
  alike is listed once, and off a disc two dumps of one file in two groups are two games. Measured by
  importing every pinned dump before and after (offline, no En-ROMs): games of sheets alone Dreamcast
  266 → 0 (2,437 → 2,171 games), Saturn 34 → 0, TurboGrafx-CD 26 → 0, Sega CD 22 → 0, 3DO, Amiga and
  CD-i 1 → 0 each; 3DS games of several releases 7 → 0 (11 games of two releases or regions in one,
  5,269 → 5,257 games), Nintendo DS 25 → 1 (16,877 → 16,577); games listing one file twice C64 454 → 0,
  Wii U 18 → 0; PSP the same games, some named apart. Other platforms unchanged. Needs a catalogue publish.
- **TOSEC packs read on Amstrad CPC, Atari ST, Sharp X68000 and VIC-20** (2026-12-18, ADR-0041
  addendum): they joined `PACK_PLATFORMS`, index revision 7. Games with a source, measured offline with
  the plugin's index build against archive.org: CPC 2,848 → 4,174 of 4,313, Atari ST 802 → 13,285 of
  18,884, X68000 998 → 1,386 of 1,750, VIC-20 375 → 3,032 of 3,388. Eight pack members per platform
  fetched: 7, 6, 8 and 8 had the catalogue's CRC-32 (a member that differs fails verification). ZX
  Spectrum (2 of 10), MSX and PC-98 were left out. Not yet played from a pack on the test instance.
- **Nintendo DS read from No-Intro's one ZIP64 of per-game ZIPs** (2026-12-18, ADR-0041 addendum):
  `example-ds-no-intro-zipped` (234 GB, 7,374 members, a set r-Roms names) is read as a pack;
  offline, DS games with a source 4,840 → 16,752 of 17,222 (none 12,382 → 470). Seven of nine members
  fetched held the catalogue's CRC-32. Not yet downloaded through the plugin.
- **TOSEC packs of the wanted format; ZX Spectrum, MSX and PC-98** (2026-12-18, ADR-0041's third
  addendum): a member is taken only from the wanted file's TOSEC
  format folder (ZX Spectrum's misses were `[Z80]` snapshots for tapes), and a listing over 10 MiB is
  read from the ZIP's directory; ZX Spectrum (0 → 1,978 of 2,498), MSX (1,009 → 1,105) and PC-98
  (163 → 793) joined. Atari 8-bit already has 6,856 of 9,182; the audit's 138 lost the account.
- **NES, Mega Drive and Videopac G7400 from sets that serve only on the catalogue's checksum**
  (2026-12-18, ADR-0041's fourth addendum): TOSEC's NES pack, Myrient's Mega Drive upload and the
  complete Videopac pack, asked for by identifier and read as packs. Offline, games with a source: NES
  6,596 → 12,609 of 14,005, Mega Drive 3,511 → 5,798 of 6,106, G7400 0 → 17 of 32; sampled members on
  the catalogue's CRC-32 18/20, 20/20, 16/17. Not yet downloaded through the plugin.
- **Every Videopac G7400 game, and two Videopac carts, from sets asked for by identifier** (2026-12-19,
  ADR-0041's fifth addendum): two Videopac+ sets hold all 32 G7400 games on No-Intro's CRC-32 (every
  member checked): `philips-videopac_202103`, No-Intro's per-game zips in one zip, and TOSEC's
  `Philips_Videopac_Plus_TOSEC_2012_04_23`. Two items publish the SHA-1 of a cart only MAME's Videopac
  list holds (`vp_48`, Backgammon; `gamelist_20200803`, Amok). Live, with the plugin's own index build:
  G7400 17 → 31 of 32 (`Billiard Americain` is `Billard Americain` in both sets), Videopac 0 → 2 of 38;
  six members fetched through archive.org's extraction held the catalogue's CRC-32. Not yet downloaded
  through the plugin.
- **Amiga read from TOSEC's 2016 pack** (2026-12-20, ADR-0041's addendum of that day): Amiga is a pack
  platform (index revision 13); `example-amiga-tosec-pack-2016`, one 40.5 GB ZIP of 73,990 per-game
  ZIPs, is listed from its directory, and the 2012 pack, mostly the same games, is left unopened
  (`UNOPENED_PACKS`: it added 67 games and 46 MB of name buckets). A demo's own TOSEC zip, named as its
  file, is now offered to the demo kind on every platform. With the plugin's own build against
  archive.org, catalogue-44's Amiga games with a source: 15,654 → 48,204 of 61,480 (listed by default
  7,390 → 11,101 of 16,399), `.exe` games 3 → 1,061 of 1,064 (all 36 listed by default), multi-disk sets
  complete 1,908 → 6,854 of 7,747 (listed 1,744 → 2,485 of 2,750). Sampled members held the catalogue's
  CRC-32: 18 of 20 one-file games, 13 of 13 disks. Amiga's name buckets grow from 2.7 to 55.8 MB, which
  every Amiga listing page reads; not yet listed or played on the test instance. **TOSEC's 2025 update
  pack added (2026-12-21, ADR-0041 addendum):** `AMIGA_TOSEC_2025`
  (`tosec-2025-03-13-update-pack-commodore-amiga`, public, 24 DAT ZIPs, 964 MB, all 2,090 per-game
  `.zip` members deflated) is listed in `DAT_PACKS.amiga` (`SET_QUERY_REVISIONS` 16), so each ZIP is its
  own resumable set entry read by range. Measured offline against `catalogue-44` and the test
  instance's live `amiga` lookup buckets: archives 87,745 → 89,835 (+2,090), name buckets 54.13 →
  55.42 MB (+1.29 MB), games held 34,972 → 35,804 (+832 all kinds) and 6,879 → 7,166 (+287 default
  kinds).
- **TIC-80 carts from tic80.com** (2026-12-18, ADR-0093): a `tic80` source (switch on by default) reads
  the pinned TIC-80 DAT and offers the cart of the catalogue file's CRC-32 and size, downloaded and
  verified. TIC-80 had no source; 16 of 20 sampled carts still answer with the DAT's bytes. Not yet
  played on the test instance.
- **PICO-8 carts from PICOwesome on archive.org** (2026-12-18, ADR-0094): the collection the PICO-8
  DAT was made from; a `.p8` file is offered as the member `X.p8.png` and verified. Every one of the
  3,073 games has a member of its name and size, 10 of 10 sampled had its CRC-32. Clients get the
  cart's own name, `X.p8.png`: Retro8 and FAKE-08 read a PNG cart by its bytes, but PICO-8 itself
  (PICO-8 for Android in Argosy) takes a `.p8` as text. Seen live as Argosy (0.60.143, 2026-12-18):
  a 35,484-byte cart, PICOwesome's SHA-1, in 27.2 s cold, once a play defers a cart to the job
  (`holds`; before, 409 `no_source`).
- **A single-disc PlayStation game as one trusted CHD** (2026-12-17, #44, ADR-0070 amended
  2026-12-17): listed and served as the Redump CHD that a set r-Roms names (`example_psx_chd`, `_eur`, `_jap`,
  `_jap_p2`, `_misc`) holds under the disc's exact name; 64 to 79 % of the trusted ZIP's size on five
  multi-track games. The PlayStation set index files its sets' CHDs by name (index revision 6); the
  built catalogue is unchanged, so no catalogue publish is needed for it. Argosy's and Grout's
  PlayStation cores were checked in source to read CHD; other platforms wait for the same check (the
  ADR lists what each needs). On the test instance (0.60.118), once maintenance rebuilt the PlayStation
  index: a single-disc game listed as its `.chd`, 324,574,199 bytes, and arrived as that CHD (its
  job's fetch about 65 s, then the whole file in 0.3 s); a second game, 9 tracks, never prepared
  before, arrived whole as its 438,441,786-byte CHD in one request in 129 s, against a 643,217,032-byte
  trusted ZIP. Both CHDs are v5 with `cdlz`, `cdzl` and `cdfl`, no zstd. By `curl`, not a device.
  **Multi-disc, in Argosy's shape** (0.60.120, owner decision the same day): a three-disc game
  listed to OkHttp as three sibling entries, `(Disc 1).chd` to `(Disc 3).chd` (482, 465 and 420 MB),
  each downloaded as its CHD by its own `chd:<disc>` ticket (each fetched in about 1.5 to 2 min, then
  served in under 0.5 s); Argosy writes the playlist. After the first two CHD downloads the cache evicted
  the PlayStation index; such an eviction now rebuilds the index.
  **Multi-disc, in Grout's shape** (2026-12-19, #68, ADR-0070 amended 2026-12-19; built and tested, not
  yet seen on the test instance or a device): a game whose every disc (and nothing else) a trusted CHD
  set holds, each CHD with archive.org's CRC-32, is **published** as the stored ZIP of its CHDs and
  `<title>.m3u` (`intake/chd-set.ts`), recorded at publish, and listed to Grout as that folder set at
  its size; the job fetches one disc a call. The CHD platforms' indexes rebuild once to keep each CHD's
  CRC-32 (revision 11) and they republish when it lands. **Seen on the test instance** (0.60.173,
  2026-12-19, by `curl` as Grout): the same three-disc game lists as a folder set of 1,368,136,459 bytes
  and downloaded in 11 min 36 s as a ZIP of the three CHDs from `example_psx_chd` (482,492,749, 465,431,282 and
  420,211,722 bytes, CRC-32s archive.org's) and `<title>.m3u`; `unzip -t` sound. About 10 of those minutes were the jobs failing 401/403 after the
  Internet Archive sign-in timed out (4 s), which is not retried for 10 minutes. **Fixed, built and
  tested, not yet seen on the test instance** (ADR-0104): the login's timeout follows the call (30 s
  from a job, at most 6 s from a viewer call), a login that did not complete is retried after 5 s
  (then 15, 30, 60, 120), and a job whose item answers 401/403 while the sign-in fails signs in again
  on the spot (after 2 s and 5 s) rather than failing; if it still cannot, the error is a sign-in
  failure and the item is not marked restricted. **Seen on the test instance** (0.60.177, 2026-12-19
  22:16 to 2026-12-20 07:30): 3,541 consecutive plugin log lines, with every Romhacking.net download
  below reading the signed-in-only `rhdn_20240801.zip` by range, hold no `[archive]` line: no sign-in
  failure, no request retried without the account, no ten-minute window. Not yet seen: a game with a
  disc lacking a CHD keeping the cue/track ZIP.
- **Trusted CHDs on Saturn, Dreamcast, PC Engine CD, Neo Geo CD and 3DO** (2026-12-18, ADR-0070's
  2026-12-18 section): each set's codecs read from a CHD header (zstd on all but Saturn) and each
  client's cores checked in source to read them. Offline, listed as CHDs: Saturn 2,039, Dreamcast
  1,496, PC Engine CD 269, Neo Geo CD 119, 3DO 631 games, about 356 GB less than the trusted ZIPs of
  the single-disc ones. Their indexes rebuild once (search revision 8). Not yet downloaded live.

- **En-ROMs' Super Nintendo translations, listed** (2026-12-17, #54, ADR-0091, `INGEST_FORMAT` 28 for
  snes only): the zipped Super Famicom DAT is read with the archive.org account (an install's, or the
  build's `IA_ACCESS`/`IA_SECRET` from `~/.ether-test/keys/archiveorg.env`); a local build of snes added
  523 games from En-ROMs (5,008 in all). Downloads (#55) come from the per-game ZIP inside the
  collection, signed and checked against the DAT: on the test instance (built snes itself, 5,008 games)
  one of those translations downloaded through the RomM
  API with the DAT's SHA-1, its job saying "verified from En-ROMs/…zip". An install without
  an account publishes none of the games only En-ROMs supplies (#56: their ids in the platform meta's
  `accountOnly`, shipped with the catalogue; a saved account republishes them). Installs adopt it once `catalogue-28` is
  published with the keys.
- **En-ROMs on every cartridge platform with a catalogue** (2026-12-17, #57, ADR-0091; format 28 now
  covers 24 platforms): a local build with the keys added 2,065 games (NES 653, SNES 523, MSX 185, PC-98
  97, …), 2,048 of them named in their collection's listing; disc platforms wait for #44. A translation
  is no longer matched by name to the untranslated No-Intro archive in a set index (a 409 seen on one game).
  Not yet checked on the test instance; `catalogue-28` is the owner's to publish after merge.
- **En-ROMs review fixes** (2026-12-17, ADR-0091 decisions 11–15): every En-ROMs game is a translation,
  tagged or not, and offered by its file; a platform built without an account is re-imported once one is
  saved; without an account no lookup (hash, id, search on an unpublished platform) answers an
  account-only game; a built platform whose En-ROMs DAT fails is failed, not published short; a game whose
  stored name archive.org's extractor refuses is read from the collection ZIP by range (tested on a
  synthetic ZIP; the prototype served all three SNES games whose translator's name has an accent, with the DAT's SHA-1s, not yet
  through the plugin on the test instance). A translation borrows its original's metadata in the built catalogue (#59, decision 16,
  `INGEST_FORMAT` 29 on 36 platforms); `catalogue-29` is the owner's to publish after merge.
- **En-ROMs on the disc platforms** (2026-12-17, #43, ADR-0091 decision 17, `INGEST_FORMAT` 30 on
  thirteen platforms): PlayStation, PS2, PSP, Saturn, Dreamcast, Mega CD, PC Engine CD, PC-FX, 3DO, Neo
  Geo CD, GameCube, Wii and 3DS, each file pinned by range reads (`enroms-disc-files.ts`), each disc its
  own CHD (Argosy one entry a disc, Grout one ZIP of the discs). A scratch build with the keys added 467
  games (PlayStation 119, PSP 95, PS2 68, Saturn 55, Dreamcast 47, …). Xbox stays off: neither
  client runs it (PS3 since added, below). On the test instance (0.60.122, a local `catalogue-30` built with the keys, through the RomM API):
  a small PlayStation translation arrived as its
  2,002,851-byte CHD in 3.5 s; a two-disc one, asked for as Argosy asks, was
  two entries, its discs' CHDs (213,832,831 and 249,847,913 bytes, 114 s and 5.5 s, the second from the
  ZIP the first fetched); each matched its pinned size and CRC-32, and its CHD header the DAT's SHA-1.
  A PS2 translation (a loose CHD) arrived with archive.org's SHA-1. The first try found a
  proved copy remembered by SHA-1 only, so a file with none was downloaded again and the client waited
  30 minutes for a 503; a proved copy is now remembered by CRC-32 and size when it has no SHA-1
  (`proofKey`). Not yet on a device. `catalogue-30` is the owner's to publish
  after merge. A disc in a ZIP still downloads its whole ZIP (2026-12-18, ADR-0091 amendment): every
  member is deflated, the host inflates only out of a whole ZIP, and a ranged download is one connection
  (0.42 MB/s against 2.14 MB/s on six).
- **Xbox, end to end for Argosy** (2026-12-18, [ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)
  amendment of that day; `docs/client-landscape.md`, "Xbox and hakuX"). Measured offline with the plugin's own
  discovery, set index and listing decision against `catalogue-30` (2,759 Xbox games, 2,702 over 4 GiB, 12
  over 8 GiB): 46 archive.org sets, 4,156 archives, all 46 login-restricted. **2,735 games have a set
  archive by name, 2,068 of them confidently this release in one of the 35 r-Roms sets** (one ZIP of the
  Redump image each, 5.6–6.8 GB against 7.83 GB); 396 more match only another region's ZIP, 271 only an
  untrusted 7z set, 24 have none. No set publishes a loose image with the catalogue's SHA-1. Minerva's
  Redump Xbox torrent names 2,605 of the games by SHA-1 but lists no exact archive size, so it is never
  listed whole (ADR-0071). Usenet not measured; one search of a Usenet and a torrent indexer found nothing.
  **Format:** hakuX boots an XISO or a full Redump image, not a ZIP, and Argosy 3.8.0 keeps a one-file
  Xbox ZIP packed, so the 2,068 games listed as their trusted ZIP would not have booted; an Xbox game is
  now listed as its image, which the job takes out of the ZIP (`NEVER_WHOLE_ARCHIVE`). **Live** (test instance, as
  Argosy asks): a prototype, listed as its image, arrived in 60.7 s,
  178,716,672 bytes, SHA-1 and CRC-32 the catalogue's, `MICROSOFT*XBOX*MEDIA` at sector 32; once the index
  was built the same game was listed as its 102,956,160-byte ZIP, the case fixed. Not yet timed for a retail
  image (a 6 GB ZIP against the 30-minute wait), not yet on a device. **XISO** (owner decision,
  ADR-0070 amended later that day): the four XISO sets ("XEMU Ready Software Collection" parts 1–3, "XISO
  redump" part 1; `XISO_SETS`) are trusted, and 931 of the 2,743 one-file games are listed as an XISO
  confidently the same release (median 2.05 GB against the 7.83 GB image), each read by range first
  (`checkXiso`: 928 pass; three truncated uploads have no `default.xbe`) and checked by its set's SHA-1
  after; the image from the ZIP stays the fallback. Not yet seen live: the test instance's Xbox set index
  had not been rebuilt, and a 94 MB game came as its image from the ZIP (verified, 14 min).
- **A game's releases each a game** (2026-12-18, `INGEST_FORMAT` 36, `docs/sources.md` "Grouping"). Hasheous
  files several releases under one game (Xbox's `Gunvalkyrie`, three regions in one 23 GB set; Amiga's
  AGA and ECS disks; a C64 program's cracks), and a floppy program's forms (`.d64`, `.t64`, `.prg`) as one
  set no source holds whole. Measured by building every platform before and after: games of several
  releases 7,879 to 4,385 (Wii 202 to 0, PS2 159 to 0, PlayStation 187 to 0, Xbox 9 to 0, C64 1,284 to
  223; Amiga 3,279 to 2,606, most of its alternates missing a disk, which stay grouped); games of one
  file in several forms 18,328 to 36 (C64 18,192 to 2); games of several files 65,059 to 48,471 (C64
  21,229 to 3,242). A prototype Hasheous names as its retail release is named by its file (Saturn's
  `Bedlam (USA) (Proto) (1997-08-11)`, which a lookup by `Bedlam (USA)` served as the 247 MB retail
  ZIP). PC-98's multi-disk games (1 of 1,798 found whole) are sets of unmarked disks, not
  alternatives: unchanged. Lost from the index: alternative cue sheets with no image (PlayStation's
  `Xenogears (Japan, Asia)`) and C64's other forms (37,180 files). `catalogue-36` is the owner's to publish.
- **En-ROMs on PS3, Xbox, 3DS add-ons; 1G1R language first** (2026-12-18, ADR-0091 decisions 18 and 19,
  ADR-0012 amended, `INGEST_FORMAT` 32 on `ps3`, `3ds` and `xbox`, `RANKING_REVISION` 20). PS3's 16
  translations and undubs for Argosy's external players (ARMSX3, aPS3e), each its ISO, two with the
  packages beside it; Xbox's 7 for hakuX, each an XISO (checked by range); three more 3DS games, each its
  `.3ds` then a `.cia` installed by hand in Azahar; save and DLC folders left out. 1G1R: a translation of
  more discs than the official release kept stands beside it (Ace Combat 3); a title naming no region is
  judged by its file's name; an undub is an English fan work; "Prefer official over fan translations"
  (on) lets the owner put fan work first. On the test instance (0.60.124, a local `catalogue-31`): Ace
  Combat 3 lists the USA release, the two-disc translation and the AppenDisc; Monster Hunter XX lists its
  translation; Fire Emblem If - Byakuya Oukoku groups with Fates - Birthright (Europe, English) through
  retool's list, so its translation shows only with the new setting off; Monster Hunter Stories keeps its
  English Europe release; PS3's undubs yield to their USA releases. Xbox lists 6 of its 7 (OutRun 2's
  translation yields to the USA release). A play of a file En-ROMs holds in a ZIP now starts its job
  itself (`holds`; before, only while Minerva's listings were pending, and a cold play of an Xbox one answered
  409): from cold as Argosy (0.60.125), an Xbox translation (734 MB) in 77 s, a PlayStation one
  in 5 s, a PS3 one (6.49 GB ISO from a 2.79 GB ZIP) in 550 s. A PS3 set (ISO
  and package, 1.67 GB) downloaded whole as Argosy. With "Only games in a preferred language" on, about 3,400 releases
  titled with no region whose file is Japanese, Korean or European non-English leave the library
  (measured offline, mostly DS and 3DS). Rocket Slime 3 stays out; whether the CIAs are decrypted is
  unchecked; not yet on a device. `catalogue-31` is the owner's to publish after merge.
- **TOSEC pack members archive.org will not extract are read by range** (2026-12-17, #61, ADR-0041
  addendum): measured on the 2012 PET pack, the extractor refused all 33 members and the ranged read
  gave all 33 with their CRC-32s. Tested through the resolver on a synthetic pack; not yet on the test
  instance.
- **One small file of a large indexed ZIP is read by range** (2026-12-17, #62, ADR-0092): a job reads
  the member with the catalogue's CRC-32 and size from a ZIP of `RANGED_ARCHIVE_MIN_BYTES` or more.
  Measured on a 3DO disc's 216.7 MB ZIP: its `.cue` in 131 KB and 4.5 s, against 76 s for the archive.
  Members over `RANGED_MEMBER_MAX_BYTES` still download the archive; a large stored member could stream
  as a `container` source, which Ether already reads by range (a `range` source has no offset). Not yet
  on the test instance. When Ether's `http.fetchToCache({ member })` faults without returning verified
  or rejected bytes on a ZIP whose directory the guest already read (for example a ZIP with an archive
  comment such as `NonGoodVPac.zip`), the guest falls back to its own ranged read (`oneEntryZip` into
  `archive.extract`) up to `RANGED_MEMBER_MAX_BYTES`.

- **PlayStation 3's PSN games** (2026-12-16, ADR-0090, `INGEST_FORMAT` 26): 3,297 games from No-Intro's
  packages that NoPayStation's catalogue serves, each with its `.rap` licence written from the
  catalogue's key. On the test instance a free game downloaded as No-Intro's package (its
  SHA-1) and a paid game's ZIP held its package and the listed licence. Not yet installed in
  RPCS3 or aPS3e, and installs adopt it only once `catalogue-26` is published. NoPayStation had never
  delivered a file before this.
  Seen on a device (2026-12-17, ARMSX3 on Android): a PSN game installed and started
  once its `.rap` was picked (ARMSX3's own file browser lists a `.rap` only with All files access);
  another started as the trial. **Trials with their unlocks** (format 27): 129 free
  games now carry the unlock's package and licence; not yet installed on a device, and installs adopt
  it once `catalogue-27` is published. On the test instance (0.60.113) that trial
  downloaded as one ZIP of the trial, the unlock, its
  `.rap` and RomM's `.m3u`. For up to 15 minutes after a re-import changes a game's files, Ether can
  open the game from its saved resolution of the old files; it happens only when a re-import
  changes a game's files, so nothing is asked of Ether. The first unlock download
  waited minutes behind the platform's Minerva listings.
- **RetroAchievements' achievement lists for an opened game** (2026-12-14, ADR-0081 amendment): a fourth
  card, with the owner's web API key, answers `merged_ra_metadata.achievements` on a game's detail,
  cached 30 days. A viewer's earned ones show when Argosy is signed in to RetroAchievements in its
  own settings (it reads the unlocks itself). Each game's achievement count is built into the
  catalogue as the indexed `achievements` item field (needs the Actions secret `RA_API_KEY`). Not
  yet seen in Argosy with a real key; open: `ra_hash` (Grout's gamelists) needs each file's MD5,
  which the store does not keep.
- **IGDB's screenshots, artwork and times to beat in the catalogue** (2026-12-14): built and published
  with the catalogue of 2026-12-14 (82 platforms, 323,554 games, with RetroAchievements' counts); not
  yet seen in a client.
- **Saves, states, sync marks and collections are each viewer's own** (2026-12-13, 0.60.69,
  [ADR-0085](adr/0085-saves-are-each-viewers-own.md)): filed under the request's `X-Ether-Viewer`;
  another viewer's id is RomM's not-found, no viewer is 401, and `/api/users/me` answers the viewer's
  id and name. Identical bytes share one durable blob, freed when no viewer's record names it. The
  durable quota and the state budget stay shared by every viewer. **Seen on the test instance** by
  `curl` with the owner and a second local viewer made through the owner API: each lists only their
  own save and collection, the other's id is 404 on read, download and delete, and one viewer's
  delete left the other's identical save readable. The old single-user keys (`save:v2:*`,
  `state:v2:index`, `collection:v1:*`) were deleted by hand after the backup
  `before-per-viewer-saves`; their durable blobs are still charged. Grout's compat and save checks
  pass; not yet seen from two devices.
- **A game's rating and status, play sessions, now playing and gallery screenshots are each
  viewer's own** (2026-12-13, 0.60.71, ADR-0085's amendment): `romuser:v3:<viewer>:<rom>`,
  `play:v2:<viewer>:<device>`, `activity:v2:<viewer>:<device>`, `shot:v2:*:<viewer>…`. Another viewer
  sees a game untouched and gets 404 for a play session or screenshot; a play or state upload moves
  only the uploader's game; no viewer is 401. Now playing is listed for every viewer, as RomM does,
  each under its player's id and name. **Seen on the test instance** by `curl` with viewers 1 and 2:
  viewer 1's rating, play and screenshot were absent for viewer 2 (empty `rom_user`, an empty list,
  404 on read, download and delete), viewer 1's play moved only their `now_playing`, and viewer 2
  saw viewer 1's heartbeat under user 1 but got 404 heartbeating on it and could not clear it. The old
  keys (`romuser:v1:*`, `romuser:v2:*`, `play:v1:*`, `shot:v1:*`) were deleted by hand after the
  backup `before-per-viewer-play-data`. `tools/grout-validation` passed against it.
- **Security review of the per-viewer work** (2026-12-13, 0.60.72; ADR-0083 and ADR-0085
  amendments): a request through the adapter answers only RomM's routes, since Ether relays every path
  under `/romm` to the plugin (contract, "Frontend adapter"); new device ids are random, and each
  viewer's device ids are their own (`device:v3:<viewer>:<id>`), so no answer says whether another
  viewer holds an id; the viewer is resolved once into the route context and reading `Context.viewer`
  is the one rule behind every 401; shared-limit 507s name no figure. **Seen on the test instance**
  with viewer 2's adapter token: on 0.60.71 `/romm/ether/health`, `/romm/ether/configure`,
  `/romm/ether/test` and `/romm/ether/v1/setup/device/test` answered 200 from the owner routes; on
  0.60.72 each of those, `POST /romm/ether/configure`, `POST /romm/ether/action/setup-catalogue`,
  `/romm/ether/v1/setup/account/test` and `/romm/ether/job/maintain` answer RomM's 404, while Ether's
  own `/ether/health` and the owner's Test still answer. The `device:v2:*` keys (6) were deleted by
  hand. `tools/grout-validation` passed against it, apart from the device flow, which waits for a
  person's approval; the beta's `ether plugin check` passes.
- **The guided setup's intro, closing and step copy** (2026-12-13, 0.60.69, spec #21; trimmed in
  0.60.71): the beta's `contributes.setup.intro` and `.closing` say what the plugin gives, how long the
  first import takes, what happens next and where help is; each step says what it asks for and why,
  not when it passes.
  Limits are held by `test/guided-setup.test.ts` and recorded in the contract. **Checked** on the test
  instance: `GET /api/plugins-setup/<plugin>` returns the intro and closing as written; the drawer
  itself not yet looked at.
- **Pairing through Ether: the RomM adapter needs an Ether token** (2026-12-12, spec #21, ticket #24;
  landed 2026-12-13 with the v0.4.1-beta.1 pin, [ADR-0083](adr/0083-pair-through-ether.md),
  [ADR-0084](adr/0084-adopt-ether-v0.4.1-beta.1.md)).
  The adapter is `ether_token` with `publicPaths: ["/api/heartbeat"]`, answered with RomM's version and
  no host call, a `pairingCodeLength` of 8 for Argosy's code field, and three `pairingPaths`: the device flow's init and poll open and poll
  an Ether Quick Connect request (`frontend.quickConnect`), and the code exchange trades a one-time
  code made on Connect apps (`frontend.exchangeCode`). The client is handed Ether's own token, a grant
  for the viewer who approved, revocable on Connect apps; a signed-in person approves the code at
  `/ether/me` or under the viewer on Connect apps. The fake device code, the placeholder token and the
  auto-approval are gone, with no LAN fallback. A pairing request may make one host call, so the
  device travels in the device code and in the `device_id` answered with the token, and the record is
  written on the device's first signed-in request that names it, with its viewer (`intake/pairing.ts`).
  **Devices are their viewer's** (2026-12-13, #24's security review, spec #21 story 11): the paired id
  ends in a tag from Ether's Quick Connect secret, so it is unique to the pairing and unguessable; the
  owner is the request's `X-Ether-Viewer`, never the body's; and device routes, uploads and state
  writes by device, sync negotiation and sessions, and heartbeats see only the viewer's own devices,
  another's answering RomM's 404. Device records moved to `device:v2:` (`test/device-ownership.test.ts`);
  the test instance's `device:v1:` keys were deleted by hand. **Seen on the test instance** (0.60.68, by
  `curl`): one device described identically and paired twice was answered two ids, a registration whose
  body named viewer 7 was stored as viewer 1's, and the description's id without the tag answered 404;
  `tools/grout-validation` passed every check. Not tested live across two viewers (the instance has one).
  **Seen on the test instance** (0.60.67 on v0.4.1-beta.1, 2026-12-13, by `curl`, Grout's own client
  code and the owner API; no handheld): `GET /romm/api/heartbeat` with no header answered 200
  `{"SYSTEM":{"VERSION":"5.4.1"}}` (a POST to it, and an uncredentialed `/api/roms`, 401); the device flow
  answered a 6-character code and `authorization_pending`, the code was listed pending under the
  owner's Connect apps, and after the owner approved it the poll answered an Ether token whose first
  signed-in request registered the device; a one-time code from Connect apps was **8 characters**,
  exchanged once grouped `XXXX-XXXX` and was refused the second time. With the device-flow token a
  Game Boy game (131,072 bytes) downloaded, and with the code's token
  an NES game (fetched in 22 s), each matching the catalogue's SHA-1.
  `tools/grout-validation` against the instance passed every check (pairing by a real code, the device
  flow approved by the owner while it polled); on its first run the first listed game's download
  outlived the tool's client timeout while Ether prepared it, and passed on the second. Grout's compat
  passes locally; Argosy's needs a JDK, not run here. On v0.4.0 the same build could not serve either
  client ([#1387](https://github.com/braedonsaunders/ether/issues/1387)).

- **IGDB's game fields from the built catalogue** (2026-12-12, spec #11, ticket #17,
  [ADR-0081](adr/0081-metadata-built-into-the-catalogue.md)). With the Actions secrets
  `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` (given to the catalogue workflow's build step only), the
  build takes a Twitch client-credentials token and asks IGDB's games endpoint for every game Hasheous
  linked to an IGDB id, 500 a request, at most 4 a second (`scripts/catalogue-igdb.ts`). It writes each
  game's modes, themes, age ratings, other names and slug as `GameMetadata.igdb`, and adds IGDB's
  franchises to libretro's series (the series section and each game's `franchises`). The RomM API
  answers `metadatum.game_modes` and `age_ratings` from LaunchBox where it has them and IGDB otherwise,
  `metadatum.franchises` from the series, `alternative_names` and `slug` from IGDB, and `igdb_metadata`
  (themes, modes, other names) for a game IGDB described; the first four answer empty arrays where
  nothing is known, as RomM does, closing eight parity baseline lines. Without the secrets the stage is
  logged as skipped and the build succeeds with the fields empty; an IGDB refusal builds that platform
  without IGDB. Each platform's log line gives `IGDB <n>`. Tested at the build-adopt-API seam with
  Twitch and IGDB stubbed, with and without keys. **Measured** (2026-12-12, catalogue runs 48903639119 and 48912772828 on the
  integration branch, the real keys): IGDB described **154,768 games, every game Hasheous linked to an
  IGDB id**; the 82 metadata files grew from 177.4 to **201.5 MB raw** (68.3 MB gzipped before Amiga's
  and PS3's fields, from 62.2). A full build takes about an hour, in the platforms' own steps rather
  than IGDB (about 310 requests in all). The first run lost Amiga's and PS3's fields to one dropped
  request each; IGDB requests are now retried after a dropped connection, a 30 s timeout, a server error
  or the rate limit (4 retries, backoff from 1 s), and a manual run rebuilt only those two in 17 minutes.
- **Box art from the built catalogue** (2026-12-12, [ADR-0081](adr/0081-metadata-built-into-the-catalogue.md),
  spec #11, ticket #15). The catalogue build asks GitHub for each platform's libretro box-art listing
  (authenticated with the workflow's token), matches every game with the same matcher, and writes each
  game's box-art file into the platform's metadata file (`GameMetadata.art`). An install makes the URL
  from it and asks for no listing: the listing, cover maps, the GitHub wait and the hourly retry are
  gone, with their stored keys (`art-listing:*`, `art-listing-rev:v2`, `art-listing-empty:v1`,
  `artwork:v1`, `covermap:v1`, `covermap-progress:v1`, `maintain:v1:art-tried`), to be cleared from the
  test instance by hand. The Libretro switch still hides covers. A platform the install builds itself
  has no covers. The Libretro and LaunchBox cards' badges are no longer written (no install call to
  report on): clear `integration.libretro-art.status` and `integration.launchbox.status` from the test
  instance by hand.
  Import format stays 25 (not yet released). Tested at the build-adopt-API seam; covers per platform
  in a real build are unmeasured.
- **IGDB's screenshots, artwork and trailer for an opened game** (2026-12-12, spec #11, ticket #18,
  [ADR-0081](adr/0081-metadata-built-into-the-catalogue.md)). An `igdb` enrichment card with required
  fields `igdbClientId` and `igdbClientSecret` (an Ether secret) and a Test connection
  (`/ether/v1/setup/igdb-test`, verdict only). With the card on, the rom detail asks IGDB once per game
  by the IGDB id Hasheous matched (`sources/igdb.ts`): screenshots and artwork go after LaunchBox's in
  `launchbox_metadata.images` (Argosy) and fill `ss_metadata.screenshot_url`/`fanart_url` where
  LaunchBox has none (Grout); the first video is `youtube_video_id`. Every opened game's answer is kept
  as a library-cache blob indexed by KV `igdb:v2:<0–63>` (no cap; an evicted blob is asked again; the
  old `igdb:v1:*` keys are cleared from the test instance by hand); requests take turns 250 ms apart through `igdb-gate:v1` and a detail waits at most 1 s for one. The
  Twitch token lives in instance memory only. Tested through the RomM route with IGDB stubbed
  (`test/igdb.test.ts`); not yet run against the real IGDB, and the new secret and network hosts may
  need the owner's approval on update (unverified).
- **Each game's RetroAchievements and IGDB ids, from the built catalogue** (2026-12-12,
  [ADR-0081](adr/0081-metadata-built-into-the-catalogue.md), spec #11's first ticket). The catalogue build
  writes a metadata file per platform beside its index (`<slug>.metadata.json`, checked by SHA-256 like
  the index), holding each game's ids at other databases from the Hasheous dump's matched `Metadata[]`.
  The RomM API answers `ra_id` and `igdb_id` from it, and each platform's IGDB and RetroAchievements
  ids from the platform table; the parity baseline's four platform id lines are gone. Import format 25,
  so the catalogue release moves. Tested at the build-adopt-API seam (`test/catalogue-metadata.test.ts`).
  **Measured 2026-12-12** with a full local build (`build-catalogue.ts`, all 82 platforms, 323,554 games,
  30 minutes, every box-art listing had): the 82 metadata files total **177.4 MB raw, 62.2 MB gzipped**
  (the indexes are 135 MB), with an entry for 244,905 games. Ids come only from the 60 platforms built
  from a Hasheous dump (306,631 games): **60,191 games have an `ra_id` and 154,768 an `igdb_id`** (20% and
  50% of those); the 22 platforms built from a MAME list or a libretro DAT (16,923 games) have none, and
  27 platforms have no id at all. Of the other sources: LaunchBox described 112,030 games, box art
  143,861, OpenVGDB 21,490. The first full build found OpenVGDB's release carries a macOS resource fork
  (`__MACOSX/._openvgdb.sqlite`) that the build read as the database and failed on; it is skipped now.
- **OpenVGDB and libretro's franchise lists come with the built catalogue** (2026-12-12, spec #11,
  ticket #14). The build reads OpenVGDB's release ZIP once (`scripts/catalogue-openvgdb.ts`) and writes
  each game's year and genre, matched by its first part's CRC-32, as `GameMetadata.openvgdb`; it reads
  each platform's franchise list (`scripts/catalogue-franchises.ts`) and writes the platform's series as
  a section of the metadata file (`metadataFranchises`). Published items take their year and genre, and
  `/api/collections/virtual` its series, from the file; the log gives `OpenVGDB <n>, franchises <n>`
  per platform. An install no longer downloads OpenVGDB or fetches franchise lists: the OpenVGDB card,
  the `build-metadata` job, maintenance's series phase and their KV keys are gone (`vgdb:v1:*`,
  `franchise:v1:*`, `franchise:progress:v1:*`, `integration.openvgdb.status`; clear them from the test
  instance by hand, with the cached `openvgdb.zip` and `franchises-<slug>.json` blobs). RomM replies keep
  LaunchBox's genres and dates and take nothing from OpenVGDB, as before. A platform the install builds
  itself has no year, genre or series. Tested at the build-adopt-API seam.
- **LaunchBox's text comes with the built catalogue** (2026-12-12, spec #11, ticket #13). The build reads
  LaunchBox's `Metadata.zip` once and writes each matched game's description, companies, genres,
  players, rating, ESRB and release date, its chosen images, and the platform's search aliases from
  LaunchBox's other names into the metadata file (`scripts/catalogue-launchbox.ts`; the log gives
  `LaunchBox <n>` per platform). An install no longer downloads the 110 MB database, extracts its
  520 MB XML or runs the pass; the LaunchBox store, media maps, alias records, the metadata pass's
  restore and their KV keys are gone (`lb:v2`, `lbmedia:v2`, `lb-alt:v1`, `aliases:v1`,
  `aliases-progress:v1`, `mediamap:v1`, `mediamap-progress:v1`, `metadata:v1:*`; clear them from the
  test instance by hand). The LaunchBox card now switches its images only. Smart collections read
  ratings from the file (`smartcol:v1` rebuilds). **Size:** estimated beforehand at about 90 MiB
  of LaunchBox fields; measured 2026-12-12 in a full local build, all metadata files together are
  177.4 MB raw and 62.2 MB gzipped, LaunchBox describing 112,030 games (see the ids entry above). Each
  install's own cache shrinks by the ~630 MB the zip and extract took. Tested at the build-adopt-API seam with the switch on and off.
- **The owner chooses which kinds of release are listed, and the first import waits for them**
  (0.60.42, 0.60.43). Settings gains "What the catalogue lists": one switch per kind (`sources/release-kinds.ts`:
  bad dumps, overdumps, hacks, pirate copies, cracks, trainers, modified copies, demos off; fixes and
  fan translations on; BIOS files and programs never listed) and a "Build the catalogue" switch that held
  back the first import until the kinds were chosen (removed in 0.60.51). Since 0.60.50 every kind is imported, each game marked with its kind, and the
  choice acts at publish: a change republishes and imports nothing (ADR-0076).
  On the test instance the switch has to be turned on by hand after the install.
- **Junk left out of every catalogue, and the missing platforms pinned** (0.60.41, stage 1 of the
  [DAT study](audits/2026-12-09-dat-sources.md)). One classifier (`sources/junk.ts`, now
  `sources/release-kinds.ts` and owner-controlled, above) drops bad dumps,
  hacks, pirate copies, cracks, trainers, overdumps, BIOS files, programs and demos in every reader, by
  name tag and by a Hasheous record's own flags and categories; fixes and translations are kept. A dump
  read keeps a ScreenScraper-style record only beside a trusted record of the same file. A libretro DAT's
  forms the platform does not play are dropped where it lists one it does (FDS's `.qd` beside `.fds`).
  Pinned to No-Intro's own DATs: Famicom Disk System, Satellaview, Sufami Turbo, WonderSwan Color,
  Videopac+ and the new Sega Pico; to libretro's: PICO-8, TIC-80, Cave Story. The "an operator
  supplies it" platforms are gone: the 16 without a catalogue are another name for a listed platform or
  have no game list. Measured through the new read and conversion on the real dumps: NES 34,835 stored
  signatures (was about 1.1 million) and 5,320 games (was 7,358); Saturn 2,282. Not yet run on the
  test instance.

- **A Minerva listing that stores nothing no longer keeps maintenance running** (0.60.39). Seen on the test instance at 0.60.38 (2026-12-05): a slice every three seconds, each "warmed minerva wii: 0 file(s)". The warm had 8 s and a disc set whose DAT names no files fetches its torrent only with 8 s left, so Wii stopped before its torrent every time, stored nothing, and the slice counted that as work. The warm now has 12 s (`TORRENT_FETCH_MS` and 4 s), and a warm counts as work only when it read every set or indexed some files; one that stored nothing waits for the next tick. Tested: a disc set fetched within the warm's time asks for its torrent and is stored, and fails at the old 8 s.
- **A publish works out 1G1R in pieces** (0.60.38). Choosing one release per game ran over the whole platform in one call whenever its plan was made again (a re-import, a selection change): Amiga 216 s and 3DS 23 s live, the slice's lease held throughout. Measured in Ether's QuickJS on 3DS (5,290 games), the choice is 7.1 s, of which group keys are 3.3 s and ranks 3.6 s, while Node takes 60 ms: the guest's string work, not the size of the job. 1G1R is now split into what it needs of each game (`oneGameOneRomFacts`: keys, rank, a disc's size and names) and the choice (`chooseOneGameOneRom`), which `oneGameOneRom` also calls. A publish reads 1,000 games a piece, stores their facts as a cache blob, starts a piece only when the last one's time would still end it before the deadline, and makes the choice once every game has a piece (`pubplan:v1:<slug>:build`; a record from other inputs, or an evicted piece, starts again). Tested: the pieces give the plan one call makes, a re-import between calls starts again, and the stored-facts choice equals `oneGameOneRom`'s.
- **Set indexes due together are rebuilt for played platforms first** (2026-12-18). Emptiest-first alone rebuilt Xbox last after an update. Now a platform a client downloaded a game of in the last month (`maintain:v1:played`, written once an hour at most) or asked for while lost comes first, most recent first; then those whose listing the index decides (an XISO, CHD or trusted r-Roms set's quicker archive: 37 of 82 platforms on the test instance); then the rest; each group emptiest first.
- **An XISO that is no Xbox game is never listed** (2026-12-18). One Xbox game was listed as a 61 MB XISO of the owner's trusted sets: not a truncated upload (its files end exactly at its size) and not a wrong name, but an image whose root holds a 58 MB dashboard update and no `default.xbe`. The range check refused it, but only when the game was downloaded. Maintenance now reads each indexed XISO's header once (`readXiso`, by its SHA-1, `xiso:v1:checked`), a few a slice, and a listing passes a refused one by. Read from here over all 1,071 indexed XISOs: 3 refused (that one, and two of 82 MB and 200 MB), and one image named USA is a PAL build, which the download's region check already refuses for that game. No size rule separates them: a 94 MB image is a real game. Since the review fixes (`xiso:v2`), the same read also refuses an image whose certificate's game regions fit none of its own name's (`wrongRegion`), so the PAL build is no longer listed for anyone. Read without the archive.org login: 96 images of the two public sets, 1 refused (the PAL build); the 975 of the two login-only sets are counted by maintenance on install (`[xiso] refused` in the log), not yet seen. Same fixes: 1G1R's language tags decide also for an owner who listed no language (`RANKING_REVISION` 22: `Foo (Europe) (Fr,De)` no longer beats `Foo (Japan) [T+Eng]`), and a TOSEC disc's CloneCD sheet names it for a trusted set's whole archive (`sources/disc-files.ts`).
- **A dump read again starts from its measured cost** (0.60.37). When an earlier read cannot be reused (the dump changed, or the cache evicted its pieces), its first slice was sized at the 20 ms-a-member guess; NES measures 86 ms, so that slice ran 43 s of a 20 s budget. The kept read's measured cost now sizes it (`test/dump-read.test.ts`).
- **The weekly listing re-fetch no longer makes every cover map stale** (0.60.36, ADR-0035 amendment of 2026-12-05). A listing written again got a random revision and every map compared whole revisions, so once a week all 73 maps went stale together: listing pages matched covers on the viewer's clock and maintenance rebuilt every map. A map now compares the listing's files (`listingContent`), and a cover-map piece's or a publish's listing fetch ends by its stop time (`timeoutMs`), the stored listing standing past it. The test instance's listings pass their week at about 00:20 on 2026-12-06; the one rebuild of every map that follows is the revision's format changing, not this.
- **Imports and restores get time while maps are due** (0.60.35, [ADR-0035 amendment of 2026-12-05](adr/0035-cover-maps-built-by-maintenance.md), [audit](audits/2026-12-05-maintenance-overruns.md)). Seen on the test instance 2026-12-05: with Amiga's cover and media maps due, every 20 s slice ran 21–27 s on the maps alone and ended "63 deferred for time", so no lost platform was restored by maintenance. The three map phases now share one half of the slice and one guaranteed piece; `canStart` keeps the later phases' holds and the tail; publishing holds its window only while something is due; a map piece starts only when it would end by its stop time; and a lost platform whose restore failed (the full disk) is restored first again once its hour is up, as ADR-0028 intends. The overrun line names the platforms each phase worked on. Reproduced on the real scheduler (`test/maintain-overrun.test.ts`: 15.5 s, the import runs) and in `test/maintain-schedule.test.ts`; not yet watched on the instance.
- **Client compatibility in CI** (2026-12-11, [ADR-0080](adr/0080-client-compat-ci.md), `compat/`). Grout v5.4.1.0's own client and download planner and Argosy v3.8.0's own Retrofit interface and Moshi models run against the plugin's RomM API on every change; the latest release of each, and RomM's, runs daily, and releases newer than the pins open a `client-release` pull request that Claude Code works on ([ADR-0086](adr/0086-releases-adopted-by-pull-request.md); not yet run: it needs the Claude Code OAuth token as a repository secret and the Claude GitHub App, and a new Ether release gets a draft `ether/<tag>` pull request the same way). The plugin's reply shapes are diffed against `rommapp/romm` at the version it answers as (5.5.2 since 2026-12-18), with known differences in `compat/romm-parity-baseline.txt`, each group with the reason it stays. The first comparison found Grout missing `platform_fs_slug` (without it every Grout collection was empty) and `firmware_count` (its BIOS menu), and Argosy missing a game's checksums; filled in 0.60.61. Platform category, generation and family (Grout's platform-mapping filters) followed, copied from RomM's IGDB platform list ([sources](sources.md#the-catalogue-dats-and-platforms)).
- **RomM 5.5.2 and Argosy 3.8.0 adopted** (2026-12-18). The adapter answers as RomM 5.5.2, and the BIOS manifest is 5.5.2's (three PlayStation 2 BIOS files more, all in retrobios). The 12 fields RomM 5.5 added to what the clients read are answered: `files[].missing_from_fs` (false), `has_jsdos_bundle` (a `.jsdos` among a game's own files), the detail's `user_channels` and `snapshot_save_ids` (empty: no channels) and `channel_file_id` (RomM's `sync_file` pick), `has_password` and `email_managed_by_oidc` (false), `EJS_CACHE_ENABLED` (false) and `ROM_PATCHER` (no formats); `revision` and the new `version` are read as RomM 5.5 reads them, `null` when absent. Not `SAVE_SYNC`: Argosy 3.8.0 turns snapshot sync on whenever the heartbeat has it, and the adapter serves no channels or snapshots (baselined with the reason). Argosy 3.8.0's Steam pass dropped `physical=true` and asked `metadata_providers=steam` alone, which paged the whole library; a provider filter no game here can match is now an empty page. Grout v5.4.1.0 is unaffected apart from its Match RomM update check, which finds no Grout keyed to 5.5.2 ([romm-api](romm-api.md#known-gaps)). Parity against RomM 5.5.2 is clean against the baseline; the Grout and Argosy suites pass. Live on 0.60.162, as Argosy 3.8.0 asks: the heartbeat answers 5.5.2 with no `SAVE_SYNC`, the Steam pass an empty page in 20 ms, and a Game Boy game listed, opened, downloaded (32,768 bytes, SHA-1 as listed, 11.5 s first fetch) and played (negotiate, activity, a play session recorded and its last-played time set).
- **Argosy 3.6.0-beta.5 adopted** (2026-12-15): its RomM interface, models, capabilities and pairing are unchanged since beta.1; the one new RomM call is in snapshot sync, which stays off. The compat run passed against it.
- **Argosy 3.6.0-beta.1 read** (0.60.58, 2026-12-11). Since 3.0.0-beta.10 it adds Steam records for physical games, music playlist writes and physical-game save channels; nothing it already called changed shape. Its Steam pass asks `/api/roms?physical=true&metadata_providers=steam` on every library sync, which the adapter ignored and answered with the whole library (1,073 pages at 107,243 games); `physical=true` now answers an empty page and the Steam id lookup a 404. Sign-in is still device pairing or a pairing code only. Not yet run on a device.
- **Argosy 3.3.0's changes pass asks only for what changed** (0.60.34, [ADR-0074](adr/0074-a-game-changes-when-its-platform-does.md)). Argosy now syncs a week-old library with one query across every platform, `updated_after=<last sync − 1 h>` paged 100 at a time, which the adapter ignored: about 1,100 requests at 110,000 games. A game's `updated_at` is now its platform's last import or finished publish, whichever is later (`created_at` its last import), on every rom payload; `updated_after` lists only those platforms' games and `total` counts only them. `order_by=id` is not read: Argosy applies items by id and needs only a stable order, which the slug-then-index order is. A rating set on another device, art found later and a Rule that shows a game again do not move the time; the full pass, at most 14 days apart, carries them. Tested through the route (`test/changes-pass.test.ts`): no filter lists all, a later time none, a platform imported or only republished (1G1R turned on) after the time alone, the detail's times equal the listing's, and offset pages of 1, 2 and 4 make the same list. Not yet seen from a device.
- **A platform whose games cannot be read is unlisted everywhere, and the delete list waits for it** (0.60.33, [ADR-0073](adr/0073-a-lost-platform-is-unlisted-everywhere.md)). Seen on the test instance on 2026-12-05: the disk filled, 67 of 73 index blobs were evicted and every re-import failed ("no space left on device"), and `/api/platforms` still reported each platform's old count (GBA 2,070) while `/api/roms` answered `total: 0` and `/api/roms/identifiers` 110,605 ids. Now a platform marked lost is left out of `/api/platforms`, its `/api/platforms/{id}` and any `/api/roms` filtered to it answer 503, unfiltered pages leave it out as before, and `/api/roms/identifiers` answers 503 while any platform is lost. Read in Argosy 3.3.0 (`docs/client-landscape.md`, "Deleting what the server no longer lists"): a listed platform that pages empty has its rows removed unless the delete list names them, and downloaded games are cut from save sync; an unlisted platform is not reconciled, and a failed delete list withholds every deletion, so a rebuild now removes nothing. While any platform is lost, Argosy removes no game from the delete list for any platform. Not yet seen on a device; Grout's handling of a missing platform not read.
- **Tests share one platform-state builder and one RomM client** (0.60.31). `src/testing/platform-state.ts` writes a platform's set index (`indexSets`) and the r-Roms index that says which sets are trusted (`trustSets`), which five test files wrote by hand in ten places; `src/testing/romm-client.ts` is the listing, ticket, resolve, job and download a client drives, which `trusted.test.ts` and `minerva-whole.test.ts` each carried. Every maintenance phase, and the helpers they share, now take their time from the budget the scheduler hands them; only the scheduler reads the slice's clock. Behaviour unchanged.
- **A prepare job is named on the owner's Background jobs card** (0.60.30, ether#974): "Finding a copy of *game* to play", "Downloading *game* to play", "Downloading *archive*, the listed copy of *game*" or "Downloading *set*'s own archive", instead of `/ether/job/prepare-item` for every game. Also recorded: why Ether's `fallback: true` is not used for the listing's download tickets (it opens the game's saved unscoped copy first, so a failed listed-archive download could be answered with the catalogue's file under the archive's name; contract and ADR-0071), with a request drafted upstream (draft 71, not filed).
- **A finished import is kept when its publish does not finish** (0.60.29). A source's fingerprint is recorded once its import is done, before the publish, in all three places that import (the freshness check, a first import, the owner's Build). It used to be recorded only after a successful publish, a rule from the first heartbeat (2026-11-15) for when nothing else would republish; since 2026-11-18 the publish phase republishes any platform whose import is newer than what was published. Seen 2026-12-02: an install during the last slice of Amiga's 42,996-member re-import left the old fingerprint, so the next check would download and read the whole dump again.
- **Two faults found while checking the refactor, fixed** (0.60.27). A moved dump's re-import that stopped part-way was read by the freshness check as a failure, so each maintenance job ended after one slice and the test instance's moved Amiga dump (42,996 members) advanced 600 members a 15-minute tick; it now counts as work, as in every other import phase, and the job reads on. A debrid copy offered under a scoped ticket was passed by for six hours when Ether asked again after an install or restart, which empties Ether's kept sources; an ask counts as the offer's failure now only in the runtime that made it (ADR-0071 amendment of 2026-12-02, `runtime:v1:opened`). Seen on the test instance at 0.60.30 (2026-12-02): a GameCube game's debrid copy offered and opened in 0.2 s, the plugin reinstalled (Ether logged "sources changed: cleared cached searches"), and the next download 25 s later offered and opened the debrid's copy again in 0.2 s, with no failure recorded.
- **The maintenance slice as phases under a scheduler** (0.60.26, behaviour unchanged). Every step of `maintain()` is a phase in one ordered list run by `intake/maintain-schedule.ts` (`runPhases`), which works out each phase's budget from the phases after it: publishing's first window while publishing is still ahead, the slice's tail always, and a half-slice share for the maps and smart collections. The four hand-written stop times are gone. Each phase says whether its outcome is work, and the summary carries one `worked` flag that `sliceDidWork` reads; the counts are now what was finished (a map advanced but not finished used to be reported as one built, so the job would continue).
- **The play ladder moved into intake** (0.60.25, behaviour unchanged). Which copy answers Ether's own resolve of a game, and in what order, is `intake/play.ts` (`play`); `routes/kinds.ts` went from 1,210 lines to about 620 and only reads Ether's request, answers a scoped ticket, and writes the reply. A play answers one of two pending waits, `index` (1.5 s) and `download` (5 s), named once (`PENDING_RETRY_MS`) instead of written as literals in eight places, and every pending answer goes through the no-source verdict, a no-op for a set as before. Each source carries a typed `origin` that the plugin orders by (one tier for proven and trusted copies; pending beside torrents only), and the route drops it from the reply: the id prefixes are no longer read.
- **One reader for a ticket's scope, and a held disc archive before a refusal** (0.60.24, ADR-0059 amendment of 2026-12-02). Every scope a ticket carries (`quicker`, `archive`, `archive:<disc>`, `extra:<n>`) is minted and read by `sources/ticket-scope.ts` as a typed value; the resolve answers them in one exhaustive switch (`scopedAnswer`) and the job reads the same value, so a scope cannot be minted and then go unread. `extra:<n>` was a string written in one file and sliced apart in another. Behaviour change: the listing, the disc plan and the ticket ask one function (`wholeState`) whether a disc's own archive is the download, a held copy first; for the six hours a failed fetch's refusal stands beside a held copy, the listing gave the built ZIP and the disc plan no size while the ticket served the held archive.
- **The listed copy, one module, decided once a call** (0.60.23, ADR-0070 amendment of 2026-12-02). The one-file download decision and everything that obtains its archive moved to `intake/listed-copy.ts` (`intake/quicker.ts` is gone). Ether's play makes one decision that the debrid answer and every local tier share, bounded by the play's deadline (out of time it answers pending); before, one play could make it up to five times, and with no deadline. A listing is never bounded. The play, the ticket, its job and the listing read a game's title by one rule (`requestTitle`). The set-index lookup moved to `providers/collections.ts` (`indexedArchive`) and the download-limit check to `limits.ts` (`jobFetches`). Otherwise behaviour unchanged.
- **Every disc platform searches archive.org's disc formats first** (0.60.22). The play path's fallback search of archive.org asked a hand-typed list of nine platforms, written 2026-11-15, which missed eight disc platforms and named GameCube by its alias, so it never matched. It now asks the platform table (`isDiscPlatform`, `sources/platforms.ts`), like everything else that cares: GameCube, Wii, Wii U, PSP, PS3, Xbox, Neo Geo CD and CD-i gain the optical pass, one more search request each, which puts items holding `iso`, `cue` or `bin` first and removes nothing. Only a play the set index cannot answer reaches that search. The 16 MiB debrid stream threshold, kept twice, now lives once in `sources/debrid.ts`.
- **Themed collections tailored to 1G1R** (2026-11-30): with 1G1R on, the model is told the owner's languages and regions and asked for games released in them, and a game whose chosen release does not suit the owner is left off the shelf, judged as 1G1R ranks, language before region: a `(Europe) (Fr,De)` release does not suit an owner who prefers English, though they listed Europe (`suitsSelection`, `intake/one-game-one-rom.ts`). Searches are unchanged.
- **Routine language-model work cut to the themed collections** (ADR-0036 amendment, 2026-11-30): the catalogue-wide cover and alias tasks are deleted, and what is left runs within `aiCallsPerDay` (24 by default, spread across the day), backing off from 15 minutes to 6 hours when the provider fails. Before it, routine work called the model back to back at Ether's 20 a minute over the whole catalogue and used up the provider's quota. Seen live at 0.60.4 (2026-11-30): with the provider refusing, calls backed off 15 min, 30 min, 1 h; with a funded key one call an hour, the first answered in 2.2 s ("Couch co-op classics", 8 of 15 games found). The old `ai-cover`/`ai-alias` records were deleted from the test instance by hand (329 keys).

- **A disc's ZIP from the debrid before archive.org** (0.59.16, ADR-0059): offered as a cached-only release beside the pending job, so Ether starts the job when the debrid does not hold it (ether#853). No single-disc game the debrid holds was found to try it on.

- **Save-state sync from a device** ([romm-api.md](romm-api.md#save-states)). The routes are proven
  through the API; no emulator has uploaded a state yet.
- **An uncached torrent fetched by the debrid**, and a `sources` beside `pending` reply
  ([ADR-0051](adr/0051-adopt-ether-v0.3.23.md)).
- **A trusted Minerva copy** served through the debrid on a name match
  ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)).
- **The quicker trusted copy** chosen over a larger checksum-proven file on archive.org
  ([ADR-0050](adr/0050-quickest-load-first.md)), and listed to RomM clients as that archive, its name
  and size, then downloaded as it whole ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md),
  #4). Seen chosen for a GameCube game (2026-12-01). On
  0.60.15 it was still listed as its ISO and served as the zip: the player's job had noted the zip
  absent for want of the ISO's checksum, and the remembered trusted copy answered the ISO's ticket.
  Fixed in 0.60.16 (ADR-0070, amended). A game with **no** checksum-proven file was still listed as
  its ISO and served the trusted zip (#5): on a disc platform it is now listed and served as that
  archive too, and a trusted archive, or a disc platform's Minerva release in another format, is no
  longer served whole under a listing that names the catalogue's file (ADR-0070, second amendment;
  0.60.17). Seen on the test instance, 2026-12-01: a second GameCube game (no proven file)
  listed as its 863,455,489-byte zip and downloaded as exactly those bytes through a `quicker` ticket;
  the first still its 198,714,354-byte zip.
  The new listing and its download are not yet seen on Argosy and Grout.
- **The debrid's copy of the listed archive, and games only Minerva holds**
  ([ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md); 0.60.19–0.60.21). A disc platform's
  Minerva set is indexed at its torrent's exact sizes (read once per infohash from the set's own
  `.torrent`); a GameCube or Wii game listed as archive.org's trusted archive is served from the
  debrid first when Minerva holds the same name at the same size, and archive.org's copy is fetched
  only when that does not open; a game only Minerva holds is listed at the torrent's size and served
  by the debrid, or refused with the reason. Seen on the test instance, 2026-12-01 (0.60.21, by `curl`):
  - the GameCube set's 2,282,422-byte torrent read once by a play's job (`minerva-torrent:v1:<infohash>`),
    2,108 files at exact sizes;
  - a game in both sets ( TorBox holds that one game of the set) listed as its
    575,773,712-byte zip and downloaded as exactly that from the debrid in 16.6 s (TorBox's link in
    1.1 s), no job run and nothing fetched from archive.org; a second request reused Ether's kept
    source without asking the plugin, so no failure was misread;
  - a game only in Minerva's set listed as Minerva's 340,528,359-byte zip, the torrent's
    size, and refused with the reason (409): TorBox holds the set's
    torrent without that file. **Not seen: a game only Minerva holds served from the debrid**; TorBox
    holds one game of each large disc set (*Next*, 0a), and it is one archive.org also has;
  - the two GameCube games above (198,714,354 bytes in 0.34 s, 863,455,489 bytes in 0.54 s)
    still listed and served as their zips, from the copies already held.
  Found live and fixed on the way: a set whose torrent the job had no time for was reported "no set
  could be read" (0.60.20), and Minerva answered the file page 429 with `Retry-After: 1` right after
  its listing (0.60.21).
- **An indexer release played end to end.** Searches returned results, but the debrid held none of
  the torrents found.
- **The split of merged releases** (import format 15): written and tested, and the twelve platforms
  re-import at the next maintenance pass; the re-imported catalogue has not been looked at.
- **PS3 update and DLC listings** now that an oversized batch falls back to single fetches: fixed,
  tested and installed (0.59.1); the listings have not been seen to load.
- **One file a game as built on `main`** (0.59.4): a set unpacked and launched in Argosy, and Grout
  against this build, have not been seen.
- **Arcade sets as `<shortname>.zip`**: since format 40 each is FinalBurn Neo's own full non-merged ZIP
  (ADR-0099, above), not chips laid out by the plugin. No arcade game has been launched.
- **The session's retrospective, applied** (0.59.26). An install script that runs the gate first (`hosted/scripts/install-test.sh`); a `[download]` line in the plugin log for each download and BIOS request; `docs/client-landscape.md` revived as the per-client reference; the test host's `archive.list` refuses what Ether refuses; two new gate steps (imports point downward, every KV key prefix is in `docs/architecture.md`, with 44 undocumented older prefixes listed in `hosted/scripts/kv-doc-baseline.txt` to be worked off); `CODING_STANDARDS.md` for review; a pre-commit hook (`git config core.hooksPath .githooks`).
- **Code review of the disc and BIOS work, fixed** (0.59.24): a disc's failed fetch is tried again where it had cost the disc six hours, and a disc's refused archive drops the game back to one ZIP; a disc entry's file answers on the file route; the debrid's copy is not offered for a disc entry, whose declared size is archive.org's. The refactors followed in 0.59.25, behaviour unchanged: set state moved to `intake/set-state.ts` (ending the upward import and its cycle), the whole-archive resolve, job and completion to `intake/whole.ts` (`routes/kinds.ts` went from 1,467 lines to 1,064), and the numbered-disc rule, the ticket scopes and the item reference each to one place.
- **Argosy is shown a multi-disc game as one entry a disc** (0.59.23, ADR-0062). On the owner's device the one-ZIP listing downloaded but Argosy's built-in emulator would not load it (2026-11-29). Each disc is now its own download, the disc's trusted ZIP, linked to the others as siblings; Grout keeps the one ZIP. Checked by `curl` as Argosy: both discs of a two-disc game at the declared size. **Not yet seen on the device**, which must purge the platform first. A game with a disc no trusted set holds is not split and still fails there.
- **A disc's ZIP is checked from its own directory, not Ether's listing** (0.59.20). A PlayStation game stalled on the owner's device (2026-11-29): the ZIP was fetched, then `archive.list` refused it ("ZIP member exceeds size or compression-ratio limit", `host_data.go`), and the resolve went on answering pending while the job fetched it again. The plugin now reads the ZIP's central directory itself for the sheet check, and a refused or failed fetch is remembered for six hours (`whole:v1:refused:<slug>:<set>`) so the request gets the built ZIP. Seen by `curl` afterwards: 495 MB served, 3 tracks and the cue inside.
- **A BIOS file is fetched when it is asked for** (0.59.18, ADR-0061), replacing the 447 MB pack. Found 2026-11-29 from the owner's device: disc ZIPs had pushed the pack out of the library cache and all 336 listed files answered 503. Now each file comes from its own address in the retrobios repository and is served when its SHA-1 is the manifest's. Measured on the test instance by `curl`: all 336 downloaded and matched, median 0.6 s a file. Not yet seen from Argosy.
- **BIOS files offered to Argosy** (0.59.7): each platform's `firmware` lists them. The owner's device fetched some on 2026-11-29 and missed others, which led to ADR-0061; not yet seen from a device since.
- **A slow download on a real handheld**: the request was held and answered on the test instance
  ([status.md](status.md)), but not over a device's Wi-Fi, and not from Argosy itself.
- **A wait that runs out, a wait of 0, and a fifth download at once**
  ([ADR-0054](adr/0054-downloads-wait-for-the-file.md)): none was run.
- **The console's own pages**: the API reports the icon and `adapterOnly`, which is what hides Tabs
  and Releases; the pages were not looked at.
- **Rating and status from a second game**, set in Argosy: the sync is unconfirmed for that game.
  Opening the game's side menu sends them again.
- **Amiga listing pages skip untrusted name buckets** (2026-12-21, [ADR-0110](adr/0110-check-trusted-sets-before-reading-name-buckets.md)):
  `listed-copy.ts` checks `trustedSets` before `indexedArchive` and returns the proven copy when a
  platform has no trusted r-Roms sets (`amiga`, `c64`, `zxs`, `cave-story`, `videopac`). Offline on
  live `amiga` blobs (`catalogue-44`, 50 games): `offset=0` cold 80.1 → 13.1 ms (27.99 → 0 MB of name
  buckets), warm 71.0 → 1.9 ms (30.08 → 0.06 MB); not yet measured live on the test instance.
