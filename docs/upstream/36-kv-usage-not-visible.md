---
labels: enhancement
---

> Filed: [#591](https://github.com/braedonsaunders/ether/issues/591) on 2026-11-19; **fixed in v0.3.15** (`a4d077858`). Filed checked against v0.3.14 (`356726402`) and `main` (`1f143a155`, 2026-11-18).

**A plugin cannot see how much of its KV quota it has used, so it finds out the store is full by a
write failing.**

## Where it is

The quota is enforced in `internal/plugins/store.go`, `kvPut`: 10,000 keys and `KVQuotaBytes`
(50 MiB) per plugin, each key charged 256 bytes. The host already computes usage there, and has
`kvUsed` (line 469). The guest surface in `internal/plugins/wasm/js.go` (line 267) is:

```js
kv: { get, put, delete, list }
```

so none of it reaches the plugin.

## What this costs

This plugin keeps its catalogue index and its users' **save files** in the same KV. Without a usage
figure it has to:

- **Guess its own share.** Saves get a fixed 32 MiB budget, sized from a measured estimate of the
  index (`~53 bytes per record`, 5–11 MiB). If the index grows past the estimate, a save write fails
  with a quota error instead of a clear "save space is full".
- **Count by itself.** It keeps its own running total of save bytes, which can drift from the
  host's (key charges, other records) and cannot see the 10,000-key limit at all.
- **Fail late.** A failed save write is the worst point to find out: the client may already have
  deleted its local copy.

## Proposed

`kv.usage()` → `{bytes, keys, quotaBytes, quotaKeys}`, read-only, using the same sums `kvPut`
checks (`SUM(size)`, `COUNT(*)`, the 256-byte key charge). Cheap, cannot be abused, and lets a
plugin refuse early with an honest message and evict its own caches before user data suffers.
