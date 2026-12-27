---
labels: enhancement
---

> Filed 2026-12-26 as [#2032](https://github.com/braedonsaunders/ether/issues/2032). Checked against `v0.4.2-beta.11`
> (`ce65b53ba`); measured on `v0.4.2-beta.10`.

# pluginitems: new items are written one to three at a time, because a chunk's fixed cost fills its 25 ms target

## What happens

Checked at `v0.4.2-beta.11` (`ce65b53ba`), `internal/pluginitems/upsert_chunk.go`; the sizes are the same at
`v0.4.1`. Related: #646, which split an upsert into chunks.

`kinds.upsert` sizes each write transaction by how long the last one held the writer. The first chunk of
a call takes 8 items (`upsertChunkFirst`), and `nextUpsertChunkSize` scales the next one towards 25 ms
(`upsertChunkTarget`), in proportion to the items in it.

That assumes a transaction's cost is proportional to its items. For new items it is not: a transaction of
two or more has a fixed cost that by itself takes about the whole 25 ms. So 8 items measure over the
target, the next chunk is smaller, it costs nearly as much, and the size falls to 1 to 3 and stays there.
Two or three is the dearest size per item, so a large first publish takes at least twice as long as it
needs to, and the writer is held for more of it.

## Measured

A Go test at `v0.4.2-beta.10`, driving `UpsertItemsWithStats` on a file database, 200 new items in a kind with 6 indexed
fields, by the number of items the caller sends at once. The Mac was busy, so read the ratios.

| Items a call | ms an item, each run |
| --- | --- |
| 200 | 19.4, 15.4, 19.7 |
| 25 | 13.5, 8.5 |
| 16 | 9.5, 10.2 |
| 8 | 7.5, 6.5, 6.9 |
| 4 | 12.2, 8.4, 14.5 |
| 2 | 24.9, 21.4 |
| 1 | 6.6, 5.0, 5.9 |

Eight is one whole chunk of `upsertChunkFirst`, so the resizing never runs. With the chunk fixed at 200
items the same test took about 0.8 ms an item on an empty store.

On a running server (same version, SQLite, macOS), a plugin publishing new items, with the call size
changed every 100 items so that each size saw the same load:

| Items a call | ms an item, mean | best |
| --- | --- | --- |
| 1 | 35.1 | 24.0 |
| 2 | 34.7 | 17.9 |
| 4 | 12.9 | 10.5 |
| 8 | 9.8 | 7.2 |
| 16 | 13.0 | 10.0 |
| 200 | 22.7 | 20.2 |

A kind synced through `/changes` shows it too: 3,868 new items took 104 s in pages of 500 and 49 s in pages
of 8 (one run each). Pages of 8 are no way out there, because a sync stops at 1,000 pages.

One item is cheap in the Go test because `runWriteChunk(ctx, len(chunk) > 1, …)` treats a chunk of one differently. From
reading, the fixed cost is the staged numeric facet batch (`flushNumericFacetBatch`,
`facet_numeric_batch.go`), which runs about a dozen statements whatever the number of items; it was not
profiled.

## Impact

Large first publishes and syncs take at least twice as long as they need to. Sending 8 a call avoids the
resizing, but 200,000 new items are then 25,000 calls, each with its own journal entry.

## Request

Either of these would do:

1. Estimate the fixed and the per-item cost apart, or do not shrink a chunk when the smaller one held the
   writer about as long as the larger. A floor of 8 for chunks holding new items would already help, and
   holds the writer no longer than the first chunk of every call does today.
2. Make the multi-item transaction's fixed cost small, so the proportional rule holds.
