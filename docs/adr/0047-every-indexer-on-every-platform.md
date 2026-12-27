# ADR-0047: Search every indexer, Usenet and torrent, on every platform

- **Status:** Accepted
- **Date:** 2026-11-27
- **Amends:** [ADR-0044](0044-usenet-and-indexers-as-a-source.md) (built for Wii and Usenet only)
- **Related:** [ADR-0034](0034-debrid-first-for-small-files.md) (debrid-first), `docs/upstream/contract.md`
  (`sources.resolve`), [ether#851](https://github.com/braedonsaunders/ether/issues/851)

## Context

A GameCube game (a 985 MB archive.org zip) answered `503 preparing` for about 25 minutes while
archive.org served it at 620–700 KB/s. Nothing else was asked:

- Minerva holds GameCube only as NKit RVZ, which is not the catalogue's ISO, and TorBox's copy of that
  torrent held another game.
- The indexer search (ADR-0044) ran for Wii alone, kept only Usenet results, and was never offered while
  archive.org's copy was being prepared. The owner's torrent indexer was never used.
- With no category, Ether's Cardigann indexers treat a search as a **film** search and keep film
  categories only (`cardigann/search.go`, `attempts`), so even a search would have found nothing:
  measured, one GameCube title with `NGC` gave 0 results from a torrent indexer through Ether and 7 from its own site.

## Decision

`providers/indexers.ts` (formerly `usenet.ts`) searches the owner's indexers for **every** game, Usenet
and torrent. A game of several files (a CD's tracks, a set's discs) is resolved file by file, each request
naming one part (`partIndex`), so each file is matched on its own exact size and SHA-1; a release's
check and listing are kept six hours and shared by every file (`askOnce`), since Ether allows 20
listings a minute and a 30-track game would otherwise ask each release 30 times:

1. **Search** the catalogue title in the platform's own Newznab category where there is one (Wii, DS,
   PSP, PS3, 3DS, Wii U, Xbox), else with the platform's commonest release tag (`<title> NGC`) in the
   console family (`1000`) or PC family (`4000`). **Always with a category.** The plugin's settings may
   name the indexers to search or skip (`onlyIndexers`, `skipIndexers`); empty is all of them.
2. **Match** a release that carries a platform tag (or comes from the platform's own category), every
   word of the title, a fitting region, and **nothing else** once brackets, the release group, tags,
   regions, languages and years are set aside, so a sequel carrying the title (`Metroid Prime 2 Echoes`)
   is not checked.
3. **Check** in the job, up to four releases a game: a Usenet release must pass `usenet_check` (which also
   reports an earlier failed play) and list a stored member of the catalogue's exact size; a torrent
   must be held by the debrid (`release_files` says `cached`) and list a plain file of that size.
4. **Offer** a checked release `cachedOnly` (a torrent the debrid dropped is skipped, never fetched from
   peers for hours), in one tier with every other copy of the SHA-1, and Ether proves the bytes it serves.
   **Also while archive.org's copy is being prepared**: Ether ignores sources beside `pending`
   (`plugins/pending.go`), so the answer is the checked release instead, and the job already running
   keeps downloading archive.org's copy.
5. A play with a copy ready does not wait on a search; it gets only what a job already found.

## Consequences

- A game the debrid holds, or a complete Usenet release of the exact dump, plays at once instead of
  after archive.org's download.
- **Measured 2026-11-27:** the search for one GameCube game found 7 torrents and 2 Usenet
  releases; the torrents that named the game were turned down because TorBox did not hold them, and the
  Usenet releases were European. So for older consoles the gain depends on what the debrid already holds.
- A release offered while archive.org prepares can still fail at open (a different dump of the same size,
  articles gone since the check). The play then fails until archive.org's copy is ready, rather than
  waiting for it; a failed Usenet play is reported by the next `usenet_check`, a torrent's is not.
- Each play of a game with no copy ready costs one indexer search (Ether caches it), and a job costs up
  to four checks or listings within Ether's limits (`release_files` 20 a minute, `usenet_check`'s daily
  allowance).
- Not built: asking the debrid to fetch an uncached torrent (it needs the owner's "Cached torrents only"
  policy, which a plugin cannot see: [#853](https://github.com/braedonsaunders/ether/issues/853)), and a
  request for a whole game of several files at once (Ether asks for one part at a time).
