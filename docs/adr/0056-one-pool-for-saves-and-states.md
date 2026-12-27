# ADR-0056: Saves and states share Ether's durable pool, and the plugin sets no size limit of its own

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** [ADR-0055](0055-adopt-what-the-pin-already-holds.md) decision 2 (63 MiB), and the two
  budgets of [ADR-0051](0051-adopt-ether-v0.3.23.md) (384 MiB of saves, 512 MiB of states)
- **Related:** draft [64](../upstream/64-durable-quota.md), `intake/durable.ts`, `intake/saves.ts`,
  `intake/states.ts`

## Context

Since ADR-0055 neither an upload nor a download passes a byte through the plugin, so the plugin has
no reason of its own to limit a file's size. Three limits remain, all Ether's (read at `7b3f6b64b`):

| Limit | Value | Set by |
| --- | --- | --- |
| One upload | 64 MiB by default, up to 512 MiB | The owner, per plugin |
| All durable blobs of a plugin | 1 GiB and 10,000 blobs | A constant in Ether |
| What a route may declare | 512 MiB | A constant in Ether |

What clients send, from Argosy's source (`SavePathRegistry`, `StatePathRegistry`) and the catalogue's
73 platforms: cartridge and memory-card saves (under 16 MiB); zipped save folders for PSP, 3DS, Wii,
PS2 and PS3; and states from RetroArch, PPSSPP, DraStic, melonDS, DuckStation and Dolphin. RetroArch
states for N64, Dreamcast and PSP are about 17, 27 and 40 MB uncompressed by a libretro table. A
Dolphin state and a large PS3 save can pass 63 MiB; no primary figure was found for either, and none
was measured.

The plugin kept two budgets, 384 MiB for saves and 512 MiB for states. They guaranteed saves room,
but a 400 MiB save could never fit, and 128 MiB of the namespace was left to nobody.

## Decision

1. **The per-file limit is Ether's maximum**: 511 MiB for a save, or a state with its thumbnail
   (`MAX_KEPT_BYTES`), with the upload routes at 512 MiB. The plugin never refuses what Ether would
   accept. The limit in force is the owner's upload limit for the plugin in Ether, 64 MiB until
   raised.
2. **One pool, and it is Ether's.** Saves have no budget in the plugin: Ether's quota refuses what
   does not fit, and the plugin answers 507 naming it.
3. **States stop 128 MiB short of the pool** (`STATE_BUDGET_BYTES`, 896 MiB). A state can be made
   again and a save cannot, so states may not crowd saves out. Saves may use whatever states have
   not.
4. **Ether is asked for an owner-set durable quota** ([#891](https://github.com/braedonsaunders/ether/issues/891), draft 64). Until then 1 GiB is the ceiling
   whatever the plugin does.

## Consequences

- With states under 896 MiB and saves over 128 MiB, Ether's quota can still refuse a state before
  its budget does. Both refusals are 507 and leave what is stored.
- **A replacement needs room beside the old copy**: the new blob is stored before the old is
  dropped, so neither is lost if the write fails. At a full pool, a save is replaced only after
  something is deleted. The old budgets counted the difference.
- Ether charges identical bytes once, which the plugin's old sums did not know.
- An owner who wants files over 64 MiB raises the plugin's upload limit in Ether. Nothing in the
  plugin's settings does it.

## Addendum, 2026-11-28 (code review)

- A state whose thumbnail Ether refuses is dropped again, so a refusal leaves nothing behind
  (`intake/states.ts`).
- The 507 names both of Ether's limits, 1 GiB and 10,000 files, since one refusal covers both
  (`durableRefusal`, `intake/durable.ts`).

## Amendment, 2026-12-13 ([ADR-0085](0085-saves-are-each-viewers-own.md))

Saves and states are each viewer's own. The pool, the state budget and `MAX_STATES` stay the
plugin's: every viewer's states count against them, and one viewer can fill what another needed.

## Addendum, 2026-12-23: screenshots join the pool

Screenshots are durable too ([ADR-0113](0113-a-slot-keeps-its-earlier-saves.md)) and may take 128 MiB, so states
now stop at 768 MiB. The 128 MiB only saves can take is unchanged. Since
[ADR-0114](0114-limits-follow-the-owners-storage.md) these are shares of the quota the owner set.
