# ADR-0102: A game's kind of release told in its tags, and every region a title names

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (kinds chosen at publish),
  [ADR-0101](0101-retroachievements-patches-applied-at-play.md) (RetroAchievements' hacks and
  translations), [ADR-0080](0080-client-compat-ci.md) (clients run in CI),
  [client-landscape.md](../client-landscape.md#argosys-sync-filters-read-at-380-68d5883ed-2026-12-19),
  `hosted/src/romm/payload.ts` (`tagsIn`, `regionsIn`)

## Context

Argosy 3.8.0 decides per game whether a library sync keeps it (`RomMSyncFilter.kt`): Exclude Beta,
Prototype and Demo (on by default), Exclude ROM Hacks and Exclude Unlicensed (off), a region list, and
a bad-dump and working-file rule that are always on. Each reads `tags`, `revision`, `regions`, and the
name and file name. It files a game tagged `Translation` or `Hack` as that kind of variant among its
siblings (`RomMSiblingIdentity.kt`, mirroring RomM's own tags).

The plugin's `tags` were each `(…)` group of the title, whole. Measured on `catalogue-37` (346,085 games)
and RetroAchievements' scan at RAPatches `343c58e7`:

- Of RetroAchievements' 1,939 hack hashes, Exclude ROM Hacks dropped 18: the rest are named
  `SMW - World's Hardest Hack (Sweetdude)` or `Super Metroid - Super Duper Metroid (v2.1) (Metaquarius)`,
  and Argosy reads `hack` only in a tag or a bracket. None was filed as a hack, and none of the 967
  translations as a translation.
- Of the catalogue's 16,225 hacks, it dropped 8,565 (TOSEC writes `[h FLT - Zombie Boys]`, which
  Argosy's `[h…]` rule does not read); of 57,668 demos Exclude Demo dropped 5,238 (`(Kiosk)`, `(Trial)`,
  TOSEC's demo category); of 2,870 pirate copies Exclude Unlicensed dropped 1,246.
- 65 listed games carry a keyword after a comma (`Asterix (NTSC, prototype)`, `Mega Cartridge 01
  (Chile, pirate)`): the whole group was one tag, so it never started with the keyword.
- A rom naming no region passes any region filter, and 2,651 games named one the plugin did not know
  (`(Poland)` 702, `(Czech)`, `(Finland)`, `(Scandinavia)`, …), so "include USA" kept them.

## Decision

1. **A game's tags end with its kind of release** where Argosy has a filter or a class for it: `Hack`,
   `Translation`, `Demo`, `Pirate`, unless the title already gave that tag. The kind is the catalogue's
   own (`release-kinds.ts`, or RAPatches' folder), now carried on each listed game (`Game.kind`).
   Bad dumps, overdumps, cracks, trainers, fixes and modified copies get none: Argosy's bad-dump rule
   reads the name alone, and it has no filter for the rest.
2. **A group's tags are split at its commas**, as RomM splits them; a region, a language or a revision
   among them is left out, as before.
3. **`regions` names every region No-Intro and Redump write**, not only the ones titles are grouped by,
   and an arcade set's dated region (`Europe 940412`, FinalBurn Neo's). The list titles are grouped by
   (`sources/titles.ts`) is unchanged: it is part of how games are formed and moving it would rebuild
   the catalogue.
4. **The compat suite runs Argosy's own filter** (`compat/argosy`, `ArgosySyncFiltersTest`) on one
   release of each kind in the fixture library, which now lists hacks and demos.

## Consequences

- After: every hack, demo and pirate copy the catalogue lists is dropped by the filter naming it, every
  RetroAchievements hack is filed as a hack and every translation as one; 2,651 more games carry a region.
- `name` and `fs_name` are still the full title, so Argosy's name rules still misfire where a title
  carries the text for another reason: `[HD]` (Amiga WHDLoad) and `[Homecomputer]` (VIC-20) read as
  hacks (126 games), `(Pirate Software Ltd)` (10 ZX Spectrum games) as pirate. Only a cleaner `name`
  would avoid that, which both clients show; not changed here.
- A RetroAchievements hack its author calls a beta or a demo (`… (Beta) (v5.7) (kalarie)`, 26 and 17 of
  1,939) is dropped by Argosy's default Exclude Beta and Exclude Demo, as RomM serving the same file would.
- No stored format changes: the tags and regions are worked out at each request.
