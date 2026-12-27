# Could this run hosted-only?

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Asked on 2026-11-14, after v0.3.10 added the folder services that made a hosted
local-file library possible. This is the measurement, not a decision — the decision
is yours, and it turns on which product you want.

**Short answer, measured at v0.3.10:** a hosted plugin can serve a library of files
the owner already has. It cannot verify content downloaded from a provider, because
verification needs the whole file and the sandbox will not hold or return one.
Everything else is a port of ~22k lines of Python to TypeScript.

**Short answer, revised 2026-11-15 at the v0.3.11 tag:** the
verification objection is gone, and so is the archive objection. A hosted plugin can
download a file into the host's blob cache, take `crc32`/`md5`/`sha1` of it without
the bytes entering the sandbox, read a member out of a ZIP the same way, and run that
work across many calls or on a schedule. **The two shapes are no longer "local files
or nothing".**

The pin and every claim in the v0.3.10 column are from `v0.3.10` (`16053c6`); file
references are in the Ether tree at that tag. The v0.3.11 column is the released tag
**`cd93361`** (2026-11-15) — it was written against PR
[#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706`, and
re-read at the tag after release (see
[upstream/contract.md](upstream-contract-history.md#v0311-at-the-tag-re-read-after-release)).
v0.3.10 shipped one day earlier, so anything that needs a v0.3.11 behaviour still
needs a v0.3.10 fallback.

## What the guest does not have, and how we found out

Verified by installing this plugin into a real Ether v0.3.11 instance. Every item below passed
718 unit tests in Node first, because Node has all of it.

| Absent | Symptom on a real install | What this build uses instead |
| --- | --- | --- |
| ES module support in the entry | `load plugin: SyntaxError: unsupported keyword: export` | the bundle is an IIFE; `src/entry.ts` assigns `globalThis.handle`, which is what `exportProbe` in `internal/plugins/wasm/js.go` looks for |
| `URLSearchParams` | `ReferenceError: URLSearchParams is not defined` on every route | `src/qs.ts` (`Query`) |
| `URL` | same, wherever a url is validated | `src/qs.ts` (`httpParts`) |
| `TextEncoder` / `TextDecoder` / `atob` / `btoa` | would throw | `src/sources/bytes.ts` probes for each and falls back |
| a bare `fetch` | would throw | the host's `http` service |
| `structuredClone` | would throw | not used |

`Date` and `Math.random` are real on the request path; they are frozen and seeded only on the
ranking hot path (`hotPrelude`), which this plugin does not run on.

`scripts/build.mjs` fails the build if the bundle contains any of these names. That guard is the
durable fix: the failure mode is a plugin that installs cleanly, answers nothing, and gives no
clue why.

## The sandbox, measured

| Limit | v0.3.10 | v0.3.11 — released 2026-11-15 (`cd93361`) | Where |
|---|---|---|---|
| Language | JavaScript, TypeScript, or raw WASM. **No Python** | unchanged | `internal/plugins/wasm/doc.go` |
| Memory | 32 MiB per instance, 64 MiB hard ceiling | 32 MiB **default**, manifest-declarable, 4 GiB wasm32 maximum, 2 GiB owner ceiling | `wasm/wasm.go`, `runtime_limits.go` |
| Call deadline | 30 s | **per route, 2 s to 30 s**; background routes (`/ether/job/`, `/ether/v1/setup/`, `/ether/action/`, `/ether/tool/`, `/ether/event`) get the granted deadline, 12 h default | `manager.go:507` (`DeadlineFor`), `manager.go:567` |
| Work budget | 10,000 units per call | 10,000 units is the **unset fallback** (`wasm.Limits.UnitBudget`), not a viewer clamp; a declared `unitBudget` or the 2^60 ceiling applies | `wasm/wasm.go:158`, `runtime_limits.go` |
| Unit price | 1 unit per 100 µs of the plugin's own wall time | unchanged | `wasm/wasm.go` |
| `http.fetch` | 100 units, response body 10 MiB | 10 MiB **reachable at last** — the 4 MiB cap no longer blocks it | `host_data.go` |
| Host-call result to the guest | **4 MiB, no exemption** | 4 MiB, except the documented `http.fetch` allowance; ranged reads are 1 MiB | `wasm/wasm.go`, `host_data.go` |
| Large bytes | whole file into guest memory | `http.fetchToCache` → blob + `crc32`/`md5`/`sha1`, 8 GiB default | `host_data.go` |
| Archives | none | `archive.list` / `archive.open`, 1 MiB ranges, 32 GiB expanded | `host_data.go` |
| Long work | one call, 30 s | continuing jobs (owner action) or `ether.schedule` (≥ 15 m) | `action_jobs.go`, `events.go` |
| Plugin response | 8 MiB | 8 MiB on a viewer path; 10 MiB elsewhere | `wasm/wasm.go` |
| Durable KV | **50 MiB and 10,000 keys per plugin** | unchanged | `store.go` |
| `folders.list` | 1,000 entries per call, silently truncated | unchanged | `host.go` |
| `folders.hash` | sync ≤ 256 MiB; jobs uncapped, one job per plugin | unchanged | `host.go`, `hash_jobs.go` |
| Filesystem / SQLite | none | none | `wasm/doc.go` |

At v0.3.10 none of this was manifest-configurable: `RuntimeDecl` carried only
`kind`, `entry` and `module`. It is now, through `ether.runtime.limits`.

**The deadline is the budget to design against, and it is per route.** Verified at
the v0.3.11 tag in `Manager.DeadlineFor` (`internal/plugins/manager.go:507`):
`/ether/view` gets **2 s**, `/stream/` and `/ether/open` **3 s**,
`/ether/v1/kinds/…/resolve` and `/match` **5 s**, `/meta/`, `/ether/metadata/`,
`/catalog/`, `/ether/action` and `/ether/markers` **10 s**, `/ether/job` **5 min**,
and only the `default` arm is 30 s. This documentation previously said a flat 30 s
for the viewer paths, which was wrong for every one of them.

**The 10,000-unit figure is not a viewer clamp.** It is `wasm.Limits.UnitBudget`'s
fallback when a caller passes none (`wasm/wasm.go:158`), charged per call against
host calls plus wall time at 1 unit per 100 µs — about a second of the plugin's own
CPU. A declared `unitBudget`, or the 2^60 ceiling, replaces it. It also does not
exist for a remote plugin at all: `internal/plugins/remote/remote.go` has no budget
logic, so the Python sidecar is bounded by the deadline only.

The routes that must stay fast are the ones a viewer waits on, and the per-route
deadline is what enforces it. Background routes — `/ether/job/`, `/ether/v1/setup/`,
`/ether/action/`, `/ether/tool/`, `/ether/event` — are promoted to the granted
deadline (`manager.go:567`), which is [#475](https://github.com/braedonsaunders/ether/issues/475)
arriving. The **frontend-adapter proxy path** (`/ether/v1/frontend/<id>/…`) is not a
viewer path either; its real bound is the adapter's per-viewer token bucket, 600
requests per minute by default.

The 10,000-unit figure was never a statement about background work; it was never a
statement about the viewer path either.

## What fits, on our own numbers

**A compact hash index does fit, and was measured.** `scripts/probe_hosted_index.py` packs real DAT records into the layout a hosted plugin would store. On six platforms (20,347 records with a SHA-1) the two indexes are 795 KiB raw and **1.0 MiB as base64**, in two KV values, with a binary search costing 2 gets. Per record that is 40 bytes raw, 53 as base64, so a 400k-record catalogue is about **21 MiB** — 43% of the 50 MiB quota, and comfortable in the blob cache (2 GiB) if a shipped index is preferred. Both indexes round-tripped a real lookup, so this is a measurement rather than an estimate.

**Local files fit, and fit well.** `folders.hashStart` does the hashing in the
host, so file size never touches the guest: no 256 MiB problem, no memory problem,
and digests are cached across scans by mtime. `{"pattern":"file"}` then serves
them with host-enforced confinement. This is the shape v0.3.10 was built for.

**Catalogue ingest fits, and is no longer expensive.** 92 DATs is 92 fetches. At
v0.3.10 our measured 320 s of work against ~1 s of compute per call made that
hundreds of resumable calls, and `/ether/job` looked like the answer without being
one: it granted 5 minutes of wall time while `wasm.go` still wrapped each call in its
own 30 s deadline and the same 10,000 units.

Both halves of that are fixed **in v0.3.11, released 2026-11-15 (`cd93361`)**. A job
spans calls
with a continuation token, runs at lowered OS priority, parks while the box is busy,
and uses the owner's granted deadline (12 h) and unit budget rather than the viewer
figures. `ether.schedule` gives hourly ticks that get the same generous limits. So the
right unit of work stops being "as much as fits in one second" and becomes "one
platform, resumable" — which is what [`hosted/src/sources/ingest.ts`](../../hosted/src/sources/ingest.ts)
already does.

**One caveat that changes the design, not the cost.** A scheduled call is a single
ordinary call: `runOnce` posts to the route directly and ignores a `{job: …}` reply,
so a schedule buys regularity but not progress reporting or cancellation. The
continuation job is started by an **owner page action only**. "Builds itself hourly"
and "the owner can watch and cancel it" are two vehicles; pick one per route.

## What does not fit

**Nothing in the provider path, any more.** At v0.3.10 this section held the decisive
objection: "never serve unverified bytes" means hashing the whole file, which inside
the sandbox meant reading it through the guest in ≤ 10 MiB pieces, and because Ether
relays the bytes to the client itself, **the same file downloaded twice**.

In the v0.3.11 branch `http.fetchToCache` streams the download into the host's
library blob cache and returns `{blob, size, crc32, md5, sha1, status}` from one
host-side pass. The bytes never enter the guest, the digests are free, and the blob
is already where a `download` or `range` source serves from. That is the
`http.digest(url)` this document asked for, delivered as a side effect of caching.
Verification is now cheap enough that the rule can be kept at every size we serve.

**The DAT files themselves, whole.** Also fixed. `ps2.dat` from Hasheous is a 34 MiB
ZIP; `fetchToCache` takes it up to 8 GiB into the cache and `archive.open` reads
members out of it in 1 MiB ranges with the bytes never materialised in the guest. Two
costs remain and both are ours to manage: a Deflate range read inflates and discards
up to its offset **on every call**, so a 34 MiB member read in 1 MiB chunks inflates
about 600 MiB in total; and the input must be a cached blob, so an archive sitting in
the owner's own folder still cannot be read (there is no `folders.copyToCache` — see
[contract.md](upstream-contract-history.md#what-the-fixes-did-not-fix)).

**Operator-supplied providers.** Unchanged, and this is now the only real narrowing.
ADR-0002's model is a directory of modules the operator names. A sandbox has no
filesystem and cannot load arbitrary code, so providers become bundled TypeScript or
declarative data.

**Our test suite.** 629 offline Python tests. A port forks them.

## What it would cost

- **Language.** 22,395 lines of Python become TypeScript, including the Logiqx and
  clrmamepro parsers, the Hasheous converter, assembly/ZIP64 with a playlist, the
  save protocol, and the RomM surface. The parsers are the risky part: streaming
  XML in a JS sandbox with no filesystem is a different design, not a translation.
- **Storage.** `providers/dat.py`'s SQLite index has no equivalent. It becomes a
  packed KV index with our own serialisation and binary search, or a runtime lookup
  against a hash API.
- **Two verification implementations**, if the remote plugin stays. ADR-0003
  rejected split runtimes on exactly this ground: the verification rules are the
  thing that must not drift.

## The two shapes that actually work

**A. Hosted, local-only.** A plugin that indexes folders the owner picks, hashes
them in the host, matches them against a compact shipped/ingested index, and serves
them with `file` patterns. No container, no mount, no pairing, no tunnel, secrets in
`secret.get`, confinement enforced by Ether. It is a good product and it is not the
one in [plan.md](plan.md): no providers, no archive.org, no debrid, no DDL.

**B. Remote, as now.** Providers, full-file verification, a mounted path for local
files, and the operator's cost: run a process and give it a mount.

A third shape — hosted local-only *plus* the remote provider plugin — is coherent,
and it is the one ADR-0003 warned about, because it means two implementations of
hashing and matching.

## What it would take from Ether

[upstream/hosted-support.md](hosted-support.md) listed six changes that
would make shape A the full product, ranked by what each unblocks. **Five are
answered in v0.3.11 (`cd93361`)** and one — a host-side hash *lookup*, a
real DAT service — is not:

| Ask | State |
|---|---|
| A — host-side digest of a URL | **in review**: `http.fetchToCache` returns `crc32`/`md5`/`sha1` from the caching pass |
| B — a work budget a catalogue can live in | **in review**: `ether.runtime.limits`, continuing jobs, viewer paths kept tight on purpose |
| C — look up an item by an indexed field | **not filed, still open**: the packed KV index stays the identity index |
| D — ordered range reads over KV | **not filed, still open**: bulk bytes go to `cache.read`, which is enough |
| E — a cursor for `folders.list` | **not filed, still open**: a scan must still treat "exactly 1,000" as truncated |
| F — fetch straight into the cache | **in review**: this is `http.fetchToCache` |

With A, B and F answered, the decisive objection at v0.3.10 — "hosted cannot verify
what it downloads" — no longer applies. What remains is C and E, and neither is
load-bearing while the index is packed by us and served from the adapter.

## What would change this

Nothing now on the critical path. The three things this section used to wait for — a
bounded byte-read, host-side hashing of a URL, and a per-call budget that ingest can
live in — all exist in v0.3.11, released 2026-11-15 at `cd93361`. **v0.3.10 shipped
the day before**, so any code that needs one of them still needs a v0.3.10 fallback;
that is a real constraint for an operator base that has not upgraded, not a statement
that the capability is missing.

A host-side **hash lookup** (a DAT service) would still change the design — it would
remove the packed KV index and its packaging entirely — and it is the one ask that was
never filed.

## Recommendation

Decide the product before the runtime, and note that the runtime no longer decides it
for you. At v0.3.10 the honest framing was "if the library is what providers supply,
hosted cannot verify it". In the v0.3.11 branch it can: one call downloads, digests and
caches a provider file, and the rule this project does not bend survives intact.

The remaining differences are built, not granted: no operator-supplied provider
modules, and a 22k-line port with no test suite on the other side. If the library is
"what I own", hosted is still the smaller build and still the better one. If it is
"what providers can supply", hosted is now a candidate rather than a non-starter, and
the deciding question is how much of `providers/` must become TypeScript to serve
verified bytes.

Build order is in [hosted-plan.md](hosted-plan.md); it changed on 2026-11-15 because
the four requests in step 0 were answered.
