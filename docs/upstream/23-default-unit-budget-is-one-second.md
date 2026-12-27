---
labels: bug
---

**A call that arrives before the plugin's declared runtime limits are applied gets `UnitBudget =
10000`, which is exactly one second of wall time.** Any route that legitimately runs longer fails
immediately with a governance error — including during an install, so an install can fail because a
scheduled run happened to fire at the same moment.

## Reproduced

`POST /ether/api/plugins/install` of a plugin that declares `unitBudget: 4000000000` and schedules
`/ether/job/maintain` every 15 minutes:

```
400 {"error":{"code":"validation","fields":[{
  "field": "/ether/job/maintain",
  "message": "POST /ether/job/maintain failed: wasm: governance: governance budget exceeded"
}],"message":"Some fields need attention."}}
```

The **same** install succeeded on the next attempt with no change, twice on two different
instances. So it is a race, not a manifest problem — and the error names the scheduled route, not
the install, which makes it look like the manifest is malformed.

## Why

`internal/plugins/wasm/wasm.go`, `Limits.normalize`:

```go
if l.UnitBudget <= 0 {
        l.UnitBudget = 10000
}
```

and the charging model:

```go
WallUnitInterval = 100 * time.Microsecond
```

so **10,000 units = exactly 1 s of wall time**, before any host-call costs are added (`kv.get` 5,
`http.fetch` 100, `archive.open` 50, and so on). A manifest that declares `unitBudget` never sees
that default — but a call that reaches the instance before the grant is applied does.

## Why it is not fixable from the plugin

The guest is told its deadline (`X-Ether-Deadline`) but **not** its unit budget. `remainingMs`
reads one header:

```ts
const raw = headers?.["x-ether-deadline"];
```

So a plugin cannot tell a 10,000-unit call from a 4,000,000,000-unit one, and cannot shrink its
work to fit. There is no header, no `limits` accessor, and no feedback before the fault.

## Suggested fix

Either, both small:

1. **Apply the grant before the first call.** Whatever path lets an install reach `/ether/job/...`
   before `runtimeLimitsWithCeilings` has run should use the manifest's own limits, not the
   normalised defaults.
2. **Send the budget like the deadline.** `X-Ether-Deadline` is already forwarded; an
   `X-Ether-UnitBudget` (or including it in an existing envelope) would let a guest size its work
   honestly, and would make any future default visible rather than a silent trap.

## Impact

- An install can fail spuriously while a scheduled run is in flight. Retrying fixes it, but the
  message points at the wrong thing.
- Any plugin whose scheduled route is slower than one second is at risk on this path, which is most
  plugins that do real work on a schedule.
