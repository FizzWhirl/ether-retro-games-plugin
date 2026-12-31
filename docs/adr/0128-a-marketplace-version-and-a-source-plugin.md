# ADR-0128: A Marketplace version and a source plugin, built from one source

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related:** [ADR-0009](0009-hosted-only.md); [ADR-0044](0044-usenet-and-indexers-as-a-source.md);
  [ADR-0112](0112-what-an-upgrade-keeps-from-v1.md); `hosted/scripts/editions.mjs`, `scripts/edition-metadata.mjs`,
  `scripts/check-editions.mjs`, `hosted/src/editions/`, `hosted/src/intake/source-plugins.ts`, `hosted/src/intake/offered.ts`

## Context

Ether's Marketplace does not list a plugin that holds the built-in sources. It does list one that asks whichever source plugins
the owner installed, and that listing may link to ours, saying that it is installed from its own page.

On Ether v0.4.2 a source plugin answers a category search with releases, and opens each as an address Ether reads. It cannot
hand over a file it downloaded or patched itself, and no job of its own runs for a release. braedonsaunders/ether#2158 adds
both, and lets the library copy a release's file into its own cache. The two plugins need it.

## Decision

1. **Three packages from one source.** The full plugin works as it did. The *Marketplace version* is the same
   library without the built-in sources. *Retro Games Sources* is a source plugin holding only the finding of copies.
2. **What an edition leaves out is marked in the source** (`@full-only`, `@marketplace`) or replaced whole when the bundle is
   built (`absent` in `editions/marketplace.mjs`). `check-editions.mjs` reads the packed files and refuses a Marketplace
   package that names a refused source, host, setting or BIOS file.
3. **The library asks by checksum.** One search of category 1000 with a `rom` lookup carries the platform, title, file name,
   size, CRC-32 and SHA-1s. Any source plugin may answer it. The library declares the catalogue's checksums on every copy,
   so Ether refuses a wrong file whoever offered it. The full plugin also serves a copy it found by name when none has a known
   checksum; a source plugin says so of such a copy, and then nothing is declared and History names it as matched by name. Only the source plugins are asked, by
   their ids: the owner's other indexers match a name, and their answers would crowd out a source plugin's.
4. **The source plugin points at copies that open where they are when there are any:** a torrent the owner's debrid service
   holds, a plain file, or a ZIP or 7z holding one of up to 128 MiB. Ether unpacks and checks an archived file before a play
   starts, within 30 s, so a larger one is not offered. **Otherwise it offers one release that stands for the file**, and its
   job gets the file as the full plugin's own job does: taken out of a large archive, patched, or found in Sony's store
   (`editions/prepared.ts`). A copy that did not open in time is passed by, and the job copies it instead.
5. **The Marketplace version is numbered 0.x where the full plugin is 1.x.** Both have one id, so that saves and settings
   carry over. Ether offers a Marketplace version to anyone holding a lower one of that id, even if they installed theirs from
   a file, and that would take the built-in sources away from the full plugin's users. Ether also refuses to install a lower
   version over a higher one, so it cannot be done by hand either.
6. **The two are published in a release of their own**, `marketplace-v<version>`, never marked latest. Ether installs and
   updates a plugin added by its GitHub link from the first package in the latest release, which has to be the full one. The newest source plugin is
   also always at one address, in the release `sources`. The Marketplace version's setup has a step of its own that links
   to the source plugin's page, where the address is, since most games need it; the Marketplace asked for the page and not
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
   - The library addresses such a file as `copy:<set>/<path>`, which its `BlobStore` turns into a fetch from the source
     plugin's release `copy.<set>/<path>`. The source plugin gets one only for a set that a stock names, and signs in
     itself. It downloads the file first and the library then copies it: Ether reads a release's address on one connection, and
     archive.org gave a CHD 2.3 MB/s on one and over 10 MB/s on six (2026-12-30). It drops the file a day later.
   - Updates and DLC: the source plugin reads the sets' file lists; the library asks its own debrid service and matches the names.
   - Until a platform's text has come, its games are listed as the catalogue has them.

10. **The Internet Archive stays in the source plugin.** A version that searched it without naming any item was built and tried on
   2026-12-31. Ether's maintainer turned it down for the Marketplace the same day: such a search would
   mostly find the commercial sets that were left out. In the source plugin, with the owner's own account, it is welcome.

## Consequences

- With the Marketplace version alone, only TIC-80 games and what the owner's own indexers hold can be downloaded.
- A game whose files come through the library's cache is held twice for a while, once by each plugin.
- The pair does what the full plugin does, later on a new install: the lists have to be read, compared and copied over first.
- The catalogue is held twice, once by each plugin, since the source plugin works from its games.
- Someone moving from the Marketplace version to the full plugin installs it over the top and keeps their saves. The other
  way needs the full plugin removed first, which nobody needs to do.
- A change to a shared file can bring a refused name into the Marketplace package; the gate says so.
