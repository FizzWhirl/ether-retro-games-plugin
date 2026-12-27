# ADR-0090: PlayStation 3 lists PSN games, served by NoPayStation

- **Status:** Accepted
- **Date:** 2026-12-15
- **Amends:** [ADR-0018](0018-disc-platforms-from-redump-records.md), "store downloads left out on disc platforms", for PlayStation 3
- **Related:** `hosted/src/sources/psn.ts`, `hosted/src/providers/nopaystation.ts`, [ADR-0014](0014-indexers-and-providers.md)

## Context

NoPayStation was a source from the start and never delivered a file. Its provider searched its PS1,
PS3 and PSP catalogues by title and offered Sony's packages (`.pkg`) for disc games, but a package is
an encrypted installer, not a disc image, so its checksum never matched the game asked for. Sony's
download hosts were not in `permissions.network` either. The test instance's calls and logs held no
NoPayStation request.

The PlayStation 3 Hasheous dump carries No-Intro's PSN records beside Redump's discs: 46,136 packages,
most of them add-ons, themes and avatars, and the import left all of them out (ADR-0018's note). Measured
2026-12-15:

- No-Intro names a package by the last part of Sony's link. 4,367 of NoPayStation's PS3 games rows
  name a No-Intro package; the build makes 3,297 games of those it can serve with their licence (or
  that need none).
- Hasheous files a PSN package under whatever game it matched, often another one (Armored Core's
  PS one Classic sat in a game named after an Oreshika avatar), so the name comes from the catalogue.
- A package downloaded from the link is byte for byte No-Intro's record (a 19,848,432-byte
  free package, its SHA-1 the catalogue's).
- A paid game needs its licence, `<content id>.rap`: the 16 bytes NoPayStation's `RAP` column gives in
  hex. Their SHA-1 is No-Intro's record of the `.rap` for 2,631 of 2,653.
- PS1 and PSP packages have no player that installs them on the clients this plugin serves (PPSSPP and
  DuckStation take images); RPCS3 and aPS3e install a PS3 package and licence.

## Decision

1. **PlayStation 3 lists PSN games beside its discs.** The import reads NoPayStation's `PS3_GAMES`
   catalogue and turns each No-Intro package it serves into a game, `<catalogue name> (<region>) (PSN)`, of two
   files: the package and, for a paid game, its licence, whose checksums are worked out from the
   catalogue's key. A paid game whose key the catalogue lacks is left out: it would install and not
   start. Without the catalogue the platform lists its discs alone. `INGEST_FORMAT` 26.
2. **The provider serves PlayStation 3 packages by file name**, never by title: a file is found by the
   last part of a link, and the host hashes it against the record. PS1 and PSP are no longer asked.
3. **A licence is written, not downloaded**: a play's job writes the 16 bytes, checks their SHA-1
   against the listed one, and keeps them as a verified file.
4. **`*.dl.playstation.net`** joins `permissions.network` (Sony's `zeus`, `ares` and `b0` hosts; the
   links are plain HTTP, which Ether allows).

## Not served, and why (2026-12-16)

- **1,111 servable packages No-Intro does not list** (707 GB). Without a checksum the plugin cannot
  prove a download, write a paid game's ZIP (1,108 of them are paid: package and licence) or promise a
  whole set, and accepting them on size alone would branch the download path every platform shares.
  Hashing them once from Sony was weighed and dropped: 991 are PS one Classics and most of the rest
  are PC Engine, PS1 or PSP re-releases, which the catalogue already lists on their own platforms as
  disc or cartridge dumps that play from the client. Only a dozen are PS3 games.
- **13 split packages** (`.pkg.xml` links, up to 37 GB): one game in many files.
- **1,075 paid games without a key** (`MISSING`, `UNLOCK/LICENSE BY DLC`): they would install and not
  start.
- **PSP and PS1 packages.** No client's emulator installs one, and turning one into an `EBOOT.PBP` means
  decrypting Sony's package; the result is still NPDRM-protected and needs a licence bypass to run.
  The plugin does not circumvent copy protection. The same games play from the PSP and PS1 platforms'
  dumps.

## Trials and their unlocks (2026-12-17)

Seen on a device: a free package installed and started as the trial.
Many PSN games were sold as a free trial package and a small paid "Full Game Unlock"; the games
catalogue lists the trial (licence `NOT REQUIRED`) and the add-ons catalogue (`PS3_DLCS`) lists the
unlock, a package of a few KB with its key. A free game whose unlock the add-ons catalogue serves, with
the unlock's package in No-Intro's records, is now the trial's package, the unlock's package and the
unlock's `.rap`, served as one ZIP (format 27, PlayStation 3 only). Measured 2026-12-17: 129 of the 661
free games, every unlock package in No-Intro's records, so nothing is hashed from Sony. A title with
several unlocks takes the shortest name (the game's own, not an add-on pack's). The other free games
are listed as before; NoPayStation does not say which of them are trials. The add-ons catalogue
(2.8 MB) is read only when the games catalogue does not name the file, and a failure to read it lists
trials as they are.

## Consequences

- 3,297 PS3 games appear that were not there, each needing a manual install in RPCS3 or aPS3e:
  Argosy and Grout download the package and licence, and the emulator installs them. Argosy launches a
  PS3 game from an image, so a PSN game does not start from the client.
- A paid game is served as RomM serves any game of several files: one ZIP holding the package, the
  licence and RomM's `.m3u`. Measured on the test instance (2026-12-16): a free game downloaded
  as its 19,848,432-byte package, its SHA-1 No-Intro's; a paid game's ZIP held its package and
  a `.rap` whose SHA-1 was the listed one.
- The PlayStation 3 import reads one more file (1.8 MB). Installs adopt the built catalogue of format 26,
  which has to be published before they can.
- The setting's description says what it now does; turning it off hides nothing from the list, but
  a PSN game's files then have no source.
