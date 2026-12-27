# ADR-0105: Romhacking.net's hacks and translations, made and hashed by a scan, patched again at play

- **Status:** Accepted (2026-12-19)
- **Date:** 2026-12-19
- **Related:** #49 (this), [ADR-0101](0101-retroachievements-patches-applied-at-play.md) (RetroAchievements'
  patches, whose patcher, recipes and job this reuses), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md)
  (kinds chosen at publish), [ADR-0100](0100-a-packs-loose-members-by-crc32.md) (a ZIP member read by range),
  `hosted/src/sources/romhacking.ts`, `hosted/scripts/romhacking-scan.ts`, `hosted/src/intake/patched.ts`,
  `hosted/src/sources/patch.ts`

## Context

archive.org keeps Romhacking.net as it closed, item `romhacking.net-20240801`, readable only with an
archive.org login: `romhacking.sql.zip` (6.8 MB, the database) and `rhdn_20240801.zip` (12,573,450,015
bytes, every patch, archive.org SHA-1 `c0d642c1…`). Measured 2026-12-19 with the owner's keys:

- The big ZIP answers ranged requests with `Authorization: LOW <access>:<secret>` (206), the header kept
  across archive.org's redirect to its data server. Its ZIP64 central directory is 11,035,029 bytes and
  90,859 entries, read in one range in 4.9 s; 24,066 are patch archives (`hacks|translations/<console>/patches/[<key>]<file>`:
  ZIP, RAR and 7z). So a patch archive is one ranged read of a few KB, never the 12.6 GB.
- `Hacks` (8,220 rows) and `transdata` (6,569) name each row's patch archive and, as free text
  (`rominfo`), the ROM it was made for: a No-Intro "Database match" with File and ROM SHA-1 and CRC-32,
  or an older `SHA-1:`/`CRC32:` line. `patchhints` says whether the patch wants an SNES or TurboGrafx-16
  copier header, N64's byte-swapped order, an interleaved or SMD file, a disc or its own patcher.
  12,749 rows have a patch file and a base checksum.
- The patch format is only inside each archive. Most are IPS, which names neither its base nor its
  result: no checksum of the patched file exists anywhere until someone applies it.

## Decision

1. **A scan makes and hashes every result, and only those are listed** (owner's call). `romhacking-scan.ts`
   ties each row to a file of the built catalogue, of a game of any kind and revision (a pirate copy, a
   bad dump, a revision 1G1R does not list; a plain game's file first where two share it), by a SHA-1 its
   `rominfo` names (the file's, the ROM's, then any other), as the catalogue's own, another trusted
   source's of the same file (`altSha1`: an NES file under another iNES header most often) or, for NES,
   No-Intro's headerless checksum (the `.unh` files of its DAT, by the headered file's name); else by a
   CRC-32 only one base has. It fetches that base from archive.org's No-Intro 2025 sets (a ZIP a system,
   a 7z a game, read by range, by the catalogue's name or else any member of the same title, TOSEC's `Rev
   PRG0` taken off, checked against the catalogue's SHA-1). An NES base the sets do not hold as it is (a
   TOSEC or GoodNES copy) is found by its ROM: a No-Intro file whose NES 2.0 header, written as an iNES
   1.0 one, makes the base's SHA-1; that No-Intro file is then the base, so an install fetches a file
   the sets hold. A row whose base is another row's verified result (**a hack of a hack**) is made on
   that result, remade from its own base and patch and checked first. A row whose checksum no catalogue
   file has is tied **by its game's title** (its `rominfo`'s No-Intro match, else Romhacking.net's game
   title, tags and articles aside) to at most eight files of that title on its folder's platforms, each put
   in every form an older dump took (a copier header, N64's byte-swapped order, an SMD Mega Drive file, an
   NES file without its header); a form whose checksum is the row's is its base. It reads the patch archive by range from the big ZIP and opens it (`bsdtar`, which
   reads RAR, then `7z`), and applies its patch. It keeps the result's CRC-32, SHA-1, MD5 and size, where
   the archive's entry sits in the big ZIP, the patch's member and the base's form. The scan is its own
   release, `romhacking-scan`; catalogue builds read it and never run it.
2. **Never read twice.** The scan keeps archive.org's SHA-1 of both files and reads the database and the
   directory again only when either moves (the item is a snapshot). A result is kept by `<row>:<base
   SHA-1>`; a later run reads only rows tied to a base not tried before, and rows that failed under older
   rules (`RHDN_SCAN_RULES`) or on the network.
3. **The base's form.** `patchhints` first, then the checksums: an SNES or TurboGrafx-16 patch made for
   a headered file gets 512 zero bytes before the base and has them taken off the result; one whose
   dumped file differed from the ROM the catalogue holds is taken as headered. An N64 patch for a
   byte-swapped file is applied to the base swapped and swapped back. The catalogue's NES files keep their
   16-byte iNES header, as most NES patches expect; a patch made for the ROM without it (`patchhints`'
   no-header, or tied by a headerless checksum of the file) is applied to the base with its header taken
   off, and the base's header put back on the result (form `header: -16`). A BPS, UPS or xdelta patch is
   held to what it says it was made from, and takes whichever form that is. A Mega Drive patch made for a
   Super Magic Drive file gets the base laid out so (a 512-byte header, each 16 KiB block's odd bytes
   before its even ones) and the result laid back (form `layout: "smd"`). Left out: discs, custom
   patchers, interleaved SNES files, N64's little-endian order and an NES file's older iNES header (which a
   job does not write), a header the catalogue's file lacks on any other platform, a base or result over
   32 MiB (the guest holds both whole).
4. **Which patch.** The only patch of the archive; of several, the one result they all make, else the
   one whose name says the header the form has, else a main patch at least eight times the size of each
   other (its optional extras). Otherwise each patch that applies is **a variant of its own game**,
   named by its file (`<title> (<patch file>) (RHDN <key>)`), unless any is a part of a sequence (`part
   2`, `step 1`, `1 of 2`, a leading number), applied with the others: then none is. An add-on (`addon`,
   `optional`, `extra`, `bonus`, `fix`, `update`), a patch whose name says another region than the base's,
   and an IPS or PPF patch under an eighth of the largest such (which say nothing of their base, so a
   small one is most likely an add-on) are left out. A BPS, UPS or xdelta variant is held to its base by
   its own checksums. What is left out is counted.
5. **IPS, xdelta and PPF are read** (`sources/patch.ts`, `patchFormat`). IPS: records and runs as native
   copies, `EOF` and the truncation size after it; ADR-0101 left it out for want of a checksum, and the
   scan's hash is that checksum. xdelta: VCDIFF (RFC 3284) with xdelta3's extensions, windows from the
   source or from what earlier windows made, the default code table and its address caches, each
   window's Adler-32 checked (which holds the result to the base it was made for); secondary compression
   and a code table of the patch's own are refused. PPF 1, 2 and 3: records written in place, PPF2's
   source size checked, a patch that checks a block of a disc image refused, undo data and FILE_ID.DIZ
   skipped.
6. **Each result is a game of its own**, on the platform whose catalogue holds its base: a hack (behind
   the off-by-default Hacks switch) or a translation, its one file the scan's CRC-32, SHA-1, MD5 and size,
   named `<hack title> (v<version>) (RHDN <key>)` or `<base title> (<Language>) (v<version>) (RHDN <key>)`
   with its base's extension. The build names it (`rhdnTitle`), from the scan's row and the base it
   lists, so a change of naming needs no new scan: **a variant's language and version are its own patch
   file's when that names them** (`(Unl T+Fr)`, `(French)`, `FOTNS_ENG`, `v1.1`; read by `languageNamed`
   in `sources/titles.ts`, the translation codes 1G1R reads too), else the row's; a name saying two
   languages, or a language of the voices or sprites, says none. A game in a known language keeps none of
   its base's language tags (`Foo (Europe) (En,Fr,De)` translated into Spanish is `Foo (Europe) (Es)`).
   Regions are the base's: step 4 already leaves out a variant whose name says another region. Its authority is Romhacking.net. A file already listed (by SHA-1, or by CRC-32
   and size for RetroAchievements' own) is not listed again. The base may be a file of a game of any
   kind: the job fetches it by its checksum whether or not the owner's kinds list it, and a hack of a hack
   lists after its base and names it with its kind, so the job makes that base by its own recipe first. Beside the
   platform's index the build publishes `<slug>.romhacking.json`: per file its checksums, the base, the
   archive's entry, member, format and form.
7. **At play** the job fetches the base as any file, reads the patch archive by range at the scan's offset
   (the install's archive.org account signs it, as every archive.org request), lets the host open it, puts
   the base in the patch's form, patches, puts it back, and keeps it as verified only when Ether's CRC-32
   and SHA-1 of it (`cache.stat`) are the scan's.
8. **`INGEST_FORMAT` 43** reaches `RHDN_PLATFORMS`' platforms only.

## Measured

On the Mac, 2026-12-19, against `catalogue-42` and `rhdn_20240801.zip` (SHA-1 `c0d642c1…`), under rules 5
(the first run, under rules 3, is the "before"). The ZIP's central directory (11 MB of 12.6 GB, 90,859
entries, 24,066 patch archives) is read once in about 5 s; each patch archive is then one ranged read.

- **Candidates**: 12,749 rows of the SQL dump name a patch file and a base checksum; 11,157 tie to a
  catalogue file by checksum (7,919 before: plain games only, no NES headerless or other-source SHA-1s), 23
  more to another row's verified result, 30 more by title in an older dump's form.
- **Verified: 11,414** (5,080 before), 10,711 not already a catalogue game by checksum; 2,732 of them
  variants of 900-odd archives, 915 NES rows rebased on No-Intro's file of the same ROM, 233 NES rows made
  headerless, 38 Mega Drive rows made as SMD files, 46 hacks of hacks. NES 4,242, SNES 2,806 (558 for a
  headered base), Mega Drive 1,299, GBA 827, Game Boy 723, Game Boy Color 342, Master System 318, MSX 204,
  Game Gear 188, N64 125 (36 byte-swapped), PC Engine 117, SG-1000 47, Famicom Disk System 44, WonderSwan
  Color 32, Satellaview 27, WonderSwan 23, 32X 20, Virtual Boy 17, Neo Geo Pocket Color 4, ColecoVision 3,
  Atari 2600, Lynx and SuperGrafx 2 each. By format: IPS about 10,400, BPS 707, UPS 115, xdelta 200, PPF 11.
- **Left out before patching** (before → after): base not a plain catalogue game 4,826 → no catalogue file
  nor one of its title 577; base over 32 MiB 175 → 183; a custom patcher 103 → 129; interleaved SNES 65 →
  71; SMD Genesis 54 → 0 (now made); a header the catalogue's file lacks 9 → 10; patch missing from the ZIP 4
  → 4; disc 0 → 1.
- **Failed** (before → after): base not in No-Intro's 2025 sets 1,273 → 639; several patches 848 → 82 (69
  add-ons or for other bases, 8 parts of a sequence, 5 options over 12); xdelta 177 → 22 secondary
  compression (VCDIFF read); PPF 18 → 0; a temporary-directory race 2 → 0; made for another base 33 → 274
  (203 by size or checksum, about 60 by an xdelta window's Adler-32, 11 past the file's end: xdelta and
  variants tried now, against bases they were not made for); no patch in the archive 66 → 87; changes
  nothing 6 → 10; result over 32 MiB 6 → 18; an SMD result not of whole blocks 0 → 11; NINJA 0 → 9; no
  No-Intro set for Pokémon mini 2 → 2; unreadable archive 1 → 1; truncated patch 1 → 2; no file of its
  title is its base in any older dump's form 958 (new: the title tie found files, none the row's).
- **Of the 1,565 rows of no catalogue checksum** (before the title tie): discs about 330 (PlayStation 144,
  PS2 46, PSP 24, GameCube 21, Mega-CD 13, PC Engine CD 9, Dreamcast 7, Wii 6, Saturn 4, 3DS 4), whose
  bases the catalogue holds as Redump tracks or ISOs of 155 MB to 4.7 GB in 175 of them; arcade 59 (7
  name an FBNeo set's ZIP whole, 52 a member ROM the catalogue does not list); PC-98, X68000 and PC-88
  floppies 10 of multi-disk TOSEC games, Jaguar 2; the rest cartridge rows whose dump no catalogue
  file or form is (NES 563, SNES 262, MSX 69, FDS 57, GBA 39, Mega Drive 32, others under 25).

## Consequences

- Several thousand hacks and translations are listed, each byte for byte a file someone has made and
  hashed, and checked again on every install that makes it.
- A play needs the install's archive.org account: without one the patch archive answers 401 and the job
  says so. The first play costs the base's fetch and one ranged read of a few KB; later plays a verified blob.
- The plugin redistributes nothing: each install reads the patch from archive.org itself. Romhacking.net's
  patches carry their authors' own terms; this is on the pre-v1 legal review with RAPatches.
- The scan needs the catalogue release of the current format (or the newest before it) for its bases, and
  `bsdtar` and `7z` on the machine; `romhacking-scan.yml` runs it in CI by hand with `IA_ACCESS` and
  `IA_SECRET` as secrets once the owner adds them.
- Not yet seen on the test instance or a device: a download made this way. That needs the scan published
  as `romhacking-scan` and the catalogue as `catalogue-43`.
- Left out and counted, for later:
  - **Disc patches** (about 330 rows): the base is a Redump track or ISO, of 155 MB to 4.7 GB where tied.
    A job holds a base and its result whole in the guest (memory that never shrinks per pool instance), and
    keeps a file only by `cache.put` of its whole bytes, base64-encoded (measured at about 3.6 MB/s: a
    700 MB track would take over three minutes to keep, beside a multi-gigabyte heap). There is no append
    or ranged write, so a track cannot be patched in pieces. Not done until Ether has a streamed write.
  - **Arcade** (59 rows): the catalogue lists FBNeo sets as whole ZIPs, not their member ROMs, so 52 rows
    name a ROM no catalogue file is, and a patched set would be a ZIP rebuilt by the job, whose SHA-1 is
    the writer's and not a scan's to check. Counted.
  - Multi-disk floppies (10), Jaguar (2), xdelta with secondary compression (22), NINJA (9) and custom
    patchers (129), N64's little-endian order and older NES headers (which a job does not write).
