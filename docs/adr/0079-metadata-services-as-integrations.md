# ADR-0079: The metadata services as Ether's enrichment integrations

- **Status:** Accepted; amended 2026-12-12 by [ADR-0081](0081-metadata-built-into-the-catalogue.md): a card exists only for a service an install itself contacts; data that ships in the catalogue is always on
- **Date:** 2026-12-11
- **Related:** [audit 2026-12-08](../audits/2026-12-08-plugin-integrations.md),
  [ADR-0078](0078-adopt-ether-v0.3.35.md), [ADR-0027](0027-publish-only-what-changed.md),
  [ADR-0029](0029-box-art-from-github.md), `docs/upstream/contract.md` ("Content integrations")

## Context

Ether lists the services that describe a library under Settings › Integrations › Metadata (TMDB, OMDb,
MDBList), each a card with a switch and a status badge, and since v0.3.30 a plugin can add its own with
`ether.contributes.integrations` (role `enrichment`). The plugin uses three keyless services that only
decorate a game: the LaunchBox Games Database (descriptions, genres, ratings, release dates, images),
OpenVGDB (year and genre by CRC) and the libretro box art. None could be turned off: an owner who did
not want LaunchBox's 110 MB download and 520 MB pass had no way to skip it. The audit recommended
declaring these three and nothing else, once the pin reached v0.3.33 or later.

## Decision

1. **Three `enrichment` entries**, `launchbox`, `openvgdb` and `libretro-art`, on the `platform` kind,
   `defaultEnabled`, with no fields, no logos (none whose licence we checked) and no test routes.
   Nothing leaves `settings.schema.json`. Labels are the services' own names, "LaunchBox", "OpenVGDB" and
   "Libretro"; the description under each says what it supplies. Libretro is capitalised because
   Ether's copy lint refuses a label whose first letter is lower case.
2. **Off means not fetched and not shown** (`hosted/src/sources/integrations.ts`).
   - LaunchBox off: the metadata pass and its restore are skipped; descriptions, genres, ratings and
     images leave published items and the RomM API; the top-rated smart collections answer empty, and
     no media maps or smart lists are built. *Amended 2026-12-12 (ADR-0081, ticket #13):* LaunchBox's
     text, other names and image choices now come with the built catalogue, so there is no pass, store
     or media map, and no install contacts LaunchBox's database. Off hides its images only; its text
     and the smart lists stay, and the switch leaves the publish fingerprint.
   - OpenVGDB off: not downloaded (alone, it is fetched once, when there is none); year and genre leave
     published items. *Amended 2026-12-12 (ADR-0081, ticket #14):* OpenVGDB's year and genre now come
     with the built catalogue and no install contacts it, so its card and switch are gone.
   - Box art off: no listing is asked of GitHub and no cover map built; covers leave published items and
     the RomM API.
   - What was downloaded stays in the cache until Ether evicts it, so turning a service on again shows
     it at once. Search aliases already made from LaunchBox's alternate names stay: they help a search
     find a game and show nothing.
3. **The switches are part of the publish fingerprint.** `decoration(services)` replaces `ART_SOURCE`
   in `Published.art` and maintenance's `Wanted.art`. With every service on it is `ART_SOURCE` itself,
   so an install that never touches a switch republishes nothing. A switch moved republishes every
   platform, and the per-item hash writes only the items whose decoration changed (ADR-0027).
4. **The RomM API reads the switches per request**, from `host.settings`, which Ether caches and
   clears on save.
5. **Status.** Each card's `integration.<key>.status`: LaunchBox `loading` while its pass runs, `ok`
   when it completes, `error` when it throws; OpenVGDB the same around its download and index; box art
   `ok` whenever a listing is fetched. Maintenance seeds LaunchBox's and OpenVGDB's from data that was
   downloaded before the cards existed.

The DAT catalogue is not a `catalog` integration and the Internet Archive account is not an
integration, for the audit's reasons: one catalogue gives the owner nothing to choose, and an account
filed under *Metadata*, with a verdict-only test, would be misplaced.

## Consequences

- An owner can turn each service off from the same page as TMDB, or lock it by environment variable.
- A switch moved costs one republish pass over every platform, writing only the items it changes.
- The box-art badge reads *On* until a listing is next fetched (weekly); LaunchBox's and OpenVGDB's are
  seeded on the first maintenance tick.
- Turning a service off removes what it supplied from items at the next maintenance pass, not at once;
  the RomM API stops answering it at once.
