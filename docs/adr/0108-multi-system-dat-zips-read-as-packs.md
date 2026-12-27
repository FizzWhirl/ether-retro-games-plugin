# ADR-0108: Multi-system DAT ZIPs read as packs per platform, and MAME software lists by short name

- **Status:** Accepted
- **Date:** 2026-12-20
- **Amends:** [ADR-0041](0041-games-inside-tosec-packs.md) (a set was read inside only with at most two
  archives or when named in `PACK_SETS`), [ADR-0100](0100-a-packs-loose-members-by-crc32.md) (loose members
  by CRC-32, now from items of thousands of ZIPs)
- **Related:** [ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md) (`fetchToCache` of a member at any size),
  `hosted/src/providers/packs.ts` (`DAT_PACKS`, `softwareListArchive`), `hosted/src/providers/set-index-build.ts`
  (`readDatZip`), `hosted/src/providers/collections.ts` (`Holdings.softwareList`, `indexedArchive`),
  `hosted/src/intake/sourced.ts` (`heldByName`), `hosted/src/intake/items.ts` (`SetFile.sets`)

## Context

archive.org holds TOSEC as items of one ZIP per DAT across every machine. Two were measured:

- `ef_tosec_backup_2024`: TOSEC 2024, public, 2,836 ZIPs (289 GB), loose members in per-game folders.
- `tosec-main`: TOSEC 2025-03-13, signed-in users only, 3,109 ZIPs in per-machine folders.

Neither could be read: a set opens as a pack only with at most two archives or when named in `PACK_SETS`,
and one item serves dozens of platforms. A read-only survey against `catalogue-44` found the ZIPs' loose
members hold, by CRC-32 and size, most of the games the index had no source for on many platforms. Each
item's ZIPs were then read by range (the owner's account for `tosec-main`) and matched to the same
unsourced games. `tosec-main` is never less complete: equal on 19 platforms, ahead on the rest, by
714 C64 games, 137 Atari 8-bit, 124 Game Boy, 106 Atari ST, 101 GBA, 98 GBC, 55 CPC, 49 Master System,
44 NES, 24 C128, 23 Jaguar and 23 VIC-20 (of the survey's unsourced lists).

MAME 0.202's merged software lists (`MAME_0.202_Software_List_ROMs_merged`, public) hold one ZIP per list
of per-game ZIPs named by MAME's short name (`msx1_cart/animllnd.zip`), which no catalogue title matches
(`Animal Land (Japan)`). By `setName` or its parent's (`cloneOf`), the lists hold PC-98 1,904, MSX 313,
Atari 8-bit 210 and C64 208 of the survey's unsourced games. Sampled by range, 9 of 10 MSX and 10 of 10
PC-98 per-game ZIPs held every catalogue part's CRC-32.

## Decision

1. **`DAT_PACKS` names, per platform, the items and the start of the DAT ZIPs' names that are its**
   (`Commodore C64 - Games - `, `msx1_cart.zip`). The build lists each item once and makes **each matching
   ZIP its own set entry** (`zip`, `zipSize`), so a platform's hundreds of ZIPs resume across calls like any
   sets. Each is read as a pack from its own ZIP directory by range (`SetSource.directory`,
   `rangedZipFiles`), not archive.org's listing: a loose member needs the CRC-32 only the directory has. A
   ZIP that cannot be read is kept as nothing. ZIP only; a 7z's members cannot be read by range.
2. **The public backup wherever it adds games; TOSEC 2025 too only where it adds more, and after it.**
   Packed buckets keep one entry per CRC-32 and size, the first read, so a member both hold is served from
   the public item; an install without an archive.org account never lists `tosec-main` (its entries are
   skipped at discovery, `DatPack.account`) and still gets every game the public item holds. TOSEC 2025 is
   read beside it on Amstrad CPC, Atari ST, Atari 8-bit, C128, C64, Game Boy, GBA, GBC, Jaguar, NES, Master
   System and VIC-20.
3. **C64 and ZX Spectrum read their Games DATs alone.** C64's whole TOSEC set is 550,205 members in 404
   ZIPs; its Games DATs already make 63.1 MB of packed buckets. ZX Spectrum's Games DATs give 2,490 of
   2,496 games in 17.0 MB against 27.6 MB for every DAT.
4. **A software list's per-game ZIP is found by the game's short name.** MAME 0.202's lists are read for
   MSX (six lists), PC-98 (`pc98`) and C64 (`c64_cart`); their members are archives, filed by name as any
   pack's. `softwareListArchive` accepts a member of that item, `<list>.zip/[<list>/]<name>.zip`, whose
   stem is one of the game's short names (`setName`, then `cloneOf`), with no title agreement: the short
   name is the identity within the list, and the play checks the bytes as any untrusted copy's (ADR-0049's
   first rule). 1G1R and the census ask it first (`heldByName`, `Holdings.softwareList`); a play's part
   carries the names in its hints (`SetFile.sets`, only on a platform that reads a list,
   `ITEM_VALUES_REVISION` 7) and `indexedArchive` looks them up before any title key. Atari 8-bit's `a800`
   list was left out: with TOSEC's packs it added none.
5. Every platform in `DAT_PACKS` rebuilds its index (`SET_QUERY_REVISIONS` 14). The catalogue does not
   change, so `INGEST_FORMAT` stays.

## Measurements

The plugin's own build (`advanceSetIndex` with `ArchiveOrgProvider`, the r-Roms list, the Software
Library from `catalogue-44`, no Minerva) against archive.org on 2026-12-20, then `catalogue-44`'s games
counted with a source when every part is held by SHA-1, a pack's loose member's CRC-32 and size, or a name
match `heldByName` accepts. "After" read `tosec-main` with the owner's account.

| Platform | Games | With a source | Listed by default with a source |
|---|---:|---:|---:|
| C64 (Games DATs) | 91,722 | 50,166 → 75,634 | 10,405 → 13,810 of 15,414 |
| NES | 18,009 | 7,777 → 11,407 | 4,791 → 6,162 of 8,863 |
| Atari ST | 20,266 | 16,742 → 20,163 | 7,201 → 7,964 of 8,063 |
| Game Boy | 5,678 | 1,976 → 4,827 | 1,926 → 3,527 of 3,924 |
| ZX Spectrum (Games DATs) | 2,498 | 0 → 2,490 | 0 → 2,490 of 2,498 |
| PC-98 | 2,990 | 341 → 2,722 | 341 → 2,709 of 2,971 |
| Mega Drive | 7,607 | 3,822 → 6,103 | 2,893 → 4,115 of 4,901 |
| Enterprise | 1,522 | 462 → 1,442 | 233 → 341 of 375 |
| Master System | 2,006 | 641 → 1,525 | 627 → 1,156 of 1,522 |
| X68000 | 1,760 | 920 → 1,736 | 840 → 1,651 of 1,666 |
| VIC-20 | 3,390 | 2,523 → 3,339 | 2,192 → 2,942 of 2,990 |
| GBC | 3,757 | 2,225 → 3,018 | 2,019 → 2,590 of 3,018 |
| GBA | 6,170 | 3,551 → 4,314 | 3,498 → 4,181 of 4,924 |
| PC-88 | 1,547 | 616 → 1,352 | 559 → 1,295 of 1,490 |
| MSX | 2,429 | 900 → 1,409 | 898 → 1,389 of 2,397 |
| 27 more | | | the full table is in `docs/status.md` |
| **All 41** | | **129,869 → 181,460** | **69,349 → 89,521** |

ZX Spectrum's 0 before is its catalogue's names (`10th Frame (US Gold Ltd)`) against TOSEC's
(`10th Frame (1986)(U.S. Gold)`), which `confidentArchive` refuses; by CRC-32 the convention does not matter.

## Consequences

- Packed buckets grow where TOSEC is large: C64 0 → 63.1 MB, Atari ST 10.5 → 19.8 MB, ZX Spectrum 17.0 MB,
  every other platform under 4 MB. A listing page reads the name buckets, which barely change (C64 1.57 →
  1.81 MB); the packed buckets are read whole only by `holdings` (1G1R's sourced pass and the census), and a
  play reads one. C64's full TOSEC set is not added until its holdings read is judged acceptable: measured
  the same way it gives 91,178 games a source (listed 14,883) in 139.3 MB of packed buckets, read whole in
  671 ms in Node against 310 ms for the Games DATs (the guest is slower), from 828 ZIPs in 858 s.
- A platform's first build reads every matching ZIP's directory: C64's Games DATs are 393 ZIPs with
  `tosec-main`, 414 s from here.
- `tosec-main`'s members serve only with the account, like every restricted item.
