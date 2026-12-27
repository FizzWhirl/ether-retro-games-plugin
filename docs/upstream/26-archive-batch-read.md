---
labels: enhancement
---

**Filed as [#552](https://github.com/braedonsaunders/ether/issues/552).**

**One `archive.open` call per member, at ~200 ms each, is now the whole cost of reading a dump.**
#530 removed the per-call directory parse, and it worked — per-member cost is now flat rather than
growing with position. What is left is the round trip itself: **~200 ms to fetch a member that
averages 37 KiB**, which is per-call overhead, not payload. A 42,919-member dump is therefore
~2.4 hours of round trips.

#530's closing comment asked for exactly this measurement, so here it is.

## Measured

Ether **v0.3.14** (`bb/0-3-14-w5-archive-extract-548`, tip `b85cfa7`), hosted plugin, one dump
read to completion in slices. `nextMember` is the plugin's own resume cursor, so each row is the
real elapsed time of one call and how many members it read:

```
c128, 417 members, 1.4 MiB ZIP, blob already in the host cache

members               elapsed    ms/member
0   ->  49           10,000 ms      204
49  -> 102           10,316 ms      195
102 -> 160           11,153 ms      192
160 -> 221           11,447 ms      188
221 -> 287           14,106 ms      214
287 -> 353           12,551 ms      190
```

**Flat.** That is #530 working: the parse is not repeated, so cost no longer grows with position,
and the earlier quadratic reading is gone.

Member sizes, from the dumps themselves:

| dump | members | mean member | p90 member |
|---|---|---|---|
| `c128` | 417 | 34.4 KiB | 37.9 KiB |
| `3ds` | 5,760 | 38.2 KiB | 41.0 KiB |
| `amiga` | 42,919 | 37.2 KiB | 40.4 KiB |

So ~200 ms buys ~37 KiB from a **cached local blob** — roughly 185 KiB/s, which is not a
throughput figure. It is the cost of one round trip: the guest call, `CacheOpen` and its ownership
check, a fresh `archiveIOBudget` and deadline-aware reader, the inflate to the member, and the
result crossing back (base64, since the guest has no `Uint8Array`). Guest-side JSON parsing of that
37 KiB is well under a millisecond, and the plugin reads each member with a single range read, so
nothing on the plugin side accounts for it.

Extrapolated to the dumps this matters for:

| dump | members | at 200 ms/member |
|---|---|---|
| `ps2` | 7,303 | ~24 min |
| `ps3` | 26,102 | ~1.5 h |
| `amiga` | 42,919 | **~2.4 h** |

That is per dump, and a full build is 25 dumps.

## What is being asked for

The batch call that #530 deliberately left out — the closing comment called it `archive.read`:

```go
// one call, total returned bytes bounded the same way a single read is
archive.read(blob, []struct{ Member int; Offset, Length int64 })
    -> []struct{ Index int; Body []byte }
```

or an opaque session:

```go
handle := archive.session(blob)     // holds the parsed index and an inflater
defer archive.close(handle)
archive.readSession(handle, member, offset, length)
```

Either removes the per-member round trip. A batch of 1 MiB is ~28 members of 37 KiB, so:

| dump | calls today | calls batched at 1 MiB | at 200 ms/call |
|---|---|---|---|
| `ps3` | 26,102 | ~932 | ~3 min |
| `amiga` | 42,919 | ~1,533 | **~5 min** |

The constraints that made caching deliberate should survive: a fresh byte grant and a fresh
deadline-cancellable reader per call, no handle the guest may keep across calls, and the same
1 MiB-per-call result ceiling — a batch simply returns several small members under that ceiling
instead of one.

## Why it matters to this plugin

The dump ingest is a forward pass over every member of every platform dump; that is what a
catalogue *is*. The plugin already slices and resumes so no single call overruns, and every
platform has a cursor, so the work is safe — it is just dominated by round trips. Nothing here is
blocked on it: 25 dumps finish today, over hours. The ask is to turn hours into minutes.

Not a duplicate of #530: that issue's per-call directory parse is fixed and verified above. This
is only the leftover round-trip cost that its own closing comment asked to hear about.
