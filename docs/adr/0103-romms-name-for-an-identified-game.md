# ADR-0103: RomM's name for an identified game, the full title otherwise

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** [ADR-0102](0102-a-games-kind-told-in-its-tags.md) (a game's kind told in its tags),
  [ADR-0062](0062-a-disc-an-entry-for-argosy.md) (discs as Argosy entries),
  [client-landscape.md](../client-landscape.md#a-games-name-romm-552-5c58486-grout-5410-argosy-380-68d5883ed-2026-12-19),
  `hosted/src/romm/names.ts`, `nameOf` in `hosted/src/romm/payload.ts`

## Context

The plugin served each game's full catalogue title as `name`: `Super Mario World (USA)`. RomM 5.5.2
serves the metadata provider's name for a matched game, and otherwise the file name without its
extension and trailing tag groups, so `Super Mario World` either way; the tags live in `tags`,
`regions`, `languages`, `revision` and the file names.

The clients read `name` differently. Argosy groups a game's releases into one row by a sibling key (an
IGDB id first) and labels each release from its file name; a game with no such id is a row of its own,
shown by `name` alone. Grout shows `name` with every `(…)` group dropped and the regions added in its
list, shows it raw on the detail, QR and save screens, and keys its download plan by it. Measured on
`catalogue-37`: a clean name for every game would show 24,777 rows in Argosy under the same title as
another, against 5,594 today; only for the 105,116 games with an IGDB id, 5,677.

Argosy's name rules also misread some title text: `[HD]` as a hack, `(Pirate Software Ltd)` or
`(Unlimited Lives)` as unlicensed, `(Demonware)` as a demo, while missing an arcade `(bootleg)`.

## Decision

- **`name` is RomM's for a game with an IGDB id**, the title without its trailing groups (RomM's own
  rule, standing in for IGDB's name, which the build does not hold), **and the full title for a game
  with none**, so its releases stay apart where Argosy shows them by name.
- **Grout always gets the full title** (`wantsFullTitles`: Go's HTTP client), because its download plan,
  detail screen and save matching use `name` as it comes.
- **`fs_name_no_tags` is served**, as RomM computes it; a disc's siblings carry the entry's own `name`.
- **A group Argosy misreads is served in the other brackets**, in `name` and in a file's or set's
  `fs_name`, its text kept, and left out of `tags`; a bootleg is also tagged `Pirate`.

## Consequences

- Argosy shows an identified game under its bare name; its releases are told apart by their file names
  and tags, as RomM's are. An unidentified game keeps its tags in the row title, unlike RomM.
- The 40 games whose `fs_name` changes are downloaded under the new name; no install exists to keep the
  old one (no backward compatibility before v1).
- When the build holds IGDB's own name, it replaces the stripped title for identified games.
