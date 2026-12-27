# ADR-0060: A disc's missing tracks are taken from its own archive in a trusted set

- **Status:** Accepted
- **Date:** 2026-11-29
- **Amends:** [ADR-0058](0058-one-file-a-game.md) decision 7 (an incomplete disc is completed where it
  can be, and refused only where it cannot)
- **Related:** [ADR-0059](0059-a-discs-own-archive-served-whole.md), [ADR-0049](0049-trust-r-roms-sets-by-name.md),
  `routes/kinds.ts` `completeDisc`, `sources/store.ts` `added:v1:`

## Context

The checksum dump files a track shared by several releases under one of them, so a disc's cue sheet
can name tracks the catalogue does not hold for it, and such a disc was refused. A single-disc game
is now served as its disc's own ZIP (ADR-0059), but a multi-disc game is one built ZIP of every disc,
whose file list is fixed when the game is published. Estimated incomplete multi-disc games on the
test instance: PlayStation 61 of 296, Saturn 61 of 111, CD-i 50 of 67, Mac 31 of 129, Dreamcast 28 of 38.

The owner's rule: speed first, a checksum where it is quick; a set r-Roms names is trusted.

## Decision

1. **When.** In `prepare-item`, when a cue sheet has been read and names files the set lacks: on the
   first download of such a game. A set whose files are all proved is sent to the job for this too
   (`setState` answers `prepare` where it answered `incomplete`).
2. **From where.** Only the ZIP of that disc in a set r-Roms names, by the confident-name rule
   (`discArchive`), and only the files the sheet names. Nothing else in the archive is added.
3. **How.** Each track is extracted by Ether, which reports its SHA-1, CRC-32 and size in the same
   pass; it is remembered as a verified file and recorded as an added part of the game. All or none:
   an archive lacking any named track, or a file list that no longer fits one item, leaves the game
   as it was, and the set is refused with the reason for six hours as before.
4. **Where it is kept.** KV `added:v1:<slug>`, by game id, apart from the platform's blob, so a
   re-import does not lose it. `IndexStore` merges it into every game it reads, so the RomM listing,
   the publisher and the resolver see one file list.
5. **Republished at once.** The job upserts the game's item with the item the request carried, its
   hints replaced by what the catalogue now computes, so the next publish pass finds it unchanged.

## The waiting download

Checked in Ether's source at the pin (`7b3f6b64b`): the media route's wait (`waitForMedia`,
`frontendadapter/media_wait.go`) calls the open again on each retry, and each open reads the item
from the store (`loadAuthorized`, `adapters/kindresolver.go`, `items.GetByKey`). So the request that
started the job is answered from the new file list once the job is done. An upsert does not clear an
item's cached part resolutions (`plugin_resolutions` is cleared on delete and on a failed open), and
adding files moves part numbers; an incomplete set's later parts are never resolved, because part 0
is never ready, so there is nothing cached to be misread.

## Consequences

- **The added tracks are trusted, not proved**: their checksums are the trusted copy's own. The files
  the catalogue does hold are still proved against it.
- The added tracks are not in the catalogue's checksum tables, so a lookup by hash does not find them.
- The size a client listed before the completion is stale until it syncs again.
- `setprep` is `v4`: a mark from before this would refuse a disc that can now be completed.
