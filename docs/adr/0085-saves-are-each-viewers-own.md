# ADR-0085: Saves, states, sync marks, collections and play data are each viewer's own

- **Status:** Accepted
- **Date:** 2026-12-13
- **Amends:** [ADR-0056](0056-one-pool-for-saves-and-states.md) (the state budget is counted across
  viewers), [ADR-0083](0083-pair-through-ether.md) (devices were a viewer's; their saves were not)
- **Related:** `intake/viewer.ts`, `intake/saves.ts`, `intake/states.ts`, `intake/keepsakes.ts`,
  `intake/user-collections.ts`, `intake/devices.ts`, `routes/romm.ts`; `docs/upstream/contract.md`
  ("The viewer a request carries")

## Context

Since ADR-0083 the RomM adapter needs an Ether token, and every signed-in request reaches the plugin
with the `X-Ether-Viewer` Ether resolved from it. Devices were filed under that viewer, but every save,
state, sync mark and user collection was still filed under one RomM user (`SAVE_USER_ID = 1`). Two
people on one install saw, overwrote and deleted each other's saves, and a device negotiated against
another person's save of the same game and file name.

What clients read, at the pins in `compat/clients.json`:

- **Grout** reads only `username` from `/api/users/me`, to show it in settings (`romm/auth.go`,
  `CurrentUser`). It decodes `user_id` on saves, sync sessions and collections and compares it with
  nothing.
- **Argosy** keys its accounts on `/api/users/me`'s `id` (`RomMAccountRepository`, `rommUserId`):
  saves, queued work and its account-scoped settings are filed under it, and a changed id is a new
  account (`SyncPreferencesRepository.setRomMCredentials` drops the device id). It decodes `user_id`
  on saves and states and compares it with nothing.

## Decision

1. **A viewer's RomM user id is Ether's viewer id.** `X-Ether-Viewer` is the viewer's numeric id
   (contract); `/api/users/me` answers it as `id`, with Ether's name for the viewer as `username`
   (`X-Ether-Viewer-Name`, `"ether"` when absent). Every payload's `user_id` is the asking viewer's. It
   is stable, and two viewers never share one, so Argosy keeps two people on one device as two accounts.
2. **Records are filed under their viewer.** A store is one viewer's (`SaveStore`, `StateStore`,
   `CollectionStore`, and `DeviceStore`'s sync marks): it lists, reads, replaces and deletes only that
   viewer's records, and another viewer's id answers RomM's not-found, as a device does. Keys:
   `save:v3:index:<viewer>`, `save:v3:record:<viewer>:<id>`, `save:v3:synced:<viewer>:<saveId>`,
   `state:v3:index:<viewer>`, `collection:v2:index:<viewer>`, `collection:v2:record:<viewer>:<id>`. The
   old single-user keys are not read (no backward compatibility before v1); the test instance's were
   deleted by hand. (The index keys and the rule for new ids below were replaced by
   [ADR-0118](0118-a-record-is-one-key.md).)
3. **Ids are one namespace across viewers**: a new id is one past the highest any viewer holds, read
   from every viewer's index, so an id names one record whoever asks.
4. **A request with no viewer is refused** (401) on every save, state, sync and own-collection route,
   before any store is opened (amended below: one rule, `Context.viewer`).
5. **Durable bytes are shared, records are not.** A durable ref is the bytes' SHA-256, so two viewers'
   identical saves (or a save and a state) are one blob. A blob is deleted only when no save, state or
   thumbnail of **any** viewer names it (`intake/keepsakes.ts`, `namedByAnyone`), so one viewer's delete
   never removes bytes another still holds.
6. **The quotas stay the plugin's, shared by every viewer**: Ether's durable quota (1 GiB until the
   owner raises it) and the plugin's state budget and count (`STATE_BUDGET_BYTES`, `MAX_STATES`), which
   now sum every viewer's states. `MAX_COLLECTIONS` is per viewer.

## Consequences

- Existing saves, states, marks and collections are left behind on upgrade: a device uploads its saves
  again at its next sync, and Argosy rebuilds its favourites. Their durable blobs stay charged until
  deleted by hand on the test instance; no install outside it exists before v1.
- A delete or replacement reads every viewer's save and state records to decide whether a blob is
  still named. That is a few hundred KV reads at most, only on a delete.
- One viewer can fill the shared durable quota or state budget and refuse another's upload. No
  per-viewer quota exists in Ether to divide it by.
- Gallery screenshots, a game's rating and status, and play sessions were left shared by this
  decision; the amendment below moved them to their viewer.

## Amendment (2026-12-13): play data and screenshots are the viewer's too

Each thing the RomM adapter keeps was sorted by whom it belongs to. **A person's**: what RomM keeps per
user in `rom_user` (rating, difficulty, completion, status, backlogged, now playing, hidden, last
played, `pinned_media`; RomM's `notes` are not served here), play sessions, "now playing" and gallery
screenshots. **The game's**: catalogue metadata, artwork from its sources, and the ready-made smart and
themed collections, which are built from the catalogue for the whole library.

1. **Filed under their viewer, as saves are.** Keys: `romuser:v3:<viewer>:<rom>`,
   `play:v2:<viewer>:<device>`, `activity:v2:<viewer>:<device>`, `shot:v2:index:<viewer>`,
   `shot:v2:data:<viewer>:<id>`. Another viewer's game answers RomM's empty `rom_user`; another
   viewer's play session or screenshot id answers RomM's not-found. A play or a state upload moves
   only the uploader's `rom_user`. The old keys (`romuser:v2:*`, `play:v1:*`, `activity:v1:*`,
   `shot:v1:*`) are not read and were deleted by hand on the test instance.
2. **A play session's id hashes the viewer** with RomM's key (device, game, start), so two viewers'
   plays on no device are two sessions. A screenshot's id is one past the highest any viewer holds.
3. **"Now playing" is listed for every viewer**, as RomM's `get_all_activity` answers every user's
   (`endpoints/activity.py` at `f3ea3e498`). Each entry carries its player's `user_id` and the name
   Ether gave them; only the player heartbeats or clears their own device's entry.
4. **No viewer, no answer**: `PUT /api/roms/{id}/props`, `/api/play-sessions`, `/api/activity` and
   `/api/screenshots` are refused (401) without one, like the save routes. A game listing or detail
   without one is not refused: it answers the empty `rom_user` and no screenshots.
5. **Limits stay the plugin's**: the screenshot budget (6 MiB) and count (500) sum every viewer's,
   since they guard the one KV store every viewer shares. Screenshot bytes are per record in KV, not
   durable blobs, so no reference check across viewers is needed to delete one.

What clients read is unchanged: Argosy applies the `rom_user` it is served and totals play time from
`GET /api/play-sessions`, both now the signed-in viewer's; Grout reads neither.

## Amendment (2026-12-13): one rule for the viewer, and refusals that name no figure

From the security review of this ADR's change.

1. **The viewer is resolved once per request** into the route context (`Context.signedIn`, a `Viewer`
   or null, `intake/viewer.ts`), and every store takes a `Viewer`, never a string, so no store can be
   opened for nobody. **Reading `Context.viewer` is the one rule that refuses a request with none**:
   it throws `NoViewer`, which `dispatch` answers 401. The list of routes that needed a viewer
   (`keptForAViewer`) and each store's own empty-viewer check are gone; the list had missed the device
   routes, which a request with no viewer reached with an empty answer. What is the library's (`/api/roms`,
   a game's detail, `/api/platforms`, `/api/collections/smart`, `/api/users/me`) reads `signedIn` and
   answers anyone, with a viewer's own marks only when there is one. Point 4 above and the
   amendment's point 4 hold, enforced this way.
2. **A refusal for a shared limit names no figure.** The state and screenshot counts and budgets stay
   the plugin's, summed over every viewer (point 6 above, the amendment's point 5), but their 507 says
   only that the shared limit is reached: "holds N" or "used N bytes" told one viewer how much the
   others keep. The screenshot refusal for Ether's store being near its quota logs its figures to the
   plugin log for the owner instead.
