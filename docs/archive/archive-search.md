# Searching Internet Archive for ROMs

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

How to query `advancedsearch.php` so that the top of the result list is actual ROM
content, and how to enumerate the service. Everything here is measured against the
live service on **2026-11-13/14**; the section at the end says how to reproduce it.

The rule that shapes all of it: **an item count is not a result.** `numFound` for a
bare game title runs to the thousands and the top ten are usually movies, magazine
scans and YouTube mirrors. The metric used throughout is *direct ROM files behind
the top items* — the files `verification.rom_files()` would serve with no extractor.

## What was measured

| Study | Sample |
|---|---|
| Protocol comparison | 12 platforms × top 10 items × 5 query shapes |
| Ranking, sets | same 12 platforms, 3 sort orders |
| Ranking, games | 50 titles (30 plus a 20-title holdout) × 3 sorts |
| Optical handling | 14 titles across PSX, PS2, PSP, Dreamcast, Saturn, 3DO |
| Wrapper exclusion | 15 platforms × top 10; 30 titles |
| Misses | 30 titles, top-8 classified file by file |
| Enumeration | 3 queries, page sizes 100–20,000, threshold bisected |

## Findings

### 1. `subject:no-intro` is a dead gate, and the provider was built on it

| Query | `numFound` |
|---|---|
| `subject:no-intro` | 748 |
| `mediatype:software AND subject:no-intro` | 502 |
| `collection:softwarecapsules_consoles AND subject:no-intro` | 86 |
| `mediatype:software AND subject:no-intro AND title:("<SNES game 1>")` | **0** |
| `mediatype:software AND subject:no-intro AND title:("<SNES game 2>")` | **0** |

A subject is a hard AND over 86–748 items. Summed over the twelve platforms,
`title:("X")` alone matched 43,873 items; adding the subject left 116, and adding
the collection left **9**. Six of eight sampled game titles returned nothing at all.

### 2. The no-intro and tosec families are wrappers

Top 20 items by downloads, every file classified:

| Query | items with a direct ROM | direct ROM files |
|---|---|---|
| `subject:no-intro` | 0 / 20 | 0 |
| `subject:tosec` | 0 / 20 | 0 |
| `subject:redump` | 8 / 20 | **11,856** |
| `collection:softwarecapsules_consoles` | 6 / 20 | 4,517 |

Both DAT-authority families store one `.7z`/`.zip` per game, which `resolve`
refuses by design. The volume is in Redump and the "software capsules" uploads,
where the image *is* the file (`chd_psx_example` alone carries 2,057 `.chd`). The
subject does not predict which family an item belongs to; its file list does.

### 3. `mediatype:software` is the filter that pays; widening it is a mistake

| Query | `numFound` |
|---|---|
| `"<SNES game 1>"` | 2,342 |
| `title:("<SNES game 1>")` | 1,014 |
| `mediatype:software AND title:("<SNES game 1>")` | 238 |
| `mediatype:(software OR data) AND title:("<SNES game 1>")` | 384 |

Unfiltered, the top eight results for a game title were **0/8** ROMs — books, wiki
dumps, OGG rips, a Thingiverse model. Widening to `(software OR data)` *cost*
recall rather than adding it: over 12 titles it found the game in 6 of 12 top-8
lists against 9 of 12 for `software` alone. Adding
`-mediatype:(movies OR texts OR audio OR image OR web)` recovered only 7.
`software` alone is the best.

### 4. Token AND beats a phrase

| Query | `numFound` |
|---|---|
| `title:("Nintendo DS")` | 1,627 |
| `title:(nintendo AND ds)` | **1,732** |
| `title:("<three-word title>")` | 1,014 |
| `title:(<the same three words>)` | **1,466** |

A phrase needs adjacency, so it misses `Nintendo - Nintendo DS (<date>)` and
a numbered sequel. Quoting costs 6–45% of the recall and buys nothing, because
the list is ranked anyway. Term-level fuzzy matching (`word~1 word~1 word~1`) adds
only 1,466 → 1,498, and the phrase form `"…"~1` is a hard error.

Diacritics fold at the analyser: `Pokémon` and `Pokemon` both match 27,141 items,
while a mismatched `pok mon` matches none. **A client must strip accents before
splitting on punctuation**, or it will produce that second form.

### 5. Scoping a game query to its platform destroys recall

| Query | titles found in top 20 | items described before the hit |
|---|---|---|
| `title:(<game>)` | **10 / 10** | 63 |
| `title:(<game>) AND title:(playstation)` | 3 / 10 | 8 |

One PlayStation RPG goes from 144 items to 1, a PlayStation 2 one from 97 to 0, and
a GBA game from 26 to 0. The item a ROM lives in rarely names the console.
The platform belongs in the *format* decision and in set discovery, not in a game
title clause. Correctness was never at risk: the DAT checksum decides.

### 6. Ranking, set discovery: size, not relevance

Top ten items per platform, twelve platforms, `mediatype:software`:

| Sort | sets ≥10 ROMs | direct ROM files |
|---|---|---|
| relevance (default) | 8 / 120 | 3,533 |
| `downloads desc` | 30 / 120 | 20,074 |
| `item_size desc` | **36 / 120** | **45,514** |

A set is big. Relevance ranks by text match, and text match prefers a well-described
video over a 3,000-file collection. A second run on the following day gave 24 and 37
instead of 30 and 36, which is why the ordering is the finding and the number is not.

### 7. Ranking, game lookups: relevance, because nothing else replicates

50 titles in two independent samples, counting the first item that actually holds
the game — a file whose name matches the title, of the platform's own extensions:

| Sort | top 1 | top 2 | top 4 | top 8 | described before hit | missed |
|---|---|---|---|---|---|---|
| relevance | 8 | 12 | 24 | **32** | 77 | 18 |
| `downloads desc` | 7 | 13 | 21 | **33** | 91 | 17 |
| `week desc` | 10 | **21** | 26 | 31 | **49** | 19 |

`item_size` is clearly wrong here: in a 12-title pilot it found 6 of 12 in the top
eight against 8 under relevance, and described ten times as many items.
`files_count` described 30× as many for no coverage gain.

`week desc` puts more games in the top two, 21 against 12, and that direction held
in each sample separately. It is not used, for two reasons: it found **no more games
overall** (31 top-8 against 32, 19 missed against 18), and `week` is a rolling
seven-day download window, so its ranking cannot be reproduced or audited later.
Relevance is retained. The finding is that on this service the ranking choice is
worth an early hit, not a recovered title.

### 8. Excluding items that are themselves archives is the largest single win

An item whose own `format` is an archive keeps its content inside the archive, and
`resolve` refuses those. Excluding them from the query removes work that could never
have paid off.

| | sets ≥10 ROMs | direct ROM files |
|---|---|---|
| `title:(<platform>)` + size sort | 41 / 150 | 55,456 |
| plus `-format:(7z OR zip OR rar)` | **101 / 150** | **91,185** |

Over 15 platforms every one improved or held: NDS 5 → 10, PS2 8 → 10, Saturn 1 → 10,
NES 0 → 4, Dreamcast 2 → 9, Game Boy Color 4 → 8.

The game path gains too, if less dramatically: over 30 titles, top-8 hits rose from
20 to 23 and misses fell from 10 to 7, while describing 48 items in total.

`tar` and `gzip` are indexed formats as well, but only the three measured terms are
shipped — excluding the other two was not measured.

### 9. A platform name is not a unique key; siblings must be excluded

`title:(game boy)` matches Game Boy Advance and Game Boy Color items, so a Game Boy
query was answered entirely with GBA sets and found **0 of 10** usable. Excluding
each sibling's full name as a title term fixed it: 2 of 10, and 3,755 Game Boy
files. PlayStation went from returning PS2 and PSP sets to returning PS1 CHD sets
with 3,429 and 2,609 own-platform files at ranks 1–2, and its own usable file count
rose from 6,812 to 11,840.

The rule is derived, not hard-coded: any platform whose display name extends this
one's, with the extension taken as title terms.

Variant spellings still leak — `Game Boy Advanced`, `GBA`, `3DS` appear in titles
that hold no Game Boy file. Adding those as extra exclusions moved Game Boy from 2
usable sets to 3 and 3,755 files to 4,300; that is not implemented, because a
maintained list of per-platform slang is not worth the upkeep for one system.

### 10. `format:` is an optical-only lever, and only three terms exist

Indexed item-level formats, `mediatype:software`:

| Term | Items | Term | Items |
|---|---|---|---|
| `iso` | 180,310 | `chd`, `pbp`, `mdf`, `mds` | **0** |
| `cue` | 24,738 | `gdi`, `cdi`, `cso`, `ccd` | **0** |
| `bin` | 45 | `toc`, `nrg` | **0** |

Direct cartridge ROMs are stored as `format: unknown`, so the clause is useless
there: `title:("<SNES game 1>") AND format:(sfc OR smc)` returns **0** items, and
`format:unknown` alone matches 4.9M items and reintroduces the video noise.

On optical platforms, over 14 titles:

| Query | titles found in top 8 | mean rank |
|---|---|---|
| plain | 10 / 14 | 3.70 |
| `AND format:(iso OR cue OR bin)` | **12 / 14** | **2.17** |

A separate test on the same 14 titles counted *items that hold a disc image* rather
than the right game: 1–3 of the top 8 unfiltered, 5–8 of 8 filtered, at every
optical platform tried (PSX, PS2, PSP, Dreamcast, Saturn, 3DO).

The filter is also much cheaper: at the resolver's limit of 20 it described 8 items
in total across the 14 titles before reaching a disc image, against 85 unfiltered.
But it is not *strictly* better — the two titles it lost
had only 2–4 format-matching items each, and the item holding the
game was not among them. Interleaving the filtered and unfiltered lists recovers
them:

| Strategy (limit 20) | titles found | items described before hit |
|---|---|---|
| unfiltered | 13 / 14 | 85 |
| format-filtered | 12 / 14 | **8** |
| **filtered and unfiltered, interleaved** | **13 / 14** | **23** |

That is what the provider sends for an optical title: two requests, alternating,
de-duplicated, truncated to the limit.

### 11. Why a game lookup misses: 63 / 30 / 7

30 titles, top eight by relevance, every candidate item classified by what it holds:

| Outcome | Titles |
|---|---|
| a directly servable ROM of the game | 19 (63%) |
| the game **only inside** an archive | 9 (30%) |
| nothing | 2 (7%) |

So a same-file-bytes design tops out at 63% on this service. The middle 30% is not a
search problem — the file the client needs exists on the item in no other form — and
no query shape recovers it. It is reachable by reading one member out of the archive,
which `providers.extract` now does: see [providers.md](providers.md) and
[content-serving.md](content-serving.md). On 13 real genesis records whose archive
was in a wrapper-only set, 12 verified byte-for-byte against the DAT and 1 was
refused because the set held a different regional revision.

The remaining 7% is absent from the service, and nothing on this side changes that.

**A third route exists for the middle 30%, and it is a transport choice rather than a
search one.** Every item on this service is also a torrent, and its infohash is
usually in `/metadata/{identifier}` as a `btih` field — 31 of 40 sampled items across
eight platforms carried one. If a debrid account has that item cached, the provider
can serve one file out of it, which is an alternative to a range fetch from
archive.org.

It does not change discovery. `/metadata` already lists every file with a SHA-1 — and
it is *strictly richer* than the torrent, which omits the hash on 313 of
a No-Intro item's 2,776 entries. So the order is: read metadata, match the DAT by hash,
and only then ask whether the `btih` is cached, to decide how to fetch. Measured,
unverified against a debrid account, and covered in
[debrid-usenet.md](debrid-usenet.md#torrent-level-access-what-the-platform-gives-you).

### 12. A set item is a per-platform index, and `describe` already reads it

`/metadata/{identifier}` lists **every file in an item with its SHA-1, CRC32 and
size**. That makes a bulk set something better than a candidate: it is a hash index
of hundreds or thousands of ROMs, readable in one request.

Measured against the ingested DAT, using only `search(platform_slug=…)` at limit 6
followed by `describe()` on each hit — no per-game search, no download:

| Platform | DAT source | Resolved | Of | Calls | Files read | Time |
|---|---|---|---|---|---|---|
| GBA | `mamedev/mame` | 2,995 | 3,041 (**98.5%**) | 6 | 13,809 | 10.2 s |
| GB | `mamedev/mame` | 1,717 | 1,743 (**98.5%**) | 6 | 5,408 | 6.8 s |
| SNES | `mamedev/mame` | 3,183 | 4,214 (**75.5%**) | 6 | 7,362 | 7.9 s |
| NDS | Hasheous NoIntros | 2,210 | 17,178 (12.9%) | 6 | 4,638 | 7.2 s |
| PS2 | Hasheous Redump | 831 | 15,117 (5.5%) | 6 | 5,141 | 7.9 s |
| PSP | Hasheous NoIntros | 19 | 67,730 (0.0%) | 6 | 2,850 | 10.4 s |

**10,955 DAT records resolved in 36 metadata calls and about 52 seconds**, every one
of them decided by `sha1` agreement rather than by name. That is a different order of
efficiency from per-game search, where finding 32 of 50 titles took 2–3 requests per
game and produced a *hypothesis* rather than a hash match.

Three things explain the spread, and together they give the rule:

- **The stored file must be byte-identical to the DAT subject.** Raw cartridge dumps
  (`.gba`, `.gb`, `.sfc`, `.nds`) are exactly the files a DAT describes, so they match
  at 75–98%.
- **Re-encoding breaks identity.** Every PSP set on this service stores `.chd`, and a
  CHD is a re-compressed disc; its SHA-1 is not the Redump ISO's, so PSP resolves
  nothing. The same reason explains PS2's 5.5%: most of its sets are archives.
- **A partial set gives partial coverage.** NDS resolves 2,210 because the sets are
  1G1R subsets and Redump/No-Intro partitions, not because matching failed. More
  items would mean more coverage; six was the sample.

So the practical strategy is not "search per game" but **sweep then fall back**:

1. For each platform, take the top handful of set candidates.
2. `describe()` them — one request each — and index every SHA-1 into the availability
   store. `record_item` already does this, so the existing pipeline already benefits.
3. A game the sweep resolved needs no search at all; it resolves from the index.
4. Only the residue falls back to per-game search, and then to extraction.

Two caveats worth stating. The DAT source decides the ceiling more than the search
does — `snes`/`nes`/`gb`/`gba` are ingested from `mamedev/mame` rather than
No-Intro, and they still match because a MAME DAT carries the real file's SHA-1, but
`psx` from the same source does not, because MAME's PSX records describe chip dumps
rather than disc images. And a sweep spends the platform's whole candidate budget
whether or not the items are good, so it is a batch operation rather than something
to run per request.

### 13. Enumeration limits

| Mechanism | Behaviour |
|---|---|
| `advancedsearch.php`, `rows` | 10,000 accepted; 10,001 clamped to 10,000; 20,000 returns no `response` block |
| `advancedsearch.php`, `page=100` | works (start 9,900) |
| `advancedsearch.php`, `start=10000` | **HTTP 507** |
| `advancedsearch.php` + `sort[]` + `page` | works, no overlap between pages, `numFound` unchanged by sort |
| `scrape`, `count ≤ 250` | **the query is ignored** — see below |
| `scrape`, `count ≥ 251` | honours `q`, cursor advances |
| `scrape`, `count=20000` | HTTP 400 |
| `scrape`, `count=10000` | 17,930 identifiers in two requests, matching `numFound` exactly |

The page-size floor is exactly **251**, bisected on three different queries and
stable on fresh repeat requests: `count=250` never advances, `count=251` always
does. Below it the endpoint is not merely useless, it is wrong:

- `subject:tosec` has 184 items; at `count=250` a run returned **250 items**, and
  every sampled identifier was absent from the query it was asked for.
- A query matching **zero** items (`identifier:zzz-nothing-matches-this-ever`)
  returned **250 items with `total=748`**.
- Ten fresh repeats later, both requests returned **nothing at all**.

So `count ≤ 250` is either empty or an unrelated stream, and the `total` it reports
is not the query's. Use `count=10000`.

Partitioning `advancedsearch` works, but only on `addeddate`, which every item has:
yearly partitions summed to exactly 17,930. `year:` covered 4,104 of 17,930, because
most items never declare one.

### 14. `fl[]` perturbs the last slot of a page

Requesting `fl[]=identifier` alone versus `identifier` plus `title` changed one item
at rank 8, deterministically, on three interleaved repeats: `example-snes-game.-7z_202611`
appeared only in the first, `example-snes-game_202505` only in the second. The
ordering was otherwise identical. Both the provider and the probe request `title` as
well, so this is only a caution: a comparison that reads a page boundary can differ
by one item for reasons that have nothing to do with the query.

## The recipe

Each clause was added because it measured better than leaving it out. Twelve
platforms, top ten items per platform, same day:

| Query | sets ≥10 ROMs | direct ROM files |
|---|---|---|
| `mediatype:software AND subject:no-intro AND title:("X")`, downloads | 13 / 120 | 12,773 |
| `mediatype:software AND title:(x)`, downloads | 24 / 120 | 21,191 |
| …ranked by `item_size desc` | 37 / 120 | 48,822 |
| …`AND -format:(7z OR zip OR rar)` | 87 / 120 | 73,178 |
| …`AND -title:(<sibling names>)` — **shipped** | **86 / 120** | **81,967** |

The sibling clause trades one counted set for 8,789 more usable files: it removes
wrong-platform sets that the extension test was scoring in their favour.

**Platform set discovery** — what yields ROMs in volume:

```
q      = mediatype:software
         AND title:(<display name tokens>)
         AND -format:(7z OR zip OR rar)
         AND -title:(<each sibling platform's name>)
sort[] = item_size desc
```

- Map the slug to its display name first: `title:("nds")` matches nothing,
  `title:(nintendo ds)` matches 353.
- Exclude siblings whose names extend this one, or Game Boy is answered with GBA.
- Exclude archive-format items, or half the list is unservable by construction.

**Game lookup** — one request per cartridge platform, two per optical:

```
q = mediatype:software AND title:(<game tokens>) AND -format:(7z OR zip OR rar)

# optical platforms only, issued before the line above and interleaved with it:
q = mediatype:software AND title:(<game tokens>)
    AND format:(iso OR cue OR bin) AND -format:(7z OR zip OR rar)
```

- Never AND the platform's name into a game query.
- No `sort[]`: relevance. Nothing else replicated a coverage gain.
- Accept that 30% of the time the only copy is inside an archive that cannot be
  served yet.

**Bulk enumeration:** `services/search/v1/scrape?q=…&count=10000`, following
`cursor` until absent. Never use `advancedsearch` past result 10,000, and never use
scrape with a page size of 250 or less.

## Reproducing

`scripts/probe_archive.py` runs the protocol table against the live service and
prints both the per-protocol totals and the per-platform breakdown. It downloads
nothing: it calls `advancedsearch.php` and `metadata/{identifier}`, classifies each
file through `verification.is_archive`, and counts what is left. The `shipped`
protocol is exactly the query the provider sends.

```
python3 scripts/probe_archive.py                          # every protocol, twelve platforms
python3 scripts/probe_archive.py --platforms gb,nds --top 20
python3 scripts/probe_archive.py --protocols direct-only,shipped
```

The numbers move: sets are added, renamed and deleted, and `item_size` ranking is
sensitive to whatever large unrelated item was uploaded most recently. Treat the
ordering of the protocols as the finding and the absolute figures as a reading from
one day.
