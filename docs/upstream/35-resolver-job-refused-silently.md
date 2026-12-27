---
labels: enhancement
---

> Filed: [#590](https://github.com/braedonsaunders/ether/issues/590) on 2026-11-19; **fixed in v0.3.15** (`a4d077858`). Filed checked against v0.3.14 (`356726402`) and `main` (`1f143a155`, 2026-11-18).

**While an owner runs two jobs, a Play cannot start its preparation, and nothing says why.**

## Where it happens

`internal/plugins/action_jobs.go`, `startResolverJob` (line 95 on `main`) counts every running job
for the plugin, owner action jobs and resolver jobs alike:

```go
if active >= 2 {
        return nil, fmt.Errorf("two background jobs are already running; wait for one to finish")
}
```

`internal/plugins/pending.go`, the pending loop in `Call` (lines 83–85), drops that error:

```go
job, err = m.startResolverJob(pluginID, resp.Body, req.Body, suffix)
if err != nil {
        return Response{Status: 202, Body: pendingBudgetBody(lastRetryMS)}, nil
}
```

## What the viewer sees

On v0.3.14 the 202 becomes **409 `no_source`**: "this game has no source", while an owner's
catalogue build is running. With #580 on `main` it becomes **503 `preparing`** with `Retry-After`,
which is better: the client retries, and once a slot frees the retry starts the job. But a manual
build runs for hours, so a Play during it says "preparing" for hours while nothing is being
prepared, and neither the viewer, the owner nor the plugin can tell.

## Proposed

Either of these, the first preferred:

1. **Give resolver jobs their own slot** (or count them separately with their own small limit).
   They exist to answer a viewer waiting on Play, and are bounded per item already
   (one per plugin, kind and item). Owner jobs then cannot starve playback.
2. **Report the refusal.** Return it from the pending loop as a distinct media error
   (e.g. 503 `jobs_busy`, message from the error above), and record it on the plugin's
   Jobs view, so "preparing" means something is.
