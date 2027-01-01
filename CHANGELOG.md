# Changelog

Notable changes for people running the plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions are `manifest.json`'s.

Decisions made before the first release are in the [ADRs](docs/adr/).

## [Unreleased]

### Added

- **A version for Ether's Marketplace**, with the same catalogue, saves and achievements. It looks games up by title on the Internet Archive and on your own indexers, and asks any source plugin you install for the rest, BIOS files included.
- **Retro Games Sources**, a source plugin for that version ([what it does](docs/source-plugin.md)): with it, that version does what this one does. It has no Internet Archive sign-in of its own: the one in Retro Games serves both. If you installed this plugin from GitHub, you need neither: nothing changes for you, and Ether won't offer you the Marketplace version as an update.
- **Icons for both**: the Marketplace version shows the adventurer, and Retro Games Sources the sword.

### Changed

- Tested with Argosy 3.16.2; its app-update device report, which sends no name, keeps the device's name.

## [1.0.5] - 2026-12-31

### Fixed

- **The catalogue build reads the whole of Commodore 64's game list.** It stopped at 65,535 of 169,300 entries, so more than half the games were missing, and which ones had cover art and details changed from build to build. An install lists about 29,000 where it listed 15,377, or 21,000 with one version per game on.
- **Different games with one title are listed apart on home computers.** The Commodore 64 has seven unrelated games called `Battle`. They were listed as one, and a download could give you any of them. The first released keeps the plain title and the others add their publisher.
- **A computer game's disk is listed ahead of its tape, every time.** Which one you got depended on the order the source listed them in, so it could change from one catalogue to the next.
- **Games only Internet Archive members can download appear soon after you save an account.** The sets that need one were left out for up to a week if their lists had been read before.
- **A platform whose search for sets failed is searched again a day later**, not a week.
- **More computer games keep their region.** No-Intro's name now stands wherever No-Intro lists any file of the game.

### Changed

- **Commodore 64 lists games only.** Some 3,200 disk magazines, demos, music disks and hobbyists' numbered disks were listed among its games, because the list they come from says nothing of what they are. The catalogue now works it out. To see them, list Demos or Pirate copies under What the catalogue lists.
- **The health page's counts of what can be downloaded are worked out faster**, most of all for disc platforms.
- **The plugin has an icon of its own** instead of RomM's logo: an adventurer holding a sword.

## [1.0.4] - 2026-12-28

### Added

- **Prefer complete editions**, a setting beside one version per game, off by default. On, an edition that has all of a game and more, such as a Game of the Year edition, is shown instead of the original, unless you could not read it or no source has it.

### Changed

- **With one version per game on, the release RetroAchievements supports is kept** when several suit your languages and regions equally.
- **Updates to the lists that match up versions of the same game are now tested first.** Every four weeks the newest lists are tried on the whole catalogue. Before, they reached you untested.
- **A newer catalogue starts arriving within 15 minutes, not up to a day later.** The plugin asks for it every 15 minutes, with one small request, then brings the platforms up to date one after another.
- **An update of a platform whose games did not change is much quicker.** With one release per game on, every update chose each game's release again, eight minutes for PlayStation 2. The choice is now kept until the games, your choices or the known copies change, so the first update after installing this version still takes the time.
- **The setup's Connect a device step says you can approve the device there**, with no code to type. It already worked in Argosy and Grout, but the step only mentioned the one-time code.

### Fixed

- **With one version per game on, 36 games that were hidden by mistake are listed**, such as the Japanese Maniac Mansion. They share a name with a different game and were taken for copies of it. Eight duplicates are gone.
- **About 120 games no longer fail in Argosy with "not found".** Their names held a character a device cannot save, such as `:`, `/`, `?` or `%`, or ended in a full stop. Argosy asks for the name without it, and the plugin refused. They are now listed under a name every device can save, and a download is found by either name.
- **PC-98 games whose file was only called `main.fdi` or `boot.fdi` are named after the game**, so one no longer replaces another on the device.
- **More games show their languages and revision**, read from the file's name when the title leaves them out, and from a fan translation's tag.
- **A multi-disc game sent as one CHD a disc failed in Argosy as each disc finished downloading**, and Play then said every disc was missing. Its discs are now listed the way RomM lists them, as the files of one game. If it failed for you, delete the game in Argosy, sync the platform and download it again.
- **A torrent your debrid service has not confirmed is described as "not known to be cached"**, no longer as one it does not hold. Real-Debrid, AllDebrid and Debrid-Link cannot always say. What plays, and in what order, is the same.

## [1.0.3] - 2026-12-28

### Changed

- **Ether's History says where a game came from and how it was checked**, such as "Internet Archive · checksum verified" or "Minerva via TorBox · checksum matched". It showed a long technical sentence, or only the game's own title.

### Fixed

- **Argosy can download the first disc of a multi-disc game again.** On PlayStation, Saturn, Dreamcast and 3DO the first disc of most games listed as CHD failed at once with "not found", while the other discs worked.
- **Unrelated disc games no longer appear as variants of one another in Argosy.** On Dreamcast, PlayStation, Saturn, Sega CD and 3DO, games that share an identical track on their discs were given the same game's id, so they shared one tile and could show another game's achievements, rating and description. This comes with the catalogue, so it needs no plugin update.

## [1.0.2] - 2026-12-28

### Fixed

- **Connecting a device shows your own server's address.** The guided setup gave an example address that looked like a real one. It now points to the address Ether shows with the one-time code.
- In rare cases a platform updated twice in quick succession kept using its out-of-date game list.

## [1.0.1] - 2026-12-27

### Fixed

- **A platform appears on your devices once its games are filtered.** During the first build a new platform briefly listed every hack, demo and cracked copy, and a device that synced then saw them disappear later.
- The Game catalogue page and the build's progress count a platform as ready when its games are on your devices, not when its list has been read.

### Changed

- The first build finishes one platform before it starts the next, so popular systems appear sooner.
- **Without a language model in Ether, themed collections stay out of the way.** The plugin no longer counts or logs failed requests, and fills the collections within about 15 minutes of a model being added.

## [1.0.0] - 2026-12-27

The first release: Ether answers as a RomM server, so Grout and Argosy can browse a game library, download games and sync saves.

### Added

- **A catalogue of 82 platforms**, downloaded ready-made and kept up to date. Covers, descriptions, ratings and series come with it, and most games carry the ids that link them to IGDB and RetroAchievements.
- **Choose what it lists.** Leave platforms out, add fan translations, hacks or other extra versions, or show one version per game (1G1R) by your languages and region order.
- **Downloads** from your chosen sources. Each one can be turned off. A copy is matched to the catalogue by checksum, or by name in a trusted set.
- **Disc games made easy to use.** On many platforms a disc comes as one compressed file (CHD), and Grout gets a multi-disc game as one ZIP with its playlist.
- **Fan translations and hacks**, some ready-made and others patched and checked as you download them. Some need a free Internet Archive account.
- **Save sync.** Saves and save states sync between your devices. In Argosy a save slot keeps its last ten saves.
- **A library for each person.** Everyone signs in as themselves, and their saves, ratings, statuses, play sessions and screenshots are their own.
- **BIOS files**, fetched when a client asks for them.
- **Optional extras**, each with your own free key: more screenshots and trailers from IGDB, and achievements from RetroAchievements. Ether's language model can make themed collections for Argosy.
- **A guided setup**, and a Game catalogue page that shows progress, what has a copy, and what went wrong.

### Security

- A device signs in with an Ether token that a signed-in person approves, and can be revoked in Ether at any time.
