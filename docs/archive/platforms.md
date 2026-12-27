# Platform mapping

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

A game has three platform identities, and the plugin has to get from one to the other without guessing:

| Identity | Owned by | Example shape |
|---|---|---|
| **DAT system name** | No-Intro / Redump header | `Nintendo - Super Nintendo Entertainment System` |
| **IGDB platform** | IGDB `/v4/platforms` — `id` + `slug` | `19`, `super-nintendo-entertainment-system` |
| **Client slug** | RomM / Grout, as used in a request | `snes` |

## The mapping is generated, never hand-typed

Forty-plus IGDB platform ids typed from memory is how a library ends up silently serving the wrong console. Instead:

1. **DAT system names** are read from the DAT headers at ingest — they are the authority for what the manifest is about.
2. **IGDB platform ids** are fetched once from `/v4/platforms` and matched on name and alias. The result is checked into `data/platforms.json` with a `verified` flag per row, so a stale mapping is visible in review rather than invisible at runtime.
3. **Client slugs** come from RomM's own platform list, which is IGDB-derived and stable; the short form (`fs_slug`) is what a Grout request carries.

A mapping row is data. Adding a platform is a JSON edit plus a re-check, not a code change.

## What happens when there is no mapping

**Report it, never infer it.** Three separate outcomes, because they have different fixes:

- `platform_unmapped` — a decodable client slug with no mapping row. Reported in `/api/platforms` and in the sync summary. Not guessed from the name.
- `platform_unknown` — a client slug RomM does not know at all. A client problem, answered `404`.
- `platform_unavailable` — mapped, but no trusted DAT is installed. Reported, never served from a title-only match.

Guessing produces the worst failure available: a library that looks complete and hands out the wrong console's files.

## The shipped table

Built, not proposed. `providers/platforms.py` holds both maps — `LIBRETRO_SYSTEM`
(slug → art directory) and `IGDB_PLATFORM_ID` (slug → IGDB id) — beside the 97
`Platform` rows they describe, so the three names for one platform live together.

| | Mapped | Declared absent |
|---|---|---|
| Libretro art directory | 79 | 18 |
| IGDB platform id | 90 | 7 |
| LaunchBox platform | 82 | 15 |

Five of those 97 were added because RomM's BIOS manifest named them and a free DAT exists for each: `mac`, `64dd`, `tvc`, `xbox` and `enterprise`. They ingest real records (`xbox` 2,713, `enterprise` 6,114, `64dd` 43, `mac` 27, `tvc` 13), and four of them are enriched — `Microsoft Xbox`, `Nintendo 64DD`, `Apple Mac OS` and `Enterprise` are real LaunchBox platforms, and libretro publishes art for Xbox and 64DD.

Measured on a scoped run of just these five: **3,711 games, 1,925 visible (52%), 1,979 with box art.** Coverage tracks how much of each catalogue the sources actually name:

| Platform | Games | Visible | Coverage |
|---|---|---|---|
| `xbox` | 2,443 | 1,844 | **75%** |
| `64dd` | 25 | 18 | 72% |
| `mac` | 14 | 4 | 29% |
| `enterprise` | 1,216 | 59 | 5% |
| `tvc` | 13 | 0 | 0% |

`enterprise` is low because our DAT is 6,114 records against 70 LaunchBox names, and `mac` because MAME's `mac_flop` list is only 27 records where LaunchBox holds 735 Mac games — the mismatch runs both ways. `tvc` has no LaunchBox platform at all, so its 13 games stay hidden.

Neither low figure is a matcher failure, and that was measured rather than assumed: **all 70** of LaunchBox's Enterprise rows resolve through the matcher — 100% of what exists — but only 59 of our 1,216 Enterprise games appear among them. The intersection is the size of the source, not the reach of the matcher. There is no free text source that describes more Enterprise or any TVC software: LaunchBox's platform index has no Videoton entry and libretro publishes no art directory for it, so those games are hidden because nothing describes them, which is what the gate is for. Both become visible for free if such a source ever appears, so the platforms stay in the catalogue.

`doom` and `wolfenstein` were deliberately **not** added even though RomM lists BIOS for them, because no DAT exists anywhere and an empty platform in the picker is worse than an absent one.

Both gaps are facts about the sources, not unfinished work:

- **IGDB has no platform** for `sgb`, `sufami-turbo`, `videopac-g7400`,
  `pokemon-mini`, `g-and-w`, `galaksija`, `openbor`, `tic-80`, `pico-8`, `pico`,
  `j2me`, `ports`, `cave-story`, and `mega-duck-slash-cougar-boy`. Asking for one
  returns `None`, never `0`, so a caller cannot accidentally file these under
  whatever platform 0 happens to be.
- **Libretro publishes no art directory** for a slightly different twelve,
  including `c128` and `c16` (they live inside other Commodore sets) and
  `windows` (no box art tradition).

Where IGDB files several consoles together, the ids are shared deliberately:
`c64`/`c128` are one IGDB platform ("Commodore C64/128/MAX"), `arcade` and the
`cps1`-`cps3` boards are all "Arcade", and `odyssey`/`videopac` are the same
console under two regional names.

### One owner per LaunchBox platform

LaunchBox files one database per console, so `famicom`/`nes` and `sgb`/`gb` name
the same table twice. Left alone, the reverse map keeps whichever slug the
dictionary ended with — and the first version duly filed Game Boy rows under
`sgb` while `gb` read nothing, which showed up as a test failure rather than in
production.

`LAUNCHBOX_CANONICAL` makes the choice explicit: one slug owns the rows, the
alias reads them through `launchbox_slug()`. The checker refuses a map where two
slugs claim one LaunchBox platform.

### How the ids were derived

From RomM's own `IGDB_PLATFORM_LIST` (`backend/adapters/services/igdb.py`), the
mapping a mature RomM deployment already trusts — 220 platforms. Its keys were
matched to our slugs **by name, never by similarity**, because similarity is how
this table becomes dangerous: it proposed `3do → DOS` and `cave-story → Game Boy`
in the first pass.

Where the key name differs, the entry is written out and commented: `3ds` →
`N3DS`, `3do` → `_3DO`, `atari800` → `ATARI8BIT`, `pc-8000` → `PC_8800_SERIES`,
`windows` → `WIN`, `supervision` → `415`.

### What checks it

`scripts/check_platforms.py`, live by default:

- every libretro name **exists in the upstream directory index**, which is the
  only check that catches a typo or a rename rather than a shape error;
- every libretro **box-art listing answers** at the URL the plugin actually builds.
  A directory existing is not the same as it having art: `Commodore - PET` is listed
  and has no `Named_Boxarts`, so the plugin's request 404s for every game on it. The
  directory-name check called that mapping fine;
- every LaunchBox name exists in that archive's own `Platforms.xml`
  (`--launchbox`, which downloads 110 MB);
- no two platforms claim one IGDB id unless they are in the declared-shared set;
- every slug is either mapped or explicitly declared unmapped, so a new platform
  cannot be added without deciding;
- **every platform resolves by a spelling of its own display name**, so a client
  naming a console does not get "unknown platform". Measured before the aliases were
  derived: 169 spellings resolved to nothing;
- no map entry points at a slug that does not exist;
- every entry in the declared same-console set shares one LaunchBox platform, which
  keeps that declaration describing known duplicates rather than silencing new ones.

Verified: **19 checks pass over 97 platforms** — 81 upstream art names all resolve,
78 have an IGDB id, 19 are declared unmapped. The checker fails on a misspelled
directory, a missing box-art directory, and a duplicated id.

## Match confidence

Platform is a **hard filter**, not a scoring input. A candidate whose platform disagrees with the DAT record is rejected outright rather than down-weighted — the title matching rules in [matching.md](matching.md) then operate only within the correct platform.

The one exception is a container that spans platforms (a multi-system collection). It is admitted only when its DAT record names the same platform, so the exception does not become a hole.

## Confirming a platform before the bytes arrive

The filter above needs to know which platform a candidate *is*, and before a download the only evidence is a name and an extension. Measured over the shipped table, that evidence is asymmetric, and the asymmetry is the whole design:

| Source | Can confirm | Can contradict | Notes |
|---|---|---|---|
| **DAT hash** | yes, authoritatively | yes | Only available after download. |
| **File extension** | only when **unique** | **always** | 95 extensions belong to one platform; `.bin` belongs to 34 and `.iso` to 18. |
| **Bracket tag** (`[MD]`) | yes | yes | Dump-set convention. Cheap, reliable, easy to miss. |
| **Title** | only where releases name their console | yes | Genesis, GB and GBA releases frequently do not. |
| **Indexer category** | no | no | The Newznab taxonomy has no retro category at all. |

Two rules follow, and both were written after being wrong once:

**An extension contradicting is dependable; an extension confirming usually is not.** A `.gba` file is never a Genesis ROM, and that single reliable bit catches real mistakes. But `.gb` is also claimed by `sgb`, `.md` by `sega32`, and `.bin` by everything with a raw sector, so a shared extension may raise confidence and must not decide. `platforms.extension_verdict` returns `confirms` / `compatible` / `contradicts` / `unknown` rather than a boolean for exactly this reason, and a wrapper returns `unknown` rather than `contradicts` — otherwise every bulk set would be refused.

**A title can only be trusted for systems whose releases name them.** This is the finding that removes the last of the guesswork:

Measured on a live Usenet indexer, every `<game> <platform>` query on `genesis`, `gba` and `gb` returned **zero results**, while `snes`, `nes`, `n64`, `nds` and `psx` found 11 of 13 games. Spelling the system out (`Mega Drive`, `Game Boy Advance`) recovered one title in six. The content is largely absent from that index — but the second-order effect matters more here: a rule that confirms a platform by finding its name in the title **cannot confirm those three at all**, because their release names do not carry the system word. `Tetris (USA).zip` says nothing about a console.

So for those systems platform identity has to come from the extension, the DAT, or a container that names the system — and if none of those applies, the honest answer is *unconfirmed*, not *probably right*. `providers.release` returns exactly that as a `weak` verdict rather than promoting a guess.

Two smaller traps, both already paid for elsewhere in this repository:

- **`Game Boy` is a prefix of `Game Boy Advance`.** A naive name test answers a Game Boy query with GBA sets; measured on Internet Archive that gave 0 of 10 usable, against 2 once siblings were excluded. `platforms.extends_name` exists so this is checked once, in one place.
- **A console named in the title is a contradiction, not noise.** `Tetris (Sega Genesis) ROM` was initially scored as a Game Boy candidate, because Genesis is not a Game Boy *sibling* and nothing else looked for an unrelated system.

## Open questions

- Is RomM's `fs_slug` the value Grout actually sends, or the long IGDB slug? Verified for `snes`-style short slugs; worth confirming against a live Grout request before Phase 3.
- Multi-platform DAT entries (region variants sharing one record) — one row or several?
- **Do `cps1`-`cps3` deserve their own IGDB treatment?** IGDB only knows "Arcade",
  so a Capcom board game is filed with every other arcade title. That is fine for
  text enrichment and useless for filtering.
- Do arcade sets need their own handling, given MAME's naming is not No-Intro's?

**Settled: `famicom` and `videopac` both stay, and the reason is already recorded
elsewhere in the repository.** `SHARED_IDS` documents `odyssey`/`videopac` as "one
console, two regional names", and `dat-sources.json` records `famicom` as a duplicate of
`nes` with an `identical` DAT hash — every Famicom hash already matches under `nes`.
So `famicom` being unreachable *by name* is the intended direction of travel: a client
sending `famicom` must reach the slug that holds the bytes, and `nes` lists it as an
alias for exactly that reason. Retiring the row would break `launchbox_slug()`,
`LIBRETRO_SYSTEM` and `IGDB_PLATFORM_ID`, all of which carry a `famicom` entry that maps
to the NES console.

The checker now knows that: `SAME_CONSOLE` declares the five one-console slug groups
(`nes`/`famicom`, `snes`/`sfam`, `gb`/`sgb`, `vic-20`/`vic20`, `odyssey`/`videopac`), a
collision *within* a declared group is expected, and a new check requires every group to
share one LaunchBox platform — so the declaration cannot become a place to silence a
genuine collision.

**Settled:** the empty `aliases` on `gb` and `gba` turned out to be a symptom of a
larger gap, not a two-row omission. Measured over the table, **169** display-name
spellings resolved to nothing — `game boy`, `nintendo ds`, `super nintendo`,
`nintendo 64`, `playstation` and the rest. Since no display-name spelling collides with
another platform's, aliases are now derived from the display name
(`platforms.name_keys`), which fills `gb`, `gba` and the missing `mega drive` for
`genesis` as a side effect rather than by hand. What this does **not** buy is search
recall: measured on one indexer, spelling a system out recovered one title in six, so
these are resolution aliases and the search evidence lives in
[debrid-usenet.md](debrid-usenet.md#the-platform-word-has-to-be-the-word-the-scene-uses).

## Related

- [ADR-0004](../adr/0004-catalogue-universe-and-availability.md) — why a missing DAT means nothing is served.
- [dat.md](dat.md) — provenance and the hash lookup that depends on the DAT.
- [matching.md](matching.md) — what is compared once the platform is settled.
