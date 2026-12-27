# The hosted build plan

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The answer to "could this run hosted-only?" is yes, and the catalogue is meant to
be **built on the fly**, not shipped as a CI artifact. That preference decides the
order below and the tickets that were filed for it.

The measurements are in [hosted-runtime.md](hosted-runtime.md); the reasons for
each ask are in [upstream/hosted-support.md](hosted-support.md); the four
filed requests are [07](../upstream/07-multicall-jobs.md),
[08](../upstream/08-large-fetch-and-ranged-blobs.md),
[09](../upstream/09-manifest-runtime-limits.md) and
[10](../upstream/10-archive-read-hosted.md).

**Revised 2026-11-15 at the v0.3.11 tag.** All four requests in step 0 are answered
in **v0.3.11, released 2026-11-15 at `cd93361`**
([contract.md](upstream-contract-history.md#v0311-at-the-tag-re-read-after-release)). Every
claim was re-read at the tag rather than carried over from the pre-release branch,
and one did not survive: the "30 s viewer budget" is really a per-route deadline,
with `/ether/v1/kinds/…/resolve` at 5 s.

**This is now the only plan.** [ADR-0009](../adr/0009-hosted-only.md) makes the hosted
build the product and retires the Python sidecar once its features are ported; the gap
list and the order are in that ADR. The dual-version support commitment therefore has an
end date: while the Python build exists it still runs on v0.3.10, but the hosted build
requires v0.3.11 and, once the port finishes, so does the project.

## What is built (2026-11-15)

Built against the v0.3.11 contract and to be installed once a tag carries it. Every
item below has tests; the counts are honest rather than aspirational.

| Piece | Module | Notes |
|---|---|---|
| Host contract | `host.ts` | v0.3.11 data services, kind item store. `MemoryHost` lives in `testing/` because it needs Node's crypto and zlib, and it was reachable from the guest |
| Reading a source | `sources/blob.ts` | `fetchToCache` + 1 MiB ranged reads + `archive.open`. The 4 MiB chunker and the guest digester are **deleted** |
| DAT ingest | `sources/ingest.ts`, `dat.ts` | One platform per call, atomic write, progress in KV |
| Hasheous dumps | `sources/hasheous.ts` | The 17 ZIP platforms. **Parity measured** against `providers/hasheous.py`: 539 records / 539 games / identical hashes on a real Arduboy dump; `scripts/hasheous_parity.ts` re-runs it |
| Manifest | `manifest.json` (generated) | `runtime.limits` with a declared heap; `schedule`; network allowlist derived from the pinned sources |
| Verification | `sources/verify.ts` | One host call: download, digest, compare, return a source naming the **cached blob** so nothing downloads twice |
| Items | `intake/items.ts`, `intake/publish.ts` | Stable ids, container before children, batched, removals from a record of what we published |
| Building | `/ether/job/build-catalogue` | Owner action, one platform per call, ingest then publish, resume token |
| Refreshing | `/ether/sync` + `sources/refresh.ts` | One HEAD per source; re-ingests only what moved. Fingerprints stored only after a successful ingest |
| Provider | `providers/archiveorg.ts` | The measured query shapes from [archive-search.md](archive-search.md) |
| Resolution | `intake/resolve.ts` | `POST /ether/v1/kinds/{kind}/resolve`, inside the 30 s viewer budget |

**What is not built, stated plainly:**

- **The owner's button.** The build job exists and is tested, but the console entry
  point is a `pages` contribution plus a ViewSpec, and the ViewSpec dialect has not
  been verified. Declaring one on a guess is how a plugin fails to load.
- **Prefetch for large files.** Resolution verifies inline up to 8 MiB; a disc image
  has to have been prefetched, and nothing prefetches yet. Until it does, an optical
  platform resolves to "prefetch it" rather than to bytes.
- **Provider coverage.** One provider, direct downloads only. No debrid, no usenet, no
  archive-extraction — the 30% of archive.org lookups that are wrapper-only stay
  unresolvable, exactly as measured.

## The shape being built

A **hosted TypeScript plugin**: the same RomM surface to Grout, the catalogue
fetched and indexed at setup from the pinned sources, provisioning content through
host-side digests, and both large-file and archive access done in bounded host
calls. Ether's item store is **not** populated in v1 — see step 6 for why that is
a decision rather than an omission.

## Step 0 — The four requests that make on-the-fly possible · **answered, released in v0.3.11**

Filed 2026-11-14, answered 2026-11-14 in the v0.3.11 branch. Each was independent and
three had working fallbacks, so nothing stopped while they were considered.

| Ticket | What it fixes | Answer |
|---|---|---|
| [07](../upstream/07-multicall-jobs.md) | A job spans calls instead of being one | `continueInMs` + an opaque `continuation` from an owner action; 12 h, 1e6 calls, cancellable between calls. **Also shipped, unfiled:** `ether.schedule` at ≥ 15 m, which fires the route directly and so cannot carry a job |
| [08](../upstream/08-large-fetch-and-ranged-blobs.md) | Fetch into the blob cache with digests; read by range | `http.fetchToCache` → `{blob, size, crc32, md5, sha1, status}`; `cache.read` 1 MiB ranges; direct `http.fetch` 10 MiB now actually reachable |
| [09](../upstream/09-manifest-runtime-limits.md) | Manifest-declared limits, clamped | `ether.runtime.limits`; **`memoryBytes` still defaults to 32 MiB, so it must be declared**; only viewer paths stay tight |
| [10](../upstream/10-archive-read-hosted.md) | List and read an archive member in the host | `archive.list` and `archive.open(blob, memberIndex, {offset, length})`, 1 MiB ranges, extensive ZIP hardening. **Input must be a cached blob** |

**Why four and not one.** Measured against real DATs: parsing is cheap (0.08 s a
file), so compute is not the blocker for ingest. The blockers were arithmetic and
size — how many calls, and how many bytes a single call may carry. All four were
addressed together, which means the fallbacks can be retired rather than maintained.

**One thing nobody filed, and it shapes step 1.** `ether.schedule` exists and is the
natural way to keep a catalogue current, but `runOnce` posts to the route directly
and ignores a `{job: …}` reply. So:

- **scheduled** → regular, generous limits, no progress, no cancel, no playback yield.
- **owner action** → a continuation job with visible progress and cancellation.

Pick per route. Our ingest is already one platform per call, so both work; the
difference is what the owner can see and stop.

## Step 1 — Ingest at setup, from the sources

This is the target, and it is what an ordinary ROM manager does when you add DATs.

- The hosted plugin fetches each pinned source with `http.fetchToCache` (default
  8 GiB ceiling, digests free, bytes never in the guest), reads ZIP members with
  `archive.open` in 1 MiB ranges, parses one platform per call, and writes its packed
  records to KV. **Built.** The v0.3.10 chunked fetch and the guest-side digester are
  deleted rather than kept as a fallback: one way to read a source, and a host without
  the data services says so by name.
- Progress lives in KV, so a job that is interrupted resumes. Each platform write is
  atomic — hash tables and games first, metadata last — so a crash mid-write leaves the
  previous revision in force.
- **Two triggers, deliberately.** `/ether/job/build-catalogue` is the owner's build: a
  continuation job, one platform per call, ingest then publish. `/ether/sync` is the
  schedule: one HEAD per source and a re-ingest only for the ones whose validator
  moved. They are not interchangeable — `runOnce` posts a scheduled route directly, so
  a scheduled call cannot be a continuation job and has no progress or cancel.
- **Where the guest still works.** Only the DAT parse, the dump conversion and the
  pack. Hashing and inflating moved into the host, which is why this fits a declared
  heap instead of a clever one.
- `scripts/probe_hosted_index.py` is the format oracle: it packs the same tables
  from the same sources and proves a lookup still answers after any change.
- `scripts/build_index.py` still exists, but as the **fallback path and the
  verifier** — it produces the artifact used when a source is unreachable, and
  the reference the plugin's own pack is compared against.

Acceptance: a clean install with no artifact ingests the full pinned set, reports
per-source progress, and answers a real SHA-1 with its DAT record.

**Licence, measured this time.** MAME hash lists carry `license:CC0-1.0` per file,
so anything derived from them redistributes freely. libretro-database is
**CC-BY-SA-4.0** at the repository — not the CC-BY-4.0 this repository's
`dat-sources.json` used to claim, now corrected — with share-alike obligations, and
its DAT headers credit `no-intro.org`. Hasheous' terms are silent on
redistribution and explicitly disclaim the licensing of its sources; its dumps page
permits use in *your local ROM manager*. No-Intro and Redump publish DATs for use
and **grant no redistribution licence we could find**.

**On-the-fly is the better answer to all of that.** An index built in the operator's
own instance from sources they fetched is not a redistribution, so the share-alike
and silence questions do not arise for it. The licensing analysis below therefore
applies to the **fallback artifact**, and narrows to: what may we ship when the
sources are unreachable?

**Decision (2026-11-14): the fallback artifact ships the whole set, not CC0-only.**
It therefore carries the strictest term in it: CC-BY-SA-4.0, with attribution,
share-alike, and a `NOTICE` naming every source, its version and its licence. Four
obligations come with that:

1. **Provenance per record**, so a source can be withdrawn without rebuilding the
   world and so attribution can be emitted per item. The pack already needs a
transformation id per entry to survive DAT revisions; carrying `src` is nearly
free.
2. **Ask Hasheous in the open** — a GitHub issue on `gaseous-project/hasheous`
   asking whether a derived hash index may be redistributed. Their silence is not
   a yes, and the ask costs one message.
3. **Keep a no-pack install mode.** Ingest from sources at setup for an operator
   who will not take a redistributed pack, and as the fallback if a source objects.
   This exists today `(scripts/fetch_dats.py)` and must not be deleted.
4. **Say what it is** in the README: a derived index of names, sizes and hashes,
   not the DAT files, licensed CC-BY-SA-4.0, with each authority credited.

Residual risk, stated plainly, and it is now a risk for the **fallback only**:
No-Intro and Redump have not granted anything, and EU database rights can apply to
substantial extraction even when the individual facts are not copyrightable. An
index built in the operator's own instance is not a redistribution and does not
carry this exposure; a shipped pack does.

## Step 2 — The plugin skeleton in TypeScript

**Started 2026-11-14** in [`hosted/`](../../hosted/README.md). Node 22.6+ runs the
TypeScript directly by stripping types, so there is no build step and no runtime
dependency; the only reason to install anything is the typechecker.

What exists: the Ether entry point `handle(request)`, the adapter prefix handling
for both call paths, the P0 RomM routes, the item payload with the keys Grout
actually reads, the packed index reader, and an in-memory host so the surface runs
with no Ether in the loop. **29 tests**, including a cross-language check that the
TypeScript packer produces byte-identical tables to
`scripts/probe_hosted_index.py`.

What is deliberately absent: saves, devices and firmware, which need durable
per-viewer storage; and any resolution at all. Mixing them in would hide whether
the core works.

The host services are injected, so the four tickets can be reviewed without
blocking this: `MemoryHost` answers all six calls, and a missing service throws
`HostServiceMissing`, which the router turns into a 503 carrying the ticket number
rather than a 404 that would say the game does not exist.

Acceptance: `tools/grout-validation` passes against the hosted plugin exactly as it
does against the sidecar, with verification stubbed. **Not yet run** — the
harness needs bytes to download, and content currently redirects to a host-minted
URL that does not resolve without Ether.

## Step 3 — Identity from the packed index

Hash lookup in KV (two gets, measured), then the record decides the item. This
replaces `providers/dat.py` for the hosted path, and nothing else in the pipeline
changes shape: same tiers, same "unverified is never served" rule. The index is
built by [step 1](#step-1--ingest-at-setup-from-the-sources), not fetched.

A **200k-record ceiling per platform** is a reasonable first target: the packed
tables for that size are 7 MiB, the sort scaffolding fits alongside it in 32 MiB,
and it covers every cartridge platform measured. At v0.3.10 larger sets needed
[09](../upstream/09-manifest-runtime-limits.md) to raise memory, or a two-pass pack
that wrote shard by shard. **In the v0.3.11 branch memory is declarable up to 4 GiB**
(2 GiB owner ceiling), so the ceiling is now a number in the manifest rather than a
design constraint — but the *default* heap stays 32 MiB, so a manifest that omits
`memoryBytes` gets exactly the old behaviour and should be treated as a bug.

Acceptance: a known file resolves to its DAT record; an unknown one is unresolved,
not approximated.

## Step 4 — Resolution and verification

Search providers → candidate → `http.fetchToCache` with digests → serve from the
cache. Debrid cache status still comes from `sources.resolve`, and the owner's
`Debrid.CachedOnly` stays the policy.

This is the step the whole project exists for, and it was the one blocked at v0.3.10:
"never serve unverified bytes" plus "the sandbox will not hold a 700 MB image" meant
the provider path had to stay remote, and it downloaded every file twice.

**In the v0.3.11 branch it is one host call.** `http.fetchToCache` streams the
download into the library blob cache and returns `{blob, size, crc32, md5, sha1,
status}` from the same pass. The bytes never enter the guest, so a 700 MB PS2 image
costs no memory and no hashing compute — we compare three digests against the packed
index and serve the blob. One download, verified, cache-resident.

Two rules to keep explicit in the code:

- **A `null` from `fetchToCache` is a failure, never a pass.** It errors on non-2xx,
  on overflow and on quota; it does not return a truncated blob. Do not treat a
  partial result as "nothing to compare".
- **Do not fall back to guest hashing.** If the host service is missing (v0.3.10, or
  a sidecar), the answer is the remote runtime — not a second hashing implementation
  on the sandbox side, which is the drift ADR-0003 exists to prevent.

Acceptance: a candidate that fails its digest is never served, and a verified one
is served once rather than twice.

## Step 5 — Local files, if we want them

`folders.hash` jobs for the scan, `{"pattern":"file"}` for serving. There is no
256 MiB problem here, because the host does the hashing. This is the half that
works today without step 0.

Acceptance: a folder of files becomes a browsable, verified library with no
container and no mount.

**Caveat:** `folders.list` stops silently at 1,000 entries. Until item E ships, a
scan must treat "exactly 1,000" as truncated and refuse to call the library
complete.

## Step 6 — The native library, deliberately deferred

Everything up to here serves through the **adapter**, which reads the packed index
and the provider results directly. Ether's **item store** — the thing the console's
plugin-library browser, the Rules tab and the facets read — stays empty.

What that costs today: the console shows the library with nothing in it, so
browse, search, sorts, facet pickers and owner rules have nothing to act on. Note
that this is independent of `present.adapterOnly`: the console renders plugin
libraries either way, and `adapterOnly` only governs the Plex, Jellyfin and
Stremio presentations. Filling the store is therefore a console feature, not an
adapter one.

**Why it is not in v1: the sync, not the serving.** The mechanics:

- Items reach the store through `kinds.upsert(kind, items[])`, at 50 units a call,
  with the items serialised in the call arguments.
- The catalogue is **126,629 games under 92 platform containers**. How long the first
  fill takes depends entirely on the per-call budget, and that is no longer a fixed
  10,000 units: from v0.3.11 (released 2026-11-15, `cd93361`) setup, actions, events
  and jobs are promoted to the granted deadline, so they get hours. At v0.3.10 the
  same work was "hours of partially populated library"; now it is bounded by how many
  calls a job makes, not by how much one call may do.
- **`/ether/v1/kinds/` is a viewer path; the RomM adapter proxy is not.** Whatever
  budget the sync gets, the kind routes are deadline-bound per route — `/resolve` and
  `/match` at **5 s**, the other kind routes at 10 s — and never by a flat 30 s. The
  adapter proxy (`/ether/v1/frontend/<id>/…`) instead follows the granted deadline
  behind a 600 req/min per-viewer token bucket. Neither is a place to do real work:
  a browse render must stay a lookup, never a pack and never a download.
- Pull sync still has a 15-minute floor and runs its route as a **single ordinary
  call**, so a sync tick cannot enqueue a continuation job. The same rule as step 1:
  schedule for regularity, owner action for progress and cancellation.

**Ask C is about the second sync, not the first.** To avoid re-upserting
everything every tick, the plugin must know what the store already holds.
`kinds.items` pages and cannot filter, so checking one item means paging through
126k of them — worse than just writing them again. C (exact-match lookup on an
indexed field) turns that into one call per item checked, which is what makes
incremental sync cheap. Without C, push mode and an etag per item can carry the
load, but the plugin cannot answer "is this already there?" without help. **C is the
one ask from [hosted-support](hosted-support.md) that the v0.3.11 branch
did not answer**, so this constraint is unchanged.

**Go/no-go before building it.** Ether's own release note describes rules over a
"20k-item library" staying fast. Ours is six times that. Before committing to the
store, populate it with the real 126,629 items and measure console browse, search
and rule evaluation. If that is slow, the answer is to stay adapter-served and ask
for the scale work, not to ship a library that stutters.

What the native library would buy once it works: console browse, search, sorts and
facet pickers over the real catalogue; owner rules on year, rating, genre and
language ([filters.md](filters.md)); `unavailable` markers that finally mean
something; and discovery in Plex and Jellyfin if `adapterOnly` is ever dropped.

What it costs: a second representation of the catalogue beside SQLite, with a
stable id scheme and delete handling to keep the two from drifting.

## What each step buys

| Step | Unblocks | Depends on |
|---|---|---|
| 0 | Ticket 07 for the loop, 08 for size, 09 for memory, 10 for archives | **answered, released in v0.3.11** |
| 1 | On-the-fly ingest; no shipped license exposure | 07 for progress, 08/10 for size; a chunked fetch on v0.3.10 |
| 2 | Parity with the sidecar | 1 (for identity later) |
| 3 | Verification without SQLite | 1, plus a declared `memoryBytes` |
| 4 | The product | 3, 8 |
| 5 | The owner's own files | nothing (works today) |
| 6 | Native browse, rules, facets | C, plus a scale measurement; B is answered |

## Risks worth naming

- **No Python.** 22,395 lines ported, and the two DAT parsers are the risky part.
  Step 1 removes the need to port them at all, which is the main reason it comes
  early.
- **Two versions in the field.** Every capability in step 0 exists on v0.3.11,
  released 2026-11-15 — but v0.3.10 shipped the day before it. The shipped code keeps
  its v0.3.10 fallbacks — the chunked fetcher, the guest digester, the 32 MiB
  assumption — and the plan must not quietly assume otherwise
  ([contract.md](upstream-contract-history.md#when-the-pin-moves-again)).
- **Two implementations** if the sidecar stays for providers. The verification rule
  is the one thing that must not drift; sharing step 1's artifact is how it stays
  honest. Note that step 4 no longer *forces* the provider path to stay remote, which
  makes the split a product decision rather than a capability one.
- **A scheduled job is invisible.** The generate-and-forget shape has no progress and
  no cancel, and it cannot be a continuation job. Prefer the owner action, and when a
  schedule is added, make it call a route that reports what it did.
