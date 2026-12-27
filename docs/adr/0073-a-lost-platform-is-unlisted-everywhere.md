# ADR-0073: A platform whose games cannot be read is unlisted everywhere, and the delete list waits for it

- **Status:** Accepted
- **Date:** 2026-12-05
- **Amends:** [ADR-0028](0028-temporaries-namespace.md), section 3 (how a lost index answers)
- **Related:** `hosted/src/index-catalogue.ts` (`isLost`, `unavailable`, `platforms`, `page`),
  `hosted/src/romm/routes.ts` (`romIdentifiers`, `platform`), `hosted/src/catalogue.ts`
  (`Catalogue.unavailable`), `hosted/test/cache-namespaces.test.ts` ("a platform whose games cannot
  be read, across the three routes"), [client-landscape.md](../client-landscape.md) ("Deleting what
  the server no longer lists")

## Context

On 2026-12-05 the test instance's disk filled. Ether evicted the plugin's index blobs, 67 of 73
platforms were marked lost (`idx:v1:<slug>:lost`), and every re-import failed with "no space left on
device", which leaves the lost mark in place. The three routes a client syncs from then disagreed:

- `GET /api/platforms` reported each platform's old `rom_count` (GBA 2,070), from the platform metas;
- `GET /api/roms`, filtered or not, answered `total: 0`, because a lost platform is left out of pages;
- `GET /api/roms/identifiers` answered 110,605 ids, from the published records, which survive.

Argosy showed every system and no games, and was handed a delete list of ids it could never list.

ADR-0028 chose that shape on the reading that "Argosy treats a short page as the end, deletes nothing
on it, and reconciles deletions only from `/api/roms/identifiers`". Read again at Argosy 3.3.0
(client-landscape.md), that is not so. A full pass marks every row of each **listed** platform dirty,
pages the platform, and then removes the rows it did not see unless `/api/roms/identifiers` lists
them (`reconcileOrphans`); a row with a downloaded file is kept but cut from the server, its save sync
dropped (`preserveOrphanedGame`). Only a failed page fetch for that platform skips this. So the
published ids in the delete list were the one thing keeping Argosy from clearing a lost platform, and
they did it by disagreeing with the listing.

## Decision

The lost mark is the one notion of "these games cannot be read now" (`IndexCatalogue.isLost`, one KV
read per platform; a successful import is the only thing that clears it). Every route answers from it:

| Route | While a platform is lost |
|---|---|
| `GET /api/platforms`, `/api/platforms/identifiers` | The platform is left out. |
| `GET /api/platforms/{id}` of that platform | 503 (`CatalogueUnavailable`), not 404. |
| `GET /api/roms` with no platform filter, or a search across all | 200, the platform's games left out of `items` and `total` (as ADR-0028). |
| `GET /api/roms` filtered to it (`platform_ids`, `platform_id`, `platform_slug`), alone or with others | 503. |
| `GET /api/roms/{id}` and the content routes for its games | 503 (as ADR-0028). |
| `GET /api/roms/identifiers` | 503 while **any** platform is lost, its body naming them. |

The 503 body is ADR-0028's: `{detail, platforms, retry_after_seconds}`, and the router marks the named
platforms wanted so maintenance imports them first.

**Left out, not listed at 0.** Argosy syncs every listed platform. One listed at `rom_count: 0` is
paged, answers empty, and its unseen rows are removed unless the delete list names them, which it may
not, since nothing can list them. One left out is not synced at all: its rows on the device stay as
they were, downloaded games playable. Asked for by id (`doSyncPlatform`), the platform answers 503 and
Argosy records a failed sync with nothing deleted. What Grout 5.4.1.0 does with a platform at 0 or
one missing was not read (its source was not at hand); it calls `/api/platforms` and
`/api/roms/identifiers` (`romm/endpoints.go`, archive/romm-api-surface.md), and is to be checked
before this is seen on a device.

**The delete list answers 503, not the published ids.** The published ids would keep Argosy from
deleting, but only by naming games the listing cannot return, which is the disagreement being fixed.
A partial list (every readable platform's ids) is a delete instruction for the lost platform's games.
On a failed identifiers call Argosy withholds the library-wide reconciliation (`missingServerRoms`:
"rom identifiers unavailable; withholding"), and with the lost platform unlisted its per-platform
reconciliation never runs, so a rebuild deletes nothing.

## Consequences

- A transient loss (an eviction, a rebuild, a full disk) removes nothing from an Argosy device. The
  platform's games are not offered and cannot be downloaded until it is imported again; downloaded ones
  play from the device as before.
- While any platform is lost, Argosy reconciles no deletion from the delete list, for any platform. A
  game truly removed from a healthy platform lingers on the device until the lost platform is back. A
  full pass still removes rows of a healthy platform that its own pages did not return (Argosy falls
  back to "pass evidence"), which is correct for a platform paged whole; the one loss is that a row
  Argosy failed to store during the pass is no longer saved by the list naming it.
- A blob evicted and not yet noticed is still listed until a read notices it (maintenance's probe each
  tick, or the read itself during a page, which marks it and answers again without it). In that window
  the delete list still names its ids, which is the safe direction.
- On the 2026-12-05 state, with 67 platforms lost, the listing shows the six that can be read and the
  delete list answers 503 until all 67 are back.
- Not yet seen on a real install or a device.

## Amendment, 2026-12-25: a platform put back after a cut-off removal

A platform left out in the settings and put back before its games had all left Ether has a publish record that says
only what was leaving. It read as a platform that published nothing, so `/api/roms/identifiers` told a device to
delete all of it until it was written again (14 minutes for Amiga, live). `isLost` now answers for it too, and the
table above holds until that publish ends. Listing its whole index instead was tried and dropped: a game a Rule hides
showed, since Ether cannot be asked about a game it no longer holds.

## Amendment, 2026-12-27: a platform not yet published

A platform imported and never published was listed from its whole index. On a clean install of 1.0.0 that put 329,474
games on 45 platforms half an hour into the build, 91,742 of them for the Commodore 64, where the settings leave
about 13,000: a device that synced then got every hack, demo and cracked copy, and lost them at a later sync.
`isLost` now answers for it, and the table above holds until its first publish ends. So a platform reaches a device
only with the games it will keep.

- The delete list answers 503 during a first build, and while a platform added by a later version waits for its first
  publish. Leaving such a platform out of the list instead would tell a device to delete it when only the record is
  missing, which was seen live. Argosy and Grout both skip their clean-up on a failed list.
- A record that cannot be *read* is not a missing one: that platform is still listed whole.
- A lookup by checksum answers no game of such a platform, and a series names none.
- **A Build finishes a platform's first publish before it imports the next** (`firstPublishDue`, `routes/jobs.ts`), where
  it published for 60 s and left the rest to maintenance (ADR-0027). On that install PlayStation, imported fifth, was
  finished 33 minutes in, and with four platforms chosen the Build ended with PlayStation on no device. A publish Ether
  refuses is still left to maintenance, and the Build's last line then says which platforms are still being added.
- The Game catalogue page and the job's progress count a platform as ready once it is published.
