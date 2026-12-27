# ADR-0041: Games inside one big zip per machine (TOSEC packs)

- **Status:** Accepted
- **Date:** 2026-11-23
- **Related:** [ADR-0039](0039-cartridge-catalogues-from-no-intro.md) (its 2026-11-23 addendum named
  PC-88's TOSEC zip as unreadable), [ADR-0023](0023-set-index-built-by-build-and-resumable.md) (the resumable build),
  [ADR-0032](0032-stream-what-a-published-digest-proves.md) (declared digests), `hosted/src/providers/packs.ts`,
  `docs/upstream/contract.md` (v0.3.18 section: container volumes without `Range`, `archive.list`)

## Context

- The set index keys each file of an archive.org item, one archive per game. Several machines' games
  are on archive.org only as **one TOSEC zip per machine**, so the index held one archive named after
  the pack and those platforms had no playable source.
- Measured 2026-11-23 (identifier → zip, members, listing):

  | item | zip | members | listing |
  |---|---|---|---|
  | `example-zx81-tosec-pack` | 5 MB | 1,421 `.zip` | 741 KB, 1.9 s |
  | `example-pc-8801-tosec-pack` | 632 MB | 4,040 `.zip` | 1.9 MB, 2.6 s |
  | `example-enterprise-tosec-pack` | 123 MB | 2,072 `.zip` | 1.35 MB, 7.0 s |
  | `example-c16-tosec-pack-2000` | 181 MB | 2,615 `.zip` | 1.6 MB, 2.4 s |
  | `example-c16-tosec-pack-2010` | 175 MB | 2,617 `.zip` | 1.5 MB, 7.4 s |
  | `example-c128-tosec-pack` | 11 MB | 194 `.zip` | 226 KB, 1.8 s |
  | `example-pet-tosec-pack-20100101` | 1.6 MB | 33 `.zip` | 155 KB, 1.6 s |
  | `example-x1-tosec-pack` | 10 MB | 90 `.zip` | 168 KB, 1.9 s |
  | `Example_Sharp_X1_2010-01-01` | 935 MB | 872 `.7z` | 478 KB, 1.9 s |
  | `example-tvc-tosec-pack` | 2 MB | 295 `.zip` | 245 KB, 2.1 s |
  | `example-atari-8-bit-tosec-pack-2000` | 379 MB | login only | 403 unsigned |

- `https://archive.org/download/<id>/<zip>/` answers an HTML table of the zip's members and sizes from
  the storage server's copy (`view_archive.php`); nothing is downloaded. The size column is the
  member's own size (checked against three downloads).
- `https://archive.org/download/<id>/<zip>/<member>` answers that member alone: 0.7–188 KB in about a
  second (1.0–2.5 s over 31 downloads), even out of the 632 MB pack. No `Range`, no `Content-Length`.
- The members are themselves per-game zips (one `.7z` each in Neo Kobe's). Ether cannot open a member of
  a member: a `container` names volumes and one member (`core.ContainerRef`).
- Ether's `archive.list` takes a blob reference only, so the host cannot read a remote zip's directory
  for the plugin.
- archive.org's search did not ask for TOSEC uploads (`SET_AUTHORITIES`), and three machines' pack
  titles do not match their labels as phrases (`Commodore C128`, `Videoton TV-Computer`,
  `Enterprise 64 and 128`).

## Decision

- **Nine pack platforms** (`PACK_PLATFORMS`): `atari800`, `c128`, `c16`, `cpet`, `enterprise`,
  `pc-8000`, `tvc`, `x1`, `zx81`. Only their set search adds `title:(TOSEC)` and the packs' spellings
  (`SET_TITLES`), and only their index build reads packs. Odyssey² and Supervision already play from
  per-file sets and are left alone.
- **A pack is a set of at most two archives** on a pack platform (`PACK_ARCHIVES_PER_SET`). Its listing
  is read in the index build (a job), never in a playback call, and only at the start of a call or with
  `PACK_LISTING_MS` (10 s) of the slice left; otherwise the set waits for the next call.
- **Each archive member is indexed as `<zip>/<member>`**, keyed by its own name (`nameKey`, `looseKey`
  already take the basename), and the pack itself is dropped. A member that is not an archive is not
  indexed; a listing that fails or lists no archive keeps the pack as before.
- **Served through archive.org's extraction**: `archiveUrl` of such a name is
  `/download/<id>/<zip>/<folders>/<member>`, so the resolver needs nothing new. A job downloads that
  small zip and verifies the member against the catalogue's digests like any per-game archive; a
  playback call may offer it as a `container` with declared digests, which Ether downloads whole (no
  `Range`) and checks.
- **A per-game archive wins a tie** (`best`): at the same name score a pack member is chosen only when
  no per-game set has the game, and between two packs the newer upload's member (the 2012 PET pack
  cannot be extracted, below). A member is scored by its own file name, not its folders.
- **Signed reads** (a login-only pack) go to the storage server's `view_archive.php?archive=<dir>/<zip>`
  `[&file=<member>]` (`archive-storage.ts`), because `/download/…` redirects there and the redirect
  would drop the account's headers; `<dir>/<zip>/<member>` on the storage server answers 404.
- Only the pack platforms rebuild (`SET_QUERY_REVISIONS`, revision 4).

## Consequences

Estimated by matching catalogue titles (`looseKey`) to member names, then downloading random matched
members and comparing CRC-32s with the catalogue (2026-11-23):

| platform | catalogue | titles with a member | digest spot check |
|---|---|---|---|
| zx81 | 1,174 (libretro TOSEC) | 1,129 | 8 of 8 |
| pc-8000 | 1,586 (Hasheous) | 1,463 | 6 of 6 |
| enterprise | 1,316 (Hasheous TOSEC) | 1,281 | 5 of 5 |
| x1 | 201 (Hasheous) | 125 (TOSEC and Neo Kobe) | 4 of 4 (TOSEC) |
| c128 | 417 (Hasheous) | 67 | 4 of 4 |
| cpet | 245 (Hasheous) | 30 | 4 of 4 (2016 pack) |
| c16 | 17 (MAME carts) | 3 | — |
| tvc | 13 (MAME carts) | 3 | — |
| atari800 | 474 (MAME) | unknown: login only | — |

- About **4,100 more games** have a source, almost all on ZX81, PC-88 and Enterprise.
- **What does not work:** archive.org's listing collapses repeated spaces in a name and its extractor
  then finds no such member, so every member of `example-pet-tosec-pack-2000` (folder
  `Commodore Pet  [TOSEC]/`) answers 503; the 2016 PET pack serves the same games. The Atari 8-bit
  2012 pack needs an account, and the signed `view_archive.php` path is not yet measured live.
  `example-atari-8-bit-tosec-pack` lists 10.6 MB (over `http.fetch`'s 10 MiB, 12.7 s) of loose
  `.atr` files and stays indexed as one archive.
- C16, TVC and Atari 8-bit read MAME cartridge lists, which name few of the TOSEC games; their packs
  pay off only if their catalogues move to TOSEC (Hasheous has C16 as TOSEC only, ADR-0039).
- Each pack platform's index rebuilds once; a pack platform's index grows by its members (PC-88 by
  about 4,000 archives, its part blob about 1 MB in the blob cache; KV holds only references).
- Platforms outside `PACK_PLATFORMS` search, read and rank exactly as before.

## Addendum, 2026-11-23: signed reads go to `/download/…`

The signed path above (`view_archive.php` on the storage server, read from the item's metadata by
`archive-storage.ts`) existed because Ether v0.3.17 dropped the account's headers on the redirect
from `/download/…`. v0.3.18, the pin, keeps them on a redirect to a strict same-site subdomain
(ether#688, `docs/upstream/contract.md`, "Request headers"), so the plugin keeps no path for the older
host: `archive-storage.ts` is deleted, and a signed listing or member read asks
`/download/<id>/<zip>/` itself, with the account, as an anonymous one does. Still not measured live.

## Addendum, 2026-12-17: a member the extractor refuses is read by range

The 2012 PET pack's members (`Commodore Pet  [TOSEC]/`, two spaces) answer 503 from archive.org's
extractor, while the pack ZIP answers ranged requests (206). Since ADR-0091, `sources/ranged-zip.ts`
reads one member of a remote ZIP by range: its directory from the tail, then the member's bytes. So a
pack member whose extraction answers 503 is read from the pack ZIP that way (`extractedOrRanged`),
matched to its stored name with each run of spaces as one, and verified like any per-game archive. A
`.7z` or `.rar` pack is not read by range. A ZIP answer from the extractor is still the first choice: it
is one request where a ranged read is three or four.

Measured on 2026-12-17 against the 2012 PET pack (1.56 MB, 33 members): the extractor answered 503 for
all 33, and all 33 came out of the ranged read with their directory's CRC-32. So **33 of 33 PET pack
games became downloadable from the pack itself**. The 2016 upload holds the same games, and a newer pack
still wins a tie (`best`).

## Addendum, 2026-12-18: four more pack platforms

Amstrad CPC, Atari ST, Sharp X68000 and VIC-20 became pack platforms (index revision 7). Their
per-game sets miss much of the catalogue, while archive.org's TOSEC uploads for them hold most of it:
built offline with the plugin's own index build, games with a source rose from 2,848 to 4,174 of 4,313
(CPC, `example-cpc-tosec-pack`), 802 to 13,285 of 18,884 (ST, `example-atari-st-tosec-pack`),
998 to 1,386 of 1,750 (X68000) and 375 to 3,032 of 3,388 (VIC-20,
`example-vic-20-tosec-pack`). Of eight one-file games each pack named, its member held
the catalogue's CRC-32 for 7, 6, 8 and 8. ZX Spectrum was measured and left out: 2,044 games named,
but 2 of 10 members held the catalogue's dump (TOSEC's tapes are other dumps), and a member that
differs costs a download that fails verification. MSX (4 of 8) and PC-98 (3 of 8) were left out too.

## Addendum, 2026-12-18: Nintendo DS's No-Intro pack

Nintendo DS became a pack platform (index revision 4 for it) for one pack that is not TOSEC's:
`example-ds-no-intro-zipped`, which r-Roms names, holds the whole No-Intro set as one 234 GB
ZIP64 (`DS.zip`) of 7,374 per-game ZIPs, so the index saw one archive and 12,382 DS games had no source.
archive.org lists the ZIP64 like any pack (2.0 MB, 2.4 s) and extracts a member from it (3 to 5 MB
members in about 3 s; a 186 MB one in 252 s, 0.74 MB/s on the extractor's one connection, 2026-12-18). The ranged fallback reads a ZIP64 directory too (`ranged-zip.ts`).
Of nine one-file games' members fetched, seven held the catalogue's CRC-32 and size; the other two
are served as a trusted set's copies on a confident name match (ADR-0049). Built offline with the
plugin's own index build: games with a source 4,840 → 16,752 of 17,222, with a trusted source
4,021 → 16,197; games with none 12,382 → 470.

## Addendum, 2026-12-18: the wanted format's folder; ZX Spectrum, MSX and PC-98

**Why ZX Spectrum's members missed.** TOSEC files one game under several format folders
(`Games/[TZX]/`, `[TAP]/`, `[Z80]/`), each a different dump, and the name lookup took whichever scored
best, often the smaller snapshot: of ten one-file games, the member chosen held the catalogue's
(World of Spectrum) CRC-32 for 3, while a `[TZX]` member of the same title held it for 8. An archive in
a TOSEC format folder (`[TZX]`, or `[ATR] (TOSEC-…)`) of another format than the wanted file's
extension is now never chosen (`otherFormatFolder`, `collections.ts`); a name with no extension
compares nothing. Measured again with the rule, 15 of 20 ZX Spectrum members held the catalogue's
CRC-32. Re-measured unchanged: VIC-20, Amstrad CPC and Atari 8-bit (19 of 20).

**A listing over 10 MiB.** ZX Spectrum's 2012 pack lists 44,528 members in 18 MB of HTML, over
`http.fetch`'s 10 MiB, so no listing could be read. A listing that fails to fetch is now read from
the ZIP's own central directory by range (`rangedZipFiles`, `ranged-zip.ts`): 7.2 MB, in 8 MiB chunks.

**Joined:** ZX Spectrum, MSX (7 of 12 members sampled held the catalogue's CRC-32) and PC-98 (8 of
12). Games with a source, offline with the plugin's own index build: ZX Spectrum 0 → 1,978 of 2,498,
MSX 1,009 → 1,105 of 2,232, PC-98 163 → 793 of 2,990. A member that is not the catalogue's dump fails
verification after a download of a few KB.

**The audit's Atari 8-bit figure was the harness's.** Atari 8-bit's pack
(`example-atari-8-bit-tosec-pack-2012`) is restricted to signed-in accounts, and the audit's script lost the
account on archive.org's redirect. Signed, the plugin's index holds 13,259 archives and 6,856 of 9,182
games have a source (the test instance's own index: 13,259), 19 of 20 sampled members matching.

## Addendum, 2026-12-18: NES, Mega Drive and Videopac G7400, on the catalogue's checksum

The coverage audit left NES with 7,409 of 14,005 games and Mega Drive with 2,595 of 6,106 without a
source: TOSEC's translations, hacks, bad dumps and pirates, which no No-Intro set holds. Three sets
that hold them are now asked for by identifier (`SET_IDENTIFIERS`, `archiveorg.ts`), outside the
search's authority, title and mediatype clauses, since none says what it is the way the search asks:

| Platform | Set | What it is |
|---|---|---|
| NES | `NESFDSTosec` (`NES/FDS TOSEC Collection`) | one `ROMS.zip` of 13,003 per-game zips, 4.1 MB of listing |
| Mega Drive | `sega-mega-drive-genesis-no-intro_202603` | eight zips: TOSEC's Mega Drive (7,307 per-game zips), No-Intro's, the aftermarket's, 32X's and Mega CD's |
| Videopac G7400 | `magnavox-odyssey-2-…-games-complete` (filed as `data`) | one zip holding the 28 Videopac+ games, one zip each |

The three platforms are pack platforms, and the Mega Drive item is read as packs whatever its count
of archives (`PACK_SETS`, `packs.ts`); every other set still opens only at two archives or fewer.

**No trust is assumed.** None of the three is a set r-Roms names, so ADR-0049's name rule does not
apply: a member is served only when its bytes are the catalogue's, checked as every download is, and
a member that is another dump fails verification after a download of its own size. Members whose
CRC-32 was the catalogue's, sampled: NES 18 of 20, Mega Drive 20 of 20, G7400 16 of 17.

**Games with a source**, offline with the plugin's own index build and lookup: NES 6,596 → 12,609 of
14,005, Mega Drive 3,511 → 5,798 of 6,106, Videopac G7400 0 → 17 of 32 (the pack holds 28; the other
15 are not in it).

**Videopac left as it is.** Central Arquivista's Odyssey 2 set holds the SHA-1 of 115 of the 201
games in the audit's Videopac list, but those are the Odyssey 2 carts MAME's Videopac list repeats,
which import format 34 left out of Videopac (`withoutOthers`): Odyssey 2 lists them, from that set.

## Addendum, 2026-12-19: all of Videopac G7400, and Videopac's loose carts

The complete Videopac pack's names reached 17 of the 32 G7400 games. Two more Videopac+ sets are asked
for by identifier: `philips-videopac_202103` (`Philips - Videopac+.zip`, No-Intro's 32 per-game zips)
and TOSEC's `Philips_Videopac_Plus_TOSEC_2012_04_23`, whose title (`Videopac+`) the search's phrase
does not match. Every member of both was checked: each holds all 32 on No-Intro's CRC-32. Neither is a
set r-Roms names, so the first rule still holds: a member serves only when it verifies. Live, with the
plugin's own index build and lookup, G7400 has a source for 31 of 32; `Billiard Americain (France)` is
spelled `Billard` in both sets and is not found by name.

Videopac (the 38 carts MAME's list alone holds) is not a pack platform. Two items hold loose carts whose
SHA-1 archive.org publishes, read as any set's loose files (ADR-0032): `vp_48` and
`gamelist_20200803`, one game each, 0 → 2 of 38. The best set found, `nongoodvpac-finale`, holds 16 of the 38
on MAME's CRC-32 as loose `.bin` files in one zip; a pack is indexed only for the archives inside it,
so it is not read. Indexing a pack's loose members is what would serve them.

## Addendum, 2026-12-20: Amiga, from TOSEC's 2016 pack

Amiga became a pack platform (index revision 13 for it, above its Software Library's 5). Its set index
held No-Intro and Redump sets and the Software Library: 15,654 of its 61,480 games had a source, 3 of
its 1,064 `.exe` games. archive.org holds TOSEC's Amiga sets as two packs, both found by the search once
TOSEC uploads are asked for:

| Item | What it is | Read |
|---|---|---|
| `example-amiga-tosec-pack-2016` | one 40.5 GB ZIP of 73,990 per-game ZIPs (median 0.5 MB, largest 71 MB); its listing is 36.8 MB, so it is listed from its directory (about 14 MB, two ranged reads) | yes |
| `Commodore_Amiga_TOSEC_2012_04_10` | one 33.8 GB ZIP of 61,762 per-game ZIPs, 44,634 of them named as in the 2016 pack | no (`UNOPENED_PACKS`) |

**Why the 2012 pack stays shut.** Read with the 2016 pack it adds a source for 67 games and makes
Amiga's name buckets 101.7 MB, where the 2016 pack alone makes them 55.8 MB (2.7 MB before). Every
listing page reads them. A pack in `UNOPENED_PACKS` stays the one archive it is, which matches nothing.

**A demo's own archive.** The catalogue keeps TOSEC's `Demos` category as the demo kind, and a release of
a kind is offered only an archive whose name says that kind (`ofWantedKind`, ADR-0091). An Amiga demo's
TOSEC zip is named exactly as its file, `Example Intro (1991)(Example Crew).zip` for the `.exe`, and
says nothing about demos, so 964 of the 969 `.exe` games still without a source had their own zip in the
pack. An archive named as the wanted file, its extension aside, is now that file's own whatever its
kind, on every platform.

**Measured** with the plugin's own build against archive.org and catalogue-44's Amiga games (a game has
a source when every file has a digest, a packed member or a name match; a pack member serves only when
it verifies, ADR-0049's first rule):

| | Games | Before | After |
|---|---|---|---|
| All | 61,480 | 15,654 | 48,204 |
| Listed by default | 16,399 | 7,390 | 11,101 |
| `.exe` games | 1,064 | 3 | 1,061 |
| `.exe`, listed by default | 36 | 3 | 36 |
| Multi-disk sets complete | 7,747 | 1,908 | 6,854 |
| Multi-disk, listed by default | 2,750 | 1,744 | 2,485 |

Sampled members, fetched through archive.org's extraction: 10 of 10 `.exe` games and 8 of 10 listed
one-file games held the catalogue's CRC-32 (the two others are other dumps, which fail verification);
13 of 13 disks of four newly complete multi-disk sets did.

**Left out.** `tosec-2025-03-13-update-pack-commodore-amiga` (24 ZIPs of the 2025 DATs' changes)
would add 905 games (451 listed by default) for 1.3 MB, but has 24 archives, so it opens only if named
in `PACK_SETS`, and its 24 listings are read in one set read (about 60 s). The TOSEC-ISO Amiga items
are per-game sets under another title; the catalogue lists 5 Amiga ISOs.

## Addendum, 2026-12-21: Amiga's 2025 TOSEC update pack

The owner asked to add `tosec-2025-03-13-update-pack-commodore-amiga` (`AMIGA_TOSEC_2025` in
`hosted/src/providers/packs.ts`). It is public (`access-restricted-item` unset) and holds 24 DAT ZIPs
(964 MB total, 2,090 per-game `.zip` members), every member compressed with deflate (method 8; zero
`zstd`), all prefixed `Commodore Amiga - `.

Listing it in `DAT_PACKS.amiga` (ADR-0108, `SET_QUERY_REVISIONS` 16) makes each of its 24 ZIPs its own
resumable set entry read from its central directory by range (`readDatZip`), removing the single 60 s
set-read concern above.

**Measured offline** (all 24 ZIP directories ranged from archive.org and republished beside the test
instance's `amiga` lookup buckets, against `catalogue-44`'s 61,480 Amiga games and 16,399
default-listed games, using `CollectionIndexer.publish` and `heldInIndex`):

| | Before | After | Delta |
|---|---:|---:|---:|
| Archives indexed | 87,745 | 89,835 | +2,090 |
| Name buckets (republished) | 54.13 MB | 55.42 MB | +1.29 MB |
| Games held (all kinds) | 34,972 | 35,804 | +832 |
| Games held (default kinds) | 6,879 | 7,166 | +287 |

(The 2026-12-20 addendum counted 48,204 before with a fresh build of the 2016 pack; the delta measured
against the live lookup buckets differs slightly because the live index holds a different set mix.)
