---
labels: enhancement
---

> Filed: [#646](https://github.com/braedonsaunders/ether/issues/646) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`), which is also `main` (`0537672ad`) on that date:
> `internal/pluginitems/store.go`, `pluginitems.go`, `search_sqlite.go`, `sync.go`,
> `internal/plugins/host_kinds.go`, `internal/store/store.go`, `write_gate.go` and `stmt_cache.go` are
> identical at both. Related: #607 (closed, fixed in v0.3.16: the undo snapshot no longer walks the
> kind), #623 (fixed for v0.3.17, not yet public: partial numeric field indexes, which make every
> field write cheaper), and #643 (open: the fixed 64 MiB page cache makes large-library writes read
> cold index pages). No issue covers rewriting items that have not changed, or how long one upsert
> holds the writer.
> **Fixed for v0.3.17: unchanged items skipped by content hash, 200-item chunks, counts from tallies, and `kinds.upsert` answers `{accepted, added, updated, unchanged}`.** Reported 2026-11-20/21 by the maintainer on the issue. Released in **v0.3.17** (tag `15b186afa`, 2026-11-21), re-read at the tag; the issue is closed.

**pluginitems: `kinds.upsert` rewrites every unchanged item in full inside one write transaction, so republishing a large kind holds the SQLite writer for minutes**

## What happens

A pushed `kinds.upsert` batch is written in one transaction that holds Ether's SQLite write gate from
`BEGIN` to `COMMIT`. Nothing in that transaction checks whether an item has changed. An item that is
byte-for-byte the same as the stored one is written again in full: its `plugin_items` row, every
secondary index on that row, its FTS row, every field row in all five field B-trees, and every art
row. So a republish where most items have not changed costs at least as much as publishing them
new, and on a large kind it can cost far more.

The pull-sync path already avoids this: a re-walk skips an item whose `etag` matches the stored one
(`sync.go:278-279`). The push path stores `etag` but never compares it.

A plugin cannot avoid the work either. `kinds.upsert` answers `{accepted: n}` whether the items
were new, changed or identical, and the plugin has no cheap way to read back what Ether stored to
compare against.

## Example

A hosted plugin republished a kind of about 186,000 items in batches of up to 1,000, from a
continuation job. Most items had not changed. Ether's own log showed the write gate held by
`pluginitems.(*Service).upsertItemsWithAddedLocked` for **1m14s, 2m09s, 2m19s, 2m58s and 4m02s** on
successive calls. Earlier batches of the same size, written while the kind was being filled for the
first time, each held it for about 2 s.

While each call held the writer:

- other writers in the process waited on the gate until `writeGateWait` (10 s) and then failed with
  `database is locked (waited 10s for this process's other writer)`. Plugin KV writes failed this
  way;
- unrelated frontend-adapter requests to the same plugin took 13–20 s.

## Where

`internal/pluginitems/store.go`, `upsertItemsWithAddedLocked` (`:399`). Before the transaction, the
parent-level lookup (`lookupLevelsByExternalIDs`, `:1205`) and validation are batched and cheap.
Inside the transaction (`BeginTx` at `:463` to `Commit` at `:698`; the gate is taken in
`stmtConn.BeginTx`, `internal/store/stmt_cache.go`, and released at commit):

**Once per call (batched, indexed: not the problem)**
- `lookupExistingItemsTx` (`:469`, `:1169`): `item_ref IN (…)` in chunks of 250, on the primary key.
  This is not an N+1.
- `lookupExistingTextFieldsTx` (`:508`, `:1299`): the existing items' text fields, chunked the same
  way, on the `plugin_item_fields` primary key (prefix `item_ref`). It runs only when some items
  already exist.
- `applyTallyDeltaTx` and `applyFieldTallyDeltaTx` (`:683`, `:686`): for an unchanged item the `-1`
  from its old fields and the `+1` from its new ones cancel out and are skipped. Only real changes
  write.

**Once per call, and proportional to the kind's size**
- `bumpKindSyncStateTx` (`:692`, `:1390`): `SELECT COUNT(*) FROM plugin_items WHERE plugin_id = ? AND
  kind_key = ?` on every call, a scan of about 186,000 index entries here. This is not where minutes
  go, but it is avoidable.
- When any item is new, `SELECT COUNT(*) FROM plugin_items WHERE plugin_id = ?` (`:483`) for the item
  cap, which is also proportional to size.

**Once per item, always, whether or not it changed** (`:536-681`)
- `INSERT … ON CONFLICT(item_ref) DO UPDATE SET` (`:623`). The `SET` list assigns `parent_ref`,
  `level`, `idx`, `sort_title`, `year`, `released`, `rating` and more, so SQLite updates the 8 of 9
  secondary indexes on `plugin_items` that contain an assigned column (all but `plugin_items_added`),
  even when the values are unchanged.
- `sqliteIndexFTS` (`:649`, `search_sqlite.go:11`): an FTS5 `DELETE` by rowid, which reads and
  re-tokenizes the stored row, and then an `INSERT`.
- `DELETE FROM plugin_item_fields WHERE item_ref = ?` (`:655`) and one `INSERT` per field value
  (`:660`). Each field row is removed from and re-added to the primary key and four secondary indexes
  (`lookup`, `lookup_int`, `lookup_real`, `fold`). At about 15–20 field values per item, that is on
  the order of 150,000–200,000 B-tree operations per 1,000-item batch, at positions spread across
  indexes that hold millions of rows.
- `DELETE FROM plugin_item_art WHERE item_ref = ?` (`:671`), then one `INSERT` per art entry.

### Why it gets slower as the kind grows

No statement in the per-item loop scans the table. Each one is an indexed seek. The cost comes from
two things that multiply:

1. **An unchanged item does about twice the B-tree work of a new one.** A new item only inserts,
   because its `DELETE`s find nothing. An existing item deletes and then reinserts every entry,
   and also has its old fields read. So the earlier fast batches were not only on a smaller table;
   they were also nearly all inserts.
2. **Each B-tree operation gets more expensive as the indexes grow.** The positions are effectively
   random, so once the field indexes, the `plugin_items` indexes and the FTS index together are many
   times the 64 MiB page cache and 256 MiB memory map, most operations read a cold page (#643 found
   the same profile: the field insert spending most of its time in `unixRead`). One transaction
   that dirties that many pages also spills them to the WAL before it commits.

The gap observed (about 2 s against 1–4 min) is bigger than the first factor alone accounts for. So
the second one dominates on a large kind. Raising the cache (#643) and dropping index entries (#623)
make each operation cheaper but do not remove them. The fix that removes them is not rewriting what
has not changed.

## Proposed

Roughly in order of benefit:

1. **Skip unchanged items.** Store a content hash of the canonical, validated item (or reuse `etag`
   when the plugin sets one, as pull sync does) and return it from `lookupExistingItemsTx`. An
   existing item whose hash matches only needs `seen_at`/`missed_walks` touched, or nothing. Its
   `plugin_items` index entries, FTS row, field rows and art rows stay as they are. The host already
   reads every existing item in the batch before the write, for the undo journal
   (`snapshotKindItems`, `internal/plugins/host_kinds.go:259`, outside the writer). It could drop
   unchanged items there, before the backend is called, and journal nothing for them.
2. **When an item has changed, write only what changed.** Diff its field rows and art rows against
   the stored ones (the old text fields are already loaded) and delete or insert only the
   difference. Skip the FTS replace when title, fields text and people text are unchanged. Add a
   `WHERE` to the `DO UPDATE` (or compare in Go first) so that rows whose indexed columns are
   unchanged are not rewritten.
3. **Keep the writer's hold short.** Commit in chunks (for example 100–250 items per transaction,
   each still applying its own tally deltas) so other writers get the gate between chunks rather
   than failing after 10 s. Keep the per-kind lock across the chunks if a batch must look atomic to
   readers of the kind. Replace the `COUNT(*)` in `bumpKindSyncStateTx` with the running count
   (`plugin_item_tally` already has per-level counts, or adjust `plugin_sync_state.items` by the
   number of new items).
4. **Tell the plugin what happened.** Return `{accepted, added, updated, unchanged}` from
   `kinds.upsert` (`UpsertItemsWithAdded` already counts `added`), so a plugin can see that a
   republish was a no-op and stop resending, or slow down when it is not.

1 and 4 together let a plugin republish a large kind it has not changed at little cost. 3 keeps one
large upsert from blocking every other writer for minutes when items have genuinely changed.
