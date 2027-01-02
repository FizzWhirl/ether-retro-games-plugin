# Architecture

*Reference. Describes the code on `main`; the Ether it runs on is the pin in
[upstream/contract.md](upstream/contract.md). Update it in the same commit as a change to what it
describes.*

## What the plugin is

One Ether plugin with a **hosted** runtime: a single script, `hosted/dist/plugin.js`, built from
`hosted/src/` and loaded by Ether into a QuickJS sandbox. It has no process, filesystem or database
of its own. It runs only when Ether calls one of its routes, and everything it remembers lives in
two host services: a **KV store** (small facts) and a **blob cache** (bytes).

It does three things:

1. **Builds a catalogue** of games from trusted checksum lists (DATs), publishes it into Ether's
   item store as a library, and keeps it current.
2. **Resolves a game to bytes on play**: finds a file in an Internet Archive set, a NoPayStation
   package or a Minerva torrent, and checks the bytes against the DAT checksum before serving them.
3. **Speaks RomM's API** through an Ether frontend adapter, so a RomM client (Grout, and others
   that speak the same routes) can browse, download, sync saves and fetch BIOS files.

## Layers

```
 Ether host — kv, cache, http.fetchToCache, archive, kinds, frontend, settings, runtime.limits
   │  host.ts: the typed host surface (MemoryHost in src/testing/ for tests)
   ▼
 plugin.ts — configuration and dispatch: tries routes/romm.ts, then the Ether routes, then a 404
   ├─ routes/romm.ts      RomM /api/… route table            → romm/  (payload, saves, firmware, art)
   ├─ routes/kinds.ts     resolve, prepare-item, match        → intake/play.ts, intake/resolve.ts
   ├─ routes/jobs.ts      heartbeat, build, index, metadata → intake/maintain.ts, sources/
   ├─ routes/owner.ts     configure, Test, setup steps, page, actions
   └─ routes/envelope.ts  request parsing, response shaping (every reply passes through it)
   ▼
 intake/   — orchestration: maintain, publish, resolve, platform-state, budget, items, 1G1R, saves
             set-state (can a zipped set stream), whole (a set's own trusted archive),
             listed-copy (the one file a one-file game is listed and served as, and getting it),
             play (which copy answers Ether's own resolve of a game, in what order)
 providers/ — sources: Internet Archive (+ set index, file-list cache), NoPayStation, Minerva,
              registry (which are enabled), roles (the role types)
 sources/  — data: DAT/softlist/Hasheous parsing, ingest, index store, ids, titles, platforms,
             verification, blobs, r-Roms index, metadata (each platform's metadata file, artwork), BIOS
```

Imports point downward only. Nothing in `routes/` imports `plugin.ts`; `src/testing/` never reaches
the bundle (`scripts/build.mjs` refuses it, along with Node built-ins and browser globals the guest
lacks).

## Routes

| Route | Caller | What it does |
| --- | --- | --- |
| `GET /api/…` (see [romm-api.md](romm-api.md)) | RomM clients, through the `/romm` adapter | Browse, download, saves, devices, firmware |
| `POST /ether/v1/kinds/platform/resolve` | Ether, when something plays | Answer from local data, or reply *pending* naming `prepare-item` |
| `POST /ether/job/prepare-item` | Ether, after a pending resolve | With no complete set index, read the platform's sets until one holds the item; download and verify the file |
| `POST /ether/schedule/maintain` | Ether's schedule, every 15 min | Starts the `maintain` job and returns |
| `POST /ether/job/maintain` | The job the schedule starts | Maintenance slices, one after another, until one finds nothing to do |
| `POST /ether/job/build-catalogue` | The page's **Build the catalogue** and **Check for updates**, and the setup's first step | Import, publish and index every platform |
| `POST /ether/job/index-collections` | The `index` action, which has no button | Rebuild each platform's set index, a slice per call |
| `GET /ether/view/catalogue`, `POST /ether/action/{build,update,index}` | The owner page | Status page and its button; asked for again every 15 s while the catalogue is not finished (`nextRefreshSec`); one tab's rows a request (`tab`, `q`, `sort`, `dir` in the query); it reads KV and asks Ether which indexers and debrid are set up, never the network |
| `POST /ether/test`, `/ether/configure`, `/ether/health` | Ether's console | Test button, settings validation, liveness |
| `POST /ether/v1/setup/{catalogue,sources,account,game,extras}/test`, `/ether/v1/setup/{igdb,retroachievements}-test`, `/ether/action/setup-catalogue` | Ether's Plugin setup drawer (and the two cards' Test connection) | The guided setup's step tests and the catalogue step's action (`intake/guided-setup.ts`) |

## The catalogue lifecycle

Each of the 97 platforms in `sources/platforms.ts` moves through:

1. **Import** (`sources/ingest.ts`): fetch the pinned DAT into the blob cache, parse it, group
   records into games, assign ids, pack SHA-1/CRC32 lookup tables and game shards into KV. A
   Hasheous dump is read a slice of members per call and resumes from a cursor; the signatures it
   read are kept, so a later import of the same bytes converts them without reading a member
   ([ADR-0021](adr/0021-dump-read-and-convert-formats.md)).
2. **Publish** (`intake/publish.ts`): write the games to Ether's item store as the *Retro games*
   library, with art, descriptions and facets, applying one-game-one-ROM if the operator turned it on.
3. **Index sets** (`providers/set-index-build.ts`, `providers/collections.ts`): find the Internet
   Archive sets that hold the platform and record which archive holds which game — the map that makes
   playback fast. One search, then one `/metadata` read per set, a few sets per call and resumed from a
   record in KV; the Build imports every platform first and then indexes them, best-selling consoles first
   in both (`sources/platform-order.ts`), maintenance indexes what is published, and a play on a platform not yet indexed reads sets only until one holds its title,
   publishing a *partial* index ([ADR-0023](adr/0023-set-index-built-by-build-and-resumable.md)).
4. **Keep current**: once a day, ask each source whether it changed (an HTTP `HEAD`); re-import what
   moved. Re-import anything an older build imported (`INGEST_FORMAT`; a dump whose bytes did not
   move is converted from its kept read unless `DUMP_READ_FORMAT` moved too), republish anything written
   with an older field set (`ITEM_SHAPE`) or 1G1R choice, rebuild set indexes older than a week.

`intake/platform-state.ts` reads each platform's state once and decides which of these it needs;
`intake/maintain.ts` does that work within a budget, one slice per scheduled call: one ordered list of
phases (restore, the maps, the model, publish, Build, import, re-import, the freshness check, the set
index, Minerva, the r-Roms index, extras, smart collections, clone lists, the health census), run by
`intake/maintain-schedule.ts`. The scheduler gives each phase the time the phases after it hold back
(publishing's first window while it is still ahead, and the slice's tail) and its share of the slice,
and each phase says whether its outcome counts as work, which is what runs the next slice at once
(ADR-0036 amendment). **Build** runs the same import, publish and index for every platform as a job
the owner can watch and cancel.

**Two catalogues, deliberately.** The KV index keeps every record, so a hidden 1G1R variant stays
resolvable by id; Ether's item store holds what was published. The RomM adapter browses the KV index
and subtracts what publishing hid, so both show the same games.

## The play path

```
Grout ── GET /romm/api/roms/{id}/content/{file}
          routes/romm.ts → romm/routes.ts content(): mint an Ether media URL, 302 to it
            (a multi-file game is the item itself, which Ether streams as its ZIP)
Grout ── GET /romm/.ether-media/{ticket}
          Ether calls POST /ether/v1/kinds/platform/resolve   (5 s; once per part, with partIndex)
            answerFromLocal  — no provider, so it cannot search
              1. a blob this plugin already verified (verified:v2:<sha1>)  → serve it
              2. a file a job proved by archive.org's published SHA-1 (remote:v3:<shard>)
                 → a range source Ether streams from archive.org (ADR-0032)
              3. the platform's set index: a loose file whose published SHA-1 is the catalogue's
                 (digest buckets) → a range source; a small archive a job fetched within the hour
                 is checked in place; a member ≤ 8 MiB with a SHA-1
                 → a container source with the catalogue's digests, which Ether checks; one that
                 would have to be downloaded, a large one, a platform with no index, or a miss in a
                 partial index → pending
            Minerva: a release (torrent member) via Ether's debrid, not hashed here, ranked by debrid cache
          ← {pending, retryInMs, job: "/ether/job/prepare-item"}
          Ether runs prepare-item once and retries the resolve for up to 25 s
            prepare  — with no complete index, read sets until one holds the item (a slice per
                       call); then every tier, no download limit: index, then Internet Archive /
                       NoPayStation search, download, verify; remembers the verified blob, or the
                       remote file a published digest proved (remote:v3)
          ← a download source with a blobRef; Ether streams the bytes with Range support
```

**A resolve never runs past its five seconds.** Ether records a timeout as slow rather than as a
crash (`docs/upstream/contract.md`, crash policy), but a resolve that times out still answers nothing
and the play fails. The deadline checks run
between host calls, so one slow call started late still overruns; a playback call therefore starts a
host call only when the time left covers a conservative estimate of it (`VIEWER_INDEX_READ_MS` for an
index bucket read, `VIEWER_ARCHIVE_STEP_MS` for an archive reopen or extract, `VIEWER_FETCH_MS` for
Minerva's listing or the debrid check, in `intake/resolve.ts`), and otherwise answers *pending*. It never
downloads: a fetch's cost is the network's, so no budget can be said to cover it, and the archive check
takes only a copy already cached (`archiveForChecking` with `cachedOnly`). The budget is taken at the
top of the route, so every host call in it is counted.

Verification is in the core (`sources/verify.ts`), never in a source: a file is served as verified
only when its SHA-1 (or CRC32 with size) matches the DAT record. A Minerva
release, whose bytes the plugin never holds, comes last and declares the catalogue's checksum for Ether to
check. An archive.org file with only its name to vouch for it is not offered
([ADR-0121](adr/0121-no-archive-org-file-on-its-name-alone.md)).

**Multi-file items** resolve one part at a time: Ether sends `partIndex` and the route narrows the
item's `hints.parts` to that part, so the resolver, Minerva and `prepare-item` all work on one file.
A set is published as its **stored ZIP** (`sources/zip-layout.ts`): a header part before each file and a
tail with the playlist and directory, which the resolve route answers as small blobs. Ether streams the
parts in order, so the whole item is the ZIP a RomM client downloads by `fs_name`, and a named file is
its own part ([ADR-0016](adr/0016-multi-file-sets-as-stored-zip.md)). Part 0, which Ether opens before
it sends a byte, answers *pending* until every disc is verified, except discs that a preparation in the
last six hours could not prove (the set's mark lists them; a disc whose blob the cache has since evicted
is not excused), and `prepare-item` then prepares the set, one file per call — so a download never stops half-way. Each
call after the first checks its file in the archive the last one was found in (carried in the job's
continuation) before searching, and reuses that archive's cached copy, so a 12-file set takes seconds
after its first file.

**The first play of anything whose preparation takes longer than about 18 s** is answered *preparing*
with `Retry-After`, and the next try answers from what the job left. A download from a device is held open instead, for the owner's wait
([ADR-0054](adr/0054-downloads-wait-for-the-file.md)).

## State

| Where | What | Bounded by |
| --- | --- | --- |
| KV `idx:v1:<slug>:meta` → blob | Platform metadata: counts, provenance, the index blob's ref, where each section starts, and the fences that pick a table range for a hash ([ADR-0024](adr/0024-index-in-the-blob-cache.md)) | Per platform, rewritten whole and written after the blob as the commit marker; the whole index's KV is held under `INDEX_KV_BUDGET_BYTES` (8 MiB) |
| Blob cache `index-<slug>.txt` | One per platform: the packed SHA-1 and CRC32 tables, the roster, the ids, 256-game packed shards and the title search lines, read by range. Probed (one byte) every maintenance tick; an evicted one sets `idx:v1:<slug>:lost` and the platform is re-imported | The catalogue, ~100 MiB for 73 platforms |
| KV `idx:v1:taken`, `idx:v1:meta` | Every platform's ids in game order (base64 `Uint32`), each with the revision it came from; which platforms are present | One key each; the ids are ~1 MiB for 190,000 games |
| KV `ingest:v1:progress` (+ dump cursors `ingest:v1:progress:dump:<slug>`), `ingest:v1:platform:<slug>` | Import state per platform: the shared record, each platform's own entry it is rebuilt from, and where an unfinished dump read got to, with its pile's piece refs | Platforms |
| KV `ingest:v1:read:<slug>` → blob | A dump's kept read: read format, the dump's `blob:<sha256>`, counts, and a blob listing the pile's pieces, so a re-import of the same bytes converts the pile without reading a member ([ADR-0021](adr/0021-dump-read-and-convert-formats.md)) | Hasheous dump platforms (34), a few hundred bytes each |
| KV `publish:v1:<slug>` | What was published, with item shape and 1G1R fingerprint | Platforms |
| KV `publish-rev:v1:<slug>` | A short value written after each publish record, so a reader knows its parsed copy is current without reading the record | Platforms |
| KV `pubhash:v1:<slug>` → blob | A hash of each item as Ether was last sent it, so a publish writes only the items that changed (`intake/published-hashes.ts`, ADR-0027). Unreadable, the platform is published whole | Platforms |
| KV `pubplan:v1:<slug>` (+ `:at`, `:ms`) → blob | The latest publish: the items it writes, how far it has got, and what one item last cost | Platforms |
| KV `pubopen:v1:<slug>` | A publish changed items and has not finished: the ids whose stored hashes may be wrong | Platforms, while publishing |
| KV `pubplan:v2:<slug>:build`, `pubplan:v2:<slug>:sources` → blob | A plan being worked out in pieces: how far its 1G1R has got, and what the set index answered | Platforms, while planning |
| KV `refresh:v1:print:<slug>`, `maintain:v1:checked:<slug>`, `maintain:v1:publish-failed:<slug>`, `maintain:v1:index-due:<slug>` | Source validators, last check, when a publish last failed, when a set index that failed may be tried again | Platforms |
| KV `maintain:v1:overruns` | The newest 30 maintenance slices that ran past their budget, and what each phase took (`db.sh overruns`) | A capped list |
| KV `maintain:v1:wanted`, `maintain:v1:played` | When each platform was last asked for while its index was lost (an hour), and when a client last downloaded a game of it (a month, written once an hour at most): restores and set-index rebuilds take these platforms first | One key each |
| KV `collections:v1:<slug>` → blob | The set index, whole (written when a build completes) | Platforms |
| KV `collections:lookup:v1:<slug>` → 16 blobs (+ up to 16 digest blobs, and 16 packed blobs with 16 of their members' names) | The lookup buckets a resolve reads, with the build date and whether the index is partial; when a set has loose files with a published SHA-1, the digest buckets by the SHA-1's first hex digit ([ADR-0032](adr/0032-stream-what-a-published-digest-proves.md)); and when a pack holds loose files, the packed buckets by the CRC-32's first hex digit ([ADR-0100](adr/0100-a-packs-loose-members-by-crc32.md)), each a row of ZIP, size and CRC-32 per member, with the members' names in a blob beside it ([ADR-0109](adr/0109-packed-buckets-without-names.md)) | Platforms |
| KV `collections:build:v1:<slug>` → a blob per set | A set index being built: the set list and each read set's keyed archives ([ADR-0023](adr/0023-set-index-built-by-build-and-resumable.md)) | Platforms being indexed |
| KV `files:v2:<0–127>` → blob | Internet Archive file lists | 128 shards, ≤ 512 KiB each |
| KV `archive:restricted:v1` | The Internet Archive items only signed-in users may download (`sources/restricted.ts`) | One key, 4,000 identifiers |
| KV `rroms:v2:index` → blob | The r-Roms index | One |
| KV `verified:v2:<sha1>` | A blob this plugin downloaded and proved; read one byte before it is trusted, and dropped when the cache has evicted the blob (`checkVerified`). Read again before large writes so the cache evicts temporaries first (`intake/keep.ts`) | Games played; the newest 1 GiB kept warm |
| KV `remote:v3:<0–63>` | Files on archive.org proved by a published SHA-1 or a host hash (URL, size, item, how, when), the streams playback offered or saw fail, and the copies passed by, at most six a file: one read and found to hold no copy of it (no member with its SHA-1, and for a trusted set's archive none confidently the game by name) or gone from its address, for a week, and one that could not be fetched, for a wait that grows ([ADR-0119](adr/0119-a-failure-that-may-pass-waits-and-grows.md)); trusted for 7 days, a failed stream held back 6 hours ([ADR-0032](adr/0032-stream-what-a-published-digest-proves.md)). v3 since it holds several passed-by copies ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)) | 64 keys, ≤ 48 entries each |
| KV `cache:v1:keep` | Bytes written to the cache since the verified blobs were last refreshed | One key |
| KV `lease:v2:held:<holder>`, `lease:v1:claim` | The job calls holding a seat (three at most, two for work), and a waiting job's claim on the next | One per running job call |
| KV `claim:v1:platform:<slug>:<job>`, `build:v1:run`, `build:v1:started` | Which job is importing or publishing a platform (`<slug>#index`: reading its sets), the owner's Build that maintenance is helping, and when the owner first pressed Build (until then maintenance builds nothing) | One per platform in flight; one |
| KV `setprep:v5:<slug>:<set>` | Until when a zipped set's last preparation stands (six hours, or the growing wait of ADR-0119 after a failure that may pass) and how many such failures in a row, the files it tried and missed, and each cue sheet naming files the set lacks | Sets played |
| KV `nosource:v2:<slug>:<sha1>:<rom>` | A finished `prepare-item` job's verdict that it found no source for a one-file game, with the owner's sources it looked with and its notes; while fresh it turns the resolve's pending answers into a refusal (`intake/no-source.ts`, [ADR-0053](adr/0053-wait-out-a-slow-download.md)) | 30 minutes (`NO_SOURCE_MS`), or the growing wait of ADR-0119 when the job met a failure that may pass, or until the sources change; deleted when read stale or when a job proves the file |
| KV `bios:v2:file:<sha1>` | The cached blob holding a fetched BIOS file (ADR-0061) | One per file asked for |
| KV `whole:v2:refused:<slug>:<set>` | Why a disc's own archive was refused or failed to fetch, until when, and how many fetches failed in a row (ADR-0059) | Six hours, or the growing wait of ADR-0119 for a failed fetch |
| KV `discs:v2:<slug>:<gameId>` | A multi-disc game's disc entries for Argosy, each its trusted CHD or ZIP, or that it has none (ADR-0062, ADR-0070 amended 2026-12-17) | Six hours |
| KV `chd-set:v1:game:<slug>:<gameId>` | The size of the ZIP of its discs' CHDs a multi-disc game is published as, written by the publish before the item, read by the RomM listing (`intake/chd-set.ts`, ADR-0070 amended 2026-12-19) | Until the game is published as its own files again |
| KV `chd-set:v1:absent:<slug>` | How many of the platform's zipped CHDs were fetched and found not to be one: part of its publish fingerprint (`chdSetsToken`), so the next publish plans without them | Indefinite |
| KV `debrid-offers:v1` | The latest 40 debrid copies offered under a scoped ticket (a disc's ZIP, `whole:<slug>:<set>`; a one-file game's listed archive, `quicker:<sha1>`) and when; a second ask within ten minutes (`OFFER_RETRY_MS`) marks the offer failed, and the debrid is passed by for six hours (`OFFER_FAILED_MS`) while archive.org's copy is fetched (`sources/debrid-offers.ts`, ADR-0059, [ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md)) | One key |
| KV `igdb:v2:<0–63>` → blob | IGDB's screenshots, artwork and trailers for games opened with the IGDB card on: each game's answer, an empty one included, is a library-cache blob, and these keys index them by IGDB id (`{"<igdb id>": "<blob ref>"}`, a game in key `id % 64`); a failure is not kept, and a game whose blob Ether evicted is asked again (`sources/igdb.ts`, `sources/opened-cache.ts`, ADR-0081) | Every game opened, no cap: about 80 bytes of KV a game (under 1 MB for ten thousand), the answers in the cache's budget |
| KV `setup:v2:progress` | What the guided setup's last two steps wait for: when a RomM route first answered a device and the client its User-Agent names; the latest download a device asked for (item, file, client); and when that game's resolve first answered a source, or a device first reported a play (`intake/guided-setup.ts`, noted by `routes/romm.ts`, the content routes in `romm/routes.ts` and the resolve in `routes/kinds.ts`) | One key, written once per new download asked for until the game step passes |
| KV `igdb-gate:v1` | When the next request to IGDB may leave, so every instance keeps to IGDB's 4 requests a second (`sources/igdb.ts`, `sources/request-gate.ts`) | One key |
| KV `ra:v1:<0–63>` → blob | RetroAchievements' achievement list for games opened with the RetroAchievements card on: each game's answer, an empty one included, with the time it was asked, is a library-cache blob indexed by RetroAchievements game id as `igdb:v2` is (`sources/opened-cache.ts`); asked again after 30 days, the old list served if that fails (`sources/retroachievements.ts`, ADR-0081) | Every game opened, no cap: about 80 bytes of KV a game, the answers in the cache's budget |
| KV `ra-gate:v1` | When the next request to RetroAchievements may leave: one every 500 ms across the install, as RetroAchievements documents no limit (`sources/retroachievements.ts`, `sources/request-gate.ts`) | One key |
| KV `runtime:v1:opened` | When Ether last opened the plugin's runtime (`POST /ether/configure`, `plugin.ts`), which leaves it no kept source, so an ask after it is not read as a debrid offer's failed open (`sources/debrid-offers.ts`, [ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md)) | One key |
| KV `release-files:v6:<infoHash>` | Whether the debrid holds a torrent, a CRC-32 of each file name it lists, and the names themselves when they are at most 50 (ADR-0034) | Six hours |
| KV `extras:v4:<slug>` → blob | A platform's updates and DLC matched to its games (`sources/extras-index.ts`, ADR-0042), a week old at most | Platforms with an extras set |
| KV `extras:progress:v5:<slug>` | Where building that has got: the sets read, the files found and the matching so far, in blobs | Platforms, while building |
| KV `minerva-list:v3:<set>` → blob | One Minerva set listing: its files as their links spell them, with the page's rounded sizes and each file's page id, the set's magnet and infohash, and the first file's page id, which names the set's torrent | 30 days (`LISTING_TTL_MS`) |
| KV `minerva-dat:v1:<set>` → blob | The games and files of a Minerva set's DAT, by game name; the DAT's address is pinned, so it never expires | Sets read |
| KV `minerva-folders:v1:<path>` | The folders of a Minerva set whose games are in folders (DOS's, by year), each read as a set of its own | 30 days (`LISTING_TTL_MS`) |
| KV `minerva:v5:<slug>` → blob | A platform's Minerva index: its sets and files, each file's DAT roms, on a disc platform each file's exact size from its set's torrent (`exact`), which the one-file decision lists ([ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md)), and each loose file's page SHA-1 where the catalogue build harvested it (`sha1`, `sources/minerva-digests.ts`) | Platforms; put together again after a day when asked by a job, from the listings held |
| KV `minerva:due:v1:<slug>` | When maintenance next reads a platform's Minerva sets (epoch ms): 30 days after they were read, a day when one failed, six hours when none could be read or it has none ([ADR-0115](adr/0115-minervas-lists-in-a-jobs-own-time.md)) | Platforms |
| KV `minerva-torrent:v2:<infoHash>:<set>` → blob | The exact length of every file of a disc platform's Minerva set (an Internet Archive mirror shares its uploader's torrent with the uploader's other sets), read once from the set's `.torrent` (its file list only) and kept: the infohash fixes what the torrent lists ([ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md)) | Disc platforms' Minerva sets with no DAT, a few hundred KB each |
| KV `added:v1:<slug>` | Files a game gained after import, by game id: tracks its cue sheet names, taken from the disc's trusted ZIP and merged into every read of the game ([ADR-0060](adr/0060-complete-a-disc-from-its-trusted-archive.md)) | Incomplete discs downloaded |
| KV `integration.igdb.status` | The IGDB card's badge on Ether's Settings › Integrations: `{health, lastSync}`, read by Ether itself (ADR-0079, `sources/integration-status.ts`, written by `sources/igdb.ts`); the LaunchBox and Libretro cards have no badge, since an install calls neither | One key, under 1 KiB |
| KV `ai:spent:v1`, `ai:fails`, `ai:wait` | Routine language-model calls made today (UTC day, count, the latest), checked against the owner's `aiCallsPerDay`, the monthly refresh spread across the day; failures in a row and when the model may next be asked (`intake/ai.ts`). With no model in Ether nothing is counted, and it is looked for every 15 minutes. Routine model work is the themed collections only | One key each |
| KV `aicol:v1:unanswered` | The themes the language model gave no answer for since the last one, so the others are asked first | One |
| KV `aicol:v2:lists` | The AI collections and the games matched to each, asked again after 30 days (`intake/ai-collections.ts`) | One |
| KV `survey:v1:indexers`, `survey:v1:recent` | How far the owner's two indexer surveys have got (`intake/indexer-survey.ts`) | Two keys |
| KV `blob:v1:recent-archives` | Archives fetched for checking or used by a job in the last hour, reused instead of downloaded again | 16 entries, one key |
| KV `blob:v1:cache-tight` | When a file verified within the hour was last found evicted: for an hour after, only the newest checked archive is kept whatever its size (`noteEvicted`, [ADR-0030](adr/0030-delete-temporaries-on-v0.3.17.md)) | One key |
| KV `save:v3:record:<viewer>:<id>`, `save:v3:mark:<viewer>:<saveId>:<sha1 of the device id>`, `device:v3:<viewer>:<id>` | Each viewer's save records, each naming its durable bytes, and the devices' sync marks on them, one key each, listed by prefix ([ADR-0118](adr/0118-a-record-is-one-key.md)); each viewer's devices, owned by the viewer whose request registered them, with ids that are that viewer's own namespace (`intake/saves.ts`, `intake/devices.ts`, [ADR-0085](adr/0085-saves-are-each-viewers-own.md)) | Saves kept; 100 devices a viewer, the least recently seen dropped first, never one used in the last day |
| KV `state:v4:<viewer>:<gameId>:<id>` | Each viewer's save-state records, each naming its durable bytes and thumbnail (`intake/states.ts`, ADR-0085, ADR-0118) | 1,000 states, growing with the durable quota to 2,000, every viewer's together |
| Durable namespace `durable:<sha256>` | The bytes of saves, states, state thumbnails and screenshots, never evicted; identical bytes share one ref, whoever stored them, deleted when no viewer's record names it (`intake/durable.ts`, `intake/keepsakes.ts`, [ADR-0051](adr/0051-adopt-ether-v0.3.23.md), ADR-0085) | 1 GiB and 10,000 blobs, one pool shared by every viewer: saves take what is free, states stop at 768 MiB and screenshots at 128 MiB ([ADR-0056](adr/0056-one-pool-for-saves-and-states.md)) |
| KV `romuser:v3:<viewer>:<rom>` | Each viewer's per-game data: rating, difficulty, completion, status, backlog, now playing, hidden, last played, `pinned_media` (`intake/rom-user.ts`, ADR-0085) | Games each viewer touched |
| KV `play:v2:<viewer>:<device>` | Each viewer's play sessions, one key per device of theirs (`""` for none), the newest 5,000 kept (`intake/play-sessions.ts`, ADR-0085) | One key per device that played |
| KV `activity:v2:<viewer>:<device>` | "Now playing": a viewer's device and game, with the viewer's name, expiring 90 s after its last heartbeat; every viewer lists every entry, as RomM does (`intake/play-sessions.ts`, ADR-0085) | One key per device playing now |
| KV `shot:v4:<viewer>:<gameId>:<id>` | Each viewer's gallery screenshots, each naming its durable bytes (`intake/screenshots.ts`, ADR-0085, [ADR-0113](adr/0113-a-slot-keeps-its-earlier-saves.md)) | 500 screenshots, growing with the durable quota to 1,000, and 128 MiB of images, every viewer's together |
| KV `ra-player:v1:<0–63>` → blob | A viewer's RetroAchievements progress, indexed by viewer id as `ra:v1` is by game (`sources/ra-progress.ts`): games played and unlocks, asked again from the start after 30 days | One blob a viewer with a username |
| KV `former-ids:v1:list`, `former-ids:v1:build` | The ids games had in earlier catalogue builds, each with the id now holding its file, and which build the list is from (`sources/former-ids.ts`, [ADR-0112](adr/0112-what-an-upgrade-keeps-from-v1.md)). Not a cache blob: evicted, a viewer's saves would drop out of sight until the next check | One list, about 24 bytes a former id |
| KV `trusted:v1:<sha1>` | A trusted copy chosen by name for a catalogue file, read one byte before it is believed and kept from the plugin's deletions ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)); a one-file game's is served only where the listed copy's decision serves it (`servesCopy`, `intake/listed-copy.ts`), and stands for its quicker archive when it is that archive whole ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)) | Games played |
| KV `packbad:v1:<sha1>` | The pack members (`<identifier>/<pack>.zip/<path>`) a job read and found not to be this catalogue file, though their pack's directory gave its CRC-32 and size: never offered again, at once or by the job (`intake/early-pack.ts`, [ADR-0107](adr/0107-a-packs-member-served-at-once.md)) | Pack members found bad; expected near none |
| KV `trusted:v1:quick:<sha1>` | A one-file game's quicker trusted archive, fetched whole and served under the name and size the RomM listing gave it ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)) | Games downloaded through a RomM client |
| KV `clonelists:v2:<slug>` → blob, `:fetched`, `:due` | A platform's clone lists parsed into one, with each release's languages and the releases RetroAchievements supports (`sources/clonelists.ts`, ADR-0012); the commit and lists it was made from; and when it is next asked for (epoch ms), after a fetch that failed. A fetch deletes every `clonelists:v1:` key, which 1.0.3 kept | One a platform with a list, up to about 1 MB; an hour for `:due` |
| KV `clonelist-ref:v1` | The commit those lists are read from, as the installed catalogue names it ([ADR-0124](adr/0124-the-catalogue-names-the-clone-lists-commit.md)) | One commit |
| KV `vis:v1:<viewer>` | Which published games a viewer's Rules hide, shared between plugin instances for five minutes (`visibility.ts`, ADR-0025) | One per viewer |
| KV `xiso:v2:due` | When XISO headers are next read (epoch ms), after a call that could read none | Six hours |
| KV `xiso:v2:checked`, `xiso:v2:refused` | Each indexed XISO's header verdict by its image SHA-1 (an Xbox disc whose certificate fits its name's regions, or refused), read by range once by maintenance (`intake/xiso-checks.ts`); and the refused SHA-1s alone, which a listing reads to pass an image by | One key each; about 1,100 images |
| KV `trusted:v1:chd:<sha1>` | A single-disc game's CHD from a trusted Redump CHD set, by its cue sheet's SHA-1, fetched whole and served under the name and size the RomM listing gave it ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md), amended 2026-12-17; `intake/disc-chd.ts`) | PlayStation games downloaded through a RomM client |
| KV `trusted:v1:set:<slug>:<set>` | A disc's own ZIP from a trusted set, fetched whole and served in place of the built ZIP ([ADR-0059](adr/0059-a-discs-own-archive-served-whole.md)) | Single-disc games downloaded |
| KV `indexers:v2:<sha1>`, `indexers:v1:fact:<kind>:<key>` | A job's indexer search for a file, and each release's check or listing, kept six hours ([ADR-0047](adr/0047-every-indexer-on-every-platform.md)) | Games searched; releases seen |
| KV `sync:v2:session:<viewer>:<epoch ms>:<id>` | Each viewer's save-sync sessions, oldest first (`intake/sync.ts`, ADR-0118) | The last 100 a viewer |
| KV `bytes:v1:note:<epoch ms>:<random>`, `bytes:v1:clearing:<epoch ms>:<random>` | Durable refs a write or a delete may have left unnamed, and that something is deleting right now (`intake/kept-bytes.ts`, ADR-0118) | A note goes at the first maintenance after ten minutes; a clearing when it is done, or at the next maintenance if it died |
| KV `collection:v2:record:<viewer>:<id>` | Each viewer's collections and favourites (`intake/user-collections.ts`, ADR-0085) | 100 collections per viewer of at most 5,000 rom ids, about 40 KB each |
| KV `health:v1:failures` | The owner page's failure log: recent play, prepare and index failures and skipped sources, grouped by platform, source and reason, each with a count, first and last seen, when the source is tried again, and one sample (a game or set name, never a URL). Noted where each happens: `prepare-item`'s HTTP refusals and no-source verdicts and set marks (`routes/kinds.ts`), a refused trusted archive (`sources/whole-archive.ts`), a failed debrid offer or archive.org stream (`sources/debrid-offers.ts`, `sources/remote-streams.ts`), a refused XISO header, a set index that failed or ran past 15 minutes (`routes/jobs.ts`), a Minerva index that did not build (`sources/health-log.ts`) | One key: 60 groups, two weeks, 16 KiB |
| KV `health:v2:census`, `health:v2:census-run` | Each kept platform's census for the owner page: games listed, how many a source the install holds has every file of, which sources (archive.org, TOSEC, TDC, Minerva, NoPayStation, the TIC-80 website), how many an archive.org account alone would add (`login`), a debrid service alone (`debrid`, what only Minerva holds) and either or both (`locked`), counted again when one is added or removed, its set and Minerva indexes' age, and the catalogue release it came from; counted by maintenance's last phase from local state only, and again only when its catalogue, published games, set index or Minerva lists change (hourly while part of the set index cannot be read), and the platform being counted with its position (`intake/health-census.ts`, `intake/health-view.ts`) | One key of about 300 bytes a platform; one cursor |
| KV `smartcol:v1:lists`, `smartcol:v1:progress:<slug>` | Each platform's top-rated published games for `collections/smart`, and the cursor of one being built (`intake/smart-collections.ts`) | One key of 25 ids per platform; one cursor per platform in progress |
| KV `picowesome:v1:carts` | The PICO-8 collection's carts, `{at, members: [{name, size}]}`, listed again after 12 hours ([ADR-0094](adr/0094-pico-8-carts-from-picowesome.md)) | One key, about 220 KB |
| KV `asked:v1:<day>.<hash>` | The source plugin's: a file it was asked for that its own job may get, which `/ether/files` and `/ether/open` read back ([ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md)) | One key a file asked for; its index job deletes those over a week old |
| KV `members-key:v1`, `members:v1:<hash>` | The Marketplace version's: the key the source plugin signs its requests with, and each file for members of archive.org it asked for, waiting, being got or handed over from the cache (`editions/members-library.ts`, [ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md)) | One key a request, deleted ten minutes later |
| KV `stock:v1:<slug>`, `stock-run:v1:<slug>`, `stock-listed:v1`, `stock-account:v1` | The source plugin's: each platform's text of what its sources hold (`editions/stock.ts`), the platform being worked out, the platforms the library lists, and the key to ask it with for what its archive.org account reaches (`editions/stock-build.ts`, [ADR-0128](adr/0128-a-marketplace-version-and-a-source-plugin.md)) | About 82 keys; the texts are blobs |
| KV `stock:v1` | The Marketplace version's: which source plugin its lists are from, and for each platform the list's name and the blob it was copied to (`editions/stock-record.ts`, `editions/stock-refresh.ts`) | One key; the lists are blobs |
| KV `prepared:v1:<slug>:<checksum>` | The source plugin's: that its job found a file at an address, or found none and when it looks again (`editions/prepared.ts`). A file it holds is under `verified:v1` like any other | One key a file; its index job deletes those over a day past |
| KV `firmware-list:v1`, `firmware-file:v1:<sha1>` | The Marketplace version's: the BIOS files the source plugins list, read again once a day, and where each one fetched is kept (`editions/marketplace-firmware.ts`) | One key, and one a BIOS file fetched |
| KV `wanted:v1:platforms` | The source plugin's: the platforms games were lately asked for on, whose sets its index job reads first (`editions/sources.ts`) | One key |
| Blob cache | DATs, dumps, archives, verified files, indexes, each platform's metadata file (LaunchBox's text, images and other names, OpenVGDB's years and genres, libretro's series, adopted with the catalogue), BIOS files as they are asked for (ADR-0061) | Ether's library cache quota: 10 GiB (declared in the manifest; Ether's default is 2 GiB), inside a cap shared by every plugin of min(10 GiB, 5% of the cache disk), evicted least recently opened first; on v0.3.16 nothing here can delete, and on v0.3.17 large temporaries are deleted once used ([ADR-0030](adr/0030-delete-temporaries-on-v0.3.17.md)). Every download and extract runs through a guard that first reads the verified blobs again, so the sweep takes the oldest temporaries rather than the ROMs ([contract](upstream/contract.md#data-services)) |
| Blob cache `dump-<slug>-<n>`, `dump-<slug>-pieces` | Each Hasheous dump's signature pile (≤ 256 KiB pieces of JSON) and its piece list, kept after import; evictable, and a missing one means reading the dump again | 324 MiB for all 34 dumps, measured |

The KV store is **50 MiB and 10,000 keys per plugin**, shared by everything above, so anything that
grows with use lives in the blob cache, or for a player's own bytes the durable namespace, behind a
fixed number of keys.

## Time

Every handler asks `intake/budget.ts` `budgetFor(ctx)` how long it may run: the `X-Ether-Deadline`
header, then (on a viewer path) the unit budget `runtime.limits()` reports, which can only make it
smaller, then a table matching Ether's per-route deadlines. A resolve gets 5 s. Background
`/ether/job/*` calls get the plugin's granted 2 h, but a maintenance or build slice stops at 20 s,
and a job call runs only while it holds one of three seats, which also decide whose job goes next.
Owner and maintenance work fills at most two, so a play always finds one, and during a Build the
maintenance job imports the Build's platforms beside it, each platform claimed by one job at a time.
Ether keeps an instance free for viewers itself, of the four this plugin asks for
([ADR-0017](adr/0017-one-long-job-call-at-a-time.md), [ADR-0019](adr/0019-adopt-ether-v0.3.16.md),
[ADR-0022](adr/0022-parallel-build-with-maintenance.md)). Every job reply's progress is clamped to Ether's 1,024 bytes. See
[operating.md](operating.md#limits).

## What an instance remembers

A listing reads the same records for every page, so each plugin instance keeps what it last decoded:
the r-Roms index, restricted lists, set-index buckets and records, id runs, search lines, and the bytes of
metadata shards. The rules, tested in `test/listing-memo.test.ts`:

- **A value is kept under what makes it stale**: the blob ref it was read from, the exact KV text it was
  parsed from (`RememberedParse`), or the import revision the index names. Nothing is timed out or told to
  clear, because another instance's write reaches no memo here: the cheap record that names the value is
  still read each request.
- **What grows with the catalogue has a size limit** and lets go of the value used longest ago
  (`RememberedUpTo`, `remembered.ts`).
- **What a viewer may see is never part of a shared value** unless their rules are part of its key.

## Constraints that shape the code

- **No Node APIs in the guest**: no `Buffer`, `URL`, `URLSearchParams`, `fetch`. `sources/bytes.ts`
  and `qs.ts` provide what is needed; the build refuses the rest. `TextDecoder` is native.
- **No call may spread more than 65,535 arguments** (`guest-limits.ts`, `appendAll`).
- **Bytes stay in the host.** `fetchToCache`, `archive.read`/`extract` and `blobRef` sources mean the
  plugin hashes and serves files it never holds.
- **Bodies differ by caller**: routes Ether parses get an object, RomM routes a string; a blob reply
  carries no body (`routes/envelope.ts`).

### Source-scoped downloads

Three downloads are not the item's own parts but one named source, by a ticket minted with `source` (`docs/upstream/contract.md`): `extra:<n>` is an update or DLC (ADR-0042), `archive` is a single-disc set's own trusted ZIP (ADR-0059), and `archive:<disc>` is one disc of a multi-disc game for Argosy (ADR-0062). The resolve answers that source alone, held or pending behind `prepare-item`.
