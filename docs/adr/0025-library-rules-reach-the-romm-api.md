# ADR-0025: The owner's library Rules reach the RomM API, through `kinds.visible`

- **Status:** Accepted
- **Date:** 2026-11-21
- **Amends:** [ADR-0019](0019-adopt-ether-v0.3.16.md) (its consequence "Library Rules still do not reach
  Grout")
- **Related:** `hosted/src/visibility.ts`, `hosted/src/index-catalogue.ts`, `hosted/src/plugin.ts`
  (`dispatch`, `catalogueInUse`), [upstream/contract.md](../upstream/contract.md#frontend-adapter),
  ether#615

## Context

An owner curates the plugin's library in Ether with Rules (hide a platform, a region, a genre, a
game), and a viewer can have limits of their own (a content rating, blocked genres). Until Ether
v0.3.16 a plugin's frontend adapter had no way to learn either, so the RomM API answered from the
plugin's own index: a Rule hid a game in Ether's console and nowhere else, and Grout listed, opened
and downloaded it. Ether's stream URLs do not close the gap: `frontend.streamURL` checks the library,
not its Rules (contract).

v0.3.16 adds two host calls for adapters (ether#615), read at the tag and recorded in the contract:

- `kinds.visible(kind, ids)`: which of up to 500 external ids the requesting viewer may see. 15 units.
  **An id Ether's item store does not hold is never in the answer.**
- `kinds.browse(kind, query)`: one page of Ether's own browse or search, with the same Rules. 20 units.

Both work only on a `/ether/v1/frontend/…` call that carries `X-Ether-Viewer`, which Ether's proxy
sets on every adapter request; everything else is refused.

Three facts about this plugin decide how they can be used:

1. **The RomM API serves more than Ether holds.** The index keeps every record. Publish writes only
   1G1R's selection to Ether, and a 1G1R variant stays resolvable by id on purpose. A platform whose
   publish never finished is served from the index whole, with no published record
   (`publishedRecord` answers `null`). So "absent from `kinds.visible`" is "hidden by a Rule" only
   for an id the platform's published record lists.
2. **Grout pages by offset and stops at a short page.** `cache/populate.go` (Grout `v5.4.1.0`,
   `1484116313`) asks for 250 at a time, advances by the number of items it got, and stops when a
   page has fewer than 250 or it has as many as the first page's `total`. A page that shrank after
   filtering would end a platform's sync early.
3. **Grout deletes what `/api/roms/identifiers` and `/api/platforms/identifiers` leave out**
   (`PurgeDeletedGames`, `PurgeDeletedPlatforms`). `updated_after` is not honoured here, so every sync
   re-reads every page as well.

## Decision

**Take the hidden games out of the published set the catalogue already subtracts, once per viewer
and platform, with `kinds.visible`.**

- `IndexCatalogue` already works from each platform's published set: counts, pages, searches and the
  identifiers list are all "the index, minus what publish left out". For a request with a viewer on a
  host that has `kinds.visible`, that set is now also minus what the viewer may not see. Every
  listing route then agrees with the Rules without knowing about them, and **pages stay full and
  totals exact**, because the walk that skips 1G1R variants (`collect`) skips hidden games the same
  way. Offsets are positions among the visible games.
- **Hidden means "published and not visible".** A platform with no published record is left alone,
  and so is a 1G1R variant asked for by id: Ether holds nothing to apply a Rule to.
- **A single game is checked with one call.** `/api/roms/{id}`, its content and `/api/roms/by-hash`
  answer 404 for a hidden game, as RomM does for a ROM it does not have. One `kinds.visible` of one id;
  only when Ether leaves it out is the platform's published record read, to tell hidden from
  unpublished.
- **A platform whose every game is hidden leaves `/api/platforms` and the platform identifiers**, so
  a Rule on the platform field hides a console on the device. Asked for by `platform_id`, it still
  resolves and pages as empty (`total: 0`): resolving an id reads the slugs without the Rules
  (`Catalogue.slugs`), so a one-platform page does not pay for a pass over every platform.
- **One pass per viewer and platform, remembered for a minute.** A platform's published ids are asked
  in batches of 500 and the hidden ones kept in module state, keyed by viewer and platform and
  fingerprinted by the published set (length, first and last id). Grout's sync reads the platform
  list, then every page, then the identifiers; it pays for one pass, not one per request. A Rule the
  owner changes reaches the device within a minute. Another pool instance, or a restarted one, starts
  empty and pays the pass again.
- **Bounded by the request's own deadline.** Asking stops at half the time left (from
  `X-Ether-Deadline`, as every route's budget is read) and never runs past ten seconds. What was not
  asked counts as visible for that request, and the pass resumes where it stopped on the next one.
- **When Ether cannot be asked, the routes answer as before.** No viewer header, no `kinds.visible`
  (a host before v0.3.16, or the test host without Rules), a refused call or a failed one: the request
  stops asking after the first failure and serves the unfiltered view. Failing closed would serve an
  empty library, and an empty identifiers list is how Grout is told to delete a device's games.
- **Not filtered:** saves, devices, sync sessions and firmware. A save is the viewer's own data, not
  the library's, and hiding it would make a sync read it as deleted.
- **`kinds.browse` is not used.** It pages by Ether's keyset cursor in Ether's sort order, cannot jump
  to an offset, counts at most 25,001 under a Rule, and gives no count at all to a viewer with a
  content filter, so it cannot answer RomM's `offset`/`total` paging. Its search is Ether's, not the
  title-substring search the API documents.

## Consequences

- **A Rule in Ether reaches Grout**: hidden games leave listings, searches, counts and identifiers
  (so the next sync purges them from the device), and are a 404 by id, by hash and for content.
- **Cost scales with what is listed, not with what is hidden.** A listing that spans every platform
  (`/api/platforms`, the identifiers, an unfiltered `/api/roms`) asks about every published id: one
  call per 500 games, so a 40,000-game library is about 80 calls and 1,200 units, once a minute per
  viewer and instance. A one-platform page asks about that platform only. Not measured live: the
  per-call time on a real library, and whether a pool instance keeps module state between calls as
  long as assumed. The ten-second cap is what bounds a cold pass that turns out slower.
- **Rules lag by up to a minute** on listings. A single game is asked about directly, so one the owner
  just hid is a 404 at once; one just unhidden can stay a 404 until the memo expires. A pass cut short
  by the deadline leaves the unchecked rest visible until it completes.
- **Only published games can be hidden.** A platform whose publish has not finished is served whole
  whatever the Rules say; it is also absent from Ether's console, so the two still agree on what Ether
  shows.
- `MemoryHost` emulates `kinds.visible` when given `rules`, including the 500-id cap, the refusal
  without a viewer, and "only ids the store holds"; without `rules` it is a host before v0.3.16.

## Note, 2026-11-22: five minutes, not one

Measured on a live 186,000-game library: a pass over every platform is about 2,100 database queries
and 2.2 s of a `/api/platforms` answer, and each of the pool's instances keeps its own memo. At one
minute a browsing client paid that on most requests after a short pause, so the memo
(`VISIBILITY_MEMO_MS`) is now five minutes. Listings lag a Rule by up to five minutes; a single game
is still asked about directly, so a game just hidden is refused at once.

Each instance still kept its own memo, and Ether lends the longest-idle instance, so a client's
requests rotate through the pool and every instance paid its own pass. A finished pass is now also
written to one KV record per viewer (`vis:v1:<viewer>`) after the request has answered, and another
instance reuses it while it is fresh and was taken over the same published set. Only passes that
hide at most 2,000 games are shared, and only by a request with 11 s left for a contended write.
Measured live: the first platform list after an install went from 2.4 s to 0.05 s.
