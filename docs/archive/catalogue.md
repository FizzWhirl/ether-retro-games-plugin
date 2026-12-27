# Catalogue: where game information comes from

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Every other doc assumes a catalogue exists. This one says where its contents come from.

## Discovery is a query, not a list

The set list a platform is indexed from comes from **archive.org's advancedsearch**, run at
index time (`setQuery`, one query per platform, 100 rows). It used to be the other way
round: a generated table of identifiers was read first and the search was a fallback for
platforms the table did not mention. That made freshness a manual chore — the table is
pinned to a commit, so a set republished or renamed afterwards was invisible until a human
regenerated it.

Measured on a real install after the change, per platform:

| Platform | Result |
| --- | --- |
| Arcade | **23,544 archives from 56 sets** `[search+seed]` |
| Amiga | 9,839 archives from 17 sets `[search]` |
| C64 | 4,034 archives from 9 sets `[search]` |
| Game Boy | 1,901 archives from 4 sets `[search]` |

The arcade figure is the regression proof: the old fallback asked for **ten rows**, so 46 of
those 56 sets could never have been seen.

### The curated list is fetched, not committed

A human-curated directory beats anything this plugin can search for, and the measurement
below is why it cannot simply be dropped: **our query misses about 19% of the sets it
names.** But a generated table pinned to a commit is a list of links in the source tree that
rots the moment a set is republished.

So the list is **read at index time** from the r-Roms megathread's own source pages
(`github.com/r-Roms/r-Roms.github.io`, `src/routes/**/+page.svelte`) by
`sources/megathread.ts`. Each table row carries a title and the download links, so the
identifiers come from the same place a person would read them. Measured against live
upstream:

| Platform | Sets | archive.org | minerva |
| --- | --- | --- | --- |
| PlayStation 2 | **18** | 17 | 1 |
| Arcade | **45** | 22 | 23 |
| Nintendo DS | **12** | 5 | 7 |
| Game Boy Advance | 5 | 1 | 4 |
| Game Boy | 2 | 1 | 1 |
| SNES | 2 | 1 | 1 |

The PlayStation 2 result is the one that matters: **all 17 Redump parts** the query cannot
find, fetched rather than committed.

Two things make the attribution work:

- **`libretroName` is the join key.** The megathread writes `Nintendo - Nintendo
  Entertainment System`; the platform table's display name does not. Matching on the libretro
  name and stripping the qualifiers the megathread appends (`(Headered)`, `(BigEndian)`) is
  what lets a row be attributed without a hand-written alias table.
- **Exact matches only.** Prefix matching maps `Nintendo - Game Boy Advance` onto `Game Boy`,
  which is a confidently wrong console. A missing set is recoverable; a wrong one is not.

Two rules close the gap, both measured rather than guessed:

- **The maker prefix is dropped from both sides**, so `Panasonic - 3DO Interactive
  Multiplayer` meets `3DO Interactive Multiplayer`. Applying it to both sides means it cannot
  make two consoles equal that were not already.
- **A three-entry alias table** for the abbreviations the megathread uses on collection rows:
  `NES Collection` normalises to `nes`, which no amount of normalising turns into `Nintendo
  Entertainment System`. Only two such rows exist in the Nintendo page, and adding a third
  means measuring a page that has one — not guessing at plausible spellings, because a wrong
  entry attributes another console's sets.

Recovered by those two rules: NES went from 2 sets to 3 and N64 from 2 to 3, each gaining the
archive.org fullset it had been losing.

**minerva needs no search only because it publishes none.** Its paths come from the same
pages for every platform with a page mapping; the committed minerva rows remain for platforms
that have none.

## The index is refreshed on a schedule

An index maps a game to an archive.org item, and every entry is a **link** that rots: an item
is republished under a new identifier, a set is de-magnetised, a better copy appears. A stale
index does not fail loudly — it answers "not found" or points at a dead item, which is
indistinguishable from "we do not have this game".

Nothing rebuilt it on a schedule before; only the owner's Index button did, so an install
nobody pressed kept the index it built on day one. The heartbeat now rebuilds a platform's
index once it is older than `COLLECTION_REFRESH_MS` (seven days), one platform per slice.

Two rules worth knowing:

- **Refresh, do not create.** A platform with no index yet is not this phase's work: the
  first one is a search plus a metadata read per set, which belongs in a job. Treating
  "absent" as "stale" made every fresh ingest demand a rebuild on the very next tick.
- **One platform per slice**, because a platform can have seventy sets and the heartbeat has
  seconds.

## How Ether does it

Verified against Ether's source, because the shape is worth copying:

- **Bulk enumerate, then prune.** The catalogue is "a SQLite mirror of a filtered TMDB slice plus on-demand fetches for anything else" (`internal/catalog/catalog.go`). The title list comes from **daily TMDB ID exports**; without an export it falls back to walking `/discover`.
- **Prune at ingest.** A title below the popularity/votes bar is not stored — `exportCandidate` keeps only rows at or above it. The owner's "Hide obscure titles" setting (Off / Some / Most) picks the bar. Titles admitted only by vote count come from a separate `/discover` walk.
- **Rules per library.** Up to 32 exclusion rules per library, each with its own default visibility (`show` or `hide`). Searches relax the discovery-scoped rules so a hidden title stays searchable.
- **A second gate: is it playable?** A title the library holds still is not browsable until a verified release exists (`ReleaseGate`, `console_gate.go`). Trying to add one early fails with "waiting for a playable release".
- **Exclusions explain themselves.** `SearchAllTitles` finds anything, including excluded titles, and reports why: `popularity_floor`, `catalog_rule_named`, and so on.
- **Long tail is search-only.** Anything outside the mirror is fetched on demand and never stored.

Net model: **enumerate a complete external universe cheaply → store a pruned slice → fetch detail on demand → gate visibility on rules *and* playability → say why when something is absent.**

## Why a literal port does not work

Two facts break the correspondence.

**1. IGDB has no free bulk export.** Daily CSV dumps are partner-only: "data dumps are exclusively available to our Data Partners". Everything else pays the API budget: 4 requests/second, 8 concurrent, 500 items per page, 10 queries per multiquery, tokens valid 60 days, and CORS blocked so a backend is mandatory.

**2. IGDB is not the playable universe.** TMDB's "everything" is a reasonable stand-in for "everything that could be watched". IGDB's "everything" includes digital-only and modern titles for which no dump exists and none ever will. Mirroring IGDB literally would produce a catalogue full of entries that can never be served.

For ROMs, the playable universe already exists and it is free: **the DAT**. It enumerates every known dump, with hashes, per platform.

## Proposed model

| Ether concept | Ours |
|---|---|
| TMDB daily ID export = the title list | **DAT** = the title list, per platform |
| TMDB detail fetch = metadata | **IGDB** = metadata and artwork, fetched on demand |
| Popularity/votes bar | Optional, on enriched fields; default off |
| Per-library rules (≤32) | Same idea, over enriched fields |
| Release gate ("waiting for a playable release") | **Availability gate**: not browsable until a provider returns a candidate ([ADR-0004](../adr/0004-catalogue-universe-and-availability.md)) |
| Exclusion reasons | Same, with the same reason codes |
| Long tail fetched by search | IGDB search for titles missing from the DAT, never stored |

Concretely:

1. **Ingest a DAT** ([dat.md](dat.md)). It yields platform, canonical title, region, revision, size, hashes. This is the shelf — the universe, and the only one.
2. **Enrich from IGDB.** Match each record to an IGDB game; pull cover, summary, genres, release date, players, rating, franchise.
3. **Prune** with owner rules over enriched fields, and optionally a rating floor ([filters.md](filters.md)).
4. **Gate** on availability: an item is browsable once a provider returns a **candidate** — a declared path to matching bytes. Bytes are verified at resolution, not before browsing.
5. **Explain** every exclusion.

Steps 1 and 4 are where this design is honest rather than optimistic: the universe is the DAT, not everything IGDB knows, and the catalogue never claims a game is playable when no path to it exists.

## Metadata sources

IGDB is the default because it has the field coverage the client needs, but it should be a swappable *metadata provider*, not a hard dependency — Ether itself keeps a metadata-provider registry.

| Source | Access | Notes |
|---|---|---|
| **IGDB** | Twitch client ID + secret, free non-commercial | 4 req/s, 500/page, 60-day tokens. FAQ explicitly permits and encourages local caching. Commercial use needs a partnership and attribution. |
| **ScreenScraper** | Developer credentials | Hash-based lookup, built for ROM libraries. The best identity match; heavier integration. |
| **TheGamesDB** | API key | Smaller coverage, useful fallback. |
| **MobyGames / LaunchBox / GiantBomb / RAWG** | Keyed, various terms | Alternative enrichment; none is a superset. |
| **Hasheous** | Public hash lookup | Maps a ROM hash to game metadata. The strongest join between DAT and any metadata source. |

Two providers minimum in practice: one for identity-by-hash (ScreenScraper or Hasheous) and one for breadth (IGDB). Fields should record which provider supplied them, so a reviewer can tell a verified title from an enriched guess.

## Matching a DAT record to IGDB

Same discipline as [matching.md](matching.md): identity first.

- **By hash** where a provider supports it (Hasheous, ScreenScraper). This is the only path that may attach metadata automatically.
- **By title + platform + year** otherwise, conservatively: exact normalized title ([titles.md](titles.md)), platform mapped through a curated table, year within ±1. Ambiguity leaves the record unenriched rather than guessing.
- **Platform mapping is data, not code.** IGDB platform IDs, DAT platform names, and RomM/Grout slugs are three vocabularies; the translation belongs in a checked table, and a missing mapping is reported, not guessed.

An unenriched record is still a valid catalogue item: it has a title, a platform, and a size. It just shows no art and is excluded from metadata-based filters.

## What the dump already answers

Measured on the live Hasheous Game Boy dump (2026-11-13): 3,115 games, each a
JSON file whose `Metadata` array names the same game in other databases.

```json
"Metadata": [
  {"Source": "IGDB", "Id": "7746", "Status": "Mapped",
   "Link": "https://www.igdb.com/games/aerostar"},
  {"Source": "TheGamesDb", "Id": "18277", "Status": "Mapped"},
  {"Source": "RetroAchievements", "Id": "3623", "Status": "Mapped"},
  {"Source": "GiantBomb", "Id": "1554", "Status": "Mapped"}
]
```

So the **join key arrives with the catalogue**: no title matching is needed to
find a game's IGDB id, which removes the cautious ±1-year heuristic from the
happy path. Coverage across those 3,115 games:

| Source | Games | Share |
|---|---|---|
| IGDB | 1,504 | 48% |
| TheGamesDb | 1,045 | 33% |
| SteamGridDb | 816 | 26% |
| RetroAchievements | 803 | 25% |
| LaunchBox | 706 | 22% |
| GiantBomb | 656 | 21% |
| Wikipedia | 441 | 14% |
| ScreenScraper | 194 | 6% |

`SignatureDataObjects[].Year` also arrives with the record: present for **84%**
of those games. `Country` is already consumed for region disambiguation
(hasheous.py).

What the dump does **not** carry is the fields themselves: no genre, publisher,
player count, description, or artwork. The text fields cost one request per game
against whichever API the id names — for Game Boy alone that is 1,504 IGDB calls,
around 6 minutes at 4 req/s. Artwork is the exception and is much cheaper than
that: see [metadata-sources.md](metadata-sources.md), which measures a source
that needs no credentials and one request per platform rather than per game.

libretro's `metadat/` tree is the free alternative and was checked rather than
assumed: it adds `releaseyear`, `releasemonth`, `releaseday`, and `serial` on top
of `dat/`, and nothing else. Text fields, no artwork, no genre.

Two consequences:

- **The catalogue is complete at setup; the extras are not.** A game is
  browsable with a name, platform, region, size, and (usually) a year. Art is the
  visible absence — `has_cover: false` until something fills it.
- **Enrichment is a per-game job, not a per-platform one.** The ids make it
  resumable and cacheable: fetch when a detail view opens, keep forever. That is
  also what IGDB's terms prefer, and it never blocks a browse.

## Sync and budget

- **DAT ingest** is cheap and local: a file, parsed once per revision.
- **IGDB enrichment** is the expensive part, and the dump's ids are what make it
  affordable: a Game Boy detail fetch is 1,504 calls, not 3,115 title searches.
  At 4 req/s that is ~6 minutes for a platform, done lazily per game rather than
  as a setup-time sweep.
- **Cache aggressively.** IGDB's FAQ says storing and serving the data locally is preferred, and that cached data may be kept after a partnership ends. Enrichment is written to the catalogue store, never re-fetched per request.
- **Refresh on demand**, not on a timer: re-enrich an item when it is opened and its metadata is older than a threshold.
- **Failure keeps the last good value.** A provider outage never blanks a catalogue or blocks browsing.
- **Token lifecycle**: 60-day access tokens, maximum 25 active. Refresh ahead of expiry, and never create a token per request.

## The metadata gate

A DAT enumerates every known dump, and "every known dump" includes things no
games database describes. Measured on a real PlayStation Portable ingest: **93% of
67,719 entries had neither a description nor box art**, because No-Intro's PSP set
is DLC-heavy — 9,060 records sit under one costume's name.

Showing those is worse than hiding them, for the same reason the availability gate
hides unservable bytes: a viewer cannot tell "Buzz! Quiz World - Sci-Fi Movies
Pack" apart from a game that will not load, so a library of undecorated entries
teaches them the list is unreliable.

So a title must have **at least 2 of 5 fields** — cover, summary, genre, year,
developer — to be listed. Measured on 87,506 real entries:

| Threshold | Kept | Note |
|---|---|---|
| 0 (off) | 87,506 (100%) | |
| 1 field | 19,407 (22%) | a bare year is not enough |
| **2 fields** | **16,951 (19%)** | what ships |
| 3 fields | 16,815 (19%) | no real gain |
| 5 fields | 11,047 (12%) | drops games that have everything but art |

Per platform at 2 fields, normal consoles keep **51–79%** of their catalogue — GB
68%, N64 79%, PSX 76%, NES 51%. PSP keeps 6%, which is the correct answer: those
entries are costume DLC.

Region and file size are deliberately **not** counted. Every DAT record has them,
so including them would measure the DAT rather than whether a human could
recognise the game.

The gate refuses to act when no enrichment has run, because an unmeasured
catalogue scores every item zero and hiding on that basis would empty the library
— the same mistake the availability gate made on a fresh install.

The metadata gate is `hide` (the default), `badge` or `off`, set as
`catalogue.metadataGate` in the plugin's settings.

### Not a game at all

Some of a DAT is tool software, and the gate happens to catch nearly all of it on
its own: measured on the Commodore 128, a platform whose DAT is almost entirely
diagnostics and CP/M images, **4 of 50 entries survive at two fields** — and those
four are the games.

Where evidence exists, the exclusion is explicit. A dump declares its own
`categories`, and `is_game()` reads them: `Games` or `Homebrew` is a game,
`Applications`, `Audio`, `Firmware` and friends are not. The rule is
evidence-only — `None` means *no category recorded*, which most DAT records are, and
that must never be read as "not a game". A dump claiming both `Applications` and
`Games` counts as a game, because wrongly hiding something playable is the worse
mistake.

It is applied on the by-hash route, where an identification happens anyway; the
listing relies on the gate.

## Filtering

Mirroring Ether's saved-filter concept, the filters that matter for a retro library:

| Filter | Source |
|---|---|
| Platform | DAT |
| Region / revision | DAT |
| Genre, theme, franchise | IGDB (enriched) |
| Release year | IGDB (enriched), DAT fallback |
| Players / co-op | IGDB (enriched) |
| Rating floor | IGDB user rating |
| Availability | Verified source exists |
| Has enough metadata to recognise | The metadata gate above |
| Installed | Local state, when local files exist |

Availability and region are the two that a media-shaped filter set lacks, and both are the ones a retro user reaches for first.

## Licensing and attribution

- The plugin ships no metadata. Operators supply provider credentials.
- IGDB's non-commercial terms require nothing beyond normal use; a commercial deployment is expected to attribute IGDB. Attribution belongs in the setup wizard and the README, not buried.
- Provider terms differ in whether metadata may be redistributed. Caching for local display is what IGDB explicitly prefers; republishing a derived database is a different question and is not assumed here.

## Open questions

- **How much does IGDB actually cover for 8/16-bit titles?** Coverage of obscure regional releases is unmeasured. It no longer decides the universe, but it decides how good enrichment looks, and it is the trigger for adding a second provider.
- **Which platforms have no maintained DAT?** That, not IGDB coverage, is the measured gap that would justify a second identity source. Reported as `platform_unmapped` until then ([platforms.md](platforms.md)).
- **Repo-wide re-enrichment cadence.** IGDB's token and rate limits are known; the sync schedule that fits them is not yet chosen.

Settled in [ADR-0004](../adr/0004-catalogue-universe-and-availability.md): the universe is the DAT (no IGDB-only titles), and the gate opens on a candidate rather than on verified bytes.

## Further reading

- [dat.md](dat.md) — the universe this catalogue enumerates.
- [filters.md](filters.md) — where the owner's filters live in Ether's UI.
- [platforms.md](platforms.md) — mapping and the unmatched-platform outcomes.
- [titles.md](titles.md) — how a DAT title is parsed before matching.
- [interfaces.md](interfaces.md) — the catalogue fields and hydration cache.
- [matching.md](matching.md) — the identity rules enrichment reuses.
- [metadata-sources.md](metadata-sources.md) — what is free, what needs
  credentials, and what RomM itself scrapes.
