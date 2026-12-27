# ADR-0118: A viewer's record is one KV key, and its id is random

- **Status:** Accepted
- **Date:** 2026-12-25
- **Related:** [ADR-0085](0085-saves-are-each-viewers-own.md) (whose records these are),
  [ADR-0022](0022-one-builder-at-a-time.md) (no compare-and-swap), [ADR-0112](0112-what-an-upgrade-keeps-from-v1.md),
  [ADR-0114](0114-limits-follow-the-owners-storage.md)

## Context

Saves, devices and collections kept a record a key and a list of ids in an index key; states, screenshots and
sync sessions kept every record in one key; a save's sync marks, one list a save, were one key too. Ether answers
from up to four instances at once and its KV has no compare-and-swap, so two requests that read, change and write
the same key lose one of the changes, and both are answered 200. An upload lost that way is a save the player
believes is on the server. Two devices syncing together, or Argosy sending a state and a screenshot at the end of
a game, is enough.

Ids were "the highest held plus one". Two uploads at once got the same id. And a deleted save's id went to
the next save, so a device that still remembered it wrote its own game's save over another's.

## Decision

1. **One key a record, and the listing is the index.** `kv.list(prefix)` answers every key a plugin may hold,
   sorted, in one call (contract, "KV"), so a store lists its prefix and writes only the record's own key.
2. **A record's key carries what it is looked up by.** States and screenshots are
   `<prefix><viewer>:<game>:<id>`, so a game's page reads that game's records alone. A sync mark is
   `<viewer>:<save>:<SHA-1 of the device id>`, a sync session `<viewer>:<time>:<id>`, which sorts a viewer's
   by age: two viewers may hold one device id, so the device alone does not say whose a session is. A save stays
   `save:v3:record:<viewer>:<id>`: its key already was one a record, and keeping it keeps every stored save.
3. **An id is random, 1 to 2³¹−1, and held by no record when given out** (`intake/record-keys.ts`): Grout's `int` is 32 bits on a 32-bit
   handheld. An id is checked against every viewer's keys, so it still names one record whoever asks (ADR-0085). Nothing sorts by id any more; records sort by time.
4. **No migration.** States, screenshots and sync sessions move to `state:v4`, `shot:v4` and `sync:v2`, and what
   the old keys hold is not read. Sync marks start again: a device's first sync after the change compares
   hashes and times, as with a new device.

5. **What a record says is in the record.** A save names the device that wrote its current version (`writtenBy`), so
   the save and that device's sync baseline are one write. The device's own mark is a second key; when there is no
   room for it the upload still succeeds, and does not conflict with itself when sent again.
6. **A request notes bytes, and the maintenance job deletes them** (`intake/kept-bytes.ts`). A durable ref is its
   bytes' hash, so "nothing names this, delete it" could delete the bytes of an identical upload being recorded that
   moment. An upload notes what it is about to keep and what it replaced, a delete what it named, and the job deletes
   what is still unnamed ten minutes later. That also frees what two replacements at once, or a call that died, leave.
   When an upload does not fit Ether's quota, what was dropped goes at once, and only then a slot's earlier versions:
   none unless enough can go.
7. **Whoever deletes says so first, and a writer looks after it wrote.** Pruning a slot's versions and deleting noted
   bytes put a *clearing* key, then look at the records afresh, delete, and take the key away. A write of a save, state
   or screenshot, once its record is put, waits until no clearing is under way, then checks its record and its bytes
   and puts back what is gone; an upload is still staged, so its bytes can be kept again. Either the clearing's look came after
   the record, and spares it, or before, and then its key, or what it deleted, is there for the writer to see.
   A clearing looks at its own age before each deletion and stops after 3 s; its key means nothing after 14 s, nor when
   it is dated ahead of the clock. So one that dies holds uploads up for 14 s at most. The usual wait is none. An upload gives up
   16 s after it began, with a 503 and nothing stored, well inside Ether's 30 s.
8. **An upload answered as failed is not there.** What the record held before is put back. A request that is stopped cannot do
   that, so the maintenance job removes records an old note says were about to be written and whose bytes are gone; the
   slot's version before is then the newest again. A state that lost only its thumbnail stays, without it.

A grace period alone was the simpler way. It closes the bytes, but not a version pruned while a device goes
back to it: that is the record, and there would be up to the job's interval of versions past what a slot keeps.

A lock (ADR-0022's one-key-a-writer) was the other way. It makes uploads wait for each other, where a clearing
makes them wait only while something is deleted, which few uploads do.

## Consequences

- The limits on counts are checked against a listing, so two uploads at the limit can pass it by one.
- Two uploads of one new name at the same moment can both be kept as records. The next one replaces the newer.
- More keys: a record of 1,000 states is 1,000 keys of Ether's 10,000, and 256 bytes each against its 50 MiB.
- Deleting a save frees its space at the next maintenance after ten minutes, or when an upload needs it.
- An upload costs a note, a listing and a one-byte read more, and a note's key until the job has run. With no key
  left at all, a replaced save's old bytes cannot be noted and stay.
- Overlapping calls forced 200 times: going back to a slot's oldest version while another upload prunes lost it 111
  times and its bytes 33 times, and deleting a save while the same bytes are uploaded lost them 107 times. Now none.
- Measured with 100 saves, 60 states and 60 screenshots (host calls, before and after): a negotiation of 50 saves
  407 and 157, then 306 and 157 when repeated; a game's saves 206 and 106; uploading a save 417 and 117; a game's
  states 3 and 5. Every state at once (`GET /api/states`) is a read a state, 62 where it was 2; a KV read took
  well under 0.3 ms on the test instance.
