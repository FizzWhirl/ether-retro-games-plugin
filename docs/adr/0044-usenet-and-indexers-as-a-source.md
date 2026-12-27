# ADR-0044: The owner's indexers (Usenet and torrent) as a source

- **Status:** Accepted (plan; built in phases)
- **Date:** 2026-11-24
- **Related:** [ADR-0043](0043-adopt-ether-v0.3.20.md) (the pin), [ADR-0034](0034-debrid-first-for-small-files.md),
  [ADR-0042](0042-updates-and-dlc-as-extras.md), `docs/upstream/contract.md` (`sources.resolve`)

## Context

The owner asked for Usenet: later platforms' games (PS3, Wii U, Xbox, PS2, Wii) are often on Usenet
where archive.org and Minerva have little or nothing. Ether already searches the owner's indexers and
streams NZB releases; the plugin has never asked it to.

**What Ether offers a plugin** (v0.3.20, `docs/plugin-kinds.md`):

- `sources.resolve({kind: "indexer_search", query, category, …})` searches every enabled indexer, Usenet
  and torrent alike, with Newznab categories (`console` = 1000; sub-categories 1010 NDS, 1020 PSP,
  1030 Wii, 1040 Xbox, 1050 Xbox 360, 1080 PS3, 1110 3DS, 1130 Wii U, …). On a viewer path it returns
  what has arrived within the route's deadline and leaves the rest filling Ether's search cache; in a
  job it waits up to 30 s. Stalling indexers are skipped. `stream`/`firstResults`/`minResults` tune it.
- A **release source** with `release.nzbUrl` (or a magnet for a torrent indexer's result) is opened by
  Ether: an NZB streamed from the owner's provider, a torrent through the debrid. `release_files`
  lists an NZB's files, archive members included, so the plugin can name the exact file.
- `usenet_check` proves an NZB is complete and streamable (missing volumes, compressed or out-of-order
  RAR sets refused, #701/#726). From a job it needs `permissions.sources: "search+check"` and spends a
  daily allowance the owner sets (default 20 uncached checks a UTC day; cached verdicts free, #735).
- Declared digests are checked against the bytes served, so a release that is not the catalogue's dump
  fails its open and the next source is tried.

## Decision (proposed)

1. **Where:** a provider asked only for games no other source holds, so a release from an indexer is a
   fallback and never slows a game that plays now. First for the later platforms (`ps3`, `wiiu`, `ps2`,
   `wii`, `xbox`, `ngc`, `psp`, `nds`, `3ds`), then wherever a game has no source.
2. **When:** never on a viewer's resolve (five seconds cannot hold a search). The `prepare-item` job, which
   a play with no source already starts, searches (up to 30 s), ranks, checks, and remembers per game;
   the next resolve offers what it found. Maintenance may search ahead for games with no source, within
   the daily check allowance.
3. **Search:** the catalogue title without its tags, in the platform's console sub-category; a second
   search with the title's own No-Intro/Redump name when the first finds nothing.
4. **Ranking:** a release's name must contain the game's title (folded as titles are) and name the
   platform or its sub-category; the region the catalogue names is preferred; a release that names a
   different game in a series is refused (the same rules as the cover matcher, ADR-0042's wording).
   Usenet results are checked (`usenet_check`), torrent results asked of the debrid.
5. **Proven only** (the owner's decision, 2026-11-24). Before anything is offered, `release_files`
   lists the release without downloading it: for an NZB each file's exact size (from PAR2/yEnc,
   `sizeApproximate` when it could not be read) and each RAR member's size and whether it is `stored`
   (`core.ReleaseFile`, `ReleaseMember`). A release is kept only when it holds a stored file whose
   exact size equals the catalogue's dump, and it is offered with that file named and the catalogue's
   SHA-1 declared, which Ether checks against the bytes it serves: a release that is not the dump is
   refused by Ether, never played. A release with no such file is not offered.
6. **Permission:** `permissions.sources` becomes `"search+check"`, which the owner approves once.
7. **First, measure:** a job that searches a sample of games per platform and logs what it finds and how
   many releases match the catalogue's digest, before anything is offered to a player.

## Open questions for the owner

- Spend the daily Usenet check allowance on searching ahead in maintenance, or only on games someone
  tries to play?

## Addendum 2026-11-24: built for Wii, and what it found

- **As built:** the owner's indexers are a source beside the others, not a fallback (`providers/usenet.ts`).
  A viewer's resolve only searches (Ether bounds and caches it) and offers what a job listed, in one
  tier with every other copy of the SHA-1; `prepare-item` checks (`usenet_check`), lists and remembers
  first, before archive.org's download. Listing in a resolve ran past 5 s (Ether reads the archive
  directory from articles). A release is never offered in place of a verified copy being prepared.
  The release carries the search's `candidate`, without which Ether cannot sign the keyless NZB link.
  Where Ether lists no RAR members, a set whose volumes total the disc's size plus up to 3% is taken as
  stored. `permissions.sources` is `"search+check"`, approved by the owner.
- **Downloading, not streaming, changes little:** Argosy and Grout unpack zip and 7z, not RAR, and Ether
  hands a compressed RAR member over as raw volumes. A stored `.7z` inside a RAR (PS2 P2P releases) or
  a bare `.7z` post (DS) would reach the client and unpack there, but cannot be proven by the
  catalogue's SHA-1: not built, under the proven-only rule.
- **Measured on the test instance's provider:** every Wii release tried was incomplete: two
  failed at open (articles missing) and four were refused by `usenet_check` (1 to 32 articles missing,
  `segment_absent_from_nzb`, `articles_missing`). Releases from 2008–2012 are largely gone from this
  provider; a provider with longer or fuller retention may hold them. The source costs nothing when it
  finds nothing: one search a play, and checks within the daily allowance.

## Addendum 2026-11-27: every platform, and torrents

Superseded in part by [ADR-0047](0047-every-indexer-on-every-platform.md): every indexer, Usenet and torrent, is
searched for every game, file by file, always with a category, and a checked release is offered while
archive.org's copy is being prepared.
