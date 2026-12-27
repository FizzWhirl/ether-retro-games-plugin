# ADR-0027: Publish only the items that changed, 25 at a time, and retry locked writes

- **Status:** Accepted
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0027; renumber this one if it lands second.
- **Related:** `hosted/src/intake/publish.ts`, `hosted/src/intake/published-hashes.ts`,
  `hosted/src/intake/items.ts` (`UPSERT_BATCH_ITEMS`, `itemHash`), `hosted/src/host.ts`
  (`withWriteRetry`), [contract.md](../upstream/contract.md) (write gate, upsert transaction),
  [ADR-0024](0024-index-in-the-blob-cache.md), [ADR-0022](0022-parallel-build-with-maintenance.md)

## Context

Measured live on Ether v0.3.16 on 2026-11-21, after a re-import for a new `INGEST_FORMAT`:

- `Publisher.publish` rewrote a platform's **whole** item set whenever `builtAt`, the field set, the
  1G1R selection, the clone list or the id set moved. A re-import moves `builtAt` on every platform, so
  every one of ~186,000 items was upserted again, though almost none had changed.
- It sent them in 1,000-item `kinds.upsert` calls (`MAX_UPSERT_ITEMS`, the host's cap).
  `pluginitems.upsertItemsWithAddedLocked` runs a call in **one SQLite transaction**, and for batches
  of existing items Ether's log showed it holding the writer **1 min 14 s to 4 min 02 s per call**
  (74–242 ms per item). The same batch size had cost ~2 s per call earlier.
- Ether has one writer for the whole database (`internal/store/write_gate.go`): every other write
  queues behind the holder and fails after **10 s** with `database is locked`. Plugin `kv.put` calls
  failed that way, which failed the Build and prepare jobs with HTTP 500; and while the writer was
  held, adapter requests — even the plugin's constant `/api/heartbeat` — took 13–20 s, so the Argosy
  client marked the server unreachable.

Reading the transaction (contract.md, "An upsert call is one transaction"): almost all of its work is
per item — the row upsert, the FTS row's delete and insert, a delete and an insert per indexed field and
per art row. The per-call part (kind lookup, two chunked `IN (…)` lookups, tally updates, one
`COUNT(*)`) is small next to 1,000 of those. So the hold time is batch size × per-item cost, and the
per-item cost is not ours to choose. Why it rose from ~2 ms to 74–242 ms per item was not established
from source; it is treated as a fact of a large, busy store.

## Decision

1. **Publish only what changed.** For each platform, a record of what Ether was last sent for each item
   — external id → `itemHash`, a 53-bit hash (base 36, ~11 characters) of the item's serialisation —
   lives in the **blob cache behind a KV pointer** (`pubhash:v1:<slug>`), like the index (ADR-0024):
   186k entries are several MiB and KV is 50 MiB shared with the catalogue. A publish upserts the items
   whose hash differs or that are new, and deletes the ids that were published (in the publish record
   *or* the hash record) and are no longer wanted. The whole-platform short-circuit stays in front.
   - **The hash mixes in `ITEM_SHAPE`**, so a plugin update that changes the declared field set
     rewrites every item even where our bytes did not move: Ether dropped an undeclared field when the
     item was last written, so its copy differs from ours.
   - **The hash leaves out `index`**, the game's position in the platform's list. One game inserted or
     dropped — by a DAT revision or by 1G1R — moves every later position while changing nothing about
     those games; hashing it would make most revisions a near-full rewrite again. An unchanged item
     keeps the position it was last written with; Ether only sorts by it.
   - **A missing record means "everything changed", never "nothing".** No pointer, a blob the cache's
     sweep evicted, or a document that does not parse all read as no record, and the publish is the
     full one this module always did. The record then written makes the next one cheap.
   - **The first publish after this upgrade** has no record. A platform the short-circuit finds current
     is **seeded** from its desired items (one `cache.put` and one `kv.put`): the short-circuit already
     asserts Ether holds exactly those items. A platform that is not current is published in full once.
     The seed's one blind spot is the short-circuit's own: decoration (covers, descriptions, OpenVGDB)
     that moved since the last real write is not in its fingerprint, so such an item is recorded as
     current and is rewritten only when it next changes. Accepted: it is the same assumption the
     short-circuit already makes on every pass.
2. **Batches of 25** (`UPSERT_BATCH_ITEMS`), for upserts and deletes alike; the host's cap of 1,000
   remains as `MAX_UPSERT_ITEMS`. At the worst measured cost, 25 × 242 ms ≈ **6 s**, under the 10 s a
   queued writer waits; at 74–120 ms it is 2–3 s. 50 would be 12 s at the worst, past the wait. The gate
   is FIFO, so a writer that queued during a batch runs before our next one: no pause is needed between
   batches (and the guest has no timer to pause with).
3. **A publish has a deadline and resumes.** `publish(slug, {deadlineAt})` stops before a call it
   predicts, from the slowest call so far plus a 2 s reserve, would not finish in time — always after
   at least one batch, so it always progresses. The hashes are saved as it stops, when a call fails
   (in `finally`), and every 30 s, so the next attempt skips what was written. A cut-off publish is
   `partial`: nothing is recorded as published, so maintenance phase 1 comes back to it. Maintenance
   gives it its slice (at least the 3 s publish estimate); the Build gives it up to 60 s
   (`BUILD_PUBLISH_MS`) within its call's deadline, then leaves the rest to maintenance.
4. **A plugin write refused as locked is retried at one choke point.** `dispatch` wraps every call's
   host in `withWriteRetry`: `kv.put`, `kv.delete` and `cache.put` that fail with `database is locked`
   or `SQLITE_BUSY` are retried after 250 ms, 1 s and 3 s. A retry starts only if the pause plus a whole
   attempt's possible wait (10 s) still fits before the call's deadline, and **never on a viewer path**,
   whose budget (5 s at most) is shorter than one attempt can block. `kinds.upsert` is not retried there:
   a failed batch is resumed by the next publish instead.

## Consequences

- A re-import that changes no item costs a hash comparison per item and no upserts. A DAT revision
  costs the items it touched.
- A full publish (first publish, evicted record, field-set change) is ~7,400 calls for 186k items
  instead of ~186; each holds the writer for seconds, not minutes, and the total writer time is the
  same per item.
- A publish of a large platform may span several maintenance ticks; progress says
  `N platform(s) part-published, resuming next tick`.
- The hash record is an assertion about Ether's store. Anything that empties the store but keeps the
  plugin's KV would leave items unpublished until they next change; a reinstall clears KV with it, and
  Ether does not expire pushed items (contract.md).

## Unverified live

- The per-batch hold time at 25 items, and that heartbeat latency stays low during a full publish.
- That a locked `kv.put` succeeds on retry once the holder commits.
- The seed path on the live install's already-current platforms.

## Amendment: a host that reports what it wrote (Ether v0.3.17, unreleased) — 2026-11-21

Ether v0.3.17 fixes ether#646 (preview `ebb3a14a`, contract.md "v0.3.17 preview"): an item whose
content hash matches what Ether holds is not rewritten, a call commits in 200-item chunks with the
writer released between them, and `kinds.upsert` answers `{accepted, added, updated, unchanged}`
instead of `{accepted}`. Measured against that source on a quiet 186k-item store: an unchanged item
~0.02 ms, a rewritten one ~0.25 ms, as on v0.3.16's quiet store; the live v0.3.16 cost (74–242 ms) is
the install's, so v0.3.17's live per-item cost is unknown.

1. **Detected from the answer, not a version.** `upsertCounts` reads counts only from an answer that
   carries numeric `updated` and `unchanged`. Until a call answers so — always on v0.3.16 — the publish
   is exactly decision 2 and 3 above: 25-item batches, stopping by the slowest call.
2. **On such a host the batch adapts** (`nextBatchSize`): from each call's time per item Ether
   *rewrote* (`added + updated`; per item sent when it rewrote none), the next batch aims at a 5 s hold
   (`UPSERT_HOLD_TARGET_MS`, half the 10 s a queued writer waits), at most double the last, between
   **25** and **200** (`HOST_CHUNK_ITEMS`). 200 because it is one host chunk: past it a call is several
   holds back to back under the per-kind lock, saving only milliseconds of per-call overhead while
   making each call — and the deadline prediction — several times longer; the host cap of 1,000
   (`MAX_UPSERT_ITEMS`) is not the limit that matters. On a quiet store this reaches 200 in four calls
   (~7,400 calls for a full 186k publish become ~930); at the v0.3.16 live cost it stays at 25. Because
   the call time includes queueing behind other writers, the estimate errs slow, and one slow call
   shrinks the next batch at once.
3. **The deadline is predicted per item there.** `PublishClock.predict(n)` is the slowest per-item cost
   so far × the next batch's length, because a 200-item call after 25-item ones takes eight times as
   long; without a length (v0.3.16) it is the slowest call, as before.
4. **Deletes stay at 25 on every host.** v0.3.17's `deleteItemsLocked` is still one transaction a call.
5. **The plugin's own hash layer stays.** Ether's skip does not make it redundant:
   - Ether's content hash includes `index`; ours leaves it out (decision 1). A DAT revision that
     inserts one game moves every later position, which Ether would rewrite and we do not send.
   - Every call costs Ether, for every item sent, a read of the stored copy and a journal entry
     (`snapshotKindItems`), plus the guest's serialisation and the host's parse and validation,
     changed or not. A no-change republish of 186k items would be ~930 calls doing that; with the
     layer it is none.
   - Migration 10 leaves `content_hash` empty on existing rows, so the first upsert of each item after
     upgrading rewrites it anyway: the layer is what keeps an upgrade from rewriting the store.
6. **Counts reach the operator.** A publish's result carries `reported` (`added`, `updated`,
   `unchanged`, summed); the Build's step text adds "Ether added a, rewrote u, found n already
   current", and maintenance's progress adds "Ether stored s item(s) and found n already current".
   On v0.3.16 both read exactly as before.

### Unverified

- Everything above about v0.3.17 is read in an unreleased preview; the release may differ.
- v0.3.17's per-item cost on the live install, and whether #643's cache sizing brings it near the
  quiet-store figure. The adaptive size is built so that either answer is safe.

## Note, 2026-11-22: re-read at the v0.3.17 tag

Everything the v0.3.17 amendment relies on is in the release (tag `15b186afa`): the
`{accepted, added, updated, unchanged}` answer, 200-item chunks, unchanged items skipped by content
hash, `kinds.delete` still one transaction a call, and the write gate unchanged
([contract](../upstream/contract.md), "Kinds and playback"). The pin moved with
[ADR-0033](0033-adopt-ether-v0.3.17.md). One addition: on v0.3.17 a `kinds.upsert` is a host call with
a 30 s ceiling; a batch of at most `HOST_CHUNK_ITEMS` (200, one chunk) waits at most 10 s for the
writer, so the adaptive sizing stays inside it. The per-item cost on a live v0.3.17 install is still
unmeasured.

## Amendment, 2026-12-25: eight items a call

**The adaptive batch is replaced by a fixed eight** (`UPSERT_BATCH_ITEMS`); deletes stay at 25
(`DELETE_BATCH_ITEMS`). Points 2 and 3 of the v0.3.17 amendment no longer hold: `nextBatchSize`, the 5 s hold target
and the 200-item ceiling are gone, and the deadline is always predicted per item.

Ether now sizes its own transactions: a call's first takes 8 items, and each next one is scaled towards 25 ms
([contract](../upstream/contract.md), "Chunks"). A transaction of two or more new items has a fixed cost of about that,
so in a long call the size falls to one to three items, the dearest there is. A call of exactly eight is one transaction
and is never resized. Measured on Ether v0.4.2-beta.10, one install, the size changing every 100 games of Game Boy
Advance, so each saw the same load:

| Items a call | ms a game, mean | best |
| --- | --- | --- |
| 1 | 35.1 | 24.0 |
| 2 | 34.7 | 17.9 |
| 4 | 12.9 | 10.5 |
| **8** | **9.8** | **7.2** |
| 16 | 13.0 | 10.0 |
| 200 | 22.7 | 20.2 |

One item a call was the cheapest in a Go test of Ether's store alone (5.0 to 6.6 ms, against 6.5 to 7.5 for eight),
but on an install each call also costs the crossing from the plugin and a journal entry.

**With 1G1R off, the clone list is not part of what a platform was published from.** Only 1G1R reads it, and each
list that arrived restarted the publish under way and wrote the platform's record again.

**Requests while it publishes.** Game Boy Advance alone, before and after turn about, two runs each: 17.7 and 17.7 ms a
game written before, 6.7 and 6.8 after. A viewer asked meanwhile, in ms before and after: heartbeat p50 3 and 5, p90 6
and 17; the platform list 160 and 173, 169 and 257; a page of games 51 and 54, 66 and 90; registering a device (a write)
34 and 34, 74 and 92. So the middle request is unchanged and one in ten waits up to 90 ms longer, for about 40% of the
time. No writer hold passed Ether's warning in either.

An Ether whose transactions stop shrinking would make a larger call better again:
[79](../upstream/79-upsert-chunks-shrink-to-one-item.md), filed as [#2032](https://github.com/braedonsaunders/ether/issues/2032).

**The set index is asked a bucket at a time** (`heldNamed`). 1G1R asked names one release after another, 200 between
two looks at the clock and for at least 2 s, so a call could not be kept to its slice. A call now reads whole buckets, answers every waiting release
from each, and stops between two. The work in all is up to 45% more, since each call reads its state back; a call that
overruns holds up everything else in the background job, so the bound is worth it.

**What a cut-off call changed is noted before it is changed** (`pubopen:v1`, `PublishedHashes.changing`). Ether destroys a
call at its deadline or an install and nothing runs after, so hashes saved every 30 s and at a call's end missed what
came between: items left in the library that no record named, items the record said were as before, and a platform put
back during its removal that stayed short of games. The ids of a window are now stored before it is written, one short KV
write a window; those not in a stored hash record are written again. While the note stands, a platform is never
taken as unchanged. A removal writes first what is leaving, and drops the plan and the hashes. Saving the
hashes part-way keeps the ids of the window not yet written. Maintenance takes a standing note as work, whatever the
record says: 1G1R turned on and off again part-way had left games missing under a record that matched. A finished pass is
kept while the note stands, a new plan is stored only once the old cursor is gone, and a removal holds the platform's
claim, so the Build cannot publish it meanwhile.
