# Setup: how the catalogue fills itself

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

A client cannot browse a catalogue that does not exist yet. The DATs have to be fetched, parsed
and indexed somewhere, and the plugin is hosted — it has no daemon, no database file and no
environment variables. Everything it knows lives in Ether's KV store, and the only way it runs is
when Ether calls a route.

That single constraint decides the whole design.

## Adding the add-on is the only step

`manifest.json` declares one required setup step:

```json
"setup": {
  "steps": [
    {
      "key": "catalogue",
      "label": "Build the catalogue",
      "hint": "Downloads the trusted DATs, ingests them and reports how many games a provider can supply.",
      "test": "/ether/v1/setup/catalogue/test",
      "required": true
    }
  ]
}
```

Nothing in it needs an answer. There is no path to type, no credential to paste and no checkbox:
the operator presses **Save and test**, the step passes, and the library appears.

## Why that step does no network work

Ether gives a setup test a **hard 20-second context**. Verified in source at the pinned tag:
`Manager.TestSetupStep` wraps the call in `context.WithTimeout(ctx, 20*time.Second)`
(`internal/plugins/setup.go`). The promoted deadline that `/ether/job/` gets does **not** apply —
the timeout is set explicitly and wins. A hosted guest is also destroyed the moment the call
returns, so there is no goroutine to leave the work running in.

Tried twice on a real install, and both were killed:

| What the step did | Result |
| --- | --- |
| 18 s of the real build | `The plugin did not answer` |
| 12 s, declining any unit too big to finish | `The plugin did not answer` |

A budget decides *which* unit starts, not how long one `fetchToCache` takes. So the step reads the
ingest status from KV and returns in about a millisecond. A required step that times out hides the
library behind [`SetupBlockers`][blockers] with no explanation and no way forward, which is a far
worse outcome than a step that says "this is happening without you".

[blockers]: https://github.com/FizzWhirl/ether/blob/main/internal/plugins/setup.go

## The work, and where it runs

```json
"schedule": [{ "call": "/ether/job/maintain", "every": "15m" }]
```

`internal/plugins/events.go` POSTs that route every 15 minutes — **the minimum Ether accepts**
(`manifest.go` rejects anything shorter). One call is one bounded, resumable slice of the
catalogue's upkeep:

1. **Ingest** a platform that has never been ingested.
2. **Re-ingest** a platform whose source moved. The check is a HEAD, at most once a day per
   platform, so the 15-minute heartbeat becomes a daily refresh without a second schedule entry
   and without re-downloading anything unchanged.
3. **Publish** what Ether's console cannot see yet — an index nobody can browse is not progress.

Every phase writes its state through to KV, so the next call resumes rather than restarts.

### A dump is the slow part, and it is slow for a host-side reason

Measured on a real install, one 600-member slice of the 3DS dump (5,760 members total):
**516-533 s**. Small platforms are ~20 s each, so a full first fill is dominated by the
handful of large Hasheous dumps rather than by the platform count.

Two candidate causes were measured rather than assumed:

| Change | 600-member slice |
|---|---|
| Before | 533 s |
| After reusing the cached blob instead of re-fetching it per slice | 516 s |

So the download is **not** the cost, even though `http.fetchToCache` performs the GET
unconditionally (`blobcache.Cache.HostBackends` streams into a namespace and never checks
whether the name is already there). Removing it is still right — a 28 MB dump fetched ten
times is wasted traffic — but it is not a performance fix.

The cost is per `archive.open`. `internal/plugins/host_data.go` runs `openDataArchive`
before it opens any member, so every `open` re-sniffs the archive and re-lists its whole
central directory. Reading *n* members from an *m*-member archive is therefore *n* × O(*m*).

That is a host-side design decision with a reason — each call gets its own byte grant
(`archiveIOBudget`) and a deadline-cancellable reader (`seekReaderAt`), and the sandbox has
no handle it may keep open between guest calls. It is not fixable from the plugin side. The
levers here are the member count per slice and a batch read upstream.

### The first run is a full period away, not immediate

`events.go` seeds a schedule entry on first sight and skips it:

```go
next, seen := m.nextRun[key]
if !seen {
        m.nextRun[key] = now.Add(every)
        m.mu.Unlock()
        continue
}
```

So an install that nobody touches is **empty for 15 minutes**, then fills at one 12-second slice
per tick. At the measured slice rate that is hours to a full catalogue, not minutes. The schedule
is automatic in the sense that it needs no input, and it is not automatic in the sense that the
library appears while the operator is still in the wizard.

Measured on a fresh install: the page read `0/73 platforms · 0 games`, and the first
`/ether/job/maintain` row in `plugins_calls` landed at **22:03:38 for a 21:49:36 install** — 14
minutes, no operator action. That one 12-second call returned
`ingested 3 of 73 platforms; 3 published, 70 pending` and the page then read
`3/73 platforms · 22,922 games · 3/3 published`.

So the automatic path works and it is not fast. 22,922 games from three sources in one slice means
the slices are doing real work; 73 platforms at roughly three per tick is on the order of six hours
of wall clock, plus a full re-read of any set whose source moved.

The owner page states both facts in one sentence and offers the button, because the button is the
only way to fill the catalogue now: it starts `/ether/job/build-catalogue`, which Ether drives to
completion with `continueInMs: 0` under a two-hour deadline. That job reads dumps in the same
600-member slices the heartbeat uses, so its progress sentence moves instead of sitting still on
one large set.

### Why the schedule points at `/ether/job/maintain` and not `/ether/maintain`

`Manager.Call` gives an unlisted route **30 s**, and promotes `/ether/job/`, `/ether/v1/setup/`,
`/ether/action/` and `/ether/tool/` to the plugin's **granted runtime deadline** — `2h` in this
manifest's `runtime.limits`. A scheduled call goes through that same `Call`, so pointing the
schedule under `/ether/job` is what turns a 30-second heartbeat into one with room to work.
Observed on a real install, with the schedule pointed at the plain route:

```
POST /ether/maintain  30003 ms  wasm: timeout: call exceeded its deadline
```

A Hasheous dump is 28 MB and 5,760 members, and `archive.open` reads one member per host call, so
a single platform cannot finish in 30 s. Two things follow:

- The value is `MAINTAIN_JOB_BUDGET_MS` (240 s). That is deliberately far below the two hours
  Ether would allow: a heartbeat every fifteen minutes should not be able to occupy the plugin
  for hours, and four minutes finishes a 5,760-member dump with time to spare.
- `maintain` costs a unit by its **shape** — `heavy` for a pinned `zip`, cheap for one XML
  document — and declines to start one it cannot finish. `/ether/maintain` still exists for the
  setup step and a manual run; on an 18 s budget it simply never starts a heavy unit.

### `sync.mode` is `push`

Not cosmetic. `pull` makes Ether walk `POST /ether/v1/kinds/{kind}/browse` and `/changes`
(`internal/pluginitems/sync.go`); this plugin serves neither, because the publisher pushes items
with `kinds.upsert`. Declaring `pull` while serving no browse route means Ether syncs against
404s and reports the plugin as failing — a library that looks broken for a reason nothing in the
plugin log explains.

## What the step says

A fresh install, answered in about a millisecond:

> The catalogue builds automatically and this step needs nothing from you: the first sources land
> within 15 minutes, the library fills in as they arrive, and it re-checks daily.

A later visit:

> 41,232 games available from 58 of 73 sources; the rest continue automatically, and the
> catalogue re-checks daily.

The step passes **always**, and says which situation it is in. That inversion is deliberate: the
step is `required: true`, and `SetupBlockers` hides a content plugin's libraries until every
required step passes, so a step that reported "no games yet" would hide the library for the whole
first build. Both sentences are true; the first is the one an operator can act on.

**The honest cost:** the first sources land within 15 minutes of adding the add-on, not during
setup. That is the limit of a 20-second call, and there is no way around it without Ether offering
a background job at install time.

## What cannot be ingested, and is not

A platform with no source is *skipped*, and named in the report — not silently counted as
current. Two states:

| State | Meaning | Consequence |
| --- | --- | --- |
| `unavailable` | no source is pinned; nothing to verify against | never attempted, never retried |
| `failed` | a source exists and could not be read | retried after an hour, not every tick |

The hourly retry window exists so a permanently broken dump cannot sit at the head of the queue
and starve every platform behind it, fifteen minutes at a time.

Only platforms a DAT can *verify* are ingested at all. Storing records that nothing can be matched
against would grow the catalogue without growing what a viewer can play — measured once at
47,577 of 151,555 records, and removed for that reason.

## What the first fill actually does

Measured with `hosted/scripts/ingest_probe.ts`-style hosts against the real network, running the
same `maintain()` the heartbeat runs, at the 12 s budget:

```
tick 1:   6240 ms  ingested 25  published 25  pending 48  items 38690
tick 2:   6221 ms  ingested 14  published 14  pending 34  items 53161
tick 3:   6157 ms  ingested 11  published 11  pending 23  items 63375
tick 4:   2981 ms  ingested  6  published  6  pending 17  items 67527
tick 5:      6 ms  ingested  0  published  0  pending 17  items 67527
```

Three things in that table are the whole design:

- **Every slice terminates in well under its budget.** The slowest is 6.3 s against 12 s.
- **It converges.** 25 + 14 + 11 + 6 = 56 platforms, then nothing left to do, and the fifth slice
  costs 6 ms. That is the steady state a user sees every fifteen minutes after the first hour.
- **A Hasheous dump arrives in slices, not in one call.** A dump is read member by member, and one
  member is one host round trip, so an atomic read is unbounded — measured on a real install, a
  four-minute slice began the 3DS dump (5,760 members) and had not returned seven minutes later.
  The read is now **resumable**: 600 members per call, a cursor in KV, and a `partial` state that
  continues on the next tick.

  Measured on the 3DS dump, the worst case here:

  ```
  slice  1    1388 ms  partial  read 600 of 5,760 members
  ...
  slice  9    1555 ms  partial  read 5,400 of 5,760 members
  slice 10    1919 ms  ingested
  3ds: 7,152 games, 80,985 records
  ```

  Ten slices — about two and a half hours of heartbeats — and the figures are identical to a
  single uninterrupted read, which is the property that makes a resume point safe.

So the automatic path needs no button for anything: the 56 document-backed platforms land in the
first hour and the 17 dumps follow, a slice at a time.

## After the first fill

The job keeps running. Freshness is decided by **content digest**, not by the archive's own hash:
the recorded fingerprint is of the converted records, so a source that has not changed re-ingests
nothing. A slice with nothing to do finishes in seconds.

Adding a platform's source later (an operator-supplied pack) is picked up on the next tick with no
restart.

## After a plugin update that adds a field

A platform's published record carries the **field set** it was written with, and the item
store is rewritten when that set moves. Without it an update that declares a new facet —
a `Platform` filter, say — reached no existing install: ids, titles and timestamps are all
unchanged, so the platform looked current and kept serving items without the new field,
leaving the filter empty with nothing to explain it.

The rewrite is one platform per maintenance slice, and `progress` names how many are left
(`N more platform(s) to rewrite for a new field set`), so an upgrade settles on its own
over the next few ticks rather than re-ingesting anything.

## Configuration

There is no config file and no environment. `settings.schema.json` declares four groups, edited on
the plugin's **Settings** tab:

| Group | What it holds |
| --- | --- |
| `providers` | which provider units to load; the plugin ships one general provider |
| `providerSettings` | per-provider settings keyed by provider key; credentials go here as secrets |
| `catalogue` | what enters the catalogue — the browse filters are facet declarations, not settings |
| `bios` | where the operator's own BIOS files live; this plugin hosts no BIOS content |

`/ether/configure` validates all four and answers `{"errors": {}}` when they are sound, which is
the shape Ether's conformance probe expects.

## Related

- [hosted-runtime.md](hosted-runtime.md) — what the guest does and does not provide.
- [dat-sources.md](dat-sources.md) — which sources can be automated, and the pins.
- [dat.md](dat.md) — the parse and the lookup.
- [catalogue.md](catalogue.md) — what the catalogue is for, and the gate.
- [known-issues.md](known-issues.md) — the four defects a real install found.
