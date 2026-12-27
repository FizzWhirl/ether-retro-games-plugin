# Debrid and Usenet through Ether

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

**Ether owns these providers.** It holds the credentials, speaks to the indexer,
debrid and Usenet services, runs the cache checks and performs the acquisitions.
This plugin never talks to Real-Debrid, AllDebrid, TorBox or a Newznab site, and
never stores their keys.

The plugin's entire surface is one host service, `ResolveSources`, declared as
`permissions.sources`. Everything below is about **what that surface can tell us**
and **what it costs the operator** — not about building provider integrations.

That distinction is the point of [ADR-0002](../adr/0002-provider-agnosticism.md): the
core names no source, and the host's own sources are reached as host services. The
vendor API detail in this page exists to explain the *shape and limits of what Ether
hands back*, so a plugin-side decision is made on the right facts.

## The host surface

Verified against Ether `v0.3.9` source and recorded in
[source-delegation.md](source-delegation.md):

```go
ResolveSources(ctx, SourceQuery{Kind, Query, Category, InfoHashes, InfoHash, Magnet})
    ([]SourceCandidate, error)
```

| Kind | Permission | What Ether does |
|---|---|---|
| `indexer_search` | `sources: "search"` | `indexer.Search(core.SearchRequest{Title: q.Query})` over the operator's newznab/torznab/site/Stremio indexers |
| `debrid_check` | `sources: "search"` | `debrid.CheckCached` over the info hashes given |
| `debrid_acquire` | `sources: "acquire"` | `debrid.Acquire` one torrent, returned as `cached: true` |

`SourceCandidate` is `{infoHash, magnet, nzbUrl, fileIndex, title, size, seeders,
cached}`.

**The path is currently closed.** `manifest.json` declares `network`, `catalog` and
`secrets` — no `sources`. Until `permissions.sources: "search"` is added, none of
these three calls can be made, and the rest of this page designs a surface we cannot
exercise yet.

## What the surface can and cannot do

Four properties decide the design, and each follows from something structural rather
than from any vendor's choices.

### 1. No candidate carries a content hash

Everything a debrid or indexer service knows is about **containers**, not bytes:

| Layer | Identifies | Content hash? |
|---|---|---|
| BitTorrent v1 | `infohash` = SHA-1 of the **metadata** | No |
| BitTorrent v2 (BEP 52) | per-file merkle roots, but **SHA-256** | Not a DAT hash |
| NZB | `Message-ID`s of articles | No |
| Newznab attributes | size, category, files, poster, group, grabs, password | **No** |
| Torznab attributes | the above **plus** `infohash`, `magneturl`, seeders | No |

A DAT record is CRC32/MD5/SHA-1 of one file's bytes. Nothing on this surface is that
value, so **no DAT record can be looked up in a debrid cache**, and verification
stays post-download. That is not a limitation to work around; it is the pipeline this
project already has, unchanged.

### 2. `infohash` is the only join key, and Ether performs the join

A torrent indexer returns `infohash` as a Torznab attribute — verified in Prowlarr's
parser (`TorznabRssParser.GetInfoHash` → `TryGetTorznabAttribute(item, "infohash")`)
and in its `schemas/torznab.xsd`, which enumerates `infohash` and `magneturl` under
"Torrent extensions". Ether's `SourceCandidate.infoHash` is that field.

So *search → cache-check the hash → acquire* is a real sequence, and Ether does the
plumbing. The plugin's job is to put a good title in and to judge what comes back.

### 3. Usenet can be searched and acquired, but not cache-checked through this API

`SourceQuery` accepts `InfoHashes`, `InfoHash` and `Magnet`. It has **no NZB field**.
A Usenet candidate arrives carrying `nzbUrl`, and there is no way to ask
`debrid_check` about an NZB.

Consequences:

- `indexer_search` can find it and `debrid_acquire` can fetch it, but the **cache
  state of an NZB cannot be established** through this surface.
- Therefore `cached` on a Usenet candidate is at best `unknown`, and by the rule in
  [matching.md](matching.md) `unknown` is never reported as `cached`. Under the
  owner's `Debrid.CachedOnly` setting that keeps Usenet off the instant-play path: it
  is a fetch-and-wait source, not a play-now one.
- The capability does exist underneath. TorBox documents
  `GET/POST /v1/api/usenet/checkcached`, taking a hash array with `list_files`, so
  this is a gap in the host surface rather than a fact about Usenet. The fix belongs
  upstream — adding `NzbUrl` (or `NzbHash`) to `SourceQuery` — not in a direct vendor
  call here, which would move credentials into the plugin and defeat the reason the
  host exists.

### 4. The search is title-only, and the taxonomy has no retro category

Two independent facts point the same way.

**Ether ignores `Category`** and passes only `Title` to the indexer. A plugin cannot
ask for a platform, a region or a ROM category even if it wanted to.

**Even if it could, there is nothing to ask for.** The Newznab predefined categories
cover:

| ID | Name | ID | Name |
|---|---|---|---|
| 1000 | Console | 1060 | Console/Wiiware |
| 1010 | Console/**NDS** | 1070 | Console/XBox 360 DLC |
| 1020 | Console/**PSP** | 1080 | Console/PS3 |
| 1030 | Console/Wii | 1090 | Console/XBox One |
| 1035 | Console/Switch | 1100 | Console/PS4 |
| 1040 | Console/XBox | 4050 | PC/Games |
| 1050 | Console/XBox 360 | 8000 | Other |

There is **no category for PS1, PS2, SNES, NES, Genesis, N64, GB, GBA, Saturn,
Dreamcast or any other retro system.** The console tree begins at the DS/PSP era.
Retro content can only sit in the generic `1000 Console`, in `8000 Other`, or
mis-filed under `4050 PC/Games`.

**Confirmed against a real indexer, not just the spec.** A Usenet indexer's `t=caps`, read
2026-11-14, advertises:

| | |
|---|---|
| Console subcategories | NDS, PSP, Wii, Xbox, PS3, PS4, NSW (`1110`, a custom id for the successor) |
| Search mode | `search` with `q,group` |
| Custom categories (100000+) | `100001 Other` only |
| **Retro category** | **none** — not as a console subcategory, not as a custom id |

So the taxonomy reading is not theoretical. A large general indexer carries console
content from the DS/PSP era onward and offers no way to ask for anything older,
which means a retro lookup there is a plain title search over releases whose
platform is whatever the uploader put in the name.

Two useful corollaries from the spec text:

- An empty `q` returns all items within limits for the matching categories, which
  makes per-category volume measurable — but Ether's search requires a non-empty
  query, so the plugin cannot use it either.
- Category-scoped queries degrade silently: unsupported categories are "simply
  skipped" rather than reported.

## What Ether already does, so that we do not

Worth stating plainly, because it is why this page contains no integration work:

| Concern | Owner |
|---|---|
| Provider credentials, OAuth/token refresh | Ether |
| Which indexers and debrid accounts exist | Ether, configured by the operator |
| Rate limits per service | Ether |
| `CheckCached` across the configured accounts | Ether |
| Acquisition, including the Usenet NNTP side | Ether |
| `Debrid.CachedOnly` policy | Ether setting, and part of the resolver cache key |
| Cache invalidation when that setting changes | Ether |

The vendor limits below are context for what Ether absorbs, not limits the plugin
implements:

- **Real-Debrid** — 250 requests/minute; documented errors include
  `35 Infringing file` and `29 Torrent too big`. `instantAvailability` is no longer
  in its published method list, though the route still answers `401` rather than an
  unknown-method error, so it survives behind auth.
- **AllDebrid** — no batch check; `magnet/upload` *is* the check, returns `ready`,
  and creates a magnet subject to **30 active magnets**; 12/second, 600/minute.
- **TorBox** — batch `checkcached` for torrents **and** usenet, with `list_files`
  returning names and sizes inside a cached item; 300/min overall, but only
  **60/hour** for creating uncached torrents and usenet downloads.

`list_files` is the one detail worth knowing even though the host does not surface
it: it is the only cheap source of *declared* per-file name and size for a cached
item, which is exactly the evidence a DAT pre-match wants. `SourceCandidate` carries
no file list, so today the plugin learns the contents only after acquiring.

## Torrent-level access: what the platform gives you

A debrid account does two things an HTTP download cannot, and both were verified
against the provider documentation.

### 1. Per-file selection inside a multi-file torrent

A torrent with 4,970 files does not have to be downloaded whole. Every provider
exposes the files individually:

| Provider | Mechanism |
|---|---|
| Real-Debrid | `POST /torrents/selectFiles/{id}` chooses files; `GET /torrents/info/{id}` lists them |
| AllDebrid | `POST /magnet/files` returns the folder tree with a per-file link (`l`) |
| TorBox | `GET /torrents/torrentinfo` lists files; `GET /torrents/requestdl?file_id=` fetches one |

So one file can be served out of a bulk set, which is the reason bulk sets stop
being disqualified for a per-game lookup.

Two limits are worth recording. AllDebrid documents an unpacking phase
(`statusCode 2 — Compressing / Moving`) and an unpacking failure
(`6 — Internal error on unpacking`), so its pipeline does more than file splitting;
whether Real-Debrid and TorBox also extract an archive *inside* a torrent is **not
verified**. And per-file selection only helps when the torrent is **cached** —
otherwise the provider downloads the whole torrent, and paying a 137 GiB transfer for
one 64 MB ROM is not a trade worth making.

### 2. Internet Archive items are torrents, and the infohash is free

This is the finding that joins the two halves of this work. Every archive.org item
has a `_archive.torrent`, and its infohash is already in the metadata — no torrent
download, no bencode parsing:

```json
{ "name": "<item>_archive.torrent", "source": "metadata",
  "btih": "<infohash>", "size": "540367" }
```

Verified on real items:

| Item | Files | `btih` |
|---|---|---|
| a No-Intro item | 2,776 | `<infohash>` |
| a DS item | 5,516 | `<infohash>` |
| a PlayStation item | 3,866 | `<infohash>` |

The torrent's file list is the item's file list, one for one, and each torrent
`length` equals the size `/metadata` reports — 3,866 of 3,866 and 2,756 of 2,756 on
the items checked.

**But the metadata is strictly richer than the torrent, and this settles what a
torrent is good for.** Internet Archive adds non-standard per-file `sha1`, `md5` and
`crc32` keys to its torrent entries — not part of the BitTorrent spec, whose `info`
dict carries only a `pieces` list of SHA-1s over the *concatenated stream*. Even so,
on a No-Intro item, 313 of the 2,776 entries carry **only `length` and `path`**: no hash
at all, while `/metadata` has a SHA-1 for every one of them, and torrent `length`
agreed with metadata size on all 2,776.

| | `/metadata` | `_archive.torrent` |
|---|---|---|
| Per-file SHA-1 | **2,776 / 2,776** | 2,463 / 2,776 |
| Per-file size | yes | yes |
| Cost | 1 request | 1 request + parse (540 KB) |
| `btih` | same response | the payload itself |

So the torrent is an alternative **transport**, never an alternative **index**.
That gives the correct ordering, and it is the reverse of checking debrid first:

```
metadata (btih + every file's sha1, size)   <- free, one call, strictest evidence
  -> match DAT by sha1                         (no download, no debrid call)
  -> is the btih cached with a provider?       <- transport choice only
       yes -> debrid fast path, select that file
       no  -> direct range fetch from archive.org, or IA's own torrent tracker
```

Cache-checking before `describe()` would spend a debrid call to learn strictly less
than one metadata call already returns, and per-file selection needs a file chosen by
hash first anyway.

An Internet Archive item is therefore addressable as a **torrent candidate**: take
`btih` from metadata, ask the host to cache-check it, and if cached, select the one
file and serve it. Consequences:

- **It is a legitimate `SourceCandidate`.** The plugin can mint one itself — it does
  not need an indexer to supply the hash. This is the concrete use for the open
  question in [sources.md](sources.md) about whether `debrid_check` accepts bare
  hashes from anywhere.
- **`btih` coverage is 78%, not 100%.** Of 40 sampled items across eight platforms,
  31 carried a torrent. `psx` was the weakest at 2 of 5. So the fast path is a bonus
  on top of direct fetch, never a replacement for it.
- **It does not remove the extraction step** for wrapper items. A No-Intro
  torrent contains `.7z` files, so a cached acquire yields the `.7z` and
  `providers.extract` still has to open it — unless the provider unpacks, which is
  unverified.
- **Its yield is measured, and it is zero.** Of 18 Internet Archive infohashes across
  `nds`, `psp`, `ps2`, `gba`, `snes` and `psx`, a TorBox account had **none** cached —
  while 15 of 22 popular tracker ROM torrents were. See
  [The field result](#3a-the-field-result-and-it-splits-the-idea-in-two). Debrid is
  not the route for archive items; the archive's own metadata is.

### 3. What a debrid file list can and cannot contain

The tempting version of this idea is that a cache check returns *the file set and its
hashes*, making any torrent an instant index. Half of that is right.

**What it can return: names and sizes.** `list_files` on TorBox's `checkcached`,
`torrents/info` on Real-Debrid and `magnet/files` on AllDebrid all expose the files
inside a cached item.

**What it cannot return: a DAT-matchable hash.** Not because a provider is stingy —
because the value does not exist. A BitTorrent v1 `info` dict holds a `pieces` string:
20-byte SHA-1s over the whole concatenated file stream, not per file. Per-file hashes
appear only in Internet Archive's own torrents, as an extension, and even there they
are incomplete. No third-party debrid relays non-standard fields, so a torrent's file
list is names and sizes, full stop.

That is still useful, because name + size is exactly the declared evidence
`match_file` already accepts, and for a **single-file** torrent the `length` *is* the
ROM's size. It is not enough for a wrapper torrent, where the length is the archive's.

**And "throw it onto debrid" is not free.** On Real-Debrid and AllDebrid a cache
check is a *mutation*: `addMagnet` or `magnet/upload` creates a torrent, AllDebrid
caps those at **30 active magnets**, and each has to be deleted afterwards. Only
TorBox documents a batch `checkcached` that takes bare hashes and changes nothing.
So "probe every torrent I find" is a TorBox-shaped operation, not a general one.

### 3a. The field result, and it splits the idea in two

A real TorBox account was measured on 2026-11-14, against 40 distinct infohashes: 18
Internet Archive bulk sets and 22 popular tracker torrents.

**The check works.** The strong control — three torrents the account already holds —
came back 3 of 3 cached, and the response shape is now pinned:

```json
{ "success": true, "data": {
    "<hash>": { "name": "...", "size": 697307243, "hash": "<hash>" } } }
```

A cached hash is a key in that mapping; an absent one is a miss. This is *not* the
`total_size`-style shape assumed earlier — the payload describes each hit with `size`,
not `total_size`, which is the tell that the earlier guess was wrong.

Be precise about the mechanism, because it bounds what this measurement proves: the
probe keys off **presence alone** and never reads `size`, `name` or any other field.
An uncached hash is *absent* from `data` rather than present with a null value, and
that is what makes the distinction unambiguous. The cost is that a hash reported
present is taken as cached on the strength of one dictionary key — the probe pins that
the request shape is accepted and that the provider groups results by infohash, not
that any particular file is retrievable.

**Internet Archive: 0 of 18 cached. Tracker: 15 of 22 cached (68%).**

| Source | Cached | Note |
|---|---|---|
| Internet Archive bulk sets | **0 / 18** | every platform, every item |
| Public tracker ROM torrents | **15 / 22 (68%)** | the popular ones, as expected |

The headline "15/40 = 37.5%" is an artefact of mixing the two samples. Split apart, the
result is unambiguous, and it validates the prediction that IA's niche preservation
sets are not what a debrid cache is built from — while showing that popular tracker
content very much is.

This inverts the earlier ordering advice, and the two sources turn out to be
**complementary rather than competing**:

| Source | Discovery | Fetch |
|---|---|---|
| Internet Archive | sweep sets → `describe()` → match by `sha1`: 10,955 records in 36 calls | **direct range fetch**. Debrid has nothing cached, so the fast path does not exist here |
| Tracker torrents | indexer search, `<game> <platform>` shape | **debrid fast path**, 68% of the time. Plus per-file selection out of a bulk set |

That is a better answer than either path alone: the source with the hash index and no
cache gets direct fetch, and the source with a cache and no hash index gets debrid.
Neither needs the other's mechanism.

What was wrong before this measurement, and is now corrected:

1. **The `hash` parameter was comma-joined.** TorBox declares it as an array, which
   means `hash=a&hash=b`. Sending `hash=a,b,c` is one invalid hash and the endpoint
   answers `200` with no matches. Fixed, pinned by
   `test_the_first_attempt_repeats_the_hash_parameter`.
2. **A failed check was recorded as "not cached".** Failures are now `None`
   ("unknown") and printed. Pinned by
   `test_a_bad_token_raises_rather_than_reporting_uncached`.
3. **A bad token produced a confident zero.** Now every encoding failing raises, and
   the control test runs first. If the controls come back 0 cached *and* the sample
   comes back 0 cached, the probe prints `VERDICT: unmeasured` and exits non-zero,
   because those two facts together are indistinguishable from a broken request.

The exit condition is deliberately `control failed and nothing cached`, not `control
failed`. A check that is broken in the usual way answers "absent" for everything, so it
cannot manufacture positives; therefore any positive result proves the request format
worked, and the rate below it needs no control. What the control gates is the *zero* —
the one answer that a silently-truncated, mis-encoded or unauthorised request also
produces. That is why 0/18 on Internet Archive is reportable at all: the 15 tracker
hits in the same run are the proof that the channel was open while those 18 came back
empty.

The lesson worth keeping: **two of the three versions of this probe reported "0 cached"
and both were wrong.** A measurement that can be silently wrong is worse than no
measurement, which is why the control is not optional.

### 4. Is debrid actually faster?

For Internet Archive the question is moot: **0 of 18 items were cached**, so there is
no hit to time. The direct range fetch is the only path there, at archive.org's
measured **1,410–3,936 ms** first byte ([time-to-play.md](time-to-play.md)).

For tracker torrents it is the live question, and 68% of the sampled ones were cached.
A debrid redirect is served from provider-backed storage and should beat the archive's
latency, but *should* is not a measurement. What remains:

- **First-byte latency on a cached tracker item**, against a direct fetch of the same
  bytes. One cached torrent, one range request each.
- **The cost of a miss.** A miss is an acquire — slower than any direct fetch — so the
  ordering must put `cached` ahead of everything else, which
  [matching.md](matching.md) already requires.

Neither changes the architecture, and both are cheap to run once the indexer is
answering. They are in the blocked list below rather than in the findings.

Worth being precise about what this does *not* change: the torrent still carries no
content hash. `btih` identifies the item container, exactly as it identifies a
release container. Verification against the DAT happens after retrieval either way.

## Searching the indexes for ROMs — measured

Ether fans `indexer_search` out to every Newznab and Torznab indexer the operator
has configured, so the practical question is not *which* indexer but **what title
string finds ROMs**, and what comes back. Since Ether passes only `Title`, the query
string is the plugin's entire lever.

Measured against a public tracker JSON API that returns the same fields a Torznab
result carries — `name`, `info_hash`, `size`, `num_files`, `seeders`, `category` —
so a recipe that works there transfers to `SourceCandidate`. Twenty games across
eight retro platforms, plus a per-platform discovery sweep.

Caveat that bounds every number below: this is one **general** tracker, not a
ROM-focused indexer. The figures are a floor. A specialised Torznab indexer will do
better, and the *shape* of the finding is what should travel, not the percentages.

### Two intents want opposite queries

| Intent | Query | Result |
|---|---|---|
| Catalogue discovery | `<platform> roms` | 49 of 49 top-50 SNES results were ROMs of the right platform; NES 49/49, Genesis 22/22, GBA 48/48, N64 36/36, NDS 48/48 |
| Specific game | `<game> <platform>` | 11 of 20 games had a usable ROM at **rank 1** |
| | `<game>` alone | 5 of 20 |
| | `<game> rom` | 7 of 20 |
| | `<game> roms` | 5 of 20 |
| | `<game> <platform> rom` | 5 of 20 |
| | `<game> no-intro` | **0 of 20** |

Two things to take from that:

- **The ROM marker helps discovery and hurts lookup.** `roms` raises discovery
  precision to near 100% and *lowers* a game lookup from 11 to 5, because it biases
  the ranking toward collections.
- **`no-intro` is worthless as a term here** — 0 of 20 games, and only 15 of 50
  results even ROM-shaped with a median of 480 files. It was also the clause that
  broke the Internet Archive queries, for an unrelated reason; it is a label, not a
  search term.

### Confirmed on a second indexer, of the other protocol

The same six shapes were then run against **the Usenet indexer** — a Newznab/Usenet indexer, not a
Torznab tracker — over the same 20 titles (2026-11-14). This is the comparison that
makes the finding trustworthy, because the two protocols search differently.

| Shape | Torznab tracker | Newznab (the Usenet indexer) |
|---|---|---|
| `<game>` | 3 / 20 | 1 / 20 |
| **`<game> <platform>`** | **11 / 20** | **11 / 20** |
| `<game> rom` | 7 / 20 | **0 / 20** |
| `<game> roms` | 5 / 20 | **0 / 20** |
| `<game> <platform> rom` | 5 / 20 | **0 / 20** |
| `<game> no-intro` | 0 / 20 | 0 / 20 |

**`<game> <platform>` is the shape to ship, and it is protocol-independent.** Eleven of
twenty titles found on a BitTorrent tracker *and* eleven of twenty on a Usenet indexer,
from two unrelated services over two different protocols. That is as close to a
portable rule as this work produces, and it is the one thing that survived every
sample.

**The ROM markers are tracker-only.** On the tracker, `rom` cost coverage (11 → 7) but
still found games. On the Usenet indexer the same token took coverage to **zero**. The likely
mechanism is that Usenet releases are scene-named — `Game.1989.GB.NTSC-GROUP` — and
contain no `rom` token at all, so an AND-over-terms query matches nothing. Adding a
token that never appears in a release name does not filter results, it eliminates them.

The practical consequence: **`rom`, `roms` and `no-intro` must never be appended to a
game query.** They are discovery vocabulary for one protocol, and poison for a lookup
on the other. `--shapes` on the probe now reports mean results and a count of
empty-query runs alongside the hit counts, so this distinction is measurable rather
than inferred: a shape scoring zero **with zero results** is too narrow for that
indexer's naming; a shape scoring zero **with results** is naming the wrong thing.

The Usenet indexer also confirms the taxonomy finding directly: it advertises all twelve console
subcategories (NDS through PS4, plus `1110` for the Switch successor) and **no retro
category**, in the console tree or the `100000+` custom range.

### The platform word has to be the word the scene uses

The 11/20 headline hides a perfect split, and the split is the useful part. Grouped by
platform, on the Usenet indexer:

| Platform | Games tried | Found | Queries returning **zero** | Mean results |
|---|---|---|---|---|
| snes | 5 | **5** | 0 | 4.2 |
| nes | 5 | 3 | 0 | 8.2 |
| n64 | 1 | 1 | 0 | 3.0 |
| nds | 1 | 1 | 0 | 1.0 |
| psx | 1 | 1 | 0 | 10.0 |
| **genesis** | 2 | **0** | **2** | **0.0** |
| **gba** | 3 | **0** | **3** | **0.0** |
| **gb** | 2 | **0** | **2** | **0.0** |

Every one of the seven zero-result queries is on `genesis`, `gba` or `gb`, and every
`genesis`, `gba` and `gb` query returned zero. On the five platforms where the token
works, 11 of 13 games were found. On the three where it does not, 0 of 7 — with no
results at all, not merely no usable ones.

This is not a recall gradient, it is a cliff, and the correlation is exact. The
*mechanism* was a hypothesis, and `--alias` has now **refuted it for two of the three
platforms**:

| Platform | Game | abbreviation | spelled out | bare |
|---|---|---|---|---|
| genesis | Genesis game 1 | 0 | `Mega Drive` → **0** | 10 |
| genesis | Genesis game 2 | 0 | `Mega Drive` → **0** | 10 |
| gba | GBA game 1 | 0 | `Game Boy Advance` → **0** | 10 |
| gba | GBA game 2 | 0 | — → 0 | 0 |
| gba | GBA game 3 | 0 | — → 0 | 0 |
| gb | Game Boy game 1 | 0 | `Game Boy` → **2** | 10 |

`--alias` reported one recovery out of six. Spelling out the system rescued exactly one
title — the one on `gb` — and returned nothing for both Genesis games and GBA game 1.
So the vocabulary theory survives in miniature and fails as an explanation: if the words
were the problem, `Mega Drive` would have found Genesis game 1, which is among
the most widely distributed console releases in existence.

The likelier reading is that this index simply does not carry Genesis or GBA content in
volume, and no wording will conjure it. That is a statement about the index, not the
query, and it is the useful kind of negative result: **the plugin should not spend
queries on those platforms through this indexer**. `gb` is the exception, and it is one
title deep — not enough to build a rule on.

A caution about reading the `usable` column of that table: it is zero for every spelled
row except the Game Boy one, and that is not a second failure. When the spelled query succeeds,
the results are still named `<game> (UE).zip` — the *query* carried
`Mega Drive`, the *release name* does not. So a rule that confirms a system by finding
its name in the title cannot confirm these at all. Which generalises: **for systems
whose releases do not name their console, platform identity cannot be read off the
title**, and confirmation has to come from the extension, the indexer's category, or the
DAT, which is what the plugin trusts anyway.

The original hypothesized fix was an alias table with a measured zero-rate per alias.
The measurement says an alias table would have bought one title out of six, so it is
not worth building on this evidence. What replaces it is the operating rule:

> The platform token must be a string a release name can contain, and that has to be
> chosen per platform and checked, because a wrong one costs everything rather than
> some.

That is the third appearance of one bug in this document. The Internet Archive work hit
it as `title:("nds")` matching nothing because the slug was not mapped to a display
name; the `rom` marker hit it by being protocol-specific vocabulary; and now three of
eight platform tokens return nothing at all.

The anticipated fix was an alias table. The measurement says an alias table would have
bought **one title out of six**, so building one on this evidence would be inventing a
structure to hold a result that is mostly "not in this index". The rule worth keeping is
the diagnostic rather than the table: **when a platform-scoped query returns zero, run
`--alias` before concluding anything**, because "wrong word" and "absent content" look
identical in the shape table and only one of them is worth engineering around.

The reframe on the 11/20: **the five working platforms scored 11 of 13.** The headline
is the average of a solved problem and a broken one.

### The platform token helps here and hurts on Internet Archive

This is the one place the two sources invert, and it is why a shared recipe would be
wrong:

| Source | Bare title | Title + platform |
|---|---|---|
| Internet Archive ([archive-search.md](archive-search.md)) | **10 / 10** | 3 / 10 |
| Torrent indexer (this page) | 5 / 20 | **11 / 20** |

The reason is naming. A release name is typically
`Mario Kart DS (E) NDS ROM` — it names the console. An Internet Archive *item title*
usually does not mention the console at all, so the clause only subtracted. The
lesson is per-source: the plugin's query construction cannot be a constant, and the
provider is the right place for that knowledge — the same conclusion
[providers.md](providers.md) reaches for the archive.

### Title matching over-reports by about 3.4×

Counting a result as a hit because its name contains every token of the game gives
17 of 20 games. Judging strictly — ROM of the game, on the correct system, not a
video, port, hack, collection or VC inject — gives **5 of 20** on the same query.

Classifying the first result of a bare-title search over 20 games:

| First result was | Count |
|---|---|
| wrong media (film, TV, music, adult) | 9 |
| ambiguous (right name, no platform evidence) | 5 |
| correct and usable | 3 |
| wrong variant (hack, translation, VC inject) | 1 |
| unrelated | 2 |

Concrete false positives observed: a film rip matched a SNES game of the same
series; a Wii compilation matched the NES game it descends from; a 1080p TV
episode matched a Game Boy game; `<game>.NTSC.VC.Wii` is a Virtual Console
inject, not an N64 ROM.

So a name match is a **hypothesis with a roughly one-in-three strike rate**, which is
exactly the position [matching.md](matching.md) already takes. The DAT check is not
belt-and-braces here; it is doing most of the work, and the cost of a wrong guess is
a wasted download rather than a wrong game.

### Choosing a download when there is no hash: reject first, then rank

That one-in-three hit rate is the whole argument for a rating step, and the question
this raises — should the plugin score candidate releases the way the *arr family does —
has an answer that is **yes, but the rejects matter more than the score**.

Sonarr, Radarr and Lidarr all do the same three things in the same order: discard
releases that are unacceptable, score the survivors on weighted cues, and take the
highest score above a minimum. The ordering is not incidental. A score is an *ordering*
device; it cannot exclude anything, because enough small positive weights will always
lift a bad release above a low threshold. Exclusion has to be a separate, prior step.

This repository already has both halves, in different places:

- `providers/identity.py` grades an outcome as `verified`, `evidence`, or `unverified`,
  and `evidence` means "title and size agree and nothing stronger does — shown for
  review, never served". That is exactly the pre-download honesty a rating system needs,
  and the tier already exists.
- `providers/quality.py` scores an item over five fields against a `DEFAULT_MINIMUM = 2`,
  and its docstring already warns that a naive gate hides a whole catalogue. The shape —
  score plus threshold — is there, though it scores *listing enrichment*, not release
  choice.

What is missing is the tier between them: a judgement formed from a search result alone,
before any bytes exist. Measured against real data, the design has one non-obvious
requirement.

**The rejects must ask for positive evidence, not for the absence of junk.** The first
version of `--fallback` accepted anything that named the game, named no other console,
and escaped the video, porn, hack and collection filters. Against a live indexer it
offered four candidates:

| Reported as a ROM candidate | Actually |
|---|---|
| the game's name with `[2020]` after it | a film |
| a numbered issue named like the game | a comic |
| a band named like the game | an album |
| a record named like the game | an album |

All four pass every blacklist. The blacklist approach cannot work, because the ways to
be junk are unbounded — music, comics, audiobooks, magazines, subtitles, cracks — while
the ways to be a ROM release are few. A ROM release carries a region or revision
qualifier in parentheses, or a ROM file extension. None of those four carries either, and
every real release name tested carries at least one. That is a test that terminates;
a blacklist is a test that grows.

**The score then orders what the rejects let through.** Ordering is what a download
decision consumes, and it is where the cheap wins are, all from the name alone:

| Candidate for `Golden Sun` | Score | Why |
|---|---|---|
| `Golden Sun (USA) [!].gba` | 13 | verified dump flag |
| `Golden Sun (USA) (Rev 1).gba` | 12 | later revision |
| `Golden Sun (USA).gba` | 11 | clean, exact title |
| `Golden Sun - The Lost Age (USA).gba` | 7 | a *different* game, sequel |
| `Golden Sun (USA).zip` | 7 | wrapped: says nothing about the system |
| `Golden Sun (Japan) [b].gba` | **−1** | **bad dump** |

The bad-dump penalty is the one that must never be a tie-break. A hash match on a
`baddump` record is already refused by `identity.py` — "a hash hit on a `baddump` record
does not become a verified item because the maths worked" — and the same reasoning
applies *before* a download: no combination of nice-looking words makes a known-bad dump
worth fetching.

What the score cannot do is decide. It cannot tell `Golden Sun (USA)` from a hack that
reuses the name, cannot see whether the archive contains the ROM or a readme, and cannot
know that the platform is right when the release never names its console. So the rule is
the one `identity.py` already encodes: **the score chooses what to try, the DAT decides
what to serve.** A candidate promoted by its score arrives as `evidence` and stops there
until a hash settles it.

Two limits on the numbers above. The weights are guesses chosen to satisfy the orderings
in that table, not fitted to any labelled set, so treat the *ordering* as the finding and
the arithmetic as arbitrary. And nothing here was measured on a corpus large enough to
say the rate improves: the claim is that a garbage candidate ranks below a clean one,
which the live junk and the live releases both support, not that the plugin's hit rate
goes from 33% to some better figure. That would need a labelled sample of real release
names scored blind, and it is cheap to produce from the CAS/DAT pairs the plugin already
holds.

This rule is implemented as `providers/release.py`, with `scripts/probe_indexer.py`
delegating to it rather than keeping a second copy — the probe measured the prototype and
the provider owns the decision. Platform confirmation, which is the other half of the
same judgement, is in [platforms.md](platforms.md#confirming-a-platform-before-the-bytes-arrive).

### Bulk sets: rejected by title, usable by file list

Of the ROM-shaped discovery results, 11–17 of every ~49 were more than 100 files or
over 5 GiB, with names of the form `<count> <platform> ROMs`.

They **cannot be found by title**. Re-running the 20-game sample while treating a
multi-game set as usable changed the count not at all — 11/20 either way — because a
set named `<count> Nintendo DS Roms` does not contain the words `Mario Kart DS`.

A debrid provider can, however, enumerate the files *inside* a cached torrent, and
that is what makes a bulk set usable. Measured against the real No-Intro DS set
(`example-ds-set`, 5,516 files):

| Against 17,178 `nds` DAT records | Count |
|---|---|
| normalised **name** present in the set's file list | **5,407 (31.5%)** |
| name **and** size present | **0** |

The zero is the wrapper/size distinction again: those 5,516 entries are `.zip` files,
so a torrent length is the archive's compressed size, not the ROM's. On a
*direct-file* set the two agree — verified as 3,866 of 3,866 entries on `example-psx-set`.
Torrent `length` is a reliable size; it is just the size of whatever the torrent
stores.

So the rule is not "bulk sets are bad for one game". It is:

- **Direct-file bulk set** → the file list carries name *and* ROM size, which is the
  same declared evidence `match_file` already uses.
- **Wrapper bulk set** → the file list carries the *archive* name only. Name matching
  still finds 31.5% of a platform's DAT, but the size proves nothing and the content
  still has to be extracted after download.
- **Neither is findable by title**, so this needs the host to return a torrent's file
  list. `SourceCandidate` cannot today.

### Where the file list is already available, and it is better than debrid's

This is the correction that reorders the whole strategy. **Internet Archive metadata
lists every file with its SHA-1, CRC32 and size**, and the provider's `describe()`
already returns them. A bulk set there is not a bulk set from the plugin's point of
view — it is a hash index. Sweeping six set items per platform resolved **10,955 DAT
records in 36 metadata calls**, including 98.5% of GBA and of GB, every match decided
by `sha1` rather than by name. The numbers are in
[archive-search.md](archive-search.md#12-a-set-item-is-a-per-platform-index-and-describe-already-reads-it).

That inverts the priority in three ways:

| | Internet Archive | Indexer → debrid |
|---|---|---|
| Per-file hash | **Yes**, from one metadata call | No, ever |
| Per-file size | Yes, and it equals the ROM's for direct-file sets | Yes, but equals the *archive's* for wrapper sets |
| Cost to enumerate | 1 request per item | 1 cache check per torrent, plus an acquire |
| Bulk set usable for one game | **Already, with no download** | Needs a cache hit, selection and a download |
| Discovery strategy | Sweep sets, then fall back to search | Search per game |

So the debrid route is not the way to reach the middle 30% on Internet Archive; the
existing `describe()` path already reaches it. Debrid earns its place for content the
archive does not have, and that is a narrower claim than this page first made.

`list_files` still matters for indexer candidates: without it, a torrent's contents
are invisible until it is acquired, and a bulk set cannot be pre-matched at all.

### Seeders decide whether any of this is reachable

The chosen result had a median of 5 seeders, with 1 of 5 at zero. Discovery for Game
Boy found only 5 of 14 ROM results with any seeders at all. A candidate with no
seeders and no debrid cache hit is unbuyable, so ordering has to account for both,
and `cached` — when the host can observe it — should outrank seeders.

### Category filtering does not work, and cannot be relied on

On the tracker's own category tree, a `<platform> roms` query spread across
`Games` (400/81 of 86), `Games > Other` (499/43 of 86) and even `Applications`
(306/1). Console ROMs do not have a category of their own there, and
[the Newznab taxonomy](#4-the-search-is-title-only-and-the-taxonomy-has-no-retro-category)
has no retro console category at all. Ether ignores `Category` in any case, so the
only workable filter is client-side, on the name.

### What this implies for the plugin

| Concern | Decision |
|---|---|
| Discovery query | `<platform display name> roms` |
| Game query | `<DAT game name> <platform token>` — no `roms`, no `no-intro` |
| Platform token | Required for indexers; must not be added on Internet Archive |
| Category | Never; filter on the returned name instead |
| Bulk sets, by title | Reject for a game lookup — the name never contains the game |
| Bulk sets, by file list | **Prefer**, when the host can return one: one set covers up to a third of a platform's DAT |
| Result filter | Drop video markers, foreign-platform tokens, hack/translation markers, and `VC`/`inject` |
| Ordering | `cached` first, then seeders; treat zero-seed uncached as unavailable |
| Transport | Internet Archive: `describe()` → match by `sha1` → direct range fetch, because nothing is cached. Tracker: search → cache-check → per-file select |
| Budget | One search per game per indexer set, and Ether meters the owner's indexer quota |

Everything above is a *title-string* decision, so it fits the `indexer_search`
surface exactly as it is today — with one exception. **Bulk sets need a file list**,
and that is the single host capability this analysis says is missing. See
[Torrent-level access](#torrent-level-access-what-the-platform-gives-you).

## What the plugin must do

The plugin's share is narrow and all of it is judgement:

| Step | Ours |
|---|---|
| Build the query | Per intent, and per source: `<platform> roms` for discovery, `<game> <platform>` for a lookup, and never `no-intro`. See *Searching the indexes for ROMs* above |
| Parse what comes back | Release naming. `Mario Kart DS (E) NDS ROM` is not No-Intro naming, so every candidate needs platform/region/revision parsing before it can be scored |
| Filter | Drop video markers, foreign-platform tokens, hacks, translations and VC injects |
| Bulk sets | Reject them by title — the name never contains the game. Take them by **file list** when the host returns one: for an Internet Archive item `describe()` already gives names *and* SHA-1, so a set is a hash index there; for a torrent it needs an upstream field |
| Score | Title and size only, at a confidence level high enough to offer |
| Report cache status | Only what was observed. `unknown` is never `cached` |
| Acquire | Through Ether, so the owner's policy decides |
| Verify | Hash the fetched bytes against the DAT. Unchanged, and the only step that decides anything |

This is a fallback path, in the shape [source-delegation.md](source-delegation.md)
proposes: off by default, tried only after every provider has declined, and never a
replacement for the provider contract.

## What is measured, and what is not

Measured (Ether source, vendor documentation, unauthenticated responses, indexer queries; 2026-11-14):

- The three `ResolveSources` kinds, their permissions, and the `SourceCandidate` shape.
- That `SourceQuery` has no NZB field, so Usenet cache state is unreachable.
- That `sources` is not declared in `manifest.json`.
- Newznab categories and attributes; Torznab's `infohash`/`magneturl`, from
  Prowlarr's parser and XSD.
- Vendor rate limits and caps for the three debrid services.
- **Query strategy for ROMs**, on a public general tracker: discovery precision,
  per-game hit rate for six query shapes, the strict-vs-token gap, bulk share,
  seeding, and that category filtering does not separate ROMs.
- **The same six shapes on a Newznab/Usenet indexer (the Usenet indexer)**, which is the
  cross-protocol check: `<game> <platform>` scored 11/20 on both, while the ROM
  markers that help a tracker (7/20) scored **0/20** on Usenet. Its `t=caps` also
  confirms directly that no retro console category exists.
- **Per-file selection** on all three debrid services, from their method lists.
- **Internet Archive items are torrents**: `btih` present for 31 of 40 sampled items
  (78%), torrent file list identical to the item's, and torrent `length` equal to the
  reported size on every entry checked.
- **Metadata is strictly richer than the torrent**: it carries a SHA-1 for every file
  where the torrent omits one for 313 of 2,776 entries.
- **A torrent file list carries no content hash**: BitTorrent v1 has per-piece SHA-1s
  over the concatenated stream, and IA's per-file extension is incomplete. Names and
  sizes only.
- **Bulk-set addressability**: 5,407 of 17,178 `nds` DAT records (31.5%) matched by
  normalised name inside one No-Intro set's file list, and **zero** matched on
  name-and-size because that set stores `.zip` files.
- **Sweep-first coverage on Internet Archive**: 10,955 DAT records resolved by
  `sha1` from 36 `describe()` calls — see
  [archive-search.md](archive-search.md#12-a-set-item-is-a-per-platform-index-and-describe-already-reads-it).

Not measured, and blocking:

- **A ROM-focused indexer.** Both samples are general-purpose services — one public
  tracker, one general Usenet indexer — so every figure is a floor. A specialised
  indexer remains the case most likely to move the conclusion, and the shapes are the
  same six either way, so it is one command.
- **First-byte latency on a cached tracker item**, against a direct fetch of the same
  bytes. Cache-hit rate is now measured (68% on tracker torrents); the latency
  comparison that would justify preferring the debrid redirect is not.
- **Whether debrid extracts an archive inside a torrent.** AllDebrid documents an
  unpacking phase; Real-Debrid and TorBox do not. If they do, a wrapper bulk set
  arrives already opened and `providers.extract` is bypassed.
- **Whether release names can be parsed to No-Intro identity** well enough to feed the
  existing name-resemblance rule, as opposed to only token matching.
- **Requests per resolved game**, against the owner's indexer budget, once Ether is
  fanning out to more than one indexer.
- **How many of the platform-scoped misses are recoverable.** Measured once, and the
  first answer was an artefact of the instrument: `--fallback` reported zero recoveries
  across seven titles that each returned ten results, because the pass was scored with
  the rule the fallback exists to work around (see *Indexer recall* below). Seven of
  the nine misses are now *unconfirmed* rather than resolved — the titles are printed
  for inspection, and whether they are the right system is a judgement call worth
  making before the recipe is trusted.

## What would let this be finished

Because Ether owns the providers, what is missing is configuration and permission
rather than keys handed to this repository:

1. **`permissions.sources: "search"` in the manifest.** One line, and it is the only
   thing between these docs and a first measurement of the real surface. Worth doing
   on its own.
2. **A file list on `SourceCandidate`.** This gap is about **indexer candidates only**:
   an Internet Archive item already exposes every file with its SHA-1 through
   `/metadata`, so a set there is fully addressable today. For a torrent, the
   contents are invisible until acquire. `list_files` exists on TorBox's cache check,
   `torrents/info` on Real-Debrid and `magnet/files` on AllDebrid — the host already
   has the data, it just does not return it, and without it a bulk torrent cannot be
   pre-matched at all.
3. **An Ether instance with indexers configured**, ideally including one that carries
   console content. That is what turns the tracker numbers from a floor into an
   answer, and lets the same six query shapes be compared across indexer types.
4. **A debrid account on that same instance**, to measure cache-hit rate — including
   on Internet Archive `btih` values — and to see whether `Debrid.CachedOnly`
   behaves as documented on an uncached candidate.
5. **A scope decision**: metadata only (search results, cache flags, sizes), or may
   one candidate be acquired to prove the round trip the way the Internet Archive
   work proved extraction? The first answers most of it; the second proves the
   pipeline.

With those, the measurements are direct analogues of the archive work: the six query
shapes for recall, cache-hit rate on what comes back, and request cost per resolved
game.

## How to help test it

Two things cannot be measured from here, and they split cleanly into "you can do this
without giving anyone a secret" and "this needs your Ether instance".

### 1. Cache-hit rate — you run it, only the counts come back

`scripts/probe_debrid.py` answers the question that decides everything else: **does a
debrid provider actually have Internet Archive items cached?** It runs locally, reads
the token from the environment, never prints it, and writes a results file with no
token and no infohashes in it.

```sh
export DEBRID_TOKEN='<your api token>'      # fish: set -x DEBRID_TOKEN '...'
python3 scripts/probe_debrid.py --provider torbox --latency
```

TorBox is the default because its `checkcached` is read-only and takes bare hashes.
The other two use POST endpoints that create state, so they need `--allow-mutation`:

```sh
python3 scripts/probe_debrid.py --provider realdebrid --allow-mutation
python3 scripts/probe_debrid.py --provider alldebrid --allow-mutation   # creates magnets
```

What it reports, and what each number settles:

| Output | What it decides |
|---|---|
| items sampled vs items with a `btih` | whether the fast path has anything to work with at all (measured here at 78% before your account) |
| **cached / distinct hashes** | **the whole idea.** Near zero and the fast path is dead; a useful share and it is worth building |
| per-item table | whether hits cluster on popular platforms or are spread thin |
| direct-latency line (`--latency`) | the baseline to compare a hit against |

Send back the four counts and the table. If you pass `--json results.json` the file
is safe to attach — it deliberately excludes the token and the infohashes.

### 2. Indexer recall — needs a key, not a permission

The other half is answerable the same way, because it talks to the indexer directly
rather than through Ether. `scripts/probe_indexer.py` speaks Newznab/Torznab, which is
what Ether's indexers speak, and measures the one thing Ether controls: the title
string.

```sh
cd ether-romm-plugin
export INDEXER_URL='https://your-indexer/api'
export INDEXER_KEY='<api key>'
python3 scripts/probe_indexer.py --caps --shapes
```

`--alias` is a two-minute follow-up worth running alongside either of the above, because
it tests the finding most likely to waste the plugin's effort: whether the platform
token it sends is a string the index can match at all. See *The platform word has to be
the word the scene uses* above for why the abbreviation finds five platforms and returns
nothing on three.

`--caps` is worth running on its own first. It prints every search mode and console
category the indexer advertises, and whether any category in the 100000+ custom range
mentions retro. That is the check on the taxonomy finding: the Newznab spec defines no
retro console category, but an indexer is free to add one, and if yours did, the
recall picture changes completely.

`--shapes` then runs the same six query shapes over the same 20 titles, judged
strictly, so the result is directly comparable with the public-tracker numbers in
*Searching the indexes for ROMs* above. The comparison is the point: the earlier
figures come from one general tracker, and this is the only way to know whether a
specialised indexer does better.

`--fallback` answers the one question the shape table raises but cannot settle. On
the Usenet indexer, the `<game> <platform>` shape returned usable results for 11 of 20 titles and
returned *nothing at all* for 7. That is two very different situations with the same
symptom — the index may hold the title under a name the platform token excludes, or it
may not hold the title at all. Sending a second, bare-title query tells them apart:

```sh
python3 scripts/probe_indexer.py --fallback
```

It runs the platform-scoped query first, then the bare title only for the titles that
came back empty, and reports union coverage plus how the misses divide.

**The first version of this command gave a wrong answer, and the way it was wrong is
worth keeping.** It scored the bare pass with the same strict rule as everything else,
which requires the *system word in the result title*. But the entire reason a bare
query is tried is that the system word eliminated every result, and a release name
usually does not carry one — `<game> (World).zip` names no console. So
the fallback could only ever score by luck. Run against the Usenet indexer it reported **zero
recoveries**, and the seven titles it called "absent from the index" had returned ten
results each. The instrument was scoring its own precondition.

The fix is a second, looser rule for that pass only: the game is named, **no other**
console is named, it is not a film, a hack or a collection — and the system is left
unstated. Because that cannot prove the system, it is never counted as coverage. The
output has three outcomes rather than two:

- **recovered outright** — the bare result carried the system word or a ROM marker. Counts.
- **unconfirmed** — results came back naming the game and no other console. The titles
  are printed. These are *not* absence, and they are not coverage either; a human has to
  look at three lines and say whether they are the right system.
- **absent** — nothing usable and nothing plausible, with "both queries empty" named
  separately because only that is a statement about the index.

On the live run the split was 11 found, **0 recovered, 7 unconfirmed, 2 absent** — so
the honest reading of 11/20 is "eleven proved, two absent, seven untested", not
"eleven found, nine missing". The recipe the plugin can act on is the confirmed one:
platform-scoped first, because it is the only shape that puts the system in the title
where verification can see it.

Note what this does **not** need: no manifest change, no `sources` permission, and no
debrid account. It is your indexer answering a plain API call.

**If it fails with "answered HTML, not an API response", that is an auth proxy, not a
protocol problem.** An indexer behind Organizr (or any reverse proxy that authenticates
first) returns a login page when the request carries only an `apikey`. Two ways
through:

```sh
export INDEXER_COOKIE='organizr=<session cookie value>'   # proxy session
export INDEXER_HEADERS='Authorization: Bearer <token>'    # or a custom header
```

Pointing `INDEXER_URL` straight at the indexer, bypassing the proxy, is the cleanest
option — and it is what Ether does in effect, since it holds the proxy credentials
itself. Worth noting for the design: if the plugin ever called an indexer directly
rather than through `ResolveSources`, it would inherit exactly this problem and need
the owner's proxy cookie. That is a concrete argument for keeping this path in Ether.

### 3. The Ether surface — needs `permissions.sources`

Everything on the `ResolveSources` path is closed until the manifest declares it. If
you want that measurement, the change is one line:

```json
"permissions": {
  "network": ["archive.org", "*.archive.org"],
  "catalog": "read",
  "secrets": ["providers"],
  "sources": "search"
}
```

Then, with an Ether instance that has indexers and a debrid account configured, the
questions are: does `indexer_search` return anything for a retro title, does
`debrid_check` accept a bare `btih` that did *not* come from an indexer (the open
question in [sources.md](sources.md)), and what does an uncached candidate do under
`Debrid.CachedOnly`.

Worth being deliberate about this one: declaring `sources` grants the plugin access
to the owner's indexer budget and debrid accounts. It is a real permission, not a
formality, and it is fine to do the first measurement and leave it undeclared — the
two probes above cover cache-hit rate and indexer recall without it. What is left
behind the permission is only the wiring: does the host fan out to several indexers
at once, does `debrid_check` accept a bare `btih` from elsewhere, and what an
uncached candidate does under `Debrid.CachedOnly`.

### 4. What is not worth testing yet

- **Per-file listing through the host.** `SourceCandidate` has no file-list field, so
  there is nothing to observe until that is upstreamed.
- **Whether a provider unpacks an archive inside a torrent.** Only AllDebrid documents
  an unpacking phase at all; the cheapest test is a single wrapper torrent on an
  account that already exists, and it changes nothing about the design if the answer
  is yes.
- **Usenet.** Public Newznab endpoints all need keys, so even the taxonomy finding was
  from documentation. This needs your indexer, not a generic probe.

