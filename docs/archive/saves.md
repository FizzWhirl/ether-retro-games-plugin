# Saves, devices and sync

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Grout uploads a save when a game closes and downloads the newest one when it
opens. Those files are the operator's own data — they have nothing to do with the
providers this plugin resolves ROMs from — so they are stored on the plugin's
disk, keyed by catalogue item id.

Grout's save surface was six routes answering `501` before this. A client with a
`501` has no save syncing at all, which is a feature it silently lacks rather than
one that fails visibly.

## What is stored

`providers/saves.py`, three tables:

| Table | Holds |
|---|---|
| `device` | what registered, so a save can say which handheld synced it |
| `save` | one row per uploaded file, plus where its bytes live |
| `synced` | `(save, device, when)` — written only after the client confirms |
| `session` | one sync negotiation and what came of it |

Bytes live at `data/save-files/<rom_id>/<name>`, one directory per game. A flat
namespace would let a phone's `game.srm` overwrite a desktop's.

## The routes

| Route | Verb | What it does |
|---|---|---|
| `/api/devices` | POST | register, idempotent on name + platform |
| `/api/devices`, `/api/devices/{id}` | GET | list, or one |
| `/api/saves` | GET | filtered by `rom_id`, `emulator`, `slot`, `device_id` |
| `/api/saves` | POST | multipart `saveFile` upload |
| `/api/saves/{id}` | GET | metadata |
| `/api/saves/{id}` | PUT | replace in place, no new row |
| `/api/saves/{id}/content` | GET | the bytes |
| `/api/saves/{id}/downloaded` | POST | the client confirms it landed |
| `/api/saves/summary` | GET | per-slot counts for one game |
| `/api/sync/negotiate` | POST | the sync plan |
| `/api/sync/sessions/{id}/complete` | POST | record the outcome |

## Two API warts the real client exposed

**The registration response spells the id two ways.** `POST /api/devices` answers
with `device_id`; `GET /api/devices/{id}` answers with `id`. Grout's
`RegisterDevice` decodes **only** `device_id`, so a response without it registers
successfully and yields an empty device — silent and total. Both keys are
returned rather than guessing which caller is right.

**`sync_enabled` is not in the registration response.** Grout decodes only
`device_id`, `name` and `created_at` there, so the flag has to be read from the
detail route. Asserting it on the create response tests a struct the endpoint
never fills.

## Negotiation: where progress can be destroyed

One operation per `(rom_id, file_name)` — the identity a client can state without
knowing our row ids.

| Situation | Action |
|---|---|
| Server has nothing | `upload` |
| Content hashes match | `no_op` — nothing to do regardless of clocks |
| Client's copy is newer | `upload` |
| Server's copy is newer | `download` |
| Different bytes, no clock to order them | **`conflict`** |
| Server has a save the client never mentioned | `download` |

The conflict case is the important one. Two saves whose content differs and whose
timestamps do not order them are reported as a conflict rather than resolved by a
coin flip: silently choosing would overwrite somebody's progress, which is the one
failure a save system must never have. Deciding which side to keep is the client's
call, because only it can ask the user.

An unparseable timestamp is treated as *no timestamp*, not as "now". Returning
`now` for junk would make every comparison claim the client is newer and turn
every sync into an upload.

`mark_synced` runs only when the client confirms — or immediately when
`optimistic` is not `false`. A download that died halfway must not count as
synced, or the next sync skips the retry.

## Verified

Through Grout's own client (`tools/grout-validation`), against a live server:

```
saves and devices
  PASS  device registers
  PASS  device gets an id
  PASS  device detail answers
  PASS  sync is enabled by default
  PASS  platform round-trips
  PASS  registering twice is idempotent
  PASS  save summary answers
  PASS  summary reports a count
  PASS  negotiate answers
  PASS  an unknown save is planned for upload
  PASS  session completes
```

24 unit tests cover the store, the four negotiation outcomes and the conflict
refusal.

## What is not here

- **Screenshots attached to saves.** Grout models one; nothing produces it.
- **Multi-user.** `user_id` is fixed at 1 because `none_lan` has one viewer
  ([ADR-0001](../adr/0001-adapter-authentication-strategy.md)).
- **Save trimming or compression.** Files are stored exactly as uploaded, because
  altering save bytes is how a save stops loading.

## Related

- [romm-api-surface.md](romm-api-surface.md) — the route list this fills in.
- [setup.md](setup.md) — where the store is configured.
- [content-serving.md](content-serving.md) — the other byte path, ROMs.
