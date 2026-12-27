---
labels: enhancement
---

> Filed: [#620](https://github.com/braedonsaunders/ether/issues/620) on 2026-11-20; **fixed in v0.3.16** (`2bc7c71d0`), all three proposals. Filed checked against v0.3.15 (`ecd2517b8`), which was also `main` on 2026-11-20.

**plugins: a request that waits too long for a free instance counts as a crash and cancels every job**

## What happens

A plugin runs every call on a pool of two instances: jobs, resolves, adapter requests and health
checks all share it. A background job call holds an instance for as long as it runs. When two job
calls are running, a viewer's request waits for a free instance until its own deadline, then fails.
Ether treats that failure as a plugin crash. It closes the runtime, which cancels every job the
plugin has running, and it adds a failure to the plugin's health count. Five of those in ten minutes
disable the plugin.

So a plugin doing what the job API is for (a long scheduled job, plus a resolver job preparing a game
someone asked to play) can have its own play fail, then lose the preparation that play was waiting for.

## Where it happens

`internal/plugins/wasm/wasm.go`: the pool size defaults to 2, and nothing outside the package sets it
(`runtime_limits.go` line 98 builds `wasm.Limits` without `PoolSize`).

```go
PoolSize    int           // instances per pool; default 2
...
if l.PoolSize <= 0 {
        l.PoolSize = 2
}
```

`wasm.go` line 599, in the pool's `get`: when the call's context ends before an instance frees up,
the wait returns `StatusTimeout`, "timed out waiting for a plugin instance".

`internal/plugins/manager.go`, `callOnce` (lines 624–643): the caller's own context is still live, so
this is not treated as a cancellation, and it falls through to the crash policy.

```go
// Crash policy: drop the instance so the next call restarts it.
m.closeRuntime(pluginID)
m.recordFailure(ctx, pluginID, rec.Error, true)
```

`closeRuntime` (line 532) starts with `m.cancelActionJobs(id)`.

## Seen on a real install

v0.3.15, one plugin, a scheduled maintenance job and a resolver job (`prepare-item`) running. A Play
on a third item:

```
level=INFO msg="kind media refused" component=kind-media status=503
message="The item's source is temporarily unavailable."
err="media source temporarily unavailable: wasm: timeout: timed out waiting for a plugin instance"
```

Within 8 ms, both running jobs were cancelled, the preparation included:

```
08:52:07.662 msg="kind media refused" ... err="... timed out waiting for a plugin instance"
08:52:07.670 msg="plugins: action job" job=/ether/job/prepare-item err="context canceled"
08:52:07.670 msg="plugins: action job" job=/ether/job/maintain err="context canceled"
```

## Proposed

The first is the fix; the other two are each worth having.

1. **Do not treat an instance wait as a crash.** No instance did anything wrong; the plugin was busy.
   Return the timeout to the caller (a 503 with `Retry-After` for media), and skip `closeRuntime` and
   `recordFailure` for this error. Closing the runtime cannot free an instance faster, and it destroys
   the work that was keeping them busy.
2. **Keep an instance for viewer calls.** Job calls could take instances from a smaller share of the
   pool (for example, at most `PoolSize - 1`), so a resolve or an adapter request always has one.
3. **Let a manifest ask for a larger pool**, within a limit the owner can see, like the other
   runtime limits (#477). A plugin with long jobs could then ask for three or four.

## What we do meanwhile

The plugin keeps one instance free itself: background work takes a lease in KV, so only one long job
call runs at a time, and maintenance runs in 20-second slices so a waiting preparation gets the lease
within seconds. That works, but it cannot cover viewer bursts, and every plugin with jobs would need
its own version of it.

*Checked against v0.3.15 (`ecd2517b8`, 2026-11-19), which is `main` as of 2026-11-20.*
