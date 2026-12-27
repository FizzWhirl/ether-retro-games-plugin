---
labels: bug
---

> Filed: [#572](https://github.com/braedonsaunders/ether/issues/572) against v0.3.14.

**A viewer-path call is told it has five seconds and is then killed after one.**

`Manager.DeadlineFor` answers **5 s** for `/ether/v1/kinds/{kind}/resolve`, and that
figure is what `X-Ether-Deadline` carries to the plugin. But
`wasm.limitsForRequest` independently clamps the same path to `UnitBudget = 10000`,
and `callState.chargeWall` spends one unit per **100 µs** of wall time. The two
limits are enforced together, so the smaller one always wins — and it is five times
smaller than the number the plugin was given.

## The two sites

`internal/plugins/manager.go`, `DeadlineFor`:

```go
case strings.HasPrefix(path, "/ether/v1/kinds/"):
        if strings.HasSuffix(path, "/resolve") || strings.HasSuffix(path, "/match") {
                return 5 * time.Second
        }
        return 10 * time.Second
```

`internal/plugins/wasm/background.go`, `limitsForRequest`:

```go
if ViewerRequestPath(path) {
        l.Deadline = min(l.Deadline, 30*time.Second)
        l.UnitBudget = min(l.UnitBudget, int64(10000))
}
```

`internal/plugins/wasm/wasm.go`:

```go
WallUnitInterval = 100 * time.Microsecond   // 10,000 units = 1 s of wall time
```

`ViewerRequestPath` covers `/ether/v1/kinds/`, so the same call is subject to both.

## Measured, live

A plugin declaring `unitBudget: 4000000000` on a real v0.3.14 install. Three
consecutive cold resolves of one Atari 2600 item — an index lookup plus one 2 KB
archive verification, which is the *cheap* end of what a resolver does:

| attempt | wall time | outcome |
| --- | --- | --- |
| 1 | 1,624 ms | `wasm: governance: governance budget exceeded` |
| 2 | 1,632 ms | same |
| 3 | 1,698 ms | same |

The route's own answer, once the same work was made small enough to fit, was
**43 ms** — so the work is not inherently slow; the budget is simply applied to
wall time, and wall time on a loaded machine is not the plugin's CPU time.

Each of those three failures was recorded as a plugin failure by the health loop and
became a 503 for the client, which reads as "this item has no source".

## What this costs a caller

A plugin that reads `X-Ether-Deadline` — which is the documented way to know how
long it has, and the reason that header exists — will plan work for five seconds and
be killed at one. There is no field anywhere that reports the real figure, so the
only way to discover it is to be killed. `runtime.limits` reports the *granted*
budget (4,000,000,000 here), not the clamped one, so even asking the host does not
reveal the effective limit for the current call.

## Proposed

Any one of these closes the gap; the first is the one that keeps the API honest for
the route it matters on:

1. **Raise the clamp for the kind routes.** `/ether/v1/kinds/…/resolve` and
   `/match` are the one viewer path whose whole job is search plus remote reads.
   A 25,000-unit clamp (2.5 s) would let a resolver do a search and a hash, which is
   what the endpoint's contract implies, and would still bound it.
2. **Report the effective budget.** Add the clamped figure to `runtime.limits` (or a
   header on the call) so a plugin can plan instead of discovering it by being
   killed.
3. **Advertise one second.** If the clamp is deliberate for this route, make
   `DeadlineFor` say 1 s, so `X-Ether-Deadline` and the enforcement agree and the
   docs do not promise five.

The pending/retry protocol from #533 covers the *long* case – several calls across a
25 s Play – and does not help here: each individual call still cannot exceed one
second of work, and a single index read plus a member hash can.

## Reproduce

`curl -X POST -H "Authorization: Bearer $TOKEN"` against a hosted plugin whose
`/ether/v1/kinds/{kind}/resolve` sleeps 1.2 s and answers `{"sources": []}`. Expect
`wasm: governance: governance budget exceeded` and a `X-Ether-Deadline` five seconds
in the future.
