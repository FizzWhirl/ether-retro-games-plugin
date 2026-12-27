---
labels: enhancement
---

> Filed 2026-11-22 as [#703](https://github.com/braedonsaunders/ether/issues/703). Drafted 2026-11-22 against v0.3.17 (tag `15b186afa`, commit `5521241e7`):
> `internal/plugins/wasm/js.go` (`servicePrelude`, line 253: every service method is
> `JSON.parse(__ether_host(name, JSON.stringify(args)))`) and `internal/plugins/pending.go`
> (one job chain per route). No open or closed issue asks for concurrent host calls.

**plugins: a hosted plugin cannot make two network calls at once, so a search across several sources costs the sum of their latencies**

## What happens

Every host service in a hosted JS plugin is a synchronous call: the prelude wraps each method as
`JSON.parse(__ether_host(name, JSON.stringify(args)))`, and the guest is blocked until the host
answers. A plugin that writes `await Promise.all([http.fetch(a), http.fetch(b)])` gets the two
requests one after the other. Inside one call there is no way to overlap network waits, and a job is
one chain of calls per route, made one after another, so a job cannot overlap them either.

## Why it matters

A resolver that has to look in several places pays every round trip in series, and most of that
time is waiting on remote servers, not computing:

- A metadata search over one remote catalogue reads each candidate's details at 175–700 ms a read;
  measured, about 30 reads took 13.6 s, which does not fit a five-second resolve at all, so the
  work moves to a job and the user waits for it.
- Asking two independent providers for the same file (one by digest, one by name, or two different
  sites) costs their latencies added together, although neither depends on the other.

A play that needs any of this takes seconds longer than the slowest single source would.

## Proposed

Either of these would do; the first is the smaller change:

1. **A batch fetch**: `http.fetchMany([request, …], {concurrency?})` that runs the requests
   concurrently on the host (bounded, say 8) and returns the answers in order, each with its own
   status or error. The guest stays synchronous; only the host overlaps the waits. Each request keeps
   the same allow-list, header and redirect rules as `http.fetch`, and the call's ceiling is the
   longest single one.
2. **Asynchronous host calls**: a service method returns a promise that the host settles from its
   own goroutine, so `Promise.all` overlaps naturally. More general (it would also overlap
   `sources.resolve`, `http.hash` and cache reads), and a larger change to the runtime.

`archive.read` already batches up to 4,096 reads in one call, which is the same idea for one service.
