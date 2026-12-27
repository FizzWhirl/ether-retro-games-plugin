# ADR-0035: Resolve covers in maintenance, not on a RomM request

- **Status:** Superseded 2026-12-12 by [ADR-0081](0081-metadata-built-into-the-catalogue.md): each game's box-art file ships in the catalogue's metadata file, so there is no cover map to build
- **Date:** 2026-11-22
- **Related:** [ADR-0029](0029-box-art-from-github.md) (artwork listings),
  [ADR-0027](0027-publish-only-what-changed.md) (publishing only what changed)

## Context

A RomM listing or search resolved each game's cover by building the platform's artwork `Matcher`:
parsing a listing of up to ~15,000 file names and deriving several keys for each, in QuickJS.
Ether hands each request the pool instance idle longest, so every one of its four instances built
its own matchers for every platform a page touched.

Measured 2026-11-22 on Ether v0.3.17, with timings logged inside the route: a search whose 200
results spanned 17 platforms spent **26 s** of its 30 s deadline on covers (the search itself 1–3 s,
descriptions about 1 s), and some searches failed at 30 s. A build from before this session's matcher
changes measured the same (25 s cold, 2.3 s warm), so this was existing cost. Slow adapter calls also
hold pool instances that playback resolves need (ether#683).

Publishing already resolved every game's cover, in windows across many calls, so the routes were
repeating a job's work on the viewer's clock.

## Decision

- Maintenance builds a **cover map** per platform (`sources/cover-map.ts`): each game's `coverKey` to
  its box-art file name, `""` for none. It lives in the blob cache, read back through `cache.read`
  (bytes, so not one of the strings Ether never frees, ether#699), behind one KV pointer
  (`covermap:v1:<slug>`) naming the listing revision, `ART_SOURCE` and the index build it came from.
- It runs **before publishing** in each slice: at least one map, then more while under half the slice.
  A cover-source change republishes every platform over many slices, and behind that no map was built.
- `enrichList` and `enrichDetail` look covers up in the map. A game the map does not hold (added
  since) falls back to the matcher, so an old map is slower, never wrong; a map built from another
  listing, cover source or index is not used at all.

## Consequences

- A RomM page costs a KV read and one blob read per platform instead of a matcher build. Measured
  once the maps are built: see the commit that adopts this.
- One more blob per platform in the library cache (a few hundred KB for the largest); a rebuilt map
  deletes the one it replaces (v0.3.17's `cache.delete`).
- Until a platform's map is built (after an install, or after a cover-source or listing change), its
  pages pay the matcher as before.

## Addendum, 2026-11-23: LaunchBox images in listings

**Context.** Argosy's library sync (v3.0.0-beta.10, `RomMLibrarySyncService.syncRom`) takes a game's
screenshots, background, logo and 3D box, and with *Cache 3D Box Art* its box back and spine, from
the paged `GET /api/roms` listing, not from each game's detail. Nothing in a listing carried them.
Nor did any detail: the LaunchBox ingest's `includeImages` was never turned on by the metadata job,
and could not have worked on the real file, because `Metadata.xml` writes every `<Game>`, then the
alternate names, then every `<GameImage>`, and each platform is written before its first image
arrives. No LaunchBox image had ever reached a client.

**Decision.**

- **An image pass** (`sources/launchbox-media.ts`) runs after the games and alternate names, in the
  metadata job's own calls, reading the 289 MB image region from the extract the pass already holds,
  one slice (`METADATA_SLICE_MS`) a call. It keeps a game's gameplay screenshot, clear logo, box back,
  spine, 3D box and background (`MEDIA_TYPES`), one file per game, type and region, for games on a
  stored platform. Each slice writes a part blob; the last makes one table per LaunchBox platform
  (`lbmedia:v1:<slug>`, `databaseId \t code \t region \t file` lines) and sets `lbmedia:v1:done`.
  Box fronts are not kept: covers stay libretro's, and the detail route no longer lets a LaunchBox box
  override the listing's cover (it never could in practice).
- **A media map** per platform (`sources/media-map.ts`), built by maintenance beside the cover maps
  (step 0b'), resumably and a platform a slice: each catalogue game id to the images it shows, `0` for
  none, joined through the same title lookup descriptions use and preferring the game's own region. In
  the blob cache in parts behind `mediamap:v1:<slug>`, which names the index build, the LaunchBox
  descriptions and the image table it came from; any of the three moving makes it stale, and a map
  whose table has moved is not read at all.
- A listing reads the map (two KV reads per platform, and its blob parts once per instance) and runs
  no LaunchBox lookup for images. A game the map does not know shows no images in a listing; its
  detail looks them up directly.
- The payload (`romm/media.ts`) writes the absolute LaunchBox URLs where each client reads them: Argosy
  from `launchbox_metadata` and `ss_metadata.box2d_back_path` / `box2d_side_path`, Grout from the
  `ss_metadata.*_url` fields. Nothing goes in `merged_screenshots` or in a `*_path` Grout joins onto
  the host, except `box2d_back_path`, which Argosy reads a box back from and nothing else
  (`docs/romm-api.md`, Payload).

**Consequences.**

- An install whose last LaunchBox pass predates this runs one more whole pass, started by maintenance
  the way the alternate-names pass was (`restoreMetadata`, reason `images`): a 110 MB download, the
  descriptions again, then the image region. Its media maps follow in maintenance slices.
- Measured under Node with the memory host, a 500-item `/api/roms` page whose games all have images
  answered in 10 ms cold (9 KV reads, 2 blob reads for the whole page) and 7 ms warm (no blob reads);
  `LaunchBox.databaseIds` was called 0 times. Not yet measured in QuickJS on a live library.
- Grout's optional box-back download now gets a 404 for a game with a LaunchBox box back, where it
  had nothing before; its screenshot, logo and fanart downloads gain LaunchBox's images through the
  `*_url` fields.
- Two more blobs per platform in the library cache (its table and its map), and one table pointer per
  platform kept warm with the catalogue's (`keep.ts`).

## Amendment (2026-12-05): the maps share one half and one guaranteed piece

"At least one map, then more while under half the slice" was written for the cover maps alone. The
media maps and the search aliases copied it "as cover maps", each with its own half and its own
guaranteed piece, and the three were never added up. With two maps due on a large platform (Amiga,
58,771 games, during the owner's Build) they took 11–13 s and about 8.5 s of the 20 s slice, and every
phase after them, imports included, was deferred for time for as long as the maps lasted
([audit](../audits/2026-12-05-maintenance-overruns.md)).

- The three map phases are one **family** (`family: "maps"`, `intake/maintain-schedule.ts`): one half
  of the slice for all of them, counted from the first to start, and the minimum guaranteed only to the
  family's first piece in a slice. A map phase that finds the family's share spent starts nothing.
- Every phase's `canStart` keeps the reserve (the later phases' holds and the slice's tail), so a map
  piece starts only when it would end before publishing's window. Publishing holds its window only while
  something is due to publish.
- A map piece starts the next 1,000 (or 500) games only when the last piece's time would still end it by
  its stop time, instead of always running one past it.

A mass re-import's maps now take about twice as many slices, and a platform's searches pay the matcher
on the viewer's clock for that much longer. That is the price of imports and restores getting time while
maps are due; it is bounded, where the starvation was not.

**Later the same day: a cover map follows the listing's files, not its fetch.** Every libretro
listing is fetched again once a week (`LISTING_TTL_SECONDS`), and each write gave it a random new
revision. A cover map compared whole revisions, so once a week every platform's map went stale at once:
listing pages fell back to the matcher on the viewer's clock, and maintenance rebuilt all 73 maps
(Amiga's alone about 25 slices). The revision is now `<fetchedAt>.<count>.<FNV-1a of the names>`
(`listingRev`), and a map is compared on the part after the fetch time (`listingContent`): a re-fetch
of the same files keeps every map. The fetch itself is bounded where maintenance asks: a cover-map
piece and a publish give their `Listings` their stop time, which decides whether a fetch starts and is
passed to Ether as the request's `timeoutMs`; past it the stored listing stands, however old.
