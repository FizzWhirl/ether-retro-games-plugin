# ADR-0058: A game lists one file to download

- **Status:** Accepted
- **Date:** 2026-11-28
- **Amended by:** [ADR-0059](0059-a-discs-own-archive-served-whole.md) (a single-disc game's file is its disc's own ZIP
  from a trusted set when one is known; decision 2 and the completeness refusal then apply to the built ZIP)
  and [ADR-0060](0060-complete-a-disc-from-its-trusted-archive.md) (an incomplete disc is completed from its trusted ZIP where one exists)
- **Amends:** [ADR-0016](0016-multi-file-sets-as-stored-zip.md) (a set's files are no longer listed or
  served one by one), [ADR-0015](0015-adopt-ether-v0.3.15.md) (the per-part download is gone from the
  RomM routes)
- **Related:** [romm-api.md](../romm-api.md#downloads), `romm/payload.ts` `itemPayload`,
  `romm/routes.ts` `content` and `fileContent`, [ADR-0042](0042-updates-and-dlc-as-extras.md)

## Context

A multi-file game (a disc with a cue sheet, several discs, a floppy set, an arcade set's chips) was
listed with every file in `files`, and each could be downloaded alone. Argosy shows a file picker
for any game whose `files` holds more than one game file (v3.1.1, `FilePickerFlowUseCase.buildRows`:
`if (romFiles.size <= 1) return null`). The owner was asked to choose between a `.bin` and a `.cue`,
neither of which is the game.

Read in source, across clients:

- **Argosy** (v3.1.1): a game with `has_multiple_files` is downloaded as `<fs_name>.zip` and always
  unpacked. With one listed file there is no picker.
- **Grout** (v5.4.1.0): a game with `has_multiple_files` is fetched by its `fs_name` and unzipped
  (`download/plan.go` `romItem`, `ui/download.go`). It never reads `files` for such a game. A
  single-file `.zip` is kept zipped unless the owner turned on Grout's own "unzip downloads".

Across the catalogue (test instance, 2026-11-28): about 25,200 of 110,693 games are multi-file, on 46
platforms. 8,329 are a sheet and one image, 4,602 a sheet and several tracks, about 1,950 several
discs, and 10,310 other sets (floppies, tapes, chips). 159 cannot be laid out as a ZIP: 63 arcade sets
carrying an entry with no checksum, 8 with a file of no size, and the rest too large for an item's
16 KiB of hints.

A prototype (branch `prototype/one-file-sets`) listed each set as one ZIP on the test instance. The
owner downloaded two 3DO sets and a multi-disc PlayStation set in Argosy with no picker shown.

## Decision

1. **Every multi-file game lists exactly one file**, on every platform: `<fs_name>.zip`, sized as the
   stored ZIP the plugin lays out (ADR-0016), with no checksums, since the archive's own are not
   known. `has_multiple_files` stays true and `fs_name` stays the set's name, so Grout's download is
   unchanged.
2. **The one file is always the plugin's ZIP.** A source's own archive (a 7z on archive.org) is where
   the bytes come from, never what is served: its contents and layout are not the catalogue's.
3. **A disc, track or chip is not served by itself.** A request naming one answers 404, and
   `file_ids` is not read. A multi-disc game is one ZIP holding every disc and the playlist.
4. **Updates and DLC stay listed and optional** (ADR-0042), each fetched by its own file id. They are
   a real choice, so Argosy's picker is wanted there.
5. **A set that cannot be laid out lists its one file all the same** and its download answers 501
   with the reason. Its files are not offered loose.
6. **Arcade sets are single-file games named by short name** (`sengoku2.zip`), with no playlist in
   the ZIP and `has_multiple_files` false, so no client unpacks them (`setArchive`). The title stays
   the full name. Which platforms are kept zipped is the plugin's own list (arcade only): Argosy's
   list includes Neo Geo CD, whose discs must be unpacked. The short name is the DAT's set name
   (`<software name>`), already stored.
7. **A disc is served only when every file its cue sheet names is in the set.** The job that
   prepares a set fetches its sheets first, reads them, and stops at one naming a file the set lacks;
   the set then answers `no_source` with the missing names, for six hours, before any image is
   fetched (`setState` "incomplete"). The checksum lists do not carry the sheet's text, so the
   catalogue cannot know at import. Estimated from sheet sizes and gaps in track numbers
   (2026-11-28): about 930 of 5,670 track-per-file discs, 479 of them PlayStation.
8. **Still to build, decided here:**
   - **The first preparation from a solid 7z is slow and that is accepted** until Ether can extract
     several members in one pass; the request is to be measured and drafted.

## Consequences

- Argosy shows no picker for a game without extras. A game with updates or DLC still shows it.
- A player cannot fetch disc 1 of a multi-disc game alone.
- The sets that cannot be laid out no longer download at all; before, their files could be fetched
  one at a time. 88 of the 159 were an import fault, fixed with import format 16: a MAME list's
  nameless `continue` row was read as a file with no checksum (arcade 63, MSX 20, C16 2, Videopac 2,
  C64 1).
- A Neo Geo set still needs the `neogeo` BIOS set on the device.
- A disc the catalogue holds incompletely (one PlayStation game: one track and the sheet of a
  29-track disc) is refused rather than downloaded unplayable. It plays only once the catalogue
  holds the rest of its tracks, which is not built: a track with the same bytes as another release's
  is filed once in the checksum dump, under one of them.
- Not seen on a device: Grout against this build, and a set unpacked and launched in Argosy (the 3DO
  set asked for a BIOS, which this server does not offer Argosy; see romm-api.md).

Amended by [0062](0062-a-disc-an-entry-for-argosy.md): Argosy is shown a multi-disc game as one entry a disc.
