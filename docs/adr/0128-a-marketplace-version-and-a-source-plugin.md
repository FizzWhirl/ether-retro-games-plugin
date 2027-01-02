# ADR-0128: A Marketplace version and a source plugin, built from one source

- **Status:** Accepted
- **Date:** 2026-12-30, amended 2026-12-31 (the Internet Archive in the Marketplace version, decisions 10 to 12)
- **Related:** [ADR-0009](0009-hosted-only.md); [ADR-0044](0044-usenet-and-indexers-as-a-source.md);
  [ADR-0112](0112-what-an-upgrade-keeps-from-v1.md); `hosted/scripts/editions.mjs`, `scripts/edition-metadata.mjs`,
  `scripts/check-editions.mjs`, `hosted/src/editions/`, `hosted/src/intake/source-plugins.ts`, `hosted/src/intake/offered.ts`

## Context

Ether's Marketplace does not list a plugin that brings along sets of commercial games: r-Roms, Minerva, NoPayStation, BIOS
files, or the Internet Archive searched by the sets' names. It does list one that asks whichever source plugins
the owner installed, and that listing may link to ours, saying that it is installed from its own page.

On Ether v0.4.2 a source plugin answers a category search with releases, and opens each as an address Ether reads. It cannot
hand over a file it downloaded or patched itself, and no job of its own runs for a release. braedonsaunders/ether#2158 adds
both, and lets the library copy a release's file into its own cache. The two plugins need it.

## Decision

1. **Three packages from one source.** The full plugin works as it did. The *Marketplace version* is the same
   library without those sources, and with a search of the Internet Archive that names no set (decision 10). *Retro Games Sources* is a source plugin holding only the finding of copies.
2. **What an edition leaves out is marked in the source** (`@full-only`, `@marketplace`) or replaced whole when the bundle is
   built (`absent` in `editions/marketplace.mjs`). `check-editions.mjs` reads the packed files and refuses a Marketplace
   package that names a refused source, host, setting or BIOS file.
3. **The library asks by checksum.** One search of category 1000 with a `rom` lookup carries the platform, title, file name,
   size, CRC-32 and SHA-1s. Any source plugin may answer it. The library declares the catalogue's checksums on every copy,
   so Ether refuses a wrong file whoever offered it. The full plugin also serves a copy it found by name when none has a known
   checksum; a source plugin says so of such a copy, and then nothing is declared and History names it as matched by name. Only the source plugins are asked, by
   their ids: the owner's other indexers match a name, and their answers would crowd out a source plugin's.
4. **The source plugin says where a file is, and the library gets it:** a torrent the owner's debrid service holds, or a
   place on the Internet Archive (decision 11). **One release more stands for the file itself**, and the source plugin's job
   gets it for what the library cannot: a patched game, one from Sony's store, or one that no place turned out to hold
   (`editions/prepared.ts`).
5. **The Marketplace version is numbered 0.x where the full plugin is 1.x.** Both have one id, so that saves and settings
   carry over. Ether offers a Marketplace version to anyone holding a lower one of that id, even if they installed theirs from
   a file, and that would take the built-in sources away from the full plugin's users. Ether also refuses to install a lower
   version over a higher one, so it cannot be done by hand either.
6. **The two are published in a release of their own**, `marketplace-v<version>`, never marked latest. Ether installs and
   updates a plugin added by its GitHub link from the first package in the latest release, which has to be the full one. Each release's title says who it
   is for, and its notes start with that. The newest source plugin is
   also always at one address, in the release `sources`. The Marketplace version's setup has a step of its own that links
   to the source plugin's page, where the address is; the Marketplace asked for the page and not
   the package. Ether looks there again when the owner presses **Check for updates**. The step has no button for Ether's
   address box: Ether v0.4.2 opens that box from a link only when coming from another page than Plugins, where the setup
   is. We asked Ether for a step that installs another plugin. It will do so only for plugins in the Marketplace, by id.
   For the source plugin the step would show a card with a link to its page and no install button; once the owner has
   added it, its own setup steps join the list. Whether Ether takes that card is still open. If a finished Ether has it,
   `plugin` replaces the step's link, `test` and `waitFor`, and `sourcePluginStep` and its route go.
7. **A file of a game of several is copied into the library's cache and checked there**, since the device gets them all as one
   ZIP. While one is waited for, the next two are asked for too. **BIOS files** are a lookup of their own: the source plugin
   lists them with their checksums, and the library, which names none, shows what is listed. The owner decided on 2026-12-30
   to publish neither plugin before a finished Ether has the change above.
8. **The source plugin's kind has no library**, only a cache, which that same Ether change gives it under a key of its own
   (`pc_<plugin id>_<kind>`; `editions.mjs` writes it into the bundle). A library would turn up in Plex, Jellyfin and the rest as
   an empty one. Ether also asks the owner before a plugin
   may copy another source plugin's files: the review of a new install covers it, and an install moved over from the full
   plugin is asked on the plugin's page. Until it is allowed, no list comes and a run tries one.

9. **The source plugin works out what it holds of the whole catalogue, and the library lists by it** (`editions/stock-build.ts`,
   `editions/stock-list.ts`). The owner asked for the pair to do all the full plugin does. A CHD, a set's own ZIP, an update,
   one version per game by what can be downloaded and the health page's counts all need to be known *before* a game is asked
   for, which a lookup of one file cannot tell. So the source plugin runs the full plugin's own decisions over the same built
   catalogue, a slice of its job at a time, and keeps one text a platform (`editions/stock.ts` has its shape). A `stock`
   lookup answers one release listing them, and the library copies the changed ones into its cache in the background.
   - The library names its platforms in the lookup, so no other is worked out. A platform is worked out again when its set
     index, its torrent list, the built catalogue, the sign-in or the sources change. A text is named by its content, so one
     that came out the same is not copied again.
   - The library downloads such a file from the Internet Archive itself, by its set and path.
   - Updates and DLC: the source plugin reads the sets' file lists; the library asks its own debrid service and matches the names.
   - Until a platform's text has come, its games are listed as the catalogue has them.

10. **By itself, the Marketplace version searches the Internet Archive without naming anything there.** The owner asked for
   it on 2026-12-31, after the maintainer had said that what matters is what a package brings along, and the maintainer agreed to it
   the same day for the Marketplace, after turning it down at first. For each console it asks
   for public items by the console's name, the 500 biggest first (`providers/archiveorg.ts`), and reads their file lists into
   the same index the full plugin has. No item, set or uploader is in the package, and the gate checks that
   (`namedSets` in `check-editions.mjs`). A file is served by the catalogue's checksum. A copy matched by name alone is served
   only from an item whose files are named as the dumping groups name theirs (`namesAsDumped`), where the full plugin goes by
   r-Roms. On a computer or cartridge platform whose games come in packs, up to 24 archives averaging 20 MB are read inside.
11. **With a source plugin installed, the Marketplace version goes by it alone** (`told` in `editions/stock-record.ts`), as
   before. Its own index answers until a platform's list has come and is not built again. The source plugin names
   each place of a file as a release `at.<how>.<set>/<path>` (`Place` in `editions/stock.ts`). The library takes those as an
   index to look the file up in (`editions/places.ts`), so that it streams, downloads and checks them with the code the full
   plugin uses for its own.
   A place a job could not get the file from is passed by for a while, longer after each failure. A file too
   large to download is only streamed once a job has seen the checksum in archive.org's own record of the item, since a source plugin's
   word is not proof. A file the catalogue has no SHA-1 for is downloaded and checked by its CRC-32 and size. With the Internet Archive off in the library, its places are not used and the source plugin gets the file.
12. **The Internet Archive account is the library's alone, and the library downloads with it for the source plugin.** The
   source plugin has no sign-in. Most of what only members may download the library gets itself, from the places it is told of. Some
   the source plugin has to have in hand, to patch it or to read a pack's list: at most 397 patched games and 263 games of one
   members' TOSEC set, of 99,420 listed (2026-12-31). The owner asked for one login to serve both (2027-01-01).
   - So the library is a source plugin too, for that one plugin (`editions/members.ts`). A request is the id of a release: a page, a range,
     a file, a ZIP's member or a checksum. The library gets it on its own connections in a job, puts it in its cache, and Ether
     copies it over within the machine, so nothing is slower than in the full plugin. The login never leaves the library.
   - In the source plugin only its host's `http` service knows of this (`editions/members-client.ts`): what reads the
     Internet Archive is the full plugin's code, unchanged.
   - An id is signed with a key the library makes and gives Retro Games Sources alone, in the `stock` lookup's `account` field. It can name
     nothing but a download from the Internet Archive. No other plugin can download through the owner's account.
   - Ether runs four preparing jobs of a plugin at once. Four games waiting for the source plugin would hold them all while it waits
     for the library, so a waiting game's job also gets what is asked for (`serveMembers`).
   - The library answers every search with nothing, and declares a category nothing searches (8999). Ether then lists it among
     the owner's indexers; the plugin leaves itself out of its own lists of them.

13. **Retro Games Sources needs the finished Ether that has the change above** (`minEther` in `edition-metadata.mjs`). On an older one its
   lists never arrive, and the library would wait for them instead of searching by itself.

## Consequences

- With the Marketplace version alone, an estimated 61,000 of the 84,000 games that the full plugin can download are found, and
  52,000 without an account (from the file lists, 2026-12-31). A game that only a named set holds needs the source plugin.
- A search can return a set of commercial games. The package neither names nor prefers one.
- A game the source plugin's job gets is held twice for a while, once by each plugin.
- The pair does what the full plugin does, later on a new install: the lists have to be read, compared and copied over first.
- The catalogue is held twice, once by each plugin, since the source plugin works from its games.
- Someone moving from the Marketplace version to the full plugin installs it over the top and keeps their saves. The other
  way needs the full plugin removed first, which nobody needs to do.
- A change to a shared file can bring a refused name into the Marketplace package; the gate says so.
