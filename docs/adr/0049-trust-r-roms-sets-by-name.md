# ADR-0049: A copy from a set r-Roms names is served on a confident name match

- **Status:** Accepted
- **Date:** 2026-11-27
- **Amends:** [ADR-0010](0010-stream-unverified-as-last-resort.md) (an unverified copy only as the last
  tier, with the catalogue's extension and declared digests) and [ADR-0006](0006-verify-with-published-digest.md)
- **Amended by:** [ADR-0070](0070-the-listing-names-the-quicker-copy.md) (#5): a one-file game is
  served a trusted archive whole only when the RomM listing names that archive, and on a disc platform
  Minerva offers no archive or file of another format than the catalogue's
- **Related:** [ADR-0014](0014-indexers-and-providers.md) (r-Roms as a set-finder), `sources/trusted.ts`

## Context

A file was served only when its bytes matched the catalogue's checksum. That rule failed a whole
platform: every GameCube set on archive.org and Minerva holds **RVZ**, Dolphin's lossless compressed
image, while the catalogue lists each game's ISO by its SHA-1. Measured 2026-11-27: one game's
zip in a GameCube set holds
`… (USA).rvz` (863,379,372 bytes); the catalogue's file is `… (USA, Canada).iso`. Each play downloaded
the 863 MB archive, found no member of the ISO's size, and answered "no playable source". The other
GameCube copies found (Myrient's backup on archive.org, Minerva's `NKit RVZ` set) are RVZ too.

The owner's rule: a copy from a link r-Roms gives is trusted, so it needs only to be the best match,
not to match a checksum, provided the match is confident enough never to serve the wrong release.

## Decision

**The checksum still comes first.** A member with the catalogue's SHA-1 is served as verified, as before.
When an archive has none, and r-Roms names its set for the platform (`trustedSets`, the stored r-Roms
index), a member is chosen by name (`confidentMatch`):

- the **title** is the same once its tags are set aside (`bareTitle`);
- every **region** the member names is one the catalogue's game or file names (a DAT calls the game
  `(USA)` and its file `(USA, Canada)`); a member that names none is refused when the catalogue names one;
- the **revision** and the **disc** are the same;
- the same **special tags** (Beta, Proto, Demo, Sample, Kiosk, Promo, Unl, Pirate, Hack, …) on both;
- the **format** is the catalogue's, one of the platform's extensions, or on a disc platform a compressed
  image (RVZ, WIA, GCZ, CISO, WBFS, CHD, CSO, ZSO, PBP).

Languages are not compared. **Exactly one** member must pass; two or more is not confident, and none is
chosen.

**What is served.** A member in the catalogue's own format is extracted and served as itself. One in
another format is served as the **whole archive**, so the client unpacks it under its real name and the
emulator reads the format it is: Argosy unpacks a disc platform's zip whatever its file is called
(`ZipExtractor`, detected by its bytes) and launches the file inside, and Grout unpacks zips too. No
checksum is declared on the source, since Ether would refuse the right copy with it; its label says it
was matched by name. The choice is remembered by the catalogue's SHA-1 (`trusted:v1:`), kept from the
plugin's own deletions (`keptRefs`), and answered on the next play straight after a verified copy.

## Minerva, and a checksum known ahead

Every Minerva set comes from r-Roms, so every Minerva file is trusted. Its set's DAT says before a byte
is fetched whether a file has the catalogue's checksum:

1. A file whose DAT entry has the checksum is offered first, the checksum declared, as before.
2. Otherwise a file whose name passes `confidentMatch` (an archive by `confidentArchive`, whose format
   its member carries) is offered **at once, without a checksum**: on a disc platform as the whole
   archive (`application/zip`, which Ether serves as itself), elsewhere as the file inside
   (`trustedSource`). Minerva's GameCube and Wii sets, which no DAT covers, are matched this way.
3. Only files whose names are less certain are still offered under the catalogue's checksum, which
   Ether checks.

On archive.org no checksum of a member is published, so the job downloads the archive (six
connections, ADR-0048) and checks its members; when none has the checksum, the trusted copy is that same
download, so nothing is fetched twice. Streaming the archive straight from archive.org instead would
start sooner but run on one connection, about a sixth of the job's rate on a large file.

## Consequences

- **Measured live, 2026-11-27:** the game now plays: after about 200 s of preparing, the RomM content
  route served the 863,455,489-byte zip, whose one member is the RVZ (`RVZ\x01`, CRC intact).
- A trusted copy is not proven to be the catalogue's dump. Within the confidence rules it can still be
  another dump of the same release (a different revision tagged the same), a bad dump, or a tampered
  file the set's maintainers did not catch; the trust is in r-Roms' sets.
- A set archive.org's search finds but r-Roms does not name is still served only by checksum.

## Amended 2026-12-18: the owner's XISO sets (owner decision)

The owner trusts four archive.org sets r-Roms does not name: the Xbox "XEMU Ready Software Collection"
parts 1–3 and "XISO redump" part 1 (`XISO_SETS`, `sources/xiso.ts`). Each holds Redump-named XISOs, a
trimmed image a third the size of the trusted ZIP of the same game, which hakuX opens. Speed over the
catalogue's exact bytes: an XISO is never the catalogue's dump, and is trusted by name as an RVZ or a CHD
is, with a range read of its header and its set's published SHA-1 as the checks (ADR-0070, amended the
same day). A set searched for and found but in neither list is still served only by checksum.

## Amended 2026-12-20: a TOSEC copy of a game named another way waits for its checksum (owner decision)

Since 2026-12-20 a TOSEC name is compared with a catalogue of another convention by its title, publisher
and country (`tosecAgainstOther` in `sources/trusted.ts`, `RANKING_REVISION` 25), so a trusted set's
`Tetris (1989)(Nintendo)(US)` is confidently No-Intro's `Tetris (USA)`. TOSEC and No-Intro dump some games
differently, so the owner's rule: such a copy is **never served without the catalogue's checksum**. It
still counts as a source by name (holdings, 1G1R, the health census) and is still what the job downloads;
the job serves it only when a member's checksum is the catalogue's, and where a source declares the
catalogue's checksum (a play's stream out of the archive, Minerva's last resort) Ether checks it. A TOSEC
copy of a TOSEC-named game (either catalogue name TOSEC's, `tosecName`) and every non-TOSEC copy are
served by name as before.

The rule is `trustedMatch` / `trustedArchive` in `sources/trusted.ts`, the one place it lives: every path
that serves a trusted copy unchecked asks it (the job's choice of member, `chooseTrusted`, and whether the
archive is trusted at all, in `intake/resolve.ts`; the listed copy's decision and its job, in
`intake/listed-copy.ts`; a disc's whole archive, `sources/whole-archive.ts`; Minerva's whole archive, disc
archive and offer by name, `providers/minerva.ts`), and everything that only counts a source asks
`confidentMatch` / `confidentArchive`.

**A TOSEC-ISO archive is judged by its own name** (owner decision, same day). r-Roms' TOSEC-ISO items hold a
folder per system, and the set index keeps each archive under its path (`Saturn/Games/[ISO]/…`). Read whole,
the path was part of the title, so `isTrusted` in `intake/resolve.ts` and the listed copy's decision never
trusted those sets. `confidentArchive` and `trustedArchive` now read such an archive by its file name
(`ownName` in `sources/trusted.ts`, from `TOSEC_ISO_FOLDERS` in `sources/rroms.ts`, the folders
`RRomsSet.folder` reads a TOSEC-ISO item by), and only when it sits in the platform's own folder and that name is TOSEC's:
another system's folder, a folder no TOSEC-ISO item has, and a non-TOSEC name inside the folder keep the
path and read as before. So a TOSEC-ISO copy of a TOSEC-named game is trusted like any trusted TOSEC copy,
one of a game named another way still waits for its checksum (above), and each part of a multi-file disc
is judged on its own name and disc as for any trusted set. It also counts as held by name
(`heldByName`, `RANKING_REVISION` 26).

**So is an archive in its system's set folder** (owner decision, same day). A set may keep its archives
under the folder No-Intro and Redump name the system's set by (`Sega - Saturn/`, or nested,
`Sega - Saturn/Sega - Saturn/`), and read whole that path kept it from ever being trusted or held by name.
The rule above is generalised, one rule in one place (`ownName` in `sources/trusted.ts`): an archive is read
by its file name when its folders are a set folder of this platform, derived from the sets' own data, the
platform's TOSEC-ISO folder (with a TOSEC name, as above) or the platform's set directory name
(`libretroName` in `sources/platforms.ts`), once or repeated and nothing else in the path. Another system's
folder (`Sony - PlayStation/` for PSP), a look-alike (`Sega - Saturn (Hacks)/`), a folder below or above the
set's (`Sega - Saturn/Hacks/`, `roms/Sega - Saturn/`) and any unrelated folder keep the path. The TOSEC rule
above is unchanged: a TOSEC copy of a game named another way still waits for its checksum. A disc's whole
archive (`sources/whole-archive.ts`), which read every set archive by its base name, now asks the same rule,
so it and the job agree; each part of a multi-file game is judged by it on its own name and disc.
`RANKING_REVISION` 27: the 32X No-Intro set kept under `Sega - 32X/` adds 39 games held by name.
