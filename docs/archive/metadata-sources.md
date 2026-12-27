# Metadata sources: what is actually free

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The catalogue starts with nothing but DAT facts — a name, a platform, a region, a
size, a hash. This doc is about filling in the rest: box art, year, genre,
publisher, players, description.

The short version: **box art is free in bulk and needs no credentials. The text
fields are not.**

## What RomM uses

Measured from the source of the app whose API this plugin emulates
(`rommapp/romm`, `backend/handler/metadata/` and `backend/adapters/services/`):

| Handler | Source | Kind |
|---|---|---|
| `igdb` | IGDB | text + art, 4 req/s, Twitch OAuth |
| `moby` | MobyGames | text, paid tiers |
| `ss` | ScreenScraper | art + text, dev credentials + user account |
| `sgdb` | SteamGridDB | art only, API key |
| `ra` | RetroAchievements | art + achievements, API key |
| `launchbox` | LaunchBox Games Database | text + art |
| `tgdb` | TheGamesDB | art + text, API key |
| `hasheous` | Hasheous | hash → identity |
| `libretro` | libretro-thumbnails | **art only, no key, no rate limit** |
| `gamelist` | local EmulationStation XML | local |
| `steam`, `hltb`, `playmatch`, `upc` | Steam, HowLongToBeat, Playmatch, UPC | niche |
| `csdb`, `demozoo`, `pouet`, `flashpoint` | C64 / demoscene / Flash | niche |

That list is the canon: it is what a mature RomM deployment scrapes from, and it
is the same set every other retro frontend converges on. ScreenScraper is the
default for Batocera, RetroPie, and ES-DE; IGDB is the default for text.

There is no TMDB here. TMDB works because every film is one row in one database
with one canonical id. Retro has no such registry — which is exactly why the DAT
exists, and why the DAT, not a metadata API, is the universe.

## What is built today

| Source | Kind | Cost | What it supplies |
|---|---|---|---|
| **DATs** ([dat-sources.md](dat-sources.md)) | bulk, pinned | none | the universe: names, regions, revisions, sizes, CRCs/MD5/SHA-1 |
| **Hasheous** `Lookup/ByHash` | per-game, on demand | none, anonymous | identity + languages, countries, categories, development status, description |
| **libretro-thumbnails** ([above](#the-free-one-libretro-thumbnails)) | bulk, one listing per platform | none | box art, 81 platforms |
| **LaunchBox** `Metadata.zip` ([below](#launchbox-the-bulk-one-measured)) | bulk, one download | none | summary, developer, publisher, genres, players, rating, ESRB, release date, **box art for 86 platforms** |
| **Metadata gate** ([catalogue.md](catalogue.md)) | policy | — | hides titles with fewer than 2 of 5 fields |

Measured on Game Boy after both art sources: **80% box art**, 68% text.

Two gaps remain, and they are different in kind. `tags` for translations cannot
come from any of these — Hasheous records a dump's *language*, not whether the
text was translated. `cover` outside libretro's directories has no source at all
today, even though libretro publishes nothing for `c128`, `c16`, `windows`,
`openbor`, `pico-8`, or `videopac-g7400`.

## The free one: libretro-thumbnails

`https://thumbnails.libretro.com/{System}/{Named_Boxarts|Named_Titles|Named_Logos|Named_Snaps}/`

An Apache directory index of PNGs, named exactly as No-Intro names the game. No
key, no account, no rate limit, no query language. **One GET returns every
filename for a system**, so the cost is one request per platform, not per game.
RomM reads it exactly this way and caches the listing for 24 h (misses for 1 h).

Measured against our own Game Boy catalogue, built from the live Hasheous dump
(2026-11-13):

| Match | Items | Share of 2,340 |
|---|---|---|
| Exact No-Intro name | 667 | 28% |
| Same title, any region | 1,364 | 58% |
| No box art available | 976 | 41% |

The 30-point gap between the first two rows is ours to fix, not the source's: our
record names come from Hasheous's per-source `Name` plus a region derived from
`Country` (`Aerostar` + `EU, US` → `Aerostar (Europe)`), while the thumbnails use
No-Intro's full qualifier set (`Aerostar (USA, Europe)`). Base-title matching
recovers most of it.

What genuinely has no art is mostly legitimately absent: prototypes
(`10-Pin Bowling (USA) (Proto)`), pirate multicarts (`2097 ROM Pack II`), and
titles No-Intro has renamed (`4-in-1 Fun Pak` is our `4 in 1`).

The full URL set per platform is small enough to cache in the catalogue, so
`has_cover` can become a fact rather than a guess.

## What RomM's own docs say, checked line by line

RomM's [metadata providers guide](https://docs.romm.app/latest/getting-started/metadata-providers/)
is the source of the handler list above, and it makes one claim worth testing
because it would remove work from this plugin:

> Hasheous ... **proxies IGDB data** (titles, descriptions and cover art)

Approximately true, and the qualification matters. Hasheous exposes
`MetadataProxy/IGDB/Game` and `MetadataProxy/IGDB/Cover`, and RomM's
`hasheous_handler` reads them — but both require an `X-Client-API-Key` header,
and RomM ships **its own Hasheous key baked into the image**. Verified live:

```
GET https://hasheous.org/api/v1/MetadataProxy/IGDB/Game?Id=7746     -> 401
```

So "no API key" in the docs means "no key *for RomM's users*", because RomM
baked one in. This plugin ships no third-party credentials, so for us the proxy
costs an operator a Hasheous key of their own. What stays genuinely free is
`Lookup/ByHash`, which answers anonymously and is what we already use — it
returns the identity plus each provider's id, including the IGDB id.

That same guide settles two other things:

| Provider | Credentials | Fits this plugin? |
|---|---|---|
| ScreenScraper | dev pair **and** user account; RomM bakes its dev pair too, and source builds get 403 | Yes, operator-supplied — but it is two pairs, not one |
| LaunchBox | none: the whole database downloads locally and matches on filename | Very attractive: it is a bulk offline source, the same shape as a DAT |
| Steam | none, no sign-up | PC platforms only (`win`, `linux`, `mac`) |
| Demozoo / Pouët / CSDb | none | Demoscene productions, not retail games |
| RetroAchievements | API key | Hash-only matching, and disc images inside archives cannot be hashed |
| MobyGames | paid | No |
| SteamGridDB | API key, Steam login | Art only, and for manual cover picking |

Two operational facts from the guides that would have cost us a debugging
session:

- **ScreenScraper has hash matching since v4.4**, so it can be used the way we
  use a DAT rather than by title.
- **A ScreenScraper or Hasheous hash match carries the region, languages, and
  tags of the exact dump** — a translation or hack is tagged from the matched
  dump, not from the filename. That is the same evidence model as
  identity.py, which is reassuring.

## The one with credentials: ScreenScraper

ScreenScraper is where the rest of the art ecosystem gets its data, and the only
free source with **boxart, wheel/logo, marquee, screenshot, video, manual, genre,
developer, publisher, players, and rating in one place**.

It needs a developer `devid`/`devpassword` plus an end-user account, and it rate
limits per thread. That fits this plugin's model exactly — operators supply
provider credentials, the plugin ships none ([plan.md](plan.md)) — and it is the
natural second provider for the 41% above.

## LaunchBox: the bulk one, measured

`https://gamesdb.launchbox-app.com/Metadata.zip` — **no credentials, no key, no
account**. Measured 2026-11-13:

| | |
|---|---|
| Download | 110 MB, 1.4 s |
| Expands to | `Metadata.xml` 520 MB, `Mame.xml` 46 MB, `Files.xml` 14 MB |
| Games | **190,553**, parsed in 13.4 s |
| Per game | `Name`, `ReleaseYear`, `ReleaseDate`, `Overview`, `Developer`, `Publisher`, `Genres`, `MaxPlayers`, `Cooperative`, `CommunityRating`, `ESRB`, `ReleaseType`, `WikipediaURL` |
| Game Boy slice | 1,609 entries, **93% with a description** |

Against our own Game Boy catalogue built from the live DAT:

| Match | Items | Share of 1,743 |
|---|---|---|
| Title | 870 | 49% |
| Title, punctuation-tolerant | **1,194** | **68%** |

That beats IGDB's id coverage (48%) with descriptions, developer, publisher, genre
and year included, and no credentials of any kind. It also covers titles libretro
had no art for — `10-Pin Bowling` is in LaunchBox.

The shape is the point: **a downloadable database scanned once and matched
locally**, which is what this plugin already does with DATs. It belongs in the
setup step, not in a per-request provider — which is where it now runs, as the
last stage of the setup job, for the platforms the catalogue actually holds.

Fields become RomM's `metadatum` shape (`genres`, `companies`, `game_modes`,
`age_ratings`, `first_release_date`, `average_rating`) plus a top-level
`summary`, because that is the split Grout reads. Two unit traps live there: RomM
stores ratings 0-100 and dates as Unix seconds, so a 4.5/5 LaunchBox rating
becomes 90 and a bare year becomes January 1st of it.

Two caveats worth stating before anyone builds on it:

- **It is big.** 520 MB parsed per run is not a request-time cost; it must be
  extracted per platform once and stored, the way the DAT index is.
- **The licence is not obvious.** LaunchBox's database is community-contributed
  and free to download, but redistributing a derived database is a separate
  question, and this plugin already ships no metadata. Extraction for local
  display is the same posture IGDB's terms call preferred, and the doc should not
  be read as licensing a redistribution.

### The extraction is all-or-nothing, so it needs one uninterrupted call

`LaunchBox.ingest` walks the whole 496 MiB member and rewrites every verifiable
platform in one pass. There is **no resume point**: it cannot skip platforms already
stored, because the platforms arrive as a stream in the file's own order and reaching
the later ones means decoding the earlier ones. A pass interrupted part-way therefore
keeps only the platform records written before the cut, and the next attempt starts
again at the top of the file.

Measured consequence on a live install: the store held records for **3 platforms** of
76 across many attempts, because each attempt was cut short — an install cancels the
running job (`Installing a plugin CANCELS its running job`), and a build call made
through the frontend adapter has 30 s. The pass needs roughly half an hour of
uninterrupted guest time, which the console's Build action provides (the granted
deadline) and no adapter call does.

So: start it from the console's Build action and leave it alone. Reinstalling the
plugin mid-pass throws the work away, and the catalogue page will keep reporting
"N games on M platforms so far" with a small M — which is honest, but looks like a
stuck download when it is really a restart.

### Where the pass's time actually goes (measured 2026-11-17)

The `Metadata.xml` member is **520.7 MB (497 MiB)** of the 107 MB download, and the games
region ends at ~45% of it. Measured on that real file:

| step | measured |
| --- | --- |
| our scanner over the whole member, in Node | **3.8 s** (129 MiB/s, 104,002 games kept) |
| `JSON.stringify` per game, of that | 0.3 s |
| decompress the member **once** | 8.4 s (59 MiB/s) |
| decompress the way `archive.open` does (see below) | ~8x the bytes, so ~1 min |
| **UTF-8 decode + line scanning inside the sandbox** | **~285 KB/s, i.e. ~30 min** |

So the pass is bound by **string work in the guest**, not by the download, the inflate or our
parser. The 285 KB/s figure is the one already recorded for the dump path ("130 ms per 37 KiB
member"), and 497 MiB at that rate is the ~30 minutes observed.

Two structural costs sit on top of it:

- **Every ranged read re-inflates from the start of the member.** `host_data.go` does
  `io.CopyN(io.Discard, cr, opt.Offset)` on each call, so 32 MiB chunks over 497 MiB inflate
  **4.1 GiB** to deliver 497 MiB. `archive.extract` (v0.3.14) plus `cache.read` would cut that to
  0.52 GiB — but it is the ~1 minute, not the ~30.
- **The pass cannot resume.** It restarts at byte zero, so an interruption costs everything.
  Combined with the schedule's own maintenance ticks competing for the same sandbox (21 dump
  slices in one observed 20-minute window), the practical wall-clock is hours, not 30 minutes.

The optimisation that would actually pay is **scanning bytes instead of strings**: the scanner
needs `<Name>`, `<Overview>` and a few other elements, not a decoded `string` per line. A
byte-level state machine over the `Uint8Array` would skip the UTF-8 decode and the per-line
`split("\n")` — plausibly 5–10x on the dominant cost. It is not done yet because the current
line-based scanner encodes real semantics (blank lines inside a body are paragraph breaks, a
continuation line ends where `</` begins, only leading whitespace is trimmed), and replacing it
without a byte-for-byte comparison over the real corpus would risk silently changing every
description. Do that comparison first, then swap it.

### Why the console shows no covers, and it is not only the missing download

Two separate reasons, and only one of them is the download.

1. **The image index is deliberately excluded from the ingest.** `LaunchBox.ingest` defaults
   `includeImages` to off, and `metadataStep` passes `{}`. The image section is 288.9 MB of the
   520.3 MB member and, because the inflate is quadratic in what is read, it accounts for
   **99 GiB of the 120.4 GiB** a full pass costs — six times the text region — for box art
   `thumbnails.libretro.com` already answers. Measured, not assumed; see the comment on
   `ingest`. So a successful descriptions download still reports `images: 0`.
2. **The item envelope has an `art` field this plugin never sets.** Ether's `KindItem` carries
   `art: [{role, url, width?, height?}]` (`internal/core/kinditem.go`), and the console renders
   it. `gameItem` emits `id`, `level`, `index`, `title`, `hints` and `fields` and nothing else,
   so even a resolved cover URL would be dropped on the floor.

The art that does work is the client's: the RomM adapter resolves a libretro thumbnail per
request (`src/sources/artwork.ts`) and Grout loads the URL itself. Making the **console** show
covers means resolving one listing per platform at publish time and emitting `art` — a
networked publish, which it is not today.

## OpenVGDB: the hash-keyed one

Adopted 2026-11-16, per [ADR-0011](../adr/0011-bulk-metadata-sources.md). `v29.0`, 8.7 MB, one SQLite
file of 51,742 ROM rows and 53,871 release rows. Its advantage over every name-matching source is
that it is keyed by the **same CRC32 a No-Intro or Redump DAT publishes**, so a lookup is by the
identity this plugin already stores rather than by a title.

Read in the guest by `hosted/src/sources/sqlite.ts`, a read-only SQLite reader, because the plugin
has no SQLite engine and no filesystem. Measured: a full scan of both tables in **449 ms**, and
three CRCs cross-checked field by field against `sqlite3`'s own answer agree exactly.

The index costs **5.11 MiB over 40,923 CRCs** (131 bytes each). That figure is a decision, not an
accident: including `releaseDescription` made it **14.25 MiB** (365 bytes each), and nine
megabytes of a plugin's 50 MB KV quota for prose LaunchBox already supplies — richer, and first in
the order — is a bad trade on a plugin that has been wedged at 49 MB by a KV write that would not
fit.

**Hasheous is adopted only for its open hash lookup**, `GET /api/v1/Lookup/ByHash/sha1/{sha1}`,
which maps a hash to the external ids of IGDB, TheGamesDB, GiantBomb and others. Its
`MetadataProxy` routes — which front IGDB, ScreenScraper and TheGamesDB — answer
`401 Unauthorized` without an `X-API-Key`, so those three sources cannot be reached from here
without a credential the operator does not have and this repository must not ship.

### Filling the console's facets

`Publisher` now resolves OpenVGDB for a platform's CRCs at publish time and passes it into the
item mapper, so `browse.facets` stops describing empty filters:

| Facet | Where it goes | Why |
|---|---|---|
| `year` | the item **envelope** | Ether rejects a *declared* field named `year` ("collides with an item envelope key"); the envelope is what the facet reads |
| `genre` | `fields.genre`, declared `strings` | already declared, so no manifest change was needed |
| `language` | `fields.language`, declared `strings` | ditto, though OpenVGDB leaves `romLanguage` NULL often |
| `rating` | **not filled** | OpenVGDB publishes no rating. The facet stays empty and there is no source in this plugin that answers it |

Cost control, measured: the loader reads one KV shard per CRC *prefix the platform actually uses*
rather than all 256, and answers an empty map when OpenVGDB was never downloaded. It is
best-effort by design — a corrupt or unreadable shard leaves the items unenriched rather than
failing a publish, because a decoration source must never cost the catalogue.

`ITEM_SHAPE` grew to include `genre` and `language`, which is what makes the new fields reach an
install that already has 68,000 published items; without that the fingerprint would have matched
and the facets would have stayed empty for ever.

### What this does not yet fill: the console's own filters

The mapping above produces a RomM `metadatum`, so genres, years and ratings reach **the
client** — Grout's detail screen. They do not reach **Ether's item store**, which is what the
console's browse filters read. `Publisher` maps a stored game to an item with the fields a DAT
gives it (`platform`, `platformSlug`, `region`, `format`, `size`) and nothing else.

So `browse.facets` naming `language`, `genre`, `year` and `rating` describes filters that stay
empty on every install today, downloaded database or not. Measured 2026-11-16 on a live
install: `plugin_item_fields` held `platformSlug` 68,939, `region` 34,196, `platform` 5, and
no rows at all for the other four.

`LaunchBox.describe(slug, name)` is the missing call: it is an in-memory lookup once a
platform's blob is resident, so publish could carry the four fields for a platform whose
database has been fetched. It is not wired yet, and it is the whole reason those two facets
read empty — not the absence of a source.

## LaunchBox images: the art nobody is using

`Metadata.zip` also carries a **`GameImage` index**, as siblings of `<Game>`
inside the same `Metadata.xml`. It is indexed by `DatabaseID`, which is the same id
the text records carry, so no title matching is involved at all.

Measured 2026-11-13 — **1,357,939 images**:

| Type | Images |
|---|---|
| `Screenshot - Gameplay` | 260,109 |
| `Box - Front` | **207,273** |
| `Clear Logo` | 145,336 |
| `Screenshot - Game Title` | 111,065 |
| `Box - Back` | 106,412 |
| `Box - 3D` | 94,382 |
| `Fanart - Background` | 71,018 |
| `Disc` | 51,456 |

Each entry carries a `FileName` and often a `Region`, and the image is served
directly from `https://images.launchbox-app.com/{FileName}` — verified: HTTP 200,
`image/png` and `image/jpeg`, 1.0–4.1 MB.

### What it closes

**Implemented.** `Artwork.record_platform` now takes both sources and decides per
item, storing which one won. Measured end to end on Game Boy, 1,743 items:

| Source that supplied the cover | Items | Share |
|---|---|---|
| libretro | 973 | 56% |
| **LaunchBox** | **496** | **28%** |
| none | 332 | 19% |
| **covered** | **1,411** | **80%** |

Box art goes **57% → 84%**, with no new credential and no new download. The
libretro count fell from 998 to 973 because 25 titles were *upgraded*: libretro had
matched them to a box from another region, and LaunchBox named one that matches.

Both sources serve real images, verified live: libretro `image/png` 649 KB,
LaunchBox `image/jpeg` 1.3 MB.

The rule is **the image whose region matches the item wins**, from either source.
Only when neither or both match does libretro win, because it is already stored and
a stable picture across runs is worth more than a marginal difference in quality.
Making that work needed the region each image declares, which libretro can only
guess from a filename and LaunchBox states outright.

The bigger opportunity is on platforms libretro publishes nothing for. Of the
42,501 games LaunchBox files under those platforms, **34,329 (80%) have a front
box**:

| Platform | With art | Share |
|---|---|---|
| Philips Videopac+ | 85 / 86 | 98% |
| OpenBOR | 375 / 404 | 92% |
| Nintendo Game Boy *(via `sgb`)* | 1,364 / 1,609 | 84% |
| Commodore Plus 4 | 411 / 497 | 82% |
| Windows | 31,763 / 39,260 | 80% |
| PICO-8 | 248 / 323 | 76% |
| Commodore 128 | 57 / 285 | 20% |

So the highest-value next source is not a new one: it is the other half of a file
already on disk. It also supplies the **region** of each image, which our libretro
matcher has to infer from names.

**But that is LaunchBox's own coverage, not ours.** How much of *our* catalogue it
reaches depends on whether the two databases describe the same things, and for
small MAME-sourced platforms they often do not. Measured on the two platforms with
no libretro directory at all:

| Platform | Our items | Covered | Why |
|---|---|---|---|
| `c16` | 17 | 5 (29%) | LaunchBox has games; our DAT has games |
| `c128` | 50 | 4 (8%) | **content mismatch** |

The Commodore 128 DAT is almost entirely diagnostics, CP/M images, RAM-expansion
test disks and terminal software — `Commodore 1570/1571 Test Demo`,
`CP/M Version 3.0 (8 Dec 1985)`. LaunchBox catalogues consumer games. No matcher
will bridge that, and it should not: those entries have no box art in the world.

So the honest summary of the platform claim is: LaunchBox *has* art for 80% of the
games it files there, and reaches ours wherever the two describe the same software.
Game Boy, where both are game databases, is the case that generalises.

Matching those MAME-style titles did need one more tier. `A Mind Forever Voyaging
(R77)` and `Buddy System 128 v10` are named by the DAT with a revision tail that
`parse_qualifiers` deliberately keeps, because it will not guess that `(R77)` means
nothing. `squashed_title` drops every parenthetical group and a trailing `vN`/`Rev
N`, and the store falls through to it only when the finer tiers miss — refusing
when one key has more than one owner, for the same reason the other tiers do.

Costs, all setup-time: `DatabaseID` stored per record, and the `GameImage` pass adds
one row per box-art image for the platforms we serve.

### Screenshots and logos: only what the client renders

The same index also holds `Screenshot - Gameplay` (260,109), `Clear Logo`
(145,336) and `Screenshot - Game Title` (111,065). Rather than add all three, the
question asked was whether Grout *renders* them, and it was answered from its own
source (`download/plan.go`):

| Grout slot | Getter | RomM field | Decision |
|---|---|---|---|
| `ArtScreenshotPreview` | `GetScreenshotURL` | `ss_metadata.screenshot_url` | **added** |
| `ArtMarquee` (logo option) | `GetLogoURL` | `ss_metadata.logo_url` | **added** |
| — | `GetTitleScreenURL` | `ss_metadata.title_screen_url` | **skipped: never called** |

`GetTitleScreenURL` exists in Grout and nothing invokes it, so 111,065 rows of title
screens would be data no client asks for.

The field choice is not cosmetic either. `GetScreenshotURL` reads
`merged_screenshots[0]` and passes it through `joinPathWithQuery(host.URL(), ...)`,
which **joins it against the RomM host** — an absolute third-party URL there becomes
`https://host/https://images.launchbox-app.com/...`. The `ss_metadata` copy is used
verbatim, which is why both images go there.

Measured on Game Boy, 1,743 items:

| | Items | Share |
|---|---|---|
| Gameplay screenshot | 1,088 | 62% |
| Clear logo | 1,247 | 71% |

Both verified live: `image/png` at 4 KB for a screenshot and 67 KB for a logo.
They are sent on the detail route only — Grout fetches them per game, so a listing
of 50 does not need to carry a hundred extra URLs.

## Wiring: what makes those fields reachable

Writing a provider is not the same as shipping it. Measured on the live adapter,
three things were unreachable in a real build:

**The identifier was never constructed.** `build()` left `adapter.identifier` as
`None`, so languages, tags and the non-game rule were dead code — the unit tests
passed because they injected an identifier directly.

**Local-first identification skipped the remote leg.** That is correct for
deciding whether to serve a file, and wrong for fields the DAT does not contain.
`identify(..., enrich=True)` asks the remote leg anyway, and only the detail route
uses it.

**The identification cache could not be reopened.** Its schema used
`CREATE TABLE` without `IF NOT EXISTS`, so a second open raised "table answer
already exists". It also bound positionally (`INSERT ... VALUES (?,?,?)`), which
breaks the moment a column is added — which is what happened when languages, tags
and categories were added to it.

Cost of enabling it (`catalogue.hasheous` in the plugin's settings), measured through the socket:

| Request | Latency |
|---|---|
| Listing, 50 items | **83 ms** (never identifies) |
| Detail, cold | 300 ms |
| Detail, cached | 42 ms |

The listing never identifies, which is the point: 50 rows must not mean 50
round trips.

## What a client actually reads

Every field discussed above was checked against Grout v5.4.1.0's own structs
rather than assumed, and one claim in this document was corrected as a result.

`romm.Rom` decodes: `summary`, `url_cover`, `regions`, `revision`, `metadatum`
(`genres`, `companies`, `game_modes`, `age_ratings`, `first_release_date`,
`average_rating`), and `ss_metadata` (`screenshot_url`, `logo_url`, `marquee_url`).
It also has `languages` and `tags` fields, so the enrichment added for those is
visible rather than merely stored.

Fields **not** present in `romm.Rom` and therefore worth nothing to this client:
`path_cover_small`/`path_cover_large` (there is a `URLCover`, which is why the
LaunchBox and libretro URLs go there), and `has_cover`.

Two things the client renders that no source here supplies: `video_url` and
`manual_url`. Both are ScreenScraper-only, which is the remaining reason to add it.

## Measured: what Grout receives today

Sampled from the live adapter over HTTP, 200 Game Boy listing rows:

| Field `romm.Rom` decodes | Present | Notes |
|---|---|---|
| `summary` | 100% | LaunchBox |
| `url_cover` | 100% | libretro + LaunchBox, region-matched |
| `metadatum.genres` | 99% | LaunchBox |
| `metadatum.companies` | 100% | developer + publisher |
| `metadatum.age_ratings` | 99% | ESRB |
| `metadatum.first_release_date` | 99% | Unix seconds, as RomM stores it |
| `metadatum.average_rating` | 100% | scaled to 0-100 |
| `metadatum.game_modes` | 23% | only where players > 1 or co-op |
| `regions` | 94% | the DAT |
| `ss_metadata.screenshot_url` | detail only | 62% of items, verified |
| `ss_metadata.logo_url` | detail only | 71% of items, verified |
| `languages` | hash-dependent | Hasheous, opt-in |
| `tags` | rare | needs `Applications`/`Homebrew`/proto evidence |
| `video_url`, `manual_url` | **0%** | ScreenScraper only |

`game_modes` at 23% is not a gap: a single-player game has no mode to report,
and inventing "Single Player" from a `players` value of 1 would be a guess.

## What the gate hides, and whether it is worth chasing

Measured on the full 92-source run (80 platform slugs, 734,327 DAT records),
classified item by item against the LaunchBox title index. Two bugs were found
and fixed while producing these numbers, and they change the answer, so they come
first.

**One. Variant dumps were counted as games.** No-Intro's CDN dumps (Wii U, Wii,
3DS, PS3, PSP, VIC-20) publish a title once per variant with the content hash in
the name — `Bird Hunt [f47b167f]`, `Bird Hunt [a8a632cc]`, … — and 626,782 of
784,730 records carried such a tail. Grouping on the published name made every
variant its own game: **269,470 Wii U items for ~2,350 titles**, and 12,269 VIC-20
items for 51. `base_name()` now strips an **eight-hex** tail (only that: No-Intro's
`[!]`, `[b]`, `[T+Eng]`, `[h1]` flags mark genuinely different releases and are
left alone), and `group_records()` now separates a *set* — records sharing one
published name, like the two faces of `A 320 (France)` — from *variants*, which
are kept for hash lookup and never served. Collapsing them into `parts` would have
offered clients a 240-file "set" for one game.

**Two. LaunchBox rows were filed under the wrong slug.** `sgb` and `gb` share one
LaunchBox platform, as do `famicom`/`nes`, `sfam`/`snes`, `vic20`/`vic-20` and
`videopac`/`odyssey`. The ingest built its name map straight from
`LAUNCHBOX_PLATFORM`, so dictionary order chose the owner: the entire Game Boy
database was stored under `sgb` and `gb` found **0** rows where 1,594 belonged.
`sfam` was missing from `LAUNCHBOX_CANONICAL` altogether. Both routes now go
through `launchbox_slugs()`, and a test asserts that every shared LaunchBox name
resolves to one declared owner.

With both fixed the catalogue is **150,324 games** (not 734,327). The earlier
claim of 264,126 visible was inflated about 4.5x by duplicate variants; the
coverage *rate* was roughly right, the counts were not.

A third defect is a configuration one. Six DATs were ingested under more than one
slug, proven by identical `dat_hash`: `fds`/`famicom`/`nes` (9,024 records),
`satellaview`/`sfam`/`snes`/`sufami-turbo` (4,292), `arcade`/`cps1`/`cps2`/`cps3`/
`neogeoaes`/`neogeomvs` (3,675), `vic-20`/`vic20` (12,274), `gb`/`sgb` (1,745) and
`wonderswan`/`wonderswan-color` (126). MAME publishes **no** `fds`, `famicom`,
`sfam`, `satellaview`, `cps1`, `cps2`, `cps3` or `neogeo_aes` software list —
checked against the live `hash/` directory — so those slugs had been pointed at
`nes`, `snes` and `neogeo` as a fallback. That was wrong in three ways at once: a
viewer browsing CPS1 was shown Neo Geo games, `fds` showed NES cartridges, and
every one of those games was counted twice. All 13 duplicate slugs now carry
`"source": "none"` with a note naming the slug that already holds the identical
bytes, and a test fails if two platforms ever resolve to one DAT URL. Their ROMs
are unaffected: the files hash identically, so they still match under the owner.

That leaves **126,629 games: 53,571 visible, 73,058 hidden (42.3% coverage)**, up
from 39.5% — confirmed end to end by a fresh run of all 92 sources in 321 s with
no errors. Everything below is measured on that run.

**A landmark audit found nothing wrongly hidden.** Twenty-five canonical titles
were checked by their exact word set across N64, SNES, NES, GB, GBA, PSX, PS2,
Genesis, DS, 3DS, PSP and PS3 — Ocarina of Time, Super Mario World, Metroid,
Chrono Trigger, Final Fantasy VII, Metal Gear Solid, San Andreas, Metal Gear,
Pokémon Red/Emerald, Resident Evil, The Last of Us and the rest. All 25 are
visible. Searching the hidden set for the same names turns up 3,674 items, and
every one is a pirate cartridge (`168 in 1 New Contra Function 16`), a multicart
(`2 in 1 - Mortal Kombat 6 & Mortal Kombat 7`) or a cheat device (`Action Replay
Ultimate Cheats for Final Fantasy X`) — correctly excluded.

**Coverage tracks LaunchBox's row count almost exactly, which is the real answer.**
Per platform, the share of the catalogue LaunchBox even holds predicts the visible
share:

| Platform | Catalogue | Visible | Coverage | LaunchBox rows | LB ÷ catalogue |
|---|---|---|---|---|---|
| ps3 | 23,312 | 2,005 | **9%** | 2,572 | 11% |
| acpc | 22,859 | 5,918 | 26% | 3,110 | 14% |
| zx81 | 1,216 | 55 | **5%** | 153 | 13% |
| 3ds | 7,011 | 2,971 | 42% | 1,698 | 24% |
| psp | 4,566 | 1,147 | 25% | 2,018 | 44% |
| ps2 | 9,657 | 6,573 | 68% | 4,562 | 47% |
| nes | 4,561 | 2,622 | 57% | 3,765 | 83% |
| snes | 3,710 | 2,663 | 72% | 2,916 | 79% |
| gba | 3,040 | 2,119 | 70% | 2,364 | 78% |

The two exceptions prove the rule. `zxs` shows 202% — LaunchBox holds 5,036 ZX
Spectrum titles for a 2,499-item MAME list — and still reaches only 57% because
our DAT has the tapes LaunchBox does not. `wii` shows 131% and reaches just 32%,
because that DAT names many entries by store ID (`000100057131324a`) and no name
matcher can resolve those at all.

So the gate is not the constraint and the matcher is not the constraint; the bulk
text source is. Raising coverage past ~42% means either a text source with
PlayStation 3 and Amstrad CPC depth, which LaunchBox does not have, or hash
identification per ROM.

| Of the hidden | Count | Share |
|---|---|---|
| No LaunchBox title under any platform, in any word order | 61,614 | 83.8% |
| LaunchBox has the title but the row is too thin | 5,054 | 6.9% |
| Demo / prototype / hack / cracked / utility | 2,918 | 4.0% |
| Store or scrambled content id — no title to look up | 2,326 | 3.2% |
| DLC / pack / skin / save data — not a standalone game | 1,617 | 2.2% |

**The matcher had one thing left, and it was word order.** The second row looks
like a fixable miss, so it was tested rather than trusted: of those 5,815, only
**560** match inside their own platform and all of them carry a single field, and
of the rest **777** have exactly one owner under *any* platform. A
cross-platform tier was written, measured and reverted — it reached 137 items and
matched N64 `007 - GoldenEye` to a *Game & Watch* entry of the same name, 1995
against the right 1997.

What does work is reordering the words. Databanks disagree constantly about
numbered titles: No-Intro files `007 - GoldenEye (USA)` while LaunchBox and
libretro both say `GoldenEye 007`, so every order-preserving tier misses and a
landmark game ends up with **no box art and no description at all** — verified on
the real catalogue, not inferred. `token_title()` now sorts the words and both
matchers try that last, reaching **763 hidden items** and giving each GoldenEye
release its own regional box (`(Europe)`, `(Japan)`, `(USA)`). Over 109,260
LaunchBox keys only 0.2% gain a second owner under this form, and those are
refused. Coverage goes 41.3% → **41.9%**, and more once a re-ingest picks up the
art: the measured figure uses a box-art store built before the tier existed.

One rule had to change to make that safe. Every forgiving tier guards against
merging two games by refusing when its key has more than one owner, but it used to
then fall through to a coarser tier — so a finer key could quietly overrule a
refusal. `Aerostar` and `Aero Star` are two entries with different descriptions; a
word-order key fits the second one exactly and would have attached it to the
first. A refusal is now final.

**A DLC filter cannot be built from what we have.** The obvious approach — reject
names containing `pack`, `skin`, `demo`, `prototype` — was scored against the
catalogue, counting how many *visible* games each marker would hide by mistake:

| Marker | Hidden hits | **Visible games wrongly hidden** |
|---|---|---|
| `pack` | 3,189 | **123** (`2 Game Pack!`, `Rock Band Track Pack`) |
| `prototype` / `beta` | 2,320 | **3,021** |
| `demo` | 1,308 | **383** |
| `skin` | 316 | 9 (`Battle Skin Panic 9821`) |
| `DLC`, `season pass`, `save data`, `translation` | 103 | 0 |

Only the last row is safe, and it is worth 103 items. Sources describe prototypes
and demos thoroughly — hiding them would delete 3,021 entries a database bothered
to write. The evidence that separates a game from an add-on is a *category*, and
`quality.is_game()` already reads one, but neither DAT format carries it: a real
Hasheous dump payload contains no `categor` key anywhere. Categories only arrive
from `Lookup/ByHash`, at a measured 261–886 ms per ROM, which is why they are
opt-in on the detail view rather than a setup step. Nothing was shipped here.

**Store-ID named entries are a data-source fact, not a coverage gap, and were
checked at the DAT layer as asked.** 2,365 of 126,629 items (1.9%) are named by an
identifier instead of a title — `0005000010013000`, `EP0002-BLES00055_00-GOBLINUNLOCK0000`.
They break down entirely differently from what the raw count suggests:

| Group | Count | What it is |
|---|---|---|
| PS3 content IDs | 4,238 | Per-content identifiers for **533** parent SKUs |
| Wii U `0005000E` | 178 | Update patches |
| Wii U `0005000C` | 151 | DLC |
| Wii U system prefixes (`00050002`/`10`/`1B`/`30`) | 124 | System applets and data |
| Wii U `00050000` | 366 | **Real games**, names absent from the source |
| 3DS / PSP / others | ~200 | Scrambled dump ids |

Three findings, all measured.

**They never reach a client.** The listing predicate runs *before* pagination, so
`total` is the visible count — 53,571, not 126,629 — and **0 of the 4,238 PS3
content IDs and 0 of the 453 non-game Wii U entries are visible**. Nothing is
being leaked to Grout; the gate already holds.

**The PS3 content IDs are structurally not titles, and the structure is
conclusive.** 4,238 items spread over 533 parent serials, fanning out hard:
`BLUS30463` (Rock Band 3) holds **335**, `NPHB00617` 212, `BLUS30050` 139. Their
content parts contain `DLC` 1,032 times, `PACK` 199, `THEME` 132, `UNLOCK` 127,
`COSTUME` 40. That is downloadable content for a parent game, not a game.

**A classifier was considered and not written.** It would remove 4,238 phantom
entries from the setup summary — making it read 43.8% of 122,391 instead of 42.3%
of 126,629 — and change nothing a client sees, because `total` is already
filtered. The last name-based DLC filter measured would have hidden 3,021
described prototypes to remove 2,320 undecorated entries, so adding unrewarded
classification machinery on a metric nobody reads is the wrong trade. The 366
`00050000` Wii U games are genuinely unfixable at this layer: the Hasheous dump
itself carries the title ID where a name belongs (verified — real Wii U records
read `Kamen Rider - Battride War II`, so the id-named ones are id-named upstream),
and no free Wii U title database is published to map them.

**Localised titles cannot be reached by name at all, and that was verified rather
than assumed.** Of the items with no LaunchBox title in any word order, **7,642**
are tagged to a non-English region: `007 - Demain ne Meurt Jamais (France)` is
*Tomorrow Never Dies*, `007 - Der Morgen Stirbt Nie (Germany)` is *Tomorrow Never
Dies* again. The obvious hope is that LaunchBox files them under the localised
name, which would make this a matcher fix. It does not — its PSX table contains
`007: Tomorrow Never Dies` and no localised variant of it, for any of the French,
German or Spanish releases:

```
psx 007 Racing
psx 007: The World Is Not Enough
psx 007: Tomorrow Never Dies          ← and nothing else
```

Matching across that needs a translation table from localised game titles to
English ones, which no free source publishes at scale. Hashing the file and asking
Hasheous is the only route, at 261–886 ms per ROM. Not built: it is a different
kind of lookup, not more fetching.

**The 61,614 with no LaunchBox title are mostly not games worth chasing.** PS3
accounts for 18,086 and Amstrad CPC for 15,564. The PS3 entries are PlayStation
Store DLC (`007 Legends - Eve Character Skin`, `Rock Band 3 - Marcy Playground -
Sex and Candy`); the CPC entries are compilation tapes and cracks (`007 Superfile
2 & Listfile 3 & Ultra Mon`). Below those sit localised releases an English name
index cannot answer — `007 - Demain ne Meurt Jamais` is *Tomorrow Never Dies* —
12.6% of the bucket by region tag and more in practice. Reaching them needs a
hash lookup per game, not another bulk download.


## What is still per-game

Text fields. IGDB, ScreenScraper's text fields, TheGamesDB, MobyGames: all one
request per game. For Game Boy that is 1,504–2,340 calls, roughly 6–10 minutes at
4 req/s, per platform.

But the ids are already in the dump (48% IGDB, 33% TheGamesDB, 26% SteamGridDb,
25% RetroAchievements), so those calls are direct lookups, never searches. That
makes enrichment resumable, cacheable, and safe to do lazily on a detail view —
which is also what IGDB's terms prefer.

## Plan

1. ~~**Box art at setup, from libretro-thumbnails.**~~ **Done.**
   `providers/artwork.py` fetches one listing per platform and stores a URL per
   matched item. Measured on the live source: **1,352 of 2,340 Game Boy items
   (57%)** in 2.4 s, one request, no credentials.
2. ~~**Better title matching.**~~ **Done, and it stops where it should.** Three
   tiers now: the exact name, the base title with a shared region token, then a
   form that folds Unicode compatibility characters and ignores punctuation and
   separators — so `Alien³` matches `Alien 3` and `Aero Star` matches `Aerostar`.
   Measured on Game Boy: 939 → **998 of 1,743 items (57%)**.

   A similarity score was measured and rejected. At a 0.75 cutoff it proposed
   `Bakenou V3` for `Bakenou TV '94`, which is a different game. Wrong art is
   worse than no art, because it teaches the viewer that the library cannot be
   trusted about anything. The forgiving tier therefore refuses whenever its key
   spans more than one base title.
3. **ScreenScraper as an optional provider** for operators who want the rest plus
   text, following the existing provider contract. It needs *two* credential
   pairs — the operator's account and a developer pair ScreenScraper issues on
   request — so it is documented as the highest-friction option, not the default.
4. ~~**LaunchBox's local database.**~~ **Done.** `providers/launchbox.py`
   downloads the archive, keeps only the platforms this plugin serves, and stores
   the text fields in SQLite. Measured through the real setup path on Game Boy:

   | | Items of 1,743 | Share |
   |---|---|---|
   | Box art | 998 | 57% |
   | Summary and fields | 1,194 | 68% |
   | Both | 781 | 44% |
   | Neither | 332 | 19% |

   The 19% is the honest remainder, not a bug list: prototypes, ROM-pack
   multicarts, and translations that no games database carries.
5. ~~**LaunchBox images.**~~ **Measured above and the clear next build**: box art
   57% → 74% on Game Boy and 80% coverage on platforms libretro ignores, from a
   file already downloaded, indexed by an id already parsed.
6. ~~**The rest of the image types.**~~ **Done for the two Grout renders** —
   screenshots and logos, above. Title screens are skipped deliberately.
7. **A real RomM, used as a provider rather than as the adapter.** If the operator
   runs one, it has already paid every credential cost, and its
   `/api/roms/by-hash` answers by hash with no title matching at all. See
   [romm-delegation.md](romm-delegation.md).
8. **Text enrichment on demand**, keyed by the dump's ids, cached permanently.
9. **ScreenScraper last, not first.** It is the only source with video, manuals,
   wheels and marquees, but it costs two credential pairs — and the free sources
   now cover most of what it would have been bought for.

## How the client gets the image

`url_cover` is a full `thumbnails.libretro.com` URL in the ROM payload, not a
plugin route. Verified against Grout's `romm/roms.go`: for `ArtKindDefault` it
tries `path_cover_small`, then `path_cover_large`, then falls back to `url_cover`
— and this plugin emits no path covers, so the external URL is what the client
loads. RomM does the same thing; its `Rom.url_cover` column is documented as "URL
to cover image stored in IGDB".

Two consequences worth knowing:

- **No artwork passes through the plugin.** The adapter's body stays small, which
  matters because Ether caps a frontend adapter response at 10 MiB, and the images
  are libretro's to serve.
- **An operator without outbound access sees no art**, though every game still
  browses and downloads. That is a deliberate trade: art is decoration, and the
  alternative is a plugin that grows by a gigabyte of PNGs.

One upstream nit, harmless today: Grout's `ArtFetcher` attaches the host's
`Authorization` header to whatever URL it is given, so it sends our placeholder
token to libretro. The token carries no secret, but a client should not send a
server's credentials to a third party.

## Related

- [catalogue.md](catalogue.md) — the catalogue model and the availability gate.
- [dat.md](dat.md) — where the names and hashes come from.
- [titles.md](titles.md) — qualifier parsing, which the matcher reuses.
- [providers.md](providers.md) — the contract a ScreenScraper provider would meet.
- [setup.md](setup.md) — where the art matching runs during install.
- [romm-delegation.md](romm-delegation.md) — using a real RomM as a provider, and
  why not as the whole adapter.
