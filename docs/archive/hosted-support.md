# What Ether would need to change for a hosted-only plugin

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Asked on 2026-11-14: "I want hosted, but I need it to support what I need. What
needs to change on Ether?"

This is the answer, measured against `v0.3.10` (`16053c6`). Each item names the
code that constrains us, and what it unlocks.

**Five of the six are answered in the v0.3.11 release branch, which has no tag
yet** (PR [#482](https://github.com/braedonsaunders/ether/pull/482), verified in
[contract.md](upstream-contract-history.md#v0311--the-six-later-requests-verified-in-the-release-branch)).
C, D and E were never filed and are still open.

| Here | Ticket | Issue | Fixes | State |
|---|---|---|---|---|
| A, F | [08](../upstream/08-large-fetch-and-ranged-blobs.md) | [#474](https://github.com/braedonsaunders/ether/issues/474) | Fetch into the cache with digests; ranged blob reads | **answered, released in v0.3.11** |
| B | [09](../upstream/09-manifest-runtime-limits.md) | [#476](https://github.com/braedonsaunders/ether/issues/476) | Manifest-declared limits, clamped | **answered, released in v0.3.11** |
| — | [07](../upstream/07-multicall-jobs.md) | [#475](https://github.com/braedonsaunders/ether/issues/475) | A job that spans calls | **answered, released in v0.3.11** |
| — | [10](../upstream/10-archive-read-hosted.md) | [#477](https://github.com/braedonsaunders/ether/issues/477) | List and read an archive member in the host | **answered, released in v0.3.11** |
| C, D, E | not filed | — | field lookup, ordered KV ranges, `folders.list` cursor | **open** |

C, D and E are not needed while the index is served from the adapter and packed by us; they matter only if Ether's item store becomes the index, or a folder walk
must be complete. They stay here rather than in the issue tracker so the tracker
holds only what is load-bearing. **C is now the one ask whose absence still shapes
our plan** — [hosted-plan](hosted-plan.md) step 6 turns on it.

**The decisive item is answered.** A and F were one thing — a host-side digest of a
URL — and they arrived as `http.fetchToCache`, which streams a download into the
library blob cache and returns `crc32`, `md5` and `sha1` from the same pass. The
sections below are left as written, because they are the record of what was asked
and why; each one now carries its answer.

## A. Host-side digest of a URL — **the blocker** · filed as [08](../upstream/08-large-fetch-and-ranged-blobs.md) · **answered**

**Today.** Verifying a provider download means hashing the whole file. Inside the
sandbox that means reading it through the guest, and the effective single-result
ceiling is **4 MiB** (`MaxHostResultBytes`), not the 10 MiB `MaxFetchBytes`
suggests — the generic cap in `callState.dispatch` applies to `http.fetch` too,
with no exemption. `cache.open` reads a whole blob under the same cap, so the blob
cache cannot be used as large-file storage either. Ether then relays the bytes to
the client itself, so verification downloads everything twice.

**Ask.** Fetch the URL **into the cache** and return digests, not bytes:

```text
http.fetchToCache({ url, headers? }) -> { blob, size, crc32, md5, sha1, status }
cache.read(blob, { offset, length }) -> bytes (≤ host-result cap)
```

Streamed in the host, no bytes returned, cancellable — `folders.hash`'s design
(`internal/plugins/host.go`) applied to a URL. The digests come from the same pass,
so one call both acquires and verifies, and the bytes are already where the
resolver serves from.

**Precedent, not invention.** The hashing loop already exists for granted folders,
`host.http` already has the client, and the blob cache already has content-addressed
refs and a quota.

**Unlocks.** A hosted plugin that serves *verified* provider content, and reads any
file larger than 4 MiB. Without it, hosted means the owner's own files.
hosted can only serve files the owner already has, because everything else would be
served on trust.

## B. A work budget a catalogue can live in · filed as [09](../upstream/09-manifest-runtime-limits.md)

**Today.** 10,000 units per call, priced at 1 unit per 100 µs of the plugin's own
time, so **about one second of compute per call** (`wasm/wasm.go`). Our measured
91-source ingest is 320 s of work. The `/ether/job` route looks like an escape
hatch — 5 minutes, started from a page action
(`internal/plugins/manager.go`, `startActionJob`) — but the sandbox still wraps
each call in `Limits.Deadline`, which defaults to 30 s and is not raised anywhere.
So a job buys 30 s of wall time and the same ~1 s of compute. The unit budget is
also not configurable by manifest or owner config.

**Ask.** Expose `ether.runtime.limits` with server-enforced maxima:

```json
"runtime": { "kind": "hosted", "entry": "main.js",
             "limits": { "memoryBytes": 67108864, "deadline": "120s", "unitBudget": 120000 } }
```

and let the job route's own deadline reach the sandbox.

**Unlocks.** Building a large index inside a 32 MiB instance without a trap, and a
job deadline that means something. Parsing itself is cheap — measured at 0.08 s per
DAT — so the memory ceiling and the deadline matter more for packing and for I/O
than for parsing.

## C. Look up an item by an indexed field

**Today.** `kinds.items` pages: `KindItems(ctx, kindKey, cursor, limit)`
(`internal/plugins/host_kinds.go`). There is no filter, so finding the item that
owns a given SHA-1 is a scan of every item — 127k of them in our measured
catalogue.

**Ask.** An exact-match filter over an indexed field:

```json
{ "kind": "game", "field": { "key": "sha1", "value": "…" }, "limit": 1 }
```

The columns and indexes already exist for facets, so this is a query, not a schema
change.

**Unlocks.** Ether's item store becomes the identity index. It retires the packed
KV index below, retires a second write path, and makes "what is this file?" a host
question rather than a plugin one.

## D. Ordered range reads over KV

**Today.** 50 MiB and 10,000 keys per plugin, values under the 4 MiB result cap,
and `kv.list` is prefix-only (`internal/plugins/store.go`). A binary search over
sharded chunks works, but only if the plugin knows the shard boundaries it chose
earlier.

**Ask.** `kv.range {from, to, limit}` with a cursor, and a documented statement
that bulk binary data belongs in `cache.put` (which is per-library and has
2 GiB, not 50 MiB).

**Unlocks.** Deliberate sharding, and index sizes chosen by measurement rather
than by a quota we have to fit around.

## E. A cursor for `folders.list`

**Today.** 1,000 entries, then it stops, and the result does not say whether the
directory was exactly 1,000 entries or was truncated (`internal/plugins/host.go`).

**Ask.** A cursor, or at minimum a `truncated` flag.

**Unlocks.** A scan that is correct rather than plausibly correct. This is the same
trap the old `local-folders` example worked around by throwing on exactly 1,000
entries.

## F. Fetch straight into the cache · filed as [08](../upstream/08-large-fetch-and-ranged-blobs.md)

**Today.** A 34 MiB Hasheous dump cannot be fetched in one call (10 MiB cap), so it
must be range-fetched and reassembled inside 32 MiB of memory.

**Ask.** `http.fetchTo {url, key}` writing directly to the blob cache, no guest
memory involved.

**Unlocks.** DAT acquisition without reassembly. Lower priority than A, because a
prebuilt index (below) removes the need to parse DATs in the sandbox at all.

## G. A cursor for `archive.open` — new, measured while porting LaunchBox

**Today.** `archive.open(blob, memberIndex, {offset, length})` answers at most 1 MiB
of the member, and a Deflate member is inflated from the start on every call. The
cost of reading a member in 1 MiB chunks is therefore **quadratic in its size**, and
the existing note already says so ("a 34 MiB member read in 28 × 1 MiB chunks
inflates ~600 MiB in total"). For a DAT that is fine. For anything larger it is not.

Measured 2026-11-16 against LaunchBox's `Metadata.zip` (109,633,201 bytes → a
520,275,915-byte `Metadata.xml`, Deflated):

| region read | chunks | inflated | at 1,141 MiB/s |
| --- | ---: | ---: | ---: |
| games only (219.9 MiB) | 210 | 21.4 GiB | 19 s |
| whole member (520.3 MiB) | 496 | 120.4 GiB | 108 s |

The quadratic fit was checked rather than assumed: reading 48 MiB in 1 MiB chunks
inflates 1.15 GiB, which is **1.00×** the model's prediction.

The work is not the problem — 108 s fits a 12 h setup deadline easily. The problem is
that **99 GiB of it is thrown away**, and it is thrown away once per refresh forever.

**Ask.** Either of:

- a cursor: `archive.open` returning a handle with a sequential `read`, so the host
  inflates once; or
- `fetchToCache({ extract: "Metadata.xml" })`, leaving the member in the cache as a
  plain blob, so reads are offset-based against uncompressed bytes and cost `O(n)`.

**Unlocks.** Every metadata source published as a large archive. LaunchBox is the
first one this plugin needs; it will not be the last. It turns a two-minute refresh
into a ten-second one and removes a permanent 120 GiB/refresh of host CPU.

**Workaround shipped.** Read the games region only and stop at `<GameAlternateName>`,
which is 44.5% of the member and turns 120.4 GiB into 21.4 GiB. Images are opt-in for
the same reason.

## H. Read a file the operator placed — new, found while wiring BIOS

**Today.** `folders` exposes `list`, `stat`, `hash` and `hashStart`. It never returns
file contents, and the guest has an 8 MiB response cap, so a file in an
owner-granted folder can be **identified but never served**.

**Why it matters.** RomM's firmware route (`GET /api/firmware/{id}/content/{file}`) is
how a client fetches a BIOS. So a hosted build can tell a client exactly what BIOS each
platform needs, and whether a verified copy is present — and then cannot hand it over.
The Python build served those bytes off the disk it ran on. This is the one feature the
port loses outright rather than moves.

**Ask.** Either:

- `folders.read(root, path, {offset, length})` bounded like `cache.read`, so a file can
  be streamed into a blob and then served through the existing `blobRef` path; or
- the serving short-circuit: a playable source or a content route that accepts an
  owner-granted path directly, and lets the host serve the bytes it already has.

The first is smaller and composes with everything already built, because
`fetchToCache`/`blobRef` serving is verified at this tag.

**Unlocks.** BIOS content, and every other "operator put this file here" case — a
pre-built DAT the operator downloaded by hand, a ROM set they own, a save file they
restored.

**Workaround shipped.** `/api/firmware` serves the full list including per-entry
verified presence (`folders.hash` against the manifest), and `/content` answers **503**
naming this request rather than 404 — because "the plugin cannot serve this" and "this
platform needs no BIOS" must not look the same to a client.

## Ours, not Ether's

- **A prebuilt index is the fallback, not the design.** The prototype (`scripts/probe_hosted_index.py`) packs 20,347 real records into 1.0 MiB of base64, and a 400k-record catalogue into about 21 MiB. Shipping it would remove DAT parsing from the sandbox, and it is now the path used when a source is unreachable rather than the primary one — an index built in the operator's own instance is not a redistribution, so it avoids the licensing question entirely. The obligations and the residual risk for the shipped artifact are in [hosted-plan.md](hosted-plan.md#step-1--ingest-at-setup-from-the-sources).
- **Provider extensibility.** A sandbox cannot load operator-supplied modules, so [ADR-0002](../adr/0002-provider-agnosticism.md)'s directory of providers becomes bundled TypeScript or declarative descriptors.
- **The port.** 22,395 lines of Python, including two DAT parsers, ZIP64 assembly
  with a playlist, and the save protocol.

## If A is declined

Hosted is still worth doing as a **local-file library**: host hashing, `file`
patterns, an index built from sources the owner fetches, no container, no mount. It
is not the provider aggregator in [plan.md](plan.md), and it should be described
as what it is rather than as a smaller version of the same thing.

## How these were measured

- Packed index: `python3 scripts/probe_hosted_index.py --fetch gb nes snes genesis n64 gba`
- Parse cost: 0.46 s for six MAME softlists (13.4 MiB, 20,347 records), Python.
- DAT sizes: `Content-Length` on `mamedev/mame@mame0289/hash/*.xml`.
- Sandbox limits and the job deadline: read in `internal/plugins/wasm/wasm.go`,
  `internal/plugins/hosted.go`, `internal/plugins/manager.go`.
- Download cost per source: the 92-source bootstrap run recorded in
  [phases.md](phases.md) (~320 s, dominated by network and enrichment rather
  than parsing).
