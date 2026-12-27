# ADR-0101: RetroAchievements' hacks and translations, patched from their base at play

- **Status:** Accepted (2026-12-19); the listing decision (3) is a conservative default the owner may change
- **Date:** 2026-12-19
- **Related:** #48 (this), #49 (Romhacking.net, which reuses the patcher), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md)
  (kinds chosen at publish), [ADR-0081](0081-metadata-built-into-the-catalogue.md) (RetroAchievements in the
  build), [ADR-0091](0091-en-roms-fan-translations.md) (files with no SHA-1, remembered by CRC-32 and size),
  `hosted/src/sources/patch.ts`, `hosted/src/sources/rapatches.ts`, `hosted/src/intake/patched.ts`,
  `hosted/scripts/rapatches-scan.ts`

## Context

RetroAchievements supports hundreds of hacks and translations. `API_GetGameHashes` names, per game, each
supported file's MD5 and name, its labels, and a `PatchUrl`: a ZIP in the RAPatches repository on GitHub
(no licence file). Measured 2026-12-19 at RAPatches `343c58e7`:

- The repository is by platform, then by kind (`Hacks`, `Translation`, `Subset`, `MSU-1`, `Fix`,
  `Improvement`, `Cosmetic`, …), and each ZIP is named for its game id (`2921-the.zip`). In the listed
  folders: SNES 875 hack and 367 translation ZIPs (1.1 GB), GBA 411 and 122 (3.2 GB), Mega Drive 237 and
  145 (170 MB), Game Boy, Game Boy Color, Master System and Game Gear about 330 more (130 MB).
- A ZIP holds a readme and one patch or several (SMW's Spanish ZIP holds two, for two hashes). Its
  members are named like RetroAchievements' hashes, often with a version tag RetroAchievements leaves out
  (`… (Es) (v1.0) (Wave).bps` for `… (Es) (Wave).sfc`).
- BPS and UPS say in their footer what they were made from and what they make: source and target CRC-32,
  and both sizes in the header. Three real SNES patches read that way named one CRC-32, a No-Intro
  file's, as their source.
- A full scan (`rapatches-scan.ts`, 2,140 games asked, 2,389 ZIPs read, none failed) matched patches to
  hashes, and the libretro No-Intro DATs at the pin hold the base of: SNES 1,352 (991 hacks, 361
  translations), GBA 557 (419, 138; 242 over 16 MiB, the largest 33,555,563 bytes), Mega Drive 391
  (234, 157), Game Boy 165, Game Boy Color 130, Master System 37, Game Gear 33: 2,665 games. All BPS
  but one UPS (GBA).
- RAPatches' README prefers No-Intro bases and BPS for every cartridge platform this plugin lists, IPS
  only for NES (and Atari 7800, Lynx, PC Engine where it skips a header), xdelta for discs.

Ether's guest (QuickJS) loops slowly, has no hashing host call over guest bytes, and writes bytes to the
cache only as one base64 string (`cache.put`). Measured in Ether's own QuickJS (`third_party/qjs`, Apple
silicon, no load) on a 32 MiB file and a 529 KB BPS patch of 2,048 runs: the patch applied in 114 ms,
and the base64 encoding for `cache.put` took 8.8 s. A live instance runs 5–10 times slower under load, so
a 32 MiB GBA hack is a minute or two in a job. `cache.stat` (in the pin since `integration/0324`) hashes
a blob host-side, up to 1 GiB from a job.

## Decision

1. **A patcher of BPS and UPS in the guest** (`sources/patch.ts`): each BPS run is one native copy
   (`Uint8Array.set`, `copyWithin`, `fill` for a one-byte run), a UPS patch copies the source whole and
   loops only over the bytes it changes. IPS is not read: it names neither base nor result, so neither
   could be checked. xdelta is not read: it is the disc platforms' format, whose files the guest cannot
   hold. The patcher takes bytes and returns bytes, so Romhacking.net's BPS and UPS patches (#49) use it
   as they are; its ZIPs need only their own scan and recipes.
2. **The catalogue build reads RetroAchievements and RAPatches** (`scripts/rapatches-scan.ts`, kept in a
   release `rapatches-scan` between builds, as the Software Library scan is): the tree at RAPatches'
   head, each game id a listed ZIP names (one request a second, again after 30 days), and each linked
   ZIP's BPS and UPS footers (downloaded only when its git blob is new). A member is matched to a hash
   by name, a version tag aside, or as the only member for the only hash; one that cannot be told apart
   is left out. A hash labelled `msu1` is left out: it needs audio files beside the ROM.
3. **Each patch whose base the platform holds is a game of its own** (owner's call, taken
   conservatively): named as RetroAchievements names the hash, with its base's extension; its one file
   the footer's target CRC-32 and size and RetroAchievements' MD5, no SHA-1; **of the kind its RAPatches
   folder says, `hack` or `translation`**, so the existing switches govern it (ADR-0076): hacks are off
   on a fresh install, translations on, as for every other source's. Only the `Hacks`/`Hack` and
   `Translation` folders are read; subsets, fixes, improvements and cosmetic patches are not listed.
   The base is a plain game's file with a SHA-1, found by the footer's source CRC-32 and size. Its
   metadata carries RetroAchievements' game id, so the card lists its achievements. Cartridge platforms
   only: SNES, GBA, Mega Drive, Game Boy, Game Boy Color, Master System and Game Gear. N64 waits, its
   hacks running to 64 MiB in one `cache.put`.
4. **The build publishes how to make each file**, `<slug>.rapatches.json` beside the platform's index:
   the RAPatches commit read, and per patched file its CRC-32 and size, the base's title, file, SHA-1,
   CRC-32 and size, and the ZIP's path and member. An install reads it when a job makes a file, checked
   by its hash in `catalogue.json` like every other file of the build.
5. **At play** the resolve answers pending for such a file (no source holds it), and the prepare job
   (`intake/patched.ts`): fetches the base as it fetches any game's file, by its SHA-1 (or uses the one
   already verified); downloads the ZIP from RAPatches pinned at that commit and reads the member;
   reads the base a read ceiling at a time; applies the patch; puts the result in the cache; asks Ether
   for its CRC-32 (`cache.stat`); and keeps it as verified by CRC-32 and size (`proofKey`) only when both
   are the footer's. The next resolve serves it as any verified file.
6. **`INGEST_FORMAT` 41** reaches exactly those seven platforms, so installs adopt the release holding the
   new games and their recipes.

## Consequences

- A hack plays as its own game, byte for byte the file RetroAchievements hashed, so an Argosy signed in
  to RetroAchievements finds its achievements by its own hash. Grout and Argosy get one ordinary file.
- A first play costs the base's fetch, a ZIP from GitHub and up to a minute or two of the job's time on
  a 32 MiB file; later plays are a verified blob.
- The patches come from RAPatches, which has no licence file: it is on the pre-v1 legal review. The
  plugin redistributes nothing: each install fetches the patch from RAPatches itself.
- Not yet seen on the test instance or a device: a SNES hack downloaded patched, a 32 MiB GBA hack
  inside the job's deadline, and its achievements in Argosy. Those need the catalogue published as
  `catalogue-41`.
- Left open: whether RetroArch soft-patching (a same-named `.bps` beside the ROM) would serve as well; it
  is not used, since Grout leaves ZIPs packed and Argosy's handling is unknown.
