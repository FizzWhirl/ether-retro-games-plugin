# ADR-0074: A game changes when its platform is imported or published

- **Status:** Accepted
- **Date:** 2026-12-05
- **Related:** [ADR-0025](0025-library-rules-reach-the-romm-api.md) (the owner's Rules),
  [ADR-0028](0028-temporaries-namespace.md) (a lost platform), `docs/client-landscape.md` ("The
  changes pass")

## Context

Argosy 3.3.0 added a changes pass to its library sync (`RomMLibrarySyncService.kt`,
`doSyncLibraryChanges`). It asks `GET /api/roms?updated_after=<watermark − 1 h>&order_by=id&...`
once across every platform, 100 at a time, until a short or empty page or `total` items, and then
reads `GET /api/roms/identifiers` to find deletions. It runs from the home screen's automatic sync
once the last sync is over seven days old, and only while a full pass ran in the last 14 days.

The adapter ignored `updated_after`, and games carried no time. So the changes pass paged the whole
library: about 1,100 requests at 110,000 games, as long as a full pass.

A game has no change time of its own. What a client is shown of a game changes in two ways, and
both happen a platform at a time:

- an **import** writes the platform's index again (titles, files, sizes); its metadata's `builtAt`
  moves on every import;
- a **publish** writes which games the library holds (1G1R, the clone list, the covers' host, a
  new item shape); its record's `at` moves when a publish finishes, and does not when the publish
  finds nothing changed.

Both are already read on every browse: the platform metadata for the counts, the publish record
for the published set.

## Decision

1. **A game's `updated_at` is its platform's last import or finished publish, whichever is later;
   its `created_at` is its platform's last import.** Both are on every rom payload, the listing,
   the detail and the hash lookup, taken from the game the catalogue returns (`Game.updatedAt`,
   `IndexCatalogue.stamp`), so no route can show a time that disagrees with the filter.
2. **`updated_after=T` lists the games of the platforms whose time is after T**, and `total` counts
   only those. A platform with no time is listed, because leaving it out could lose its games. It
   combines with `platform_ids` and with a search; the owner's model is not asked a question on a
   changes pass, since it cannot filter by time.
3. **A value that is not a time is refused with 400**, not read as no filter. Argosy runs a full
   pass when its changes pass fails. The time is parsed by hand (`instantParam`), because the client
   sends Java's `Instant.toString()` with up to nine fractional digits.
4. **`order_by=id` is not honoured.** Argosy does not read the order back: it applies each item by
   its own id, so paging needs only a stable order. The changes pass pages in the order every other
   listing uses: platforms by slug, games in index order. Sorting by id across platforms would need
   every platform's ids on every page. The slug order also behaves better when a platform changes
   mid-pass: it keeps its place, or takes its slug's place and repeats a few items. Ordered by time,
   a republished platform would move to the end and the items after its old place would be skipped.
5. **A rating or status (`rom_user`) does not change a game.** A change made on another device
   reaches this one at the next full pass. Counting it would mean listing the changed `rom_user`
   rows on every page and merging them into the platform walk. A device's own unsent change wins
   over the server's in any case (`SyncScope.unsentUserProps`).

## Consequences

- A changes pass after a week with nothing imported or published answers one page: `total: 0`.
  After maintenance re-imports one platform, it pages that platform alone.
- What a listing adds at browse time, outside the import and publish, does not move the time: box
  art found later, LaunchBox descriptions, updates and DLC, the quicker archive a game is listed as
  (ADR-0070), a disc's entries (ADR-0062), and a change to the owner's Rules (ADR-0025) that shows a
  game again. Argosy picks these up at its next full pass, at most 14 days later
  (`FULL_PASS_MAX_AGE`); a manual sync is always a full pass.
- `PublishedReader` answers the record's `at` with its ids, so the time costs no extra read.
- The times are the server's clock and the watermark is the device's. Argosy's hour of overlap
  (`CHANGES_OVERLAP`) covers a skew below an hour.
- Not yet seen on a device: the plugin's side is tested through the route
  (`hosted/test/changes-pass.test.ts`).
- With [ADR-0073](0073-a-lost-platform-is-unlisted-everywhere.md): a lost platform is left out of a
  changes pass as of any page, and the import that brings it back moves its time, so the next changes
  pass returns all of its games. Filtered to it by name, a changes pass gets 503 as any page does.
