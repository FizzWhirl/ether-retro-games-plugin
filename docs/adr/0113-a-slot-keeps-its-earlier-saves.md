# ADR-0113: A slot keeps its earlier saves, and screenshots are durable

- **Status:** Accepted
- **Date:** 2026-12-23
- **Related:** [ADR-0056](0056-one-pool-for-saves-and-states.md) (the shared 1 GiB), [ADR-0085](0085-saves-are-each-viewers-own.md) (each viewer's own), [ADR-0051](0051-adopt-ether-v0.3.23.md) (durable bytes)

## Context

An audit of Argosy 3.11.0 (`a92d170c1`) against the plugin looked for what the client can do and the
plugin did not support. Argosy's RomM client is the same as in 3.8.0; the gaps were older.

- **Earlier saves.** RomM keeps every upload to a named slot as a save of its own, and Argosy's save screen
  lists them to go back to (`GetUnifiedSavesUseCase`). Its autosave slot asks the server to keep ten
  (`autocleanup=true&autocleanup_limit=10`). The plugin overwrote the slot, so one bad save lost the good one.
- **Screenshots.** They were in the KV store, 1 MiB each and 6 MiB in all. A full-screen PNG is often larger, and was
  refused for good.

## Decision

1. **An upload to a named slot is a new version**, with RomM's time tag in its name. A save without a slot is
   replaced, as before.
2. **Ten versions a slot, at most.** A smaller `autocleanup_limit` is obeyed. RomM keeps all of them when not asked to
   prune, but here everyone shares 1 GiB. The count is per game, slot, emulator and file extension, so two
   emulators do not push each other's out.
3. **The same bytes are not kept twice.** The newest version sent again changes nothing. An older version sent
   again, which is how going back to one arrives, becomes the newest.
4. **Earlier versions never cost a new save.** When Ether's storage is full, the oldest superseded versions are
   dropped and the save is tried once more. A slot's newest save is never dropped.
5. **A device is compared by the newest version it synced**, so a device that is some versions behind downloads
   the newest rather than meeting a conflict.
6. **Screenshots are durable** like states: 32 MiB each, 128 MiB in all, out of the states' share.

## Consequences

- A game with ten 32 MiB memory cards holds 320 MiB. States then have less than their budget, and Ether refuses
  one with a 507; saves make their own room.
- Screenshots stored before this are not carried over (nothing is, before v1).
- **Not adopted from the audit:** updates and DLC in Argosy need a ZIP the server builds
  ([ADR-0042](0042-updates-and-dlc-as-extras.md)); RomM 5.5's save channels and snapshots are a second sync system beside the
  negotiated one both clients already use; music, streaming and remote installs have nothing to serve or
  need a WebSocket Ether cannot answer.
