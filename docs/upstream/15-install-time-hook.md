> Filed: [525](https://github.com/braedonsaunders/ether/issues/525) against v0.3.12.

---
labels: enhancement
---

**A plugin that has to populate a local index before it is useful has no way to start doing so when
it is installed.** Every host-initiated call is either too short, too infrequent, or answered in a
shape that cannot express "start this work":

| Call | Limit (`internal/plugins/`) | Can it start a build? |
| --- | --- | --- |
| Setup test | `setup.go`: `context.WithTimeout(ctx, 20*time.Second)` | No — see below |
| Health check | `events.go`: ≥15s, default 1m | No — answers `Status`/`Reason` |
| Schedule entry | `manifest.go`: `every` ≥15m | Yes, but see below |

The setup test cannot do it for two independent reasons. The 20-second timeout is set explicitly
rather than inherited, so the promoted `/ether/job/` deadline does not apply; and the reply is
unmarshalled into `SetupTestResult{OK, Detail}`, which has no field for a job handle, so even a
test that returned in time could not ask for continuation.

That leaves the schedule, which has a first-run behaviour that makes it a poor substitute:

```go
// internal/plugins/events.go
key := r.ID + "|" + job.Call
next, seen := m.nextRun[key]
if !seen {
        m.nextRun[key] = now.Add(every)
        m.mu.Unlock()
        continue // seeds the deadline and returns without calling
}
```

The first call therefore happens a **full period after install**, and the period cannot be shorter
than 15 minutes. A plugin whose data must be fetched once and is expensive to fetch has no
mechanism that both starts at install and is allowed to take as long as it needs: it waits 15
minutes, does one bounded slice, then waits again.

## What this costs a user

A plugin that installs cleanly, reports healthy, and shows an empty library for a quarter of an
hour — then fills slowly — looks broken. The workarounds all lose something:

- **Do the work in the setup step.** Measured twice on real installs: at 18 seconds the host
  answered `The plugin did not answer`; at 12 seconds, declining anything too big to finish, the
  same. A required step that times out hides the plugin behind `SetupBlockers` with no explanation.
- **Ask the operator to press a button.** Works, and contradicts "installs and runs".
- **Declare `every: 15m` and wait.** What we do. Correct, slow, and invisible unless documented at
  length.

## Suggested fix

Any one of these is sufficient; the first is the smallest:

1. **Run a schedule entry once on first sight.** Replace the seed-and-return with an immediate
   first call, keeping `now.Add(every)` as the *next* deadline. One line of behaviour change, no
   new manifest surface, and it makes every existing scheduled plugin fill at install. If an
   immediate call for all plugins is too eager, gate it behind a per-entry field such as
   `"runOnInstall": true`.
2. **A post-install hook**: an optional route that the host POSTs once, after the plugin is
   installed and enabled, with the same job promotion `/ether/job/` gets. Its reply could reuse the
   existing job-continuation shape, since the runner already knows how to drive it.
3. **Let a setup step return a job.** `SetupTestResult` is the natural place: add a field the host
   recognises as "this work continues" and start it the way an action does. The 20-second cap then
   only bounds the handshake, which is what it should bound.

## Evidence

On v0.3.12, a plugin with `"schedule": [{"call": "/ether/job/maintain", "every": "15m"}]` installed
at 21:49:36 produced its first `plugins_calls` row for that route at 22:03:38 — 14 minutes later.
The call itself worked and reported progress; nothing was wrong with it except when it happened.
