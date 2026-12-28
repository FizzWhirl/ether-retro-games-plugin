# ADR-0012: 1G1R is a published-set filter with an operator-ordered region preference

- **Status:** Accepted
- **Date:** 2026-11-16
- **Related:** [ADR-0011](0011-bulk-metadata-sources.md), [matching.md](../archive/matching.md),
  [titles.md](../archive/titles.md)

## Context

An operator asked for a setting that forces **1G1R** — "one game, one ROM" — as the launch sets
define it: for each game, keep only the single best regional release and hide the rest, so a
library shows *Super Mario Bros.* once rather than the USA, Europe, Japan and two revisions of
it.

Two things had to be established before designing it.

**What identifies a group.** The 1G1R tables on datomatic are published per-region releases of
No-Intro sets, and No-Intro has no parent/child field — the region lives in the title's
parenthetical qualifier. MAME-style DATs do carry `cloneof`/`romof`, but No-Intro and Redump do
not. So the grouping key cannot be *only* a DAT field; it has to fall back to the
**qualifier-stripped title**, which this plugin already computes in
`sources/titles.ts::parseQualifiers` (it returns `base`, `region` and `revision`, and is what the
catalogue already uses for regions).

**Where the parent relation does exist.** OpenVGDB (`ROMs.romParent`, 6,084 rows) carries a
parent filename, and MAME softlists carry `cloneof`. **This was originally treated as a tie-break
only. That was measured and revised in the same session:** our own pinned MAME softlists publish a
real parent relation, so it is used as the *primary* key where present. Measured on
`gameboy.xml` at `mame0289`: 1,743 `<software>` elements, **620 carrying `cloneof`**, and it is
exactly the region grouping — `addfamj` (Japan) and `addfamu` (USA) are both `cloneof="addfam"`,
and `agrosoar`/`babytrex` are one game whose titles share no words at all. Reconstructing that
from titles is guesswork the DAT had already done.

**The datomatic lists are not needed for this.** No-Intro's `P`/`C` (parent/clone) lists are the
obvious-looking shortcut, but they sit behind a Terms-and-Conditions gate (a CSRF POST to
`datomatic.no-intro.org`) and are per-revision copies of exactly the relation our softlists already
carry. Shipping them would make the repository responsible for redistributing and re-syncing
someone else's curated table to learn something our own pinned input states outright.

**One field is not enough to use `cloneof`.** A clone names its parent by **set name**
(`cloneof="addfam"`), while the parent's own row is titled by a *description* ("The Addams Family
(USA)"). Grouping clones by `cloneOf` while the parent contributes only its title leaves the two
in different buckets, so every clone is a group of one. The parser therefore also records
`setName` (`<software name=…>`) and the grouping key is `cloneOf ?? setName`, with the title as
the fallback for DATs that publish neither.

## Decision

**1G1R is applied when a platform's items are published, not when they are ingested, and it is
driven by an operator-ordered region list.**

- The setting is `catalogue.oneGameOneRom`, an ordered list of region names, default
  `["USA", "Europe", "Japan", "World"]`. Off by default: hiding files is a destructive-looking
  default on someone's existing library.
- Grouping: per platform, group records by the DAT's own set identity — `cloneOf ?? setName` —
  falling back to `parseQualifiers(title).base` when the DAT publishes neither. Records whose base
  is empty and whose title has no qualifier are their own group of one.
- Selection within a group, in order: a non-`Proto`/`Beta`/`Demo` title over one; then the
  language rank, when the operator set a language order; then region rank from the operator's list
  (a World release just behind the first preference); then a preferred status (`verified`/`good`
  over unverified); then the **newest** revision; then the **lower** record index, so a rebuild picks
  the same winner every time and the published id is stable. *Amended 2026-11-24:* pre-release first,
  after a DX prototype with no revision beat a retail `(Rev 2)` on Game Boy; newest revision rather
  than none, the owner's choice and retool's, since a revision usually fixes the one before it.
  *Amended 2026-12-14 (owner):* language is "a preferred language or not" (`Languages I
  read`, English by default): a release in one comes before the region order (a higher region not in
  it is passed over), and it breaks a tie within a region; the region order holds every region, so an unlisted one never ties.
  *Amended 2026-12-18 (owner):* **language outranks everything after a real release over a pre-release,
  fan translations included.** A release whose name tags no language is in its region's language (Japan
  is Japanese), and the region order, which holds every region only to order them, does not make it
  readable; a title naming no region is read from its file's name (`languageTitle`), after a bare
  `Monster Hunter XX - Double Cross` (its file named `(Japan).3ds`) outranked its English translation. An
  undub is a fan work in English (`fanLanguage`). Between an official release and a fan work both in a
  preferred language, the official one wins unless the owner turns off "Prefer official releases over
  fan translations" (`oneGameOneRomPreferOfficial`, on by default); either way a release in a preferred
  language beats one that is not, and a translation of more discs stands beside the release kept
  (ADR-0091, decision 18). Ranking revision 20.
- **A disc the catalogue has only some tracks of** ranks behind every whole release, whatever its version or region:
  no download can complete it (`lacksTracks`, 2026-12-25). Ranking revision 29.
- *Amended 2026-11-24:* a group is every release joined by **any** of retool's curated clone list,
  Hasheous's game and the folded title, unless a DAT publishes its own parent link (MAME), which then
  decides alone.
- A group whose members all fall outside the list keeps exactly one member anyway — the first by
  the remaining rules. Dropping the whole group would delete games from a library because of a
  region the operator did not think about, which is a worse failure than keeping an unwanted
  variant.
- Everything here is **published-set only**. The ingest index is untouched, so a stored record is
  never destroyed and turning the setting off restores the full set on the next publish.

## Consequences

**Accepted:**

- Turning the setting on rewrites a platform's items: the hidden variants are removed from the
  item store, so the counts drop. That is the feature, and it is reversible.
- The field-set fingerprint ([ADR-0011](0011-bulk-metadata-sources.md) sibling change) is not
  enough to trigger this; the publisher's unchanged-check has to include the 1G1R selection too,
  or toggling the setting would do nothing until `builtAt` moved.
- A title that names two regions (`(USA, Europe)`) counts as the first match in the operator's
  list. `regionsIn` already returns every region in order.

**Rejected:**

- **Filtering at ingest.** A hidden record would stop being resolvable and the index would have
  to be rebuilt to undo it. Publish is the reversible boundary, and the same reasoning already
  chose publish for the availability gate.
- **Grouping by the DAT's `cloneof` alone.** It was rejected first because No-Intro and Redump do
  not publish it, which is still true — but it is a reason for a *fallback*, not for ignoring the
  field. MAME softlists publish it for 620 of Game Boy's 1,743 sets, and discarding it left the
  selector parsing titles for a relation the input had already stated.
- **Shipping the datomatic 1G1R tables.** They are T&C-gated, per-revision lists of filenames,
  and they restate what our own softlists already publish. The repository would be carrying a copy
  of someone else's curated table and would have to keep it in step.
  **The licensing half of that reasoning was wrong, and is corrected here.** DAT-o-MATIC's
  *Data Usage License* (last updated 2026-09-11) grants that the Data "may be freely used, copied,
  reproduced, modified, adapted, combined, published, distributed, and otherwise reused by anyone
  for any lawful purpose", explicitly including commercial use, and states that **no permission,
  attribution, citation, backlink or acknowledgment is required**. So redistributing the P/C lists
  is permitted outright; what remains is the one-off T&C click that gates the download, which an
  operator or maintainer can do once rather than automating an acceptance on someone else's behalf.
  The *engineering* half stands: 54 of our 73 pinned platforms come from MAME softlists that already
  publish `cloneof`, so the tables would only help the 17 Hasheous-sourced platforms.

## Verification

Measured against the live install's Game Boy set: 1,739 items, and the qualifier grouping is what
decides them. A unit test pins both directions — a group with a USA and a Japan release keeps the
USA one, and a group with only Japan releases keeps one rather than none.

The parent relation is pinned in three places, because a field that reaches the parser and stops
there is a field that does nothing: `test/dat.test.ts` asserts a softlist surfaces both `cloneof`
and `setName`; `test/ingest.test.ts` asserts `groupGames` keeps them through the reduce to one
record per set; and `test/one-game-one-rom.test.ts` asserts a parent and a clone whose titles share
no words land in one bucket — and that **region rank still decides inside the group**, so a USA
clone beats an Australian parent. The DAT says which releases are one game; the operator's list
still says which release they want.

**Measured on the real Game Boy softlist** (`gameboy.xml` at `mame0289`, the pinned input), parsing
and grouping with the shipping code:

| | |
|---|---|
| sets | 1,743 (1,745 rom entries) |
| sets carrying `cloneof` | 620 |
| groups by qualifier-stripped title | 1,396 (264 with more than one member) |
| groups by the DAT's own parent | 1,123 (409 with more than one member) |
| 1G1R keeps, title key | 1,345 |
| 1G1R keeps, DAT parent | 1,123 |
| **extra duplicates hidden** | **222** |

The 222 are regional renames and localisations, not over-merging — the merges the title key missed
are exactly the cases no amount of title parsing finds:

- `babytrex` — *Agro Soar (Australia)*, *Baby T-Rex (Europe)*, *Bamse (Sweden)*,
  *We're Back! - A Dinosaur's Story (Europe, USA)*. Four names, one game.
- `pokeyell` — *Pocket Monsters - Pikachu (Japan, rev 3/2/1/plain)* and *Pokémon Yellow* in
  English, French, German, Italian and Spanish: **9 sets, one entry**, where title grouping kept 9.
- `cvanialg` — *Akumajou Dracula - Shikkokutaru Prelude (Japan)* and *Castlevania Legends
  (Europe, USA)*.
- `lolo` — *Adventures of Lolo (Europe)* and *Lolo no Daibouken (Japan)*.

The largest single group is 9, so nothing collapses a catalogue into a handful of entries.

## Follow-up: what the collection index could and could not find

Recorded because it bounds what 1G1R can pick from. Having fixed the *grouping*, the binding
constraint turned out to be whether a game's archive is reachable at all, measured as the fraction
of a platform's games whose name appears among its indexed archive names:

| platform | indexed files | games | name present |
|---|---|---|---|
| 3DO (after the fix) | 2,003 | 5 | **100%** |
| Atari 2600 | 6,399 | 1,589 | 85.4% |
| Atari 5200 | 862 | 111 | 75.7% |
| Atari 7800 | 984 | 202 | 71.3% |
| Commodore 64 | 4,034 | 461 | 61.8% |
| Arcade | 23,544 | 307 | 11.1% |
| Amiga | 9,839 | 779 | 0.5% |
| Amstrad CPC | 7 | 22,892 | 0.0% |

3DO was **0%** before: the index skipped every file over 32 MiB, and 95% of `redump.example_3do`
is over it (median 364 MB), so the platform's index held 110 demo archives and matched none of its
games. Listing them took it to 100%.

The two platforms still at zero are not a size problem and not a grouping problem: archive.org's
No-Intro sets for the Amstrad CPC are only `ACM` (Misc) and `ACF` (Flux) — there is no CPC *Games*
set under any title, and the community catalogue has no CPC entry — while the Amiga index is built
from the `CA`/`CAB`/`CAF` variant sets, whose members are **disk-level** (`hugo disk 1`), not
per-game archives. Arcade matches poorly for a different and expected reason: MAME shortnames
(`pacman`) never equal a No-Intro title.

So 1G1R is only as good as the index behind it, and the next lever is set selection — measured, not
assumed, so a future change can be judged against these numbers.

## Where the remaining parent data could come from

`cloneof` covers 54 of the 73 pinned platforms (the MAME softlists). The 17 Hasheous-sourced ones
(`3ds`, `nds`, `ngc`, `ps2`, `ps3`, `psp`, `wii`, `arduboy`, `64dd`, …) publish **no parent field at
all** — a Hasheous dump record is `SignatureDataObjects[]` with Name/Year/Country/Platform/SourceId
and nothing relational — so those platforms fall back to title parsing, which is exactly the
approximation this ADR set out to replace.

Three sources were evaluated for closing that:

1. **DAT-o-MATIC P/C lists** — permitted to redistribute (see the correction above) and the only
   source that is authoritative for No-Intro. Bounded value: it only helps the 17.
2. **OpenVGDB `ROMs.romParent`** (6,084 rows, already integrated) — a parent *filename*, usable as a
   tie-break but not as an identity, and it does not cover modern platforms.
3. **igir** — *evaluated and not adoptable as code.* It solves the same problem well: its
   `datParentInferrer.ts` infers parents for DATs without them (strip region+language to group,
   then strip variants to find the retail parent, else first-in-DAT wins), and its preference order
   is richer than ours — name regex → ROM filename regex → verified → good → **language** → region →
   revision → retail → parent. But igir is **GPL-3.0-or-later** and this plugin is **MIT**, so
   copying it would relicense the whole plugin. Its value here is as a specification: the ordering
   and the inference strategy are reimplementable from documented behaviour, the code is not
   reusable. Worth noting its language-before-region priority, which ours has backwards for an
   operator who cares about language.

## The floppy platforms are catalogued from the wrong input

Chasing "set selection for variant sets" produced a different answer: **set selection is not at
fault.** For `amiga`, discovery does find the authoritative set — `example-amiga-no-intro`, `[No-Intro]
Commodore - Amiga`, **3,169 per-game 7z archives** with proper names (`'Allo 'Allo - Cartoon Fun!
(Europe).7z`, `10 out of 10 - Early Essentials (Europe).7z`) — and it is indexed.

The mismatch is the **catalogue**. Those 21 floppy platforms declare `dat: "no-intro"` but are
pinned to MAME's `*_flop.xml` softlists, which describe every dump rather than the game library:

| platform | pinned input | catalogue now | No-Intro/Hasheous games |
|---|---|---|---|
| amiga | `amiga_flop.xml` | **779**, all utility disks (`A1200 Fix-Disk Vol 1.4`) | 3,169 |
| acpc | `cpc_flop.xml` | **22,892** disk records | **5,156** |

Measured name coverage against `example-amiga-no-intro` alone: **4 of 779 (0.5%)** — the catalogue and the set
are describing different things, which is why the platform looked "unindexed". It is not.

Some of the 21 are correctly cart-based (`c64` → `c64_cart.xml`, `msb` → `msx1_cart.xml`,
`c16` → `plus4_cart.xml`), so the rule is narrower than "floppy": it is platforms pinned to a
`*_flop.xml`.

**A cheap replacement exists and needs no new code.** Hasheous publishes one dump per platform —
`Commodore Amiga.zip` (173 MiB), `Amstrad CPC.zip` (22 MiB), `Atari ST_STE.zip` (86 MiB) — and each
record carries `Attributes[name=ROMs].Value[]` with a real `Name` (`Klax (1990)(Domark).dsk`),
`Crc` and `Md5`. That is exactly the shape `sources/hasheous.ts::signaturesIn` already parses, so
switching one is a `pinned.ts` edit rather than an ingest path.

**Adopted**, and verified with our own reader rather than by inspecting JSON by hand: running
`sources/hasheous.ts::signaturesIn` over every member of the real `Amstrad CPC` dump gives **5,156
members, 0 unreadable, 30,491 signatures**, every one with a rom name, **97.5% with a digest and
97.3% with a size** — and the names are per-game files (`007 - A View To A Kill (1985)(Domark).dsk`),
which is exactly what the collection index matches on.

That figure corrects an earlier note in this ADR: the dump *does* publish `Size` for almost every
ROM, so these records can satisfy the CRC32-and-size gate that member verification needs. The counts
do move materially in both directions — amiga 779 → 3,169 is a large gain, acpc 22,892 → 5,156 is a
large drop — because a flop softlist counted dumps and this counts games.

## Superseded: DAT-o-MATIC for the platforms that publish no parent field

The gap is real — 17 to 25 of our platforms are Hasheous-sourced and publish no `cloneof` at all, so
they fall back to title parsing. DAT-o-MATIC is No-Intro's own authority and its licence permits
redistribution, so it was the obvious source. **It is not the right one, and this section records why
so it is not re-attempted.**

The flow works — accept the terms, prepare with a multipart POST, then press the download button on
the manager page — and it was probed end to end. Two things sink it:

1. **Exceeding the declared rate earns a ban, not a throttle.** `robots.txt` says
   `Crawl-delay: 5` / `Request-rate: 1/5`; bursting past it produced
   *"Error ID: 881. The ban is lifted automatically after 3 days (90 days for a ban of a whole
   network)"*. The ban is applied to the **network**, so a plugin fetching on a schedule would spend
   an operator's home IP on our convenience. That is disqualifying for a feature that runs inside
   other people's houses, however politely it is written.
2. **The artifact is a ZIP behind a POST.** `archive.open` is the host's ZIP reader and accepts only
   a *cached blob*; `http.fetchToCache` is GET-only. Reading the file would need an upstream
   capability (`POST`-to-cache, or an extract-with-digests call) before the data is even reachable.

## Adopted instead: retool's clone lists

`unexpectedpanda/retool-clonelists-metadata`, **BSD-3-Clause**, publishes one JSON file per platform
on GitHub. That turns the whole problem into a single GET: no session, no CSRF token, no archive to
open, and no rate ceiling a plugin could plausibly trip.

```json
{ "description": { "name": "Atari - Atari 2600 (No-Intro)", "lastUpdated": "2026-01-02 11:07:19" },
  "variants": [ { "group": "Air Raiders",
                  "titles": [ { "searchTerm": "Air Raiders" },
                              { "searchTerm": "Bogey Blaster", "priority": 2 } ] } ] }
```

`group` is the canonical name and every `searchTerm` names the same game, which is exactly the
relation we need. `sources/clonelists.ts` parses it, keys it by a normalised title, and maps each
group's own name to itself — that last part is load-bearing, because without it the canonical title
keys differently from its own variants and nothing merges.

**Measured coverage, and it is uneven** — which is why this is a supplement rather than a
replacement. The Atari 2600 list has hundreds of groups; the Amiga list has **two entries, both
single-title**, so it parses to zero usable groups. A group of one states no merge and is dropped.
Thirteen of our platform slugs map to a list that exists (`3ds`, `amiga`, `c64`, `mac`, `nds`, `ngc`,
`pc-9800-series`, `ps2`, `ps3`, `psp`, `wii`, `wiiu`, `xbox`); the rest have no file upstream, and
the map says so rather than pointing at a name that would 404 and read as "no clones".

Grouping consults, in order: the DAT's own `cloneOf`/`setName`, then the curated list, then the
title. A DAT's field is the authority where a DAT publishes one; the list exists for the platforms
where none does.

## The floppy platforms are catalogued from the wrong input

Chasing "set selection for variant sets" produced a different answer: **set selection is not at
fault.** For `amiga`, discovery does find the authoritative set — `example-amiga-no-intro`, `[No-Intro]
Commodore - Amiga`, **3,169 per-game 7z archives** with proper names (`'Allo 'Allo - Cartoon Fun!
(Europe).7z`, `10 out of 10 - Early Essentials (Europe).7z`) — and it is indexed.

The mismatch is the **catalogue**. Those 21 floppy platforms declare `dat: "no-intro"` but are
pinned to MAME's `*_flop.xml` softlists, which describe every dump rather than the game library:

| platform | pinned input | catalogue now | No-Intro/Hasheous games |
|---|---|---|---|
| amiga | `amiga_flop.xml` | **779**, all utility disks (`A1200 Fix-Disk Vol 1.4`) | 3,169 |
| acpc | `cpc_flop.xml` | **22,892** disk records | **5,156** |

Measured name coverage against `example-amiga-no-intro` alone: **4 of 779 (0.5%)** — the catalogue and the set
are describing different things, which is why the platform looked "unindexed". It is not.

Some of the 21 are correctly cart-based (`c64` → `c64_cart.xml`, `msb` → `msx1_cart.xml`,
`c16` → `plus4_cart.xml`), so the rule is narrower than "floppy": it is platforms pinned to a
`*_flop.xml`.

**A cheap replacement exists and needs no new code.** Hasheous publishes one dump per platform —
`Commodore Amiga.zip` (173 MiB), `Amstrad CPC.zip` (22 MiB), `Atari ST_STE.zip` (86 MiB) — and each
record carries `Attributes[name=ROMs].Value[]` with a real `Name` (`Klax (1990)(Domark).dsk`),
`Crc` and `Md5`. That is exactly the shape `sources/hasheous.ts::signaturesIn` already parses, so
switching one is a `pinned.ts` edit rather than an ingest path.

**Adopted**, and verified with our own reader rather than by inspecting JSON by hand: running
`sources/hasheous.ts::signaturesIn` over every member of the real `Amstrad CPC` dump gives **5,156
members, 0 unreadable, 30,491 signatures**, every one with a rom name, **97.5% with a digest and
97.3% with a size** — and the names are per-game files (`007 - A View To A Kill (1985)(Domark).dsk`),
which is exactly what the collection index matches on.

That figure corrects an earlier note in this ADR: the dump *does* publish `Size` for almost every
ROM, so these records can satisfy the CRC32-and-size gate that member verification needs. The counts
do move materially in both directions — amiga 779 → 3,169 is a large gain, acpc 22,892 → 5,156 is a
large drop — because a flop softlist counted dumps and this counts games.

## The datomatic fetch protocol, as discovered

Recorded because it was reverse-engineered once and should not be done again. The chain works; the
last step is the part left open.

1. **Accept the terms once.** `GET ?page=download&s=<system>&op=pc_dat` returns a page whose only
   form is `{csrf_token, terms_accept: "I accept"}`. A urlencoded `POST` of those two sets the
   session cookie; every later request needs it.
2. **Prepare the list.** `POST ?page=download&s=<system>&op=pc_dat` **as `multipart/form-data`**
   (urlencoded is accepted but produces nothing useful) with `csrf_token`, `system_selection=<id>`,
   `sys_list_order`, `naming`, `numbered`, `hash`, `fill_parents`, `download_request=Prepare`.
   It answers `302` to `?page=manager&s=<system>&download=<n>`.
3. **Fetch it.** The manager page carries a single `download_file=Download!!` submit; `POST`ing it
   returns `application/zip` with
   `Content-Disposition: … "Nintendo - Game Boy () (Parent-Clone) (20261116-115945).zip"`, holding
   one `.dat`.

`<system>` is not a slug: it is a DAT-o-MATIC numeric id, and it appears as the `value` of the
`system_selection` `<option>`s on that page (`46` = Game Boy, `64` = 3DS, `49` = SNES, …), so the
mapping has to be read out of the page rather than guessed.

**The returned DAT needs no new parser.** It is a Logiqx `<datafile>` whose `<game>` elements carry
`cloneof`, which is exactly the shape `sources/dat.ts` already reads into `DatRecord.cloneOf` — the
same field 1G1R groups on.

## Why that pull had no games: the site rate-limits, and it says so in a 200

The first successful pull contained **zero games** (`Nintendo - Game Boy ()`, no `<game>` elements),
and the obvious reading is a wrong radio — `hash`, `naming`, `numbered` or `fill_parents`. That
reading is wrong, and the evidence is that the site then stopped answering entirely:

```
GET ?page=download&s=46&op=pc_list   -> 200, 390 bytes
  "Something went wrong with your client or another client on your network:
   <i><b>Wrong 'op' parameter in URL.</b></i>"
```

Every `op` is refused now, **including the exact URL that had worked minutes earlier**, and the
message blames "your client or another client on your network" — which is a block, not a diagnosis of
the parameter. `https://datomatic.no-intro.org/robots.txt` is explicit about why:

```
Crawl-delay: 5          # wait 5 seconds
Request-rate: 1/5       # 1 page every 5 seconds
```

Probing the three-step flow retries each step, so it burst well past one request per five seconds.
The empty DAT was the early symptom, and the full message names the consequence:

> Something went wrong with your client or another client on your network: Wrong 'op' parameter in
> URL. Error ID: 881. **The ban is lifted automatically after 3 days (90 days for a ban of a whole
> network).** To have it removed earlier, [a contact address].

**That last sentence is why this must not be an automatic install-time fetch.** The ban is applied to
the *network*, not the process, so a plugin that fetches on a schedule spends the operator's home IP
on our convenience — and a user who gets banned for three days from a site they use will not
experience it as our bug, they will experience it as their network being broken. A feature that can
do that to a user is the wrong shape however fast it is.

So the recommendation is not "fetch it politely". It is **fetch it once, cache it by version, and
never re-fetch on a failure**: the artifact is a dated snapshot that changes when No-Intro rebuilds,
which is far less often than a scheduler ticks. If that still proves too risky, the honest
alternative is to ship the pairs as a data artifact refreshed by a maintainer, and never make a
user's IP the thing that pays for it.

**Three consequences for any implementation**, and they are the reason this is worth writing down:

1. **Throttle to one request per five seconds**, as declared. A three-step flow per system is then
   ~18 s per platform: slow, cheap, and correct.
2. **Detect the block by body, not status.** It arrives as `200` with 390 bytes of HTML, so every
   status check in the world says "fine". The marker is `Something went wrong with your client`.
3. **Cache the result.** The DAT is versioned and dated
   (`… (Parent-Clone) (20261116-115945).dat`), so one fetch a day is more than enough and the
   version string makes a re-fetch obviously unnecessary.

With that, the flow is worth building — but it must be built against **recorded fixtures**, because
the failure mode is a `200` that means "empty" or "blocked" and looks identical to success.

## Addendum 2026-11-26: every name a game goes by joins it (ranking revisions 7–15)

Checked against what a client actually shows, after a full republish under revision 6: Argosy listed
the same game twice on PSP, MSX, PC-98 and a handful of MAME-softlist platforms. Four causes, each
now a grouping rule in `intake/one-game-one-rom.ts`:

1. **A DAT's set link was the only grouping when it had one.** MAME softlists file one game as two
   parent sets (`Othello (Japan, Pony Canyon)` and `(Japan, Sony, alt)`; `C-64 Diagnostic` and
   `C64 Diagnostic`), so the title never got a say. The set link now joins clones *and* the title
   joins the rest.
2. **A record's title and its file name can come from different lists.** A record titled
   `Rockman Dash 2` serves `RockMan Dash 2 - Episode 2 Ooinaru Isan (Japan).iso`, the name another
   list's copy of that disc folds to. The file's name is now a key too, except where a DAT names
   files by chip (`dmg-n5e-0.u1`), which says nothing about the game.
3. **No-Intro and Redump name one disc apart and hash it apart.** `Need for Speed - Carbon (USA)` and
   `Need for Speed - Carbon - Own the City (USA)` are the same 894,173,184-byte PSP disc with different
   SHA-1s. Two single-file images of 64 MiB or more with the same size join when one name's words
   begin the other's, **unless the next word numbers a sequel**: PC Engine ports on PSP are padded to
   one size, so `PC Genjin`, `PC Genjin 2` and `PC Genjin 3` all measure 110,985,216 bytes. Parts must
   agree, since a game's discs are often the same size. Below 64 MiB sizes repeat across games
   (cartridges are powers of two), so size says nothing there.
4. **Folding lost meaning in both directions.** `&` now reads as `and` (`SanSan HanaHana & SanSan
   Oasis` beside `... And ...`), and `+` is kept as `plus`, because `Turbo C++` is not `Turbo C`. A
   TOSEC name whose bracket was never closed (`(CBS)(PAL][6000]`) is cut at the open bracket.

5. **Names written differently** (revision 10, measured over the republished catalogue): an article
   moved or dropped (`Eye of Typhoon, The`, `Long Hard Day on the Ranch, A`), a Roman numeral
   (`Mega Man II (UK)` beside `Mega Man 2 (USA)`; `I` and `X` are left alone, since `Mega Man X` is
   not `Mega Man 10`), a possessive, a brand in front (`Nickelodeon`, `Disney/Pixar's`), `vs.`, and
   `Idolm@ster`. Version spellings `v1.0r1`, `v4.39rc` and `rev 1.4` are versions; a TOSEC version
   now needs a dot, so `The Last V8` keeps its name. A DAT set's file name counts **together with
   its size**: `Zanac A.I. - 2nd Version` joins `Zanac A.I.` (both `zanac (japan)…`, 32,768 bytes),
   while `Picture Painter`, which MAME ships as `picture puzzle (japan).rom` at another size, and
   chip names like `rex9510.bin` join nothing.

6. **A size is evidence only when two images share it** (revision 11). GameCube, Wii and Xbox images
   are padded to one size per disc type, so the size rule merged `Resident Evil` into `Resident Evil
   Code Veronica X` (GameCube went from 930 games to 848) and compared every pair (872 ms for PS2 in
   Node, minutes in the plugin engine, which stalled a maintenance slice). Among otherwise equal
   releases, the one titled as its own file now wins, so `Call of Duty - Finest Hour (USA)` is kept
   rather than the record titled `Le Jour de Gloire` for the same disc.

7. **`A` and `An` open any part of a name** (revision 12): `Visit to Sesame Street, A - Numbers`
   beside `A Visit To Sesame Street - Numbers`, `Moonbase - A Lunar Colony Simulator` beside
   `Moonbase - Lunar Colony Simulator`. A letter that is the name (`Picross a`) stays.

8. **What the republished catalogue still listed twice** (revision 13): a possessive without its
   apostrophe (`The Peoples Party` beside `The People's Party`; both readings are keys, since
   `Carol Vorderman Sudoku` drops the `s` instead), a second version in one name (`Quarterback v5.12 &
   Quarterback Tools v2.0.6`), and an edition written as the name's last part. Only editions that
   repackage the game count (`Collector's`, `Limited`, `Special`, `Game of the Year`, `Trial`, …):
   any `- … Edition` joined `Who Wants to Be a Millionaire - 2nd Edition` with `- Party Edition`.
   A `Trial` or `Taikenban` ranks as a demo.

9. **A person a name leads with** (revision 14): `Sid Meier's Civilization` beside `Civilization`,
   `Tom Clancy's`. A file name shorter than four letters is a key when it reads as a title
   (`Disney-Pixar Up (USA).iso`, filed under `Là-haut` by another list), never when it is terse
   (`pp2.fdi` joined `PP Disk No. 02` to an unrelated game).

An independent check over the simulated result (each title and title-like file name folded harder
than the plugin does, plus sizes two images share) finds three groups in 110,483 games, all different
products: `Réserve` and `Réserve ½`, `Picross a` and `PiCross`, and `Marvel Slideshow` beside a
generic `Slideshow`.

Left apart because no name connects them: a game's Japanese and Western titles where neither list
files one under the other (`Fire Emblem If`, `Fire Emblem Fates`).

Simulated over the published catalogue before republishing: 980 more titles fold into a game already
listed, and a loose check (numerals, articles, brands and versions folded harder still) finds nothing
left listed twice but different products (`Réserve` and `Réserve ½`).

10. **Versions written out** (revision 15): `God Eater - Extra Mission Ver. 1.6` (a `Ver.` needs a
    dotted number, since `Ichitaro Ver.5` is the fifth Ichitaro), and a bare version ending a name
    with no tags at all (`Hothelp 3.3`, `MS-DOS 5.0A`, `Option McTerm 1.21`). With any tag the name
    came from a dump list, where the same shape names another game: `Tantei Opera Milky Holmes 1.5
    (Japan)` is not `Milky Holmes`.

Argosy's library is smaller than the server's by design and not because of this: its sync
excludes betas, prototypes and demos by default (`SyncFilterPreferences`), and skips `[b]`, `[o]`
and `[p]` dumps.

## 2026-12-28: exceptions, complete editions and RetroAchievements (ranking revision 30)

Measured over the 55 platforms with a clone list, 156,864 releases, for an owner who reads English.

1. **The list's exceptions are followed.** A title's `filters` say that a release of that name is another game: released
   in Japan, `Adventures of Lolo` is `Adventures of Lolo 2`, and `King's Field II` is the USA `King's Field`. They were
   dropped, so 36 releases were hidden behind a game they are not, and 8 listed beside the game they are. Where one
   applies, **the list alone decides the group** (`movedTo`): the title, the file's name and Hasheous's game all
   repeat the name that misleads. A group named with a tag (`King's Field (Japan)`) is a game of its own. Read:
   region, language and name conditions that move a release or mark an edition. Not read: conditions on the owner's
   region order, which only set a `priority` or number a disc, and a filter with a condition the plugin does not know.
2. **The release RetroAchievements supports wins a tie**, after language and region and before the newest revision:
   achievements work only with the files it lists. 361 choices change, mostly a first pressing over a later revision.
   Its lists come from retool's copy, a cartridge by SHA-1 and a disc by name, since the SHA-1s there for discs match no
   dump list. The catalogue's own achievement counts are a game's, not a release's, so they cannot say this.
3. **Complete editions, off by default** (`oneGameOneRomPreferComplete`). A list's `supersets` name them. On, 259 releases
   give way to 80 editions not listed before and others that already were. The edition is chosen after every game has
   its release (`preferEditions`), not joined to its games: an edition often holds several, and joined, one the owner
   cannot read would leave only one of them. It must be no worse than the game in anything ranked before region, and
   not less surely held. An edition of several files (a PS3 package and its licence) cannot be asked about, so it
   replaces a game that cannot be either. It is off because an owner looking for the original finds it gone.
4. **A platform's list is fetched before its first choice** (`Publisher.publish`). Chosen without, 86,679 games are
   listed instead of 78,866, until the list arrives and the platform is chosen again. When it cannot be fetched, a platform chosen with a list
   is left as it is; only one never listed does without.
5. **Not adopted**: hiding compilations, ranking by the curator's `priority`, and detecting trimmed files.

Also measured, and not built: looking for a missing file in other platforms' sets. Of 8,912 games with no known copy, 37
have one there, 18 of them in two sets that two platforms could simply read as their own. The loose files of a game of
several files are looked up by name and not by checksum, which hides 22 games, 21 of them demos.
