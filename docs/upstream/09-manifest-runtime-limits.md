---
labels: enhancement
---

> Against v0.3.10 (`16053c6`), 2026-11-14. Part of a set: [07](07-multicall-jobs.md),
> [08](08-large-fetch-and-ranged-blobs.md), [09](09-manifest-runtime-limits.md),
> [10](10-archive-read-hosted.md).
>
> 📌 **Filed:** [#476](https://github.com/braedonsaunders/ether/issues/476).
>
> ✅ **Answered 2026-11-14 for v0.3.11 — unreleased, no tag carries it.** Read at PR
> [#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` in
> `internal/plugins/runtime_limits.go` and `schemas/plugin-manifest.v1.json`:
> `ether.runtime.limits` with `memoryBytes`, `deadline`, `unitBudget`,
> `fetchBytes`, `archiveMemberBytes`, `archiveExpandedBytes`, `archiveMembers`,
> clamped by owner ceilings (2 GiB memory, raisable to 4 GiB; 12 h, raisable to a
> year). **The default heap stays 32 MiB**, so `memoryBytes` must still be declared
> or nothing changes. Verified shape:
> [contract.md](contract.md#09--declared-runtime-limits-gh-476).

## Problem

A hosted plugin runs inside limits it cannot see, request or negotiate, and one of
them — memory — is the difference between a catalogue that builds on the fly and
one that does not.

**What is fixed today.** `Limits` normalises three values a plugin's work depends
on (`internal/plugins/wasm/wasm.go`):

| Limit | Default | Ceiling | Set by |
|---|---|---|---|
| `MemoryBytes` | 32 MiB | **64 MiB** | nobody |
| `Deadline` | 30 s | none | nobody |
| `UnitBudget` | 10,000 (~1 s of work) | none | nobody |

`HostedRuntimeFactory` constructs `wasm.Limits{}` and lets it normalise
(`internal/plugins/hosted.go`). `HotLimits(manifest)` sets only the **hot-path
ranking budgets**, and explicitly can only lower those. `RuntimeDecl` carries
`kind`, `entry` and `module` — nothing else (`internal/plugins/contract.go`).
There are no config keys for any of it.

So the 64 MiB ceiling exists in the code and **is unreachable by any plugin**, and
the other two cannot be tuned at all.

**Why memory is the one that bites.** Building a hash index for a large catalogue
means holding, at peak: the parsed records, the two sorted tables, and the base64
copy of a table being written to KV. Measured against real DAT records
(`scripts/probe_hosted_index.py`):

| Catalogue size | SHA-1 table | CRC32 table | Sort input (naive) |
|---|---|---|---|
| 20k records | 0.5 MiB | 0.2 MiB | ~2 MiB |
| 400k records | **11.2 MiB** | **6.4 MiB** | ~40 MiB as objects |

A careful implementation with typed arrays and streaming writes can fit 400k
records in 32 MiB. It cannot also hold a 34 MiB source file, a decompression
buffer, and the sort scaffolding — and the failure mode is an opaque trap or an
allocation error, not a clear "too big".

**Meanwhile the *deadline* and *budget* mismatch the work.** Parsing is cheap
(measured: 0.08 s per DAT), but network wait is not, and the 30 s deadline bounds a
whole call regardless of how little compute it used. A plugin doing I/O-heavy work
spends its life in a limit it cannot raise even when the owner would happily
allow it.

## Proposed change

Let the manifest ask, and let the host decide:

```json
"runtime": {
  "kind": "hosted",
  "entry": "main.js",
  "limits": { "memoryBytes": 67108864, "deadline": "120s", "unitBudget": 120000 }
}
```

- **Clamped server-side** to the compiled maxima (memory 64 MiB, and whatever the
  host sets for deadline and budget). A manifest may ask for less than the
  maximum for its own safety, never more.
- **Visible on the plugin's page**, like the rest of the manifest, so an operator
  approving install sees what it will consume.
- **Applies to jobs too**, which is the second half of this ask: the job route's
  5-minute deadline (`DeadlineFor("/ether/job/…")`) currently stops at the
  sandbox's 30 s, so a larger declared deadline is what makes a long job
  meaningful.

Then a plugin that needs 45 MiB to pack a large index, or 90 s to parse a big
source, says so and is either granted it or refused at install — instead of
trapping at runtime on the largest catalogues.

## Why not just raise the maximums

Because 32 MiB and 1 s are the right defaults. Most plugins parse a feed and
builder one page; making every instance 64 MiB and 30 s of work would trade a
predictable fleet for the convenience of a few. The point is that the plugin
declares what it needs, the host clamps, and the owner sees it.

## Precedent

- Hot-path budgets are already manifest-declared and **clamped so a manifest can
  lower but never raise** (`HotLimits`, `wasm.Limits.normalize`). This is the same
  pattern applied to the values that are currently not declared at all.
- `cache.maxBytes` in a kind declaration already lets a plugin ask for a resource
  with a server-side default and owner override.

## What it unlocks

- On-the-fly ingest of a full catalogue without a prebuilt artifact.
- Honest failure: install-time refusal instead of a trap mid-ingest.
- Owner visibility into what a plugin will cost, alongside the other limits in the
  console.

## Fallback if declined

The plugin targets the 32 MiB and 1 s defaults and documents that large
catalogues need a prebuilt index, and that ingest of a big source may fail. It
works, and it pushes the work back into a build pipeline nobody wanted to run.
