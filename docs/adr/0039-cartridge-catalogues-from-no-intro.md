# ADR-0039: Cartridge catalogues from No-Intro, one file to a game

- **Status:** Accepted
- **Date:** 2026-11-22
- **Related:** [archive/dat-sources.md](../archive/dat-sources.md) (why MAME was chosen),
  `ONE_FILE_PER_GAME` in `hosted/src/sources/ingest.ts`, `ConvertOptions` in
  `hosted/src/sources/hasheous.ts`

## Context

- Most cartridge platforms took their catalogue from MAME's software lists (`mame0289`), chosen as
  free, tagged and reproducible.
- MAME lists software as the machine sees it. An end-to-end play test on 2026-11-22 (random games,
  Ether v0.3.18 candidate, archive.org and TorBox) found:
  - **NES: 0 of 6 played.** Every cartridge is PRG and CHR chip dumps (`0.prg`, `0.chr`), which no
    archive holds as files and no emulator loads; sets "could not be served as one archive".
  - **21 of 45 across 15 other MAME platforms played.** Large SNES and Mega Drive carts are split into
    chips (`The Legend of Zelda - A Link to the Past (USA)` is `zelda iii ver 03 code zl prg 1.u2`
    and more), ColecoVision likewise (`gyruss.2`), N64's hashes match no No-Intro `.z64`, and lookups by
    MAME's names (lower case, with tags such as `(prototype - nov 29, 1994)`) found nothing.
  - Single files reached the device under chip names (`dmg-xxx-0.u1`).
- archive.org's sets and emulators hold No-Intro files. Hasheous publishes a dump per platform whose
  `NoIntros` signatures are No-Intro's, already read for 34 platforms here.

## Decision

- 23 cartridge platforms read No-Intro from Hasheous: NES, SNES, Mega Drive, N64, Game Boy, Game Boy
  Color, Game Boy Advance, Master System, Game Gear, 32X, SG-1000, PC Engine, SuperGrafx, Lynx,
  Jaguar, Atari 5200, Atari 7800, Intellivision, Virtual Boy, WonderSwan, Neo Geo Pocket (Color),
  Pokémon Mini.
- They convert **one file to a game** (`oneFilePerGame`), No-Intro only (`source: "NoIntros"`), keeping
  the files the platform uses: Hasheous groups releases its own way (NES `McDonaldland` held three
  regional carts as one set; 206 such groups on NES alone), and falls back to TOSEC hacks and bad dumps
  where No-Intro has nothing.
- Where No-Intro has one cartridge in two forms, the first preferred wins: `.nes` over headerless
  `.unh`, `.lnx` over `.lyx`, `.a78` over `.bin`, `.z64` over `.v64`. Two different files of one name
  are told apart by CRC-32.
- **ColecoVision reads No-Intro's own DAT**, mirrored by libretro (`metadat/no-intro`, the
  `libretro_nointro` source, 193 games, one `.col` each): MAME splits its cartridges into chips (0 of 3
  played) and Hasheous holds only 40 of its No-Intro games.
- Left on MAME: Atari 2600 (6 of 6 played, and MAME lists 1,589 games against No-Intro's 841), Vectrex
  and Channel F (No-Intro lists fewer; the misses measured were homebrew No-Intro lacks too), and Mega
  Duck (no No-Intro entries).
  A one-file game there whose name has no extension the platform uses is offered as
  `<title>.<extension>` (`clientFileName`).

## Consequences

- More games on every switched platform (No-Intro against MAME, measured from the dumps): NES 7,376
  against 3,108, SNES 4,622 against 3,677, N64 1,397 against 983, Lynx 404 against 119, GBA 4,383
  against 3,025.
- Game ids on the switched platforms change once (they hash the title). Nothing has been released.
- One re-import per platform, from dumps of 0.02–150 MB.

## Addendum, 2026-11-23: matching across conventions, and two more platforms

- **The set index also matches by title alone** (`looseKey`, `lookupLoose`). `nameKey` keeps tags such
  as `(En,Fr,De)` and `(Unl)`, which one No-Intro DAT version writes and another does not, and TOSEC's
  `(1984)(Takara)` never met No-Intro's `(Japan)`. A name the exact key misses is looked up by its bare
  title, the candidate chosen by `nameScore`, and the bytes left to Ether's declared-digest check.
  Game Boy Color went from 805 to about 1,946 matchable titles of 2,382.
- **The set search finds more of archive.org** (`SET_AUTHORITIES`, `SET_TITLES`): Game Boy Color no
  longer excludes its own name, and No-Intro and Central Arquivista uploads count as sets.
- **Mega Duck reads No-Intro** (MAME named its carts by chip and matched 3 of 48), **Atari ST reads
  No-Intro only** (`SIGNATURE_PINNED`: 433 No-Intro games, where the mixed dump gave 31,223 mostly TOSEC).
  `dat-sources.json`'s `signature` field is a note; `SIGNATURE_PINNED` and `ONE_FILE_PER_GAME` are what the
  import obeys.
- Not switched: Atari 8-bit (Hasheous has 37 No-Intro games against MAME's 462, about 25 of which now
  match), Commodore 16 (TOSEC only), PC-88 (archive.org holds its TOSEC set as one zip, which the index
  does not read inside).

Measured after: 7 of 8 random Game Boy Color games played, 8 of 8 Odyssey², 8 of 8 Mega Duck, every
one matching the catalogue's digest.
