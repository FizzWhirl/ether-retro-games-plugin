---
labels: enhancement
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set: [07](07-multicall-jobs.md),
> [08](08-large-fetch-and-ranged-blobs.md), [09](09-manifest-runtime-limits.md),
> [10](10-archive-read-hosted.md).
>
> 📌 **Filed:** [#475](https://github.com/braedonsaunders/ether/issues/475).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/action_jobs.go`: a continuation token, `progress`, `done`,
> `failed`, 12 h and 1,000,000 calls, two jobs per plugin, cancellable between
> calls, lowered OS priority and a playback yield. **Two consequences worth
> keeping:** `continueInMs: 0` continues rather than finishing, and an unfiled
> `ether.schedule` fires the route directly, so a scheduled call cannot be a job.
> Verified shape: [contract.md](contract.md#07--jobs-that-span-calls-gh-475).

## Problem

A hosted plugin can be called, but it cannot keep working. Every route Ether
exposes is one call with a fixed budget, and the only callers that repeat are
ones the plugin does not drive:

- **A job is a single call.** `startActionJob` turns a page action's
  `{"job": "/ether/job/<name>"}` into one background `POST` with the 5-minute job
  deadline (`internal/plugins/manager.go`). One start, one call, done.
- **The sandbox deadline is still 30 s.** Inside that call, `CallDetailed` wraps
  `ctx` with `p.lim.Deadline` (`internal/plugins/wasm/wasm.go`), which defaults to
  30 s and is raised nowhere, so the job's 5 minutes only buy waiting.
- **The unit budget is per call.** 10,000 units, 1 unit per 100 µs of the
  plugin's own compute — about a second of real work per call.
- **Pull sync is the only repeat driver**, and it is not usable as one: `refresh`
  has a 15-minute minimum (`docs/plugin-kinds.md`), and each walk calls
  `/ether/v1/kinds/{kind}/browse` once per level per page.

So a plugin that needs N calls of setup work cannot ask for them. It can only wait
for the owner to browse, or for the next sync tick.

**Measured.** Building a hash index from 92 DAT sources, which is what a catalogue
ingest is:

| Work | Cost per platform |
|---|---|
| Fetch one DAT | 1 call, ~100 units, 1 s of wall time |
| Parse it | **~0.08 s** of compute (six DATs, 13.4 MiB, 0.46 s total in Python) |
| Pack and store its records | 1–2 `kv.put` calls |

That is roughly **three calls per platform, about 276 calls for the whole set**.
At one sync tick per 15 minutes, that is **about three days**, with the library
half-built the whole time. The compute is not the problem — the arithmetic is:
three calls per source, and no way to schedule them.

## Proposed change

Let a job span calls, with the host driving the loop:

```json
POST /ether/job/build-catalogue        →  { "continueInMs": 0 }      // more to do
POST /ether/job/build-catalogue        →  { "done": true }           // finished
POST /ether/job/build-catalogue        →  { "failed": "..." }        // give up
```

- The host re-invokes the same route while the answer says to continue, with the
  existing job deadline per call and the same per-call unit budget. Concretely:
  loop while `continueInMs` is present, sleeping that long between calls, with a
  total job wall-clock cap the host sets and reports.
- The plugin keeps its own progress in KV, so a restart resumes rather than
  restarts.
- Progress is visible where job status is visible today, so an owner sees
  "platform 41 of 92" instead of a spinner.
- A job that exceeds the host's total cap stops with a reason rather than
  disappearing.

The minimum useful version is a **continuation flag**; the loop, the sleep and the
cap are what make it usable for a long ingest.

## Why this shape, not a schedule

A plugin-declared timer (`contributes.timers`, a cron entry) would also work and
is more general. It is more surface: owner-configurable intervals, persistence
across restarts, overlap policy, and a question about who may change them. A
continuation on the job route already exists as a job, already has an owner action
that starts it, and already has a deadline constant. It reuses all of that.

## Precedent

- `hash_jobs.go` already models a long job as a handle with states
  (`running`/`done`/`canceled`/`error`), a poll, a cancel, a per-plugin limit and
  a 24-hour deadline. The concept is in the codebase; this exposes it to the
  plugin's own work.
- `startActionJob` already loops nothing but is already off the request path, and
  already serialises one job per plugin per route (`m.jobs.LoadOrStore`), which is
  the overlap policy we want.

## What it unlocks

- **On-the-fly catalogue ingest**: fetch, parse and index 92 sources in a few
  minutes instead of shipping a prebuilt index artifact.
- Setup that finishes: today a required setup step is one 20-second call, so any
  real ingest either fails the step or has to be a job that never reports.
- Any plugin with genuinely long work — a metadata sweep, a library scan over
  granted folders — as one continuous job rather than a race between ticks.

## Fallback if declined

The plugin ships a prebuilt index and fetches it at setup, which is what most
content plugins will do anyway. It costs a build pipeline, a release per source
revision, and the licensing exposure of redistributing derived data — see
[hosted-plan.md](../archive/hosted-plan.md#step-1--ingest-at-setup-from-the-sources).
On-the-fly is strictly better for the operator, and it is what an ordinary RomM
does when you add DATs.
