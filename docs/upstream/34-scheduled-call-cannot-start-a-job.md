---
labels: enhancement
---

> Filed: [#589](https://github.com/braedonsaunders/ether/issues/589) on 2026-11-19; **fixed in v0.3.15** (`a4d077858`). Filed checked against v0.3.14 (`356726402`) and `main` (`1f143a155`, 2026-11-18).

**A scheduled call cannot start a background job, so long scheduled work either stalls Ether's
scheduler or crawls.**

A plugin that has to do hours of work after install (here: importing the catalogues of 97 platforms)
has two ways to run it. An owner action can reply `{job: …}` and get a continuation job:
lowered priority, parked under CPU pressure, progress, cancel. A `schedule` entry gets none of
that — and it is the only way to start work without an owner clicking something.

## Where it happens

`internal/plugins/events.go`, `runOnce` (line 341 on `main`):

```go
m.nextRun[key] = dispatched.Add(every)
m.mu.Unlock()
_, _ = m.Call(ctx, r.ID, Request{Method: "POST", Path: job.Call})
```

The reply is discarded, so a `{job: "/ether/job/…"}` answer does nothing. And the call is made
**synchronously inside the one scheduler pass** that `Run` drives every 5 s (line 242) over every
installed plugin. That same pass makes the health checks (line 294), outbox delivery (line 343) and
capability refreshes (line 346).

## What this costs

A scheduled call gets the plugin's granted deadline (`/ether/job/*` is promoted in `callOnce`), so
a plugin *could* work for hours in one. But while it does, **no plugin on the install gets a health
check, a scheduled call, outbox delivery or a refresh**. A considerate plugin therefore caps
itself well below its grant. Ours caps a slice at 4 minutes out of every 15, which already stalls
the scheduler for a quarter of the time, and makes a first build take about three times longer than
it needs to. Either the plugin is slow, or every other plugin pays for it.

## Proposed

Treat a scheduled call's reply the way an action's is treated:
`startActionJob(pluginID, resp.Body)` when it carries `job`. The schedule entry then runs a few
milliseconds; the work runs as a continuation job on its own lowered-priority thread, with
`WaitBackground`, progress and cancel, and the scheduler moves on.

Two details worth deciding:

- **A job already running.** If the route's job is still running at the next tick, `startResolverJob`
  already returns the running one for the same key, so a fifteen-minute schedule cannot pile up.
- **The two-job limit.** A scheduled job would count against it like an owner job. That is
  acceptable, but see the companion request on resolver jobs.

The alternative, running each scheduled call in its own goroutine, fixes the stall but not the
missing progress, priority and cancel, and allows overlapping calls of the same route.
