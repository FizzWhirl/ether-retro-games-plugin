# One catalogue from every DAT provider (2026-12-09)

*A decision document. Read-only: no code, manifest or setting changed, nothing committed, no Ether
instance touched. Every DAT and dump was downloaded into a scratch directory on 2026-12-09 and read by
Python with `-I`; nothing downloaded was executed. Plugin claims cite `file:line` at `09d31b1`; Ether
claims cite source at the pin `d4e67b45d` and at v0.3.33 (`ba88bfb`). Counts marked **measured** come
from the downloads; anything else is marked **inferred**.*

## Summary and recommendation

**Build each platform's catalogue from every trusted provider at once, merged by dump hash, with one
junk filter for all of them; accept as a valid copy every good dump's digest the merged entry holds.**
Concretely:

1. **Read, per platform, every source that lists it**: its Hasheous dump (all labels, not just one), the
   libretro mirror of No-Intro's or Redump's own DAT where one exists, MAME's software list where its
   files are whole files, and libretro's `dat/` DATs for the platforms only it covers.
2. **One dump is one primary file hash.** Dumps from different providers with the same hash are one
   dump; it is **named by the best authority that lists it** (No-Intro, then Redump, MAME, TOSEC,
   libretro), so a No-Intro platform keeps the names and ids it has today.
3. **Filter junk uniformly, before anything is listed or accepted**: bad dumps, hacks, overdumps,
   trainers, pirates, cracks and other modified dumps, BIOS and firmware, applications, demos and
   non-game media (by tag *and* by the structured flags Hasheous already carries), files whose format
   the platform does not play, and console download content (already filtered).
4. **List one entry per release** (title, region, revision and special tags), folding a release's
   alternate dumps (`[a]`, re-dumps, the other authority's copy) into it; **accept all of their
   digests** (the existing `altSha1` path, widened from "same file name and size in one Hasheous game"
   to "same release").
5. **Pin the gap platforms** that have a DAT (FDS, Satellaview, Sufami Turbo, WonderSwan Color,
   Videopac+, PICO-8, TIC-80, Cave Story) and **delete the "an operator supplies" concept**: a platform
   with no checksum list says so, and nothing else.

Why, from the measurements below:

- **Hasheous holds most hashes, but not under the label the plugin reads.** Counting every Hasheous
  source, 97–100% of No-Intro's DAT is in the dump on 12 of the 14 sampled platforms (WonderSwan 94%, FDS 17%). Counting only its
  `NoIntros` label, it holds 15% of FDS, 17% of ColecoVision, 58% of WonderSwan and 68% of WonderSwan
  Color. PICO-8 and TIC-80 dumps hold 4% and 1% of libretro's DATs. So "use all of Hasheous" is right,
  and it is not enough alone: the libretro No-Intro mirror and MAME fill measured holes.
- **Raw counts mislead, and most of the bulk is junk.** NES's Hasheous dump is 1,143,013 records, of
  which 1,078,022 are ScreenScraper's (17,638 distinct SHA-1s). Atari ST's TOSEC is 57,100 records and
  7,301 real titles; C64's is 645,027 records and 18,376 real titles. On real games the providers are
  far closer than raw counts suggest (table 3).
- **The plugin already lists junk today.** NES lists 7,358 games of which 2,040 are pirates, demos,
  programs and bad dumps; Saturn lists 155 demos, BIOS, trainers and hacks (table 4).
- **Merging adds real games.** On real titles, merging adds 13% to NES, 71% to Atari 2600 (against
  No-Intro) or 33% (against MAME, today's pin), 69% to ColecoVision, 20% to FDS and 14% to Satellaview,
  and makes the computer platforms (Atari 8-bit, ST, C64) TOSEC-sized: 3,438, 7,244 and 18,892 titles
  against today's 474, 433 and 461 entries.

The owner's priorities shape this: a re-sync of Argosy and Grout is not a cost (this is not the final
build); licences do not weigh on provider choice; depending on hasheous.org as the main host is
accepted.

**One limit to know before building it**: Ether accepts **one** SHA-1, one CRC-32 and one SHA-256 per
playable source, at the pin and at v0.3.33 ("Acceptance" below). Accepting every digest is already
possible where the plugin learns the digest before serving (archive.org's published SHA-1, a Minerva
set's DAT, its own downloads); for a blind source (an indexer release, a debrid file) the plugin must
pick one digest to declare. An Ether issue asking for a digest list is the clean fix.

## Where the catalogue comes from today

| Piece | What it does | Where |
| --- | --- | --- |
| Pins | 97 platforms: Hasheous 58, MAME `mame0289` 11, libretro `v1.22.1` 4, none 24 | `dat-sources.json` `platforms`; generated `hosted/src/sources/pinned.ts:1-8` |
| Trusted Hasheous labels | `NoIntros`, `Redump`, `TOSEC`, `MAMERedump`; everything else (ScreenScraper, RetroAchievements, FBNeo, libretro, HackHash, TotalDOSCollection) is dropped | `hosted/src/sources/hasheous.ts:35`, used at `:391` |
| One authority per game | Within one Hasheous game, the best present label wins (`bestSource`); discs put Redump first | `hasheous.ts:387-397`, `:361` |
| Other authorities' digests | Accepted only for a file with the same lower-cased name and size in the same Hasheous game (`altSha1`) | `hasheous.ts:368-385`; carried by `ingest.ts:329`, `intake/items.ts:141` |
| CHD hashes | MAMERedump `.chd` records dropped | `hasheous.ts:155-157` |
| One file per game | 25 cartridge platforms read No-Intro only, one file each | `ingest.ts:60-86`, applied `:1148-1149` |
| Pinned label | Atari ST and 64DD read `NoIntros` only | `ingest.ts:98-106` |
| Grouping and ids | Records grouped by disc-free name; id = CRC of `platform|identityKey(full title)` | `ingest.ts:282-334`; `ids.ts:58-72` |

`docs/sources.md`'s table of pins (37 MAME, 34 Hasheous, 2 libretro) is stale; `pinned.ts` is current.

### Junk filtering today

Only these are filtered anywhere in the import:

| Rule | Where | Reaches |
| --- | --- | --- |
| A DAT record whose `status` is not `""`, `verified` or `good` (MAME `baddump`/`nodump`) | `dat.ts:31`, `:140`; dropped in `ingest.ts:722-730` | MAME and libretro DATs only; Hasheous records have no such status |
| `[BIOS]` file names | `hasheous.ts:857-860` | one-file-per-game platforms only |
| Console download contents, SpotPass, CIA | `hasheous.ts:683`, `:699`, `:710`, applied `:827` | every Hasheous platform |
| Store downloads (`.pkg`, `.rap`, `.edat`, `.pbp`) | `hasheous.ts:651`, applied `:828` | disc platforms |
| Cue sheet alone | `hasheous.ts:603` (`SHEET`), applied in `convertDump` | multi-file games |
| No-Intro only on cartridges "because TOSEC's `[b]`, `[h]` are not a library" | `ingest.ts:56-58`, ADR-0039 | 25 platforms, by excluding TOSEC entirely |

Nothing filters **pirates, demos, applications, hacks or bad dumps by tag** on platforms that read
No-Intro or mixed sources. The earlier record of such findings:

- `docs/archive/metadata-sources.md:545` decided `[b]`, `[h1]`, `[T+Eng]` mark "genuinely different
  releases and are left alone"; `:588` found the hidden half of the old catalogue was pirate
  multicarts and cheat devices.
- `docs/archive/catalogue.md:283-288` had an evidence-only `is_game()` over Hasheous categories
  (`Applications`, `Firmware` are not games) in the deleted Python sidecar; it was not ported.
- ADR-0012 (`docs/adr/0012-one-game-one-rom.md:486-488`): Argosy's own sync drops betas, prototypes
  and demos by default and skips `[b]`, `[o]`, `[p]`; so the server lists them and Argosy hides them.
- Play-time code already ranks junk last: `providers/minerva.ts:1411-1412` (a `[b]` member goes last),
  `providers/collections.ts:246-265` (unfinished and pirate tags), `sources/trusted.ts:25` (special
  tags must agree for a name match).

## What was measured

### Method

- **Downloads** (2026-12-09, sequential, 4 s apart for hasheous.org; 17 dumps): Hasheous dumps for NES,
  Atari 2600, ColecoVision, Atari 8-bit, Atari ST_STE, Sega Saturn, Commodore 64, Famicom Disk System,
  Satellaview, Sufami Turbo, WonderSwan Color, WonderSwan, Sega Pico, Philips Videopac+, Magnavox
  Odyssey 2, PICO-8, TIC-80. libretro-database `v1.22.1`: `metadat/no-intro` (14 DATs),
  `metadat/redump/Sega - Saturn.dat`, `metadat/tosec` (5), `dat/` (9). MAME `mame0289` `hash/`: 14
  lists. Scripts and outputs are in the session scratchpad (`dat-study/`, `tools/`), not the repo.
- **Unit**: a *release* is one authority's game (file stem without track or disc tags); a *dump* is one
  primary file hash (the largest data file of a release); a *title* is the bare title (tags,
  brackets, versions like `v1.000` and `Rev PRG1` removed, `, The` folded, punctuation folded).
- **The plugin's own converter** (`convertDump`, `groupGames`) was run with Node on four of the dumps to
  get today's listings exactly (table 4).

### Junk rules (applied to every provider alike)

A file is junk when any rule matches; a release is junk when all its files are; a dump's class is the
one its best-ranked authority gives it.

| Class | Rule |
| --- | --- |
| wrong format | extension not one the platform plays (`platforms.ts` `extensions`; three gaps fixed for the study, see "Platform fixes"). Not applied to MAME lists, whose files are chip names |
| bad | MAME `status` `baddump`/`nodump`; Hasheous No-Intro `file.bad`; TOSEC flag `b`; `[b…]` |
| hack | TOSEC flag `h`; `[h…]`, `(Hack)`; ScreenScraper `hack` |
| pirate | TOSEC flag `p`; `[p…]`, `(Pirate)` |
| crack | TOSEC flag `cr`; `[cr …]` |
| modified | TOSEC `tr`, `f`, `m`; `[f…]`, `[m…]`, `[T+…]`, `[tr …]`, `[v…]` |
| overdump, trainer | `[o…]`; `[t…]`, `[t +…]` |
| BIOS | `[BIOS]`, `(BIOS)`, TOSEC category `Firmware`/`Operating Systems` |
| program | No-Intro `(Program)`, `(Test Program)`, `(Utility)`, `(Diagnostic…)`, `(Enhancement Chip)`, `(Debug)`; a Hasheous TOSEC record whose categories have none of `Games`, `Homebrew`, `Educational` |
| demo | `(Demo)`, `(Kiosk)`, `(Sample)`, `(Trial)`, `(Preview)`; TOSEC category `Demos`, `Cracktros` |
| uncategorised | a Hasheous TOSEC record with no category at all (C64: 23,891 releases of diskmags, music and scene files) |
| download | console title content and store packages (the plugin's own `isTitleContent`, `isDigitalOnly`) |

Kept as games, counted separately: betas and prototypes, `(Unl)`, `(Aftermarket)`, homebrew,
educational software, TOSEC `[a]` alternates (folded into their release).

**Hasheous carries the evidence already.** Every ROM record has `Status`, `DevelopmentStatus`, and an
`Attributes` object: TOSEC records carry their flags as keys (`a`, `b`, `h`, `p`, `tr`) and
`categories` (`Games`, `Applications`, `Demos`, `Firmware`…); No-Intro records carry `file.bad`,
`details.section`; ScreenScraper records `screenscraper.hack`/`.demo`/`.beta` (measured on the
ColecoVision dump). `signaturesInMember` (`hasheous.ts:234`) reads none of them.

### Table 1: per provider, raw against real

Releases and titles after the junk rules. "HX" is a label inside the Hasheous dump; "DAT" is the
libretro mirror. The full table is in the appendix; the headline rows:

| Platform | Provider | Records | Real releases | Real titles | Largest junk classes |
| --- | --- | ---: | ---: | ---: | --- |
| NES | HX No-Intro | 27,453 | 5,298 | 3,163 | wrong format 7,290; pirate 1,118; demo 827 |
| NES | HX TOSEC | 13,099 | 2,716 | 2,021 | hack 4,131; bad 2,727; modified 1,576; pirate 1,048 |
| NES | HX ScreenScraper | 1,078,022 | 5,615 | 3,454 | wrong format 6,268; trainer 549; hack 432 |
| NES | No-Intro DAT | 13,371 | 5,110 | 3,131 | (`.unh` twin of each) 6,583; pirate 1,055; demo 415 |
| Atari 2600 | HX No-Intro | 5,704 | 1,017 | 569 | wrong format 321 (Atari 50 collection assets) |
| Atari 2600 | No-Intro DAT | 841 | 831 | 653 | pirate 3 |
| Atari 2600 | MAME `a2600` (today) | 1,600 | 1,578 | 894 | bad 2, modified 8 |
| Atari 2600 | HX TOSEC | 3,403 | 1,846 | 959 | hack 837, demo 205, bad 153 |
| ColecoVision | No-Intro DAT (today) | 193 | 193 | 165 | 0 |
| ColecoVision | HX No-Intro | 58 | 33 | 19 | 0 |
| ColecoVision | HX TOSEC | 1,003 | 393 | 329 | wrong format 338, bad 156, demo 54 |
| Atari 8-bit | MAME `a800` (today) | 479 | 452 | 398 | bad 12, pirate 9 |
| Atari 8-bit | HX TOSEC | 15,349 | 7,041 | 3,310 | program 1,861; demo 1,554; crack 753 |
| Atari ST | HX No-Intro (today) | 870 | 488 | 388 | – |
| Atari ST | HX TOSEC | 57,100 | 11,084 | 7,301 | program 13,024; wrong format 7,476; crack 5,606; demo 3,768 |
| Saturn | HX Redump | 37,691 | 2,277 | 1,428 | demo 139; sheet only 70 |
| Saturn | Redump DAT | 2,590 | 2,027 | 1,379 | demo 11 |
| C64 | MAME `c64_cart` (today) | 556 | 459 | 395 | 2 |
| C64 | No-Intro DAT | 3,488 | 3,336 | 2,682 | – |
| C64 | HX No-Intro | 22,185 | 2,449 | 1,548 | download 7,373 (Wii U NUS files misfiled) |
| C64 | HX TOSEC | 645,027 | 47,228 | 19,525 | crack 125,485; program 118,133; demo 70,370; wrong format 45,005 |
| FDS | No-Intro DAT | 689 | 393 | 293 | (`.qd` twins) 288 |
| FDS | HX No-Intro | 88 | 59 | 46 | – |
| FDS | MAME `famicom_flop` | 311 | 272 | 238 | bad 35 |
| Satellaview | HX No-Intro | 879 | 773 | 371 | bad 46, demo 12 |
| Satellaview | No-Intro DAT | 530 | 518 | 337 | – |
| WonderSwan Color | No-Intro DAT | 229 | 226 | 201 | – |
| WonderSwan Color | HX No-Intro | 216 | 178 | 147 | demo 3 |
| Sega Pico | HX No-Intro | 986 | 440 | 321 | – |
| Sega Pico | MAME `pico` | 455 | 440 | 315 | – |
| PICO-8 | libretro DAT | 3,074 | 2,151 | 2,133 | hack 156 |
| PICO-8 | HX libretro | 129 | 128 | 128 | – |
| TIC-80 | libretro DAT | 1,122 | 1,043 | 1,027 | – |

**What the raw counts hid:**

- **Hasheous files other systems' files under a platform.** NES's No-Intro label holds 7,290 releases
  of formats NES does not play; Atari 2600's holds Atari 50 collection assets (`game\AP1AL.opt`,
  `blastem\…png`); C64's holds 7,373 Wii U title-content files (`000004ad.h3`); ColecoVision's Redump
  and MAMERedump labels hold a PlayStation 2 disc (`Disney-Pixar Ratatouille (Europe) (Es,Pt).iso`).
  An extension filter per platform removes all of it; the plugin has none today (the one-file
  platforms filter by extension, `hasheous.ts:843-848`, but only within No-Intro).
- **ScreenScraper is a crowd list.** 1,078,022 NES records are 17,638 distinct SHA-1s, repeated
  across games (`glitchNES` and `Another World` 6,596 each); its real files largely duplicate No-Intro's
  (3,699 shared SHA-1s on NES).
- **Labels without file hashes.** FBNeo records carry CRC-32 and size only, of arcade chip files
  (`coleco.rom`); RetroAchievements records carry an MD5 of RetroAchievements' own hashing with size
  0; Hasheous's `libretro` label carries CRC-32 only. None can be a declared SHA-1.
- **TOSEC on computers is mostly not games.** C64: of 645,027 TOSEC records, 125,485 are cracks,
  118,133 programs and music, 70,370 demos and intros, 23,891 uncategorised. Its 19,525 real titles
  are still 7× No-Intro's.

### Table 2: is Hasheous complete? No-Intro DAT digests against Hasheous

Real (non-junk) SHA-1s of libretro's No-Intro DAT, and how many Hasheous holds under its `NoIntros`
label and under any label.

| Platform | No-Intro DAT | in HX `NoIntros` | in any HX label | HX `NoIntros` not in the DAT |
| --- | ---: | ---: | ---: | ---: |
| NES | 5,208 | 5,153 (99%) | 5,167 | 157 |
| Atari 2600 | 837 | 678 (81%) | 814 (97%) | 68 |
| ColecoVision | 193 | 32 (17%) | 190 (98%) | 7 |
| Atari 8-bit | 34 | 33 | 34 | 1 |
| Atari ST | 305 | 300 (98%) | 301 | 104 |
| FDS | 393 | 59 (15%) | 65 (17%) | 1 |
| Satellaview | 530 | 529 | 529 | 48 |
| Sufami Turbo | 13 | 13 | 13 | 0 |
| WonderSwan Color | 228 | 155 (68%) | 226 (99%) | 26 |
| WonderSwan | 218 | 126 (58%) | 206 (94%) | 40 |
| Sega Pico | 442 | 434 (98%) | 434 | 12 |
| Videopac+ | 32 | 32 | 32 | 2 |
| Odyssey 2 | 131 | 131 | 131 | 1 |
| C64 | 3,487 | 1,847 (53%) | 3,385 (97%) | 842 |

So **Hasheous plus all its labels holds 94–100% of No-Intro on 13 of 14 platforms; FDS is the
exception** (its disk images differ). The `NoIntros` label alone, which the 25 one-file platforms read,
misses whole catalogues on ColecoVision (which is why ColecoVision is pinned to the DAT,
`dat-sources.json`), FDS, WonderSwan and WonderSwan Color. WonderSwan and WonderSwan Color share **no**
SHA-1 (0 of 218 and 228), so `wonderswan-color`'s note "identical bytes to the wonderswan DAT" is wrong.

### Table 3: merged, on real titles

Each family's real titles alone, and all merged (dumps joined by primary hash, named by the best
authority). "Merged dumps" is the count of distinct good digests a merged catalogue accepts. ScreenScraper
was used for acceptance only, never listing. MAME is left out on NES and ColecoVision, whose lists are
chip dumps (ADR-0039).

| Platform | Today's pin | No-Intro | Redump | MAME | TOSEC | libretro | **Merged titles** | Merged dumps | Dumps only a non-No-Intro family lists |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| NES | HX No-Intro | 3,170 | – | – | 1,936 | 2,758 | **3,591** | 8,329 | TOSEC 990, libretro 252 |
| Atari 2600 | MAME | 691 | – | 886 | 677 | – | **1,183** | 2,650 | TOSEC 942, MAME 604 |
| ColecoVision | No-Intro DAT | 165 | – | – | 276 | – | **278** | 404 | TOSEC 211 |
| Atari 8-bit | MAME | 35 | – | 394 | 3,415 | – | **3,438** | 8,323 | TOSEC 7,854, MAME 24 |
| Atari ST | HX No-Intro | 398 | – | 5 | 7,181 | – | **7,244** | 12,745 | TOSEC 12,194 |
| Saturn | HX mixed | – | 1,411 | – | 346 | 3 | **1,452** | 3,084 | TOSEC 423 |
| C64 | MAME | 2,779 | 6 | 387 | 18,376 | – | **18,892** | 74,953 | TOSEC 69,995, MAME 235 |
| FDS | none | 293 | – | 239 | 230 | – | **352** | 696 | TOSEC 120, MAME 33 |
| Satellaview | none | 355 | – | 235 | – | – | **404** | 756 | MAME 181 |
| Sufami Turbo | none | 13 | – | 13 | 13 | – | **13** | 13 | – |
| WonderSwan Color | none | 217 | – | 93 | 101 | – | **222** | 261 | TOSEC 8, MAME 2 |
| WonderSwan | HX No-Intro | 231 | – | 111 | 118 | – | **235** | 274 | TOSEC 15 |
| Sega Pico | (no platform) | 329 | – | 314 | 52 | – | **332** | 454 | MAME 7 |
| Videopac+ | "operator" | 33 | – | – | 35 | – | **35** | 36 | TOSEC 2 |
| Odyssey 2 | HX No-Intro | 119 | – | 165 | 120 | – | **167** | 204 | MAME 71 |
| PICO-8 | none | – | – | – | – | 2,165 | **2,165** | 2,906 | libretro (CRC only) |
| TIC-80 | none | – | – | – | – | 1,031 | **1,031** | 1,126 | libretro (CRC only) |

**What the merge adds, and what it is.** Samples of dumps whose title No-Intro (or Redump) lacks:

- NES, TOSEC: homebrew and public domain (`Tetramino v0.27`, `Quadruple Action Blaster Guys`), Vs.
  System dumps, and differently romanised Japanese titles (`Solomon no Kagi 2`). libretro: aftermarket
  and Chinese unlicensed carts (`Space Gulls (World) (Aftermarket) (Unl)`).
- Atari 2600, MAME: PAL and Brazilian (CCE) releases, some of them unflagged pirate copies
  (`Pitfall (CCE)`); TOSEC: homebrew, including dozens of dated development builds of one game
  (`Cave In … [Development Rom 131]`).
- ColecoVision, TOSEC: homebrew (`Vexed v1.11 (2023-09-05)(Under4Mhz)`, Daniel Bienvenu's games).
- Saturn, TOSEC: the same retail discs under TOSEC names (`NBA Live 97 v1.000 (1997)(Electronic
  Arts)(PAL)[!]`), with other track layouts, so **no shared hash with Redump** (11 of ~2,000). TOSEC
  adds about 41 titles here, most of them naming differences.

**Title matching across conventions is imperfect.** "Merged titles" counts bare titles; across
No-Intro, TOSEC and MAME names the same game can still count twice (romanisation, `The`, subtitles).
Title-and-region counts are higher (NES 4,391) because TOSEC often names no region; they are an upper
bound. Hash joins are exact; title joins are for listing, never for acceptance.

### Table 4: what the plugin lists today, by the same rules

The plugin's converter run on the downloaded dumps (Node 24, `convertDump` + `groupGames`, the
platform's pinned options):

| Platform | Listed today | Junk among them | Betas/protos (kept) | Header |
| --- | ---: | --- | ---: | --- |
| NES | 7,358 | 2,040: pirate 1,100, demo 811, program 111, bad 18 | 903 | Hasheous - NoIntros 7,360 |
| Atari ST | 433 | 0 | 0 | Hasheous - NoIntros 434 |
| Saturn | 2,421 | 155: demo 141, BIOS 8, trainer 4, hack 2 | 60 | Hasheous - Redump 2,315, TOSEC 106 |
| Odyssey 2 | 135 | 2 BIOS | 0 | Hasheous - NoIntros 132, TOSEC 3 |

And from the source counts: Atari 2600 (MAME) 1,591 entries, 13 junk; Atari 8-bit (MAME) 474, 22 junk;
C64 (MAME `c64_cart`) 461, 2 junk; ColecoVision (No-Intro DAT) 193, none.

### Tables 3 and 4 re-measured (0.60.50, 2026-12-10)

After stages 1 and 2 (every provider merged, junk classified, every kind imported and marked), the
whole catalogue built in Node by the plugin's own import (ADR-0076): 82 platforms, 247,501 games, of
which 171,110 are of the kinds listed by default. "Listed" is those; "Titles" their distinct bare
titles, against table 3's merged-title prediction; "Junk listed" counts listed games whose title names
another kind (`releaseKind`), the stored audit's test. The other kinds are in the index, each marked,
and listed only when the owner turns them on.

| Platform | Listed before (table 4) | Predicted titles (table 3) | **Listed** | Titles | Betas/protos | Junk listed | Other kinds, not listed by default |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| NES | 7,358 | 3,591 | **7,107** | 6,309 | 708 | 0 | bad 3,215, pirate 1,938, demo 1,091 |
| Atari 2600 | 1,591 | 1,183 | **1,685** | 1,536 | 256 | 0 | pirate 3, demo 2 |
| ColecoVision | 193 | 278 | **193** | 183 | 38 | 0 | – |
| Atari 8-bit | 474 | 3,438 | **5,852** | 5,578 | 88 | 0 | demo 1,519, crack 723, hack 495, bad 281, trainer 218, pirate 49, modified 45, overdump 1 |
| Atari ST | 433 | 7,244 | **7,754** | 7,495 | 3 | 0 | crack 4,441, demo 3,631, modified 1,324, bad 1,108, hack 601, trainer 22, overdump 6 |
| Saturn | 2,421 | 1,452 | **2,702** | 1,979 | 50 | 0 | demo 148, hack 3 |
| C64 | 461 | 18,892 | **3,783** | 3,295 | 3 | 0 | pirate 1 |
| FDS | – | 352 | **389** | 377 | 28 | 0 | demo 2, pirate 1 |
| Satellaview | – | 404 | **518** | 516 | 0 | 0 | – |
| Sufami Turbo | – | 13 | **13** | 13 | 0 | 0 | – |
| WonderSwan Color | – | 222 | **226** | 209 | 18 | 0 | demo 1 |
| WonderSwan | – | 235 | **305** | 290 | 0 | 0 | bad 7 |
| Sega Pico | – | 332 | **372** | 360 | 28 | 0 | – |
| Videopac+ | – | 35 | **32** | 32 | 5 | 0 | – |
| Odyssey 2 (`odyssey`, Hasheous) | 135 | 167 | **133** | 120 | 0 | 0 | bad 2, demo 1 |
| Odyssey 2 (`videopac`, MAME and No-Intro) | – | 167 | **201** | 180 | 16 | 0 | – |
| PICO-8 | – | 2,165 | **2,909** | 2,904 | 2 | 0 | hack 156, demo 7 |
| TIC-80 | – | 1,031 | **1,043** | 1,042 | 0 | 0 | – |

**Junk listed by default: none on any of the 82 platforms** (0 of 171,110). C64 lists 3,295 titles
against table 3's 18,892 because it is pinned to MAME's cartridge list and No-Intro (`pinned.ts`), not
TOSEC's disk and tape dumps, which hold most of them. Elsewhere listed titles meet or pass the
prediction; table 3 counted bare titles across naming conventions, before development builds were
folded and junk left out, so the two are close rather than equal. NES lists 7,107 games against 7,358:
the junk is gone and the merged games, most of them fan translations, are in.

## Design

### 1. Merging all providers into one list

**Sources per platform.** A platform's pin becomes a list, read in one import:

| Role | Source | When |
| --- | --- | --- |
| Primary | Hasheous dump, every label read | every platform Hasheous has |
| Completeness | libretro `metadat/no-intro` or `metadat/redump` DAT | where one exists (91 No-Intro, 22 Redump DATs at `v1.22.1`) |
| Breadth | MAME software list | where its files are whole files (not NES, ColecoVision, large SNES/Mega Drive) |
| Only source | libretro `dat/` | PICO-8, TIC-80, Cave Story, Game & Watch, ZX81, ZX Spectrum (as today) |

**Identity: the dump, then the release.**

1. A **dump** is a primary-file hash (SHA-1, else CRC-32 and size). Records with the same hash from any
   provider are one dump. A multi-file release (a disc) is keyed by its largest data file; shared audio
   tracks never join two releases (they did when every file's hash joined: Saturn's 2,661 Redump
   releases collapsed to 1,853).
2. A dump's **class** (junk or game) and **name** come from the best-ranked authority that lists it:
   No-Intro, Redump, MAME, TOSEC, libretro. ScreenScraper, FBNeo, RetroAchievements, HackHash and
   TotalDOSCollection never name or list anything.
3. A **release** is the listing entry: the dumps whose names give the same bare title, region set,
   revision and special tags (`titles.ts` `parseQualifiers`, `trusted.ts:25`'s tags). TOSEC `[a]`
   alternates, No-Intro/TOSEC copies of one cartridge and the libretro mirror's copy fold into it.
   A TOSEC-only dump keeps its own release, its TOSEC name rewritten into No-Intro's shape (year and
   publisher dropped, `(US)`→`(USA)`, `(PAL)`→`(Europe)`), so 1G1R and the clients' tag filters see one
   convention.
4. Names: today's `taggedName` (`hasheous.ts:791-797`, used at `:871`) already borrows a No-Intro-shaped name from
   another label for the same SHA-1; generalise it to "the best authority's name for this hash".

**Hasheous's own grouping is not identity.** It files regional carts together (ADR-0039: 206 NES
groups), betas of different dates under one stripped name (Sega Pico: three dated betas of
`Richard Scarry's Huckle to Lowly` share the name and differ in hash), and other systems' files under a
game. Keep using it only as the 1G1R parent hint it is today (`cloneOf`, `hasheous.ts:896-899`).

**Ids.** `stableId` hashes the full title (`ids.ts:70-72`). Naming by the best authority keeps every
No-Intro and Redump name, so ids on No-Intro platforms do not move; they move where the name source
changes (MAME→No-Intro on Atari 2600, 8-bit, C64, Odyssey's extra entries) and wherever a release is
renamed. Per the owner, that one re-sync is not a cost. Two rules keep later changes from moving ids:
hash the **canonical release identity** (bare title, regions, revision, tags), not the raw authority
string, so a release renamed by a newly added No-Intro dump keeps its id; and keep `assignIds`'s
digest tie-break (`ids.ts:108`), fed the release's smallest good digest so it does not change as
alternates are added.

**No duplicates, no junk.** Junk is decided per dump before releases are formed, so a release never
mixes a game and a hack; a junk dump's digest is kept on a **known-bad** list (below) and nowhere else.

### 2. Acceptance: every good digest of the release

- **The plugin's own checks already take a list.** `acceptedSha1s` (`verify.ts:189-196`), the set
  index lookup over every accepted SHA-1 (`intake/resolve.ts:1754-1762`) and `altMatch`
  (`resolve.ts:257-260`) accept any of `sha1` + `alt`. Widening `alt` from "same name and size in one
  Hasheous game" (`hasheous.ts:368-385`) to "every good dump of the release" needs no new machinery.
  The stored format already carries it (`games-codec.ts:76-79`, `:250-252`); `INGEST_FORMAT` 14 added it.
- **Ether takes one digest per source.** `core.PlayableSource` has scalar `SHA256`, `SHA1`, `CRC32`
  (`internal/core/kinditem.go:988-994` at `d4e67b45d`; `:1014-1020` at v0.3.33) and `digestsOf` reads
  each once (`internal/kindstream/digest.go:54-76`, both). No issue asks for a list (searched
  2026-12-09). So:
  - where the plugin knows the copy's digest before serving (archive.org's published SHA-1, a Minerva
    set's DAT, a job's own download), it declares **that** digest; `matchedDigests`
    (`sources/declared.ts:47`) already does this for `alt`;
  - where it does not (an indexer release, a debrid file chosen by name), it declares the digest of the
    dump whose naming convention the file name matches (a No-Intro-shaped name → No-Intro's dump, a
    TOSEC-shaped name → TOSEC's), and if the open fails, the next candidate is tried as today;
  - **file an Ether issue** for `sha1` (and `crc32`) to accept a list, and record it in
    `docs/upstream/contract.md` as not available until it lands (AGENTS.md, "Upstream assumptions").
- **ADR-0049 and ADR-0050 are unchanged.** More copies become checksum-proven rather than name-trusted;
  every accepted copy, proven or trusted, still goes in one tier and the quickest wins (ADR-0050). A
  trusted r-Roms or Minerva copy still needs no checksum. **New, and only in the plugin's favour:** a
  copy whose digest is on the known-bad list (a bad dump, hack or trainer of this release, from any
  authority) is refused before it is served by name — today `[b]` only sorts last
  (`minerva.ts:1411`). This narrows ADR-0049 slightly; flagged for the owner.
- **Size.** Measured accepted digests per platform: NES 8,329 good dumps for 3,591 titles; C64 74,953
  for 18,892. Each `alt` costs 20 bytes a part in the index (`games-codec.ts:76-79`).

### 3. Junk filtering, uniformly

- One classifier (`sources/junk.ts`, **inferred** name) used by every reader: it takes a record's name
  and, for Hasheous, its structured fields (`Status`, `DevelopmentStatus`, `Attributes` flags,
  `categories`, `file.bad`), and returns a class from the rules table above. `signaturesInMember` keeps
  those fields (a `DUMP_READ_FORMAT` bump).
- Apply it **before** choosing a name or forming releases, on every platform, and keep the per-platform
  extension filter (it removes Hasheous's cross-platform filing).
- Report per platform how many records each class removed, as the import header does for sources
  (`dumpHeader`, `hasheous.ts:963`).
- **It changes the comparisons**: on raw records Hasheous's TOSEC is 4× No-Intro's DAT on Atari 2600
  (3,403 against 841) and 185× on C64 (645,027 against 3,488); on real titles it is 0.98× (677 against
  691) and 6.6× (18,376 against 2,779). ScreenScraper's 81× on NES (1,078,022 records against 13,371)
  is 1.1× on real titles (3,454 against 3,131).
- Betas, prototypes, `(Unl)`, aftermarket and homebrew stay listed, tagged, so Argosy's own filter
  (ADR-0012) and 1G1R decide; cracks are the one class that needs the owner (open question 1).

### 4. Coverage of the 97 platforms

**Already pinned (73)**: each gains the libretro No-Intro/Redump DAT where one exists, every Hasheous
label, the MAME list where its files are whole, and the junk filter. ONE_FILE_PER_GAME (`ingest.ts:60`)
and SIGNATURE_PINNED (`:98`) become unnecessary: the dump unit and the junk filter do what they did
(one file per game, no TOSEC hacks), without discarding TOSEC's and MAME's good extra dumps.

**The 24 unpinned:**

| Platform | Today | Proposal | Measured |
| --- | --- | --- | --- |
| `fds` | "duplicate of nes" (wrong) | No-Intro FDS DAT + MAME `famicom_flop` + HX TOSEC | 352 titles, 696 dumps |
| `satellaview` | "duplicate of snes" (wrong) | HX No-Intro + No-Intro DAT + MAME `snes_bspack` | 404 titles |
| `sufami-turbo` | "duplicate of snes" (wrong) | No-Intro DAT (all sources agree) | 13 titles; extension must be `.st` |
| `wonderswan-color` | "duplicate of wonderswan" (wrong: 0 shared SHA-1) | HX dump + No-Intro DAT + MAME `wscolor` | 222 titles |
| `videopac-g7400` | `"operator"` | No-Intro `Philips - Videopac+` DAT + HX dump | 35 titles |
| `pico-8` | none | libretro `dat/PICO-8.dat` (CRC only) | 2,165 titles |
| `pico` | none | **is PICO-8's short slug** (`platforms.ts:1177-1185`), not Sega Pico: alias of `pico-8` | – |
| `tic-80` | none | libretro `dat/TIC-80.dat` (CRC only) | 1,031 titles |
| `cave-story` | none | libretro `dat/Cave Story.dat` | 3 entries |
| `dos` | none | libretro `dat/DOS.dat`: 19,202 games, CRC only, `.exe`/`.bat` inside game folders; HX `Microsoft DOS` exists (not measured) | after v1; brought forward 2026-12-18 ([ADR-0096](../adr/0096-dos-from-the-total-dos-collection.md)) |
| `scummvm` | none | libretro `dat/ScummVM.dat`: 4,426 games, multi-file, half without SHA-1 | after v1 |
| `j2me` | none | libretro `dat/Mobile - J2ME.dat`: **214,056** jars, one per entry | open question 3 |
| `famicom`, `sfam`, `sgb`, `vic20`, `neogeoaes`, `neogeomvs` | aliases | stay aliases (same files as their owner) | – |
| `cps1`, `cps2`, `cps3` | "duplicate of arcade" | HX has `Capcom Play System` and `Capcom CP System III` dumps (not measured); arcade sets are not single files | after v1 |
| `openbor`, `ports`, `windows` | none | no checksum list exists; unlisted, reported as such | – |

**Sega Pico is not one of the 97 platforms**: 332 titles merged (No-Intro, MAME `pico`, TOSEC agree),
for the owner to add or not (open question 4).

**Remove the operator concept.** Delete `"operator"` from `dat-sources.json` (`videopac-g7400`) and
from `emit_pinned.py:17`, `:64`, `:134`, `:155`, `:164-168`; the generated `pinned.ts:5`, `:122`,
`:131-136`; `ingest.ts:570` and `:716`; `maintain.ts:1588-1590`; the row in `docs/sources.md`; and the
clause in ADR-0018 ("this only affects a DAT an operator supplies"). `notFetchable` becomes "no
checksum list exists for this platform", and the platforms with a list are pinned instead.

**Platform fixes found on the way** (`platforms.ts`): Sufami Turbo's extensions are `sfc`, `smc`
(`:127`) but every source names its carts `.st`; WonderSwan's (`:829`) and WonderSwan Color's (`:842`)
lack `bin`, TOSEC's form; Atari 8-bit's (`:504`) lacks `bin`, No-Intro's cartridge form.

### 5. Costs

- **One line each, per the owner**: the Argosy/Grout re-sync is not a cost; licences do not weigh;
  hasheous.org as the main host is accepted (libretro and MAME are on GitHub, as today).
- **Download sizes (measured)**: NES dump 149 MB, C64 653 MB (163,414 members, 6.2 GB unpacked), Atari
  ST 91 MB (22,419 members), Atari 8-bit 28 MB; libretro DATs 3 KB–3 MB, J2ME 83 MB; MAME lists ≤ 4 MB.
  The plugin already downloads the NES dump today.
- **Guest time (inferred from `docs/sources.md`, "What an import costs")**: a dump member costs about
  44 ms to read live; C64's 163,414 members are therefore about **2 hours** of guest time on the first
  read, in resumable slices (ADR-0021, ADR-0023), against Atari ST's ~16 minutes. Conversion scales
  with records: Amiga's 97,443 records take ~1.8 s on the bench (×30 live); C64's 691,504 would take
  ~13 s bench, several minutes live, unless the read **drops ScreenScraper and junk at read time** —
  NES's pile would fall from 1,143,013 records to ~40,000, C64's from 691,504 to ~75,000. That drop is
  the largest saving available and is recommended with stage 1.
- **Index size**: C64 at ~19,000 releases and ~75,000 digests is Amiga-sized (58,761 games today).
  Catalogue-wide, the computer platforms dominate growth; everything else grows by tens of percent.
- **Memory**: the pile and the per-platform maps grow with records, not games; the read-time drop keeps
  them within today's largest (3DS, 75,696 records).

### 6. Staged plan

**Stage 1, before v1 (small, independent):**

1. Junk classifier and per-platform extension filter in every reader; Hasheous structured flags read;
   ScreenScraper, RetroAchievements, FBNeo, HackHash, TotalDOSCollection and junk dropped at read time.
   `DUMP_READ_FORMAT` and `INGEST_FORMAT` bumps. (Removes 2,040 NES and 155 Saturn junk entries.)
2. Pin the gap platforms with a DAT (FDS, Satellaview, Sufami Turbo, WonderSwan Color, Videopac+,
   PICO-8, TIC-80, Cave Story), make `pico` an alias of `pico-8`, fix the four extension lists, delete
   the operator concept everywhere listed above.
3. File the Ether issue for a list of accepted digests; record the assumption in the contract.

**Stage 2, before v1 (the merge):**

4. Multi-source pins (`dat-sources.json` `sources: [...]` per platform), the dump/release model, naming
   by authority rank, TOSEC names normalised, ids from the canonical release identity; supersedes
   `ONE_FILE_PER_GAME`, `SIGNATURE_PINNED` and ADR-0039's "No-Intro only" (flagged: that ADR's rule
   is replaced, not its reason).
5. `alt` = every good dump of the release; known-bad digest list consulted before a name-trusted copy
   is served (flagged: narrows ADR-0049).
6. Re-measure tables 3 and 4 on the whole catalogue; record an ADR.

**After v1 (or when the owner decides):** C64 and the other TOSEC-heavy computers at full TOSEC breadth
(the cost and the crack question), J2ME, DOS, ScummVM, arcade CPS boards, Sega Pico as a platform,
ScreenScraper digests as acceptance-only alternates, Ether's digest list once it lands.

## Owner's decisions (2026-12-09)

1. **Cracks are junk** (`[cr …]`, TOSEC flag `cr`).
2. **Full TOSEC breadth before v1 for Atari ST and Atari 8-bit; C64 after v1.**
3. **J2ME: not now.**
4. **Add Sega Pico** as a platform (its own slug; `pico` stays PICO-8's alias).
5. **Refuse a name-trusted copy whose digest a DAT marks as a bad dump or hack** (narrows ADR-0049).
6. **Fold a homebrew's development builds into one entry.**
7. **Fixes and translations are kept, not junk** (reverses the `modified` row above for `[f…]`, TOSEC `f`,
   `[T+…]` and TOSEC `tr`; trainers, `[m…]` and `[v…]` stay junk). Each is its own release, tagged, apart
   from the original. **1G1R gains one rule:** a translation into a preferred language stands for the
   game only when the game has no official release in a preferred region. Retool's metadata files
   (`unexpectedpanda/retool-clonelists-metadata`, `metadata/<system>.json`: each release's `languages`
   and `localName`; the plugin reads only its `clonelists/` today, `sources/clonelists.ts`) tell which
   official releases already carry the language, e.g. `(Japan) (En)`.
8. Not costs (owner): the clients' one-time re-sync, data licences, depending on Hasheous alone.
9. **Each kind is the owner's choice** (same day): one Settings switch per kind of release, defaulting to
   the choices above (fixes and translations listed, the rest not), and no import until the owner has
   switched on Build the catalogue. BIOS files and programs are not a choice: never listed. Kinds not
   chosen are not stored or converted. Built in 0.60.42 (`sources/release-kinds.ts`).

**Stage 2 progress (0.60.44, [ADR-0075](../adr/0075-one-catalogue-from-every-provider.md)):** the merge
(items 4 and 5: dump by hash, release by canonical name, authority rank, alternates, known-bad
name-trusted copies refused by kind) and full TOSEC for Atari ST and Atari 8-bit are built; 0.60.45
adds the 1G1R translation rule, folded homebrew builds and retool's lists for every platform it covers.
Tables 3 and 4 re-measured on the whole catalogue in 0.60.50 (above, after table 4).

## Open questions for the owner (answered above)

1. **Cracks.** On C64, Atari 8-bit and Atari ST most surviving copies are TOSEC `[cr …]` cracks
   (C64: 125,485 files; ST: 5,606). Listed as games, or junk as measured here? Listing them multiplies
   C64's alternates, not its titles.
2. **How much of TOSEC on computers.** Full TOSEC breadth makes C64 ~19,000 titles, Atari ST ~7,200,
   Atari 8-bit ~3,400 — and C64's first read about two hours. Take it before v1, or cartridges and
   consoles first?
3. **J2ME**: 214,056 jars would double the catalogue. List all, a curated subset, or none?
4. **Sega Pico** is not one of the 97 platforms; add it (332 titles)?
5. **Known-bad refusal**: refuse a name-matched trusted copy whose digest a DAT marks as a bad dump or
   hack (narrows ADR-0049)?
6. **Homebrew and development builds** (TOSEC's dated `Cave In` builds, aftermarket NES carts): list,
   or fold all builds of one homebrew into one entry?

## Appendix: every provider row measured

All Hasheous labels and DATs read, after the junk rules (FBNeo and RetroAchievements rows omitted: they
carry no SHA-1; NES FBNeo 1,794 CRC-only releases, RetroAchievements 2,536 MD5-only).

| Platform | Authority | Records | Releases | Junk releases (largest classes) | Real releases | Real titles |
|---|---|---:|---:|---|---:|---:|
| nes | HX No-Intro | 27,453 | 14,682 | 9,384: wrong-format 7,290, pirate 1,118, demo 827, program 109 | 5,298 | 3,163 |
| nes | HX ScreenScraper | 1,078,022 | 13,380 | 7,765: wrong-format 6,268, trainer 549, hack 432, pirate 248 | 5,615 | 3,454 |
| nes | HX TOSEC | 13,099 | 13,005 | 10,289: hack 4,131, bad 2,727, modified 1,576, pirate 1,048 | 2,716 | 2,021 |
| nes | HX libretro | 14,468 | 9,624 | 3,662: hack 1,113, modified 788, bad 749, pirate 594 | 5,962 | 2,792 |
| nes | MAME nes | 7,990 | 4,559 | 1,950: bad 1,934, pirate 10, demo 4, trainer 2 | 2,609 | 1,896 |
| nes | No-Intro DAT | 13,371 | 13,163 | 8,053: wrong-format 6,583, pirate 1,055, demo 415 | 5,110 | 3,131 |
| nes | TOSEC DAT (libretro) | 10,835 | 10,808 | 8,168: hack 4,027, modified 1,498, bad 1,425, pirate 882 | 2,640 | 1,969 |
| atari2600 | HX No-Intro | 5,704 | 1,344 | 327: wrong-format 321, bad 4, pirate 1, demo 1 | 1,017 | 569 |
| atari2600 | HX Redump | 2 | 2 | 1: sheet-only 1 | 1 | 1 |
| atari2600 | HX ScreenScraper | 6,657 | 3,777 | 1,992: hack 1,048, wrong-format 730, overdump 74, pirate 66 | 1,785 | 932 |
| atari2600 | HX TOSEC | 3,403 | 3,328 | 1,869: hack 837, uncategorised 392, demo 200, bad 153 | 1,459 | 618 |
| atari2600 | MAME a2600 | 1,600 | 1,591 | 13: modified 8, bad 2, demo 2, bios 1 | 1,578 | 894 |
| atari2600 | No-Intro DAT | 841 | 835 | 4: pirate 3, wrong-format 1 | 831 | 653 |
| atari2600 | TOSEC DAT (libretro) | 887 | 883 | 255: overdump 75, pirate 61, modified 52, bad 26 | 628 | 396 |
| colecovision | HX No-Intro | 58 | 33 | 0 | 33 | 19 |
| colecovision | HX ScreenScraper | 353 | 323 | 195: wrong-format 186, bad 3, demo 2, overdump 2 | 128 | 86 |
| colecovision | HX TOSEC | 1,003 | 988 | 595: wrong-format 338, bad 156, demo 54, program 20 | 393 | 329 |
| colecovision | MAME coleco | 537 | 228 | 3: demo 2, bad 1 | 225 | 165 |
| colecovision | No-Intro DAT | 193 | 193 | 0 | 193 | 165 |
| atari800 | HX No-Intro | 41 | 39 | 3: wrong-format 3 | 36 | 34 |
| atari800 | HX ScreenScraper | 1,234 | 952 | 533: wrong-format 439, crack 39, hack 31, bad 8 | 419 | 254 |
| atari800 | HX TOSEC | 15,349 | 13,171 | 6,130: program 1,861, demo 1,554, crack 753, wrong-format 584 | 7,041 | 3,310 |
| atari800 | MAME a800 | 479 | 474 | 22: bad 12, pirate 9, hack 1 | 452 | 398 |
| atari800 | No-Intro DAT | 37 | 37 | 3: wrong-format 3 | 34 | 34 |
| atari800 | TOSEC DAT (libretro) | 9,881 | 9,038 | 2,077: crack 801, hack 503, wrong-format 360, trainer 217 | 6,961 | 3,055 |
| atari-st | HX No-Intro | 870 | 490 | 2: download 1, wrong-format 1 | 488 | 388 |
| atari-st | HX ScreenScraper | 5,885 | 3,989 | 2,067: wrong-format 1,517, crack 422, modified 59, bad 42 | 1,922 | 1,667 |
| atari-st | HX TOSEC | 57,100 | 44,944 | 33,860: program 13,024, wrong-format 7,476, crack 5,606, demo 3,768 | 11,084 | 7,301 |
| atari-st | MAME st_cart | 10 | 5 | 0 | 5 | 5 |
| atari-st | No-Intro DAT | 404 | 404 | 1: program 1 | 403 | 397 |
| atari-st | TOSEC DAT (libretro) | 13,231 | 13,029 | 7,528: crack 6,515, hack 347, demo 231, wrong-format 224 | 5,501 | 2,625 |
| saturn | HX Redump | 37,691 | 2,486 | 209: demo 139, sheet-only 70 | 2,277 | 1,428 |
| saturn | HX ScreenScraper | 2,397 | 1,045 | 328: sheet-only 190, wrong-format 122, demo 8, trainer 7 | 717 | 368 |
| saturn | HX TOSEC | 8,009 | 1,078 | 643: wrong-format 516, trainer 44, sheet-only 38, program 28 | 435 | 350 |
| saturn | HX libretro | 7 | 5 | 2: trainer 2 | 3 | 3 |
| saturn | Redump DAT | 2,590 | 2,038 | 11: demo 11 | 2,027 | 1,379 |
| c64 | HX No-Intro | 22,185 | 10,230 | 7,781: download 7,373, wrong-format 359, program 48, demo 1 | 2,449 | 1,548 |
| c64 | HX Redump | 425 | 52 | 27: sheet-only 27 | 25 | 6 |
| c64 | HX ScreenScraper | 20,873 | 16,814 | 9,066: wrong-format 6,032, crack 2,195, bad 546, hack 186 | 7,748 | 3,124 |
| c64 | HX TOSEC | 645,027 | 441,848 | 394,620: crack 125,485, program 118,133, demo 70,370, wrong-format 45,005 | 47,228 | 19,525 |
| c64 | MAME c64_cart | 556 | 461 | 2: program 1, pirate 1 | 459 | 395 |
| c64 | No-Intro DAT | 3,488 | 3,337 | 1: wrong-format 1 | 3,336 | 2,682 |
| fds | HX No-Intro | 88 | 79 | 20: wrong-format 17, bad 2, demo 1 | 59 | 46 |
| fds | HX TOSEC | 991 | 913 | 639: uncategorised 261, hack 101, modified 89, wrong-format 67 | 274 | 179 |
| fds | MAME famicom_flop | 311 | 311 | 39: bad 35, demo 2, hack 2 | 272 | 238 |
| fds | No-Intro DAT | 689 | 684 | 291: wrong-format 288, demo 2, pirate 1 | 393 | 293 |
| satellaview | HX No-Intro | 879 | 831 | 58: bad 46, demo 12 | 773 | 371 |
| satellaview | HX ScreenScraper | 603 | 514 | 423: wrong-format 307, hack 55, trainer 33, modified 19 | 91 | 84 |
| satellaview | MAME snes_bspack | 401 | 401 | 51: bad 51 | 350 | 208 |
| satellaview | No-Intro DAT | 530 | 518 | 0 | 518 | 337 |
| sufami-turbo | HX No-Intro | 13 | 13 | 0 | 13 | 13 |
| sufami-turbo | HX TOSEC | 13 | 13 | 0 | 13 | 13 |
| sufami-turbo | MAME snes_strom | 13 | 13 | 0 | 13 | 13 |
| sufami-turbo | No-Intro DAT | 13 | 13 | 0 | 13 | 13 |
| wonderswan-color | HX No-Intro | 216 | 181 | 3: demo 3 | 178 | 147 |
| wonderswan-color | HX ScreenScraper | 67 | 64 | 39: wrong-format 33, modified 4, bad 1, trainer 1 | 25 | 22 |
| wonderswan-color | HX TOSEC | 212 | 212 | 99: demo 33, modified 32, hack 13, trainer 8 | 113 | 106 |
| wonderswan-color | MAME wscolor | 104 | 104 | 0 | 104 | 94 |
| wonderswan-color | No-Intro DAT | 229 | 227 | 1: demo 1 | 226 | 201 |
| wonderswan | HX No-Intro | 189 | 170 | 10: program 10 | 160 | 145 |
| wonderswan | HX ScreenScraper | 82 | 68 | 44: wrong-format 37, modified 5, trainer 2 | 24 | 19 |
| wonderswan | HX TOSEC | 212 | 212 | 95: modified 35, program 22, overdump 13, uncategorised 12 | 117 | 113 |
| wonderswan | MAME wswan | 126 | 125 | 1: bad 1 | 124 | 112 |
| wonderswan | No-Intro DAT | 219 | 219 | 1: wrong-format 1 | 218 | 201 |
| sega-pico | HX No-Intro | 986 | 440 | 0 | 440 | 321 |
| sega-pico | HX ScreenScraper | 204 | 173 | 115: wrong-format 114, bad 1 | 58 | 12 |
| sega-pico | HX TOSEC | 144 | 144 | 3: program 3 | 141 | 133 |
| sega-pico | MAME pico | 455 | 440 | 0 | 440 | 315 |
| sega-pico | No-Intro DAT | 442 | 372 | 0 | 372 | 327 |
| sega-pico | TOSEC DAT (libretro) | 141 | 137 | 0 | 137 | 133 |
| videopac-g7400 | HX No-Intro | 35 | 34 | 0 | 34 | 34 |
| videopac-g7400 | HX TOSEC | 54 | 54 | 20: demo 17, bios 2, bad 1 | 34 | 33 |
| videopac-g7400 | No-Intro DAT | 32 | 32 | 0 | 32 | 31 |
| odyssey | HX No-Intro | 132 | 119 | 0 | 119 | 119 |
| odyssey | HX TOSEC | 138 | 138 | 12: program 6, bad 2, bios 2, uncategorised 1 | 126 | 113 |
| odyssey | MAME videopac | 204 | 200 | 0 | 200 | 159 |
| odyssey | No-Intro DAT | 131 | 131 | 0 | 131 | 118 |
| pico-8 | HX libretro | 129 | 129 | 1: hack 1 | 128 | 128 |
| pico-8 | libretro DAT | 3,074 | 2,317 | 166: hack 156, demo 7, modified 2, wrong-format 1 | 2,151 | 2,133 |
| tic-80 | HX libretro | 14 | 12 | 0 | 12 | 11 |
| tic-80 | libretro DAT | 1,122 | 1,043 | 0 | 1,043 | 1,027 |
