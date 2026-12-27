# ADR-0028: Large temporaries get their own cache namespace, and the index is kept warm first

- **Status:** Accepted, **amended the same day: the `scratch` kind is not shipped** (see the end)
- **Date:** 2026-11-21
- **Amends:** [ADR-0024](0024-index-in-the-blob-cache.md) (how an evicted index is noticed, answered
  and rebuilt)
- **Related:** `manifest.json` (`mediaKinds[1]`, `scratch`), `hosted/src/library.ts` (`TEMPORARY_KEY`),
  `hosted/src/sources/blob.ts` (`intoTemporary`, `BlobStore.fetch`, `archiveForChecking`, `extract`),
  `hosted/src/routes/jobs.ts` (`metadataStep`), `hosted/src/intake/keep.ts`,
  `hosted/src/intake/maintain.ts` (phase 3b), `hosted/src/index-catalogue.ts`,
  [upstream/contract.md](../upstream/contract.md#data-services),
  [upstream request 38](../upstream/38-cache-eviction-by-value.md) (ether#631)

## Context

Everything this plugin caches went into one blob namespace, its library's: 2 GiB, swept least recently
opened first, with no delete, pin or priority (contract, "Blob cache quota and eviction"). It held two
kinds of blob:

- **Small and expensive to lose.** The 73 per-platform index blobs (ADR-0024; ~125 MiB together, each
  a full import to rebuild, all of them a ~90-minute Build), set indexes, Minerva listings and DATs,
  LaunchBox texts, clone lists, and the verified game files Ether serves.
- **Large and needed once.** Disc archives fetched to check one member (300 MB to 1.2 GB), dumps read
  by an import, the 110 MB LaunchBox ZIP and its 521 MB extract.

`intake/keep.ts` already re-opened the verified files before each large write, because 39 of 41 had
been evicted. It did not cover the index. Measured on 2026-11-21: a test that prepared five multi-disc
sets (332 MB, 472 MB, 877 MB, 1.18 GB, 776 MB) left **69 of 73 platforms marked
`idx:v1:<slug>:lost`** (`blobcache: blob not found`). `/api/roms` then answered `total: N, items: []`
and `/api/roms/{id}` 404 for nearly every platform, and maintenance re-imported one lost platform per
15-minute tick.

Upstream request 38 asks for a delete or a temporary hint; nothing is released.

## Decision

### 1. A second media kind, with no library, for its namespace

The manifest declares a second kind, `scratch` ("Temporary downloads"), with one playable level and
no `library` block. Read in Ether v0.3.16 and recorded in the contract:

- `cacheWriteCheck` accepts a write to `pk-<plugin>-scratch` because it checks the declared kinds,
  not libraries; the namespace is created on first put with its own quota, and `Put` sweeps only
  its own namespace. A temporary written there can evict only other temporaries.
- With no `library.name`, Ether creates no library, no items, no sync, and no install line.
- Reads by ref (`cache.read`, `archive.*`) search every namespace the plugin owns, so nothing that
  reads a temporary had to change.

**What moved there** (`BlobStore.fetch(…, {temporary: true})` and `intoTemporary`):

| Write | Size | Was | Now |
| --- | --- | --- | --- |
| Archive fetched to check a member (`archiveForChecking`), including disc sets | 300 MB–1.2 GB | library | temporaries |
| DAT read by an import (`BlobStore.text`) | KB–MB | library | temporaries |
| Dump read slice by slice (`BlobStore.archive`) | up to 173 MB | library | temporaries |
| LaunchBox `Metadata.zip`, and `Metadata.xml` extracted from it | 110 MB, 521 MB | library | temporaries (the extract follows its source) |

**What stays in the library namespace, and why:**

- A verified member extracted from an archive: `BlobStore.extract` now names the library key, because
  without one Ether writes next to the source (now the temporaries namespace), and Ether opens a
  playable `blobRef` only from the item's library namespace (`kindstreamDeps`).
- A file downloaded and verified directly (`acquire`): it is served as its own `blobRef`.
- An archive handed to Ether as a container volume (`unverifiedMember`): `archiveForChecking(…,
  {durable: true})`, which also refuses to reuse a recent temporary copy.
- The BIOS pack and saves: served as frontend blob descriptors, which Ether opens only for a key that
  is a visible library.
- Everything written with `cache.put`: index, set index, Minerva, LaunchBox texts, clone lists, dump
  signature chunks, OpenVGDB (8.7 MB, recorded by ref).

**Fallback.** If the host refuses the temporaries key (`permission denied: cache`, checked before the
fetch opens, so nothing is downloaded twice), the write goes to the library key as before, and later
writes in the same instance skip the attempt.

**Migration.** None needed. Temporaries already in the library namespace are never opened again and
age out there; recent-archive notes written before this have no `durable` flag and count as
temporary, which costs at most one download.

**Accepted costs.** The kind is listed under the console's catalogue sources (health "unknown", no
count) and in the setup payload. A kind can never be removed by an upgrade (`ValidateMediaKindsUpgrade`).
A library-less kind gets the default 2 GiB and **no TTL**, whatever it declares, so the namespace is
swept by size only. It is not purged on uninstall, though it stays inside, and swept by, the shared
cap. The plugin can now use up to 4 GiB of cache. And the separation is not airtight: the shared cap
(min(10 GiB, 5% of the cache disk, the free-space floor)) still evicts across namespaces on a cache
disk under 80 GiB.

### 2. Keep-warm by value, index last

The write guard (`keepVerifiedGuard`, unchanged trigger: every 64 MiB written, only in a call with at
least 10 M units) now refreshes three tiers, least valuable first, each with its own time, so the
most valuable end newest and a long ROM list cannot starve the index:

1. verified files, newest first within 1 GiB (as before, 2 s);
2. the catalogue's small blobs, every ref found behind the KV pointer prefixes in
   `CATALOGUE_POINTER_PREFIXES` (2 s, at most 1,000 records);
3. every index blob, through `IndexStore.probe` (5 s): one byte each, and a blob found gone is marked
   lost on the spot. Measured: 73 platforms are 74 `kv.get`s and 73 one-byte `cache.read`s, about
   1,850 units.

The guard wraps every large write, including the prepare job's archive downloads and extracts, which
is the path that did the multi-disc downloads. With (1) in place it matters for what still lands in
the library namespace (a verified disc extract, the BIOS pack), for a host that refuses the
temporaries key, and for the shared cap.

### 3. A lost index answers consistently, and comes back in one slice

*Amended by [ADR-0073](0073-a-lost-platform-is-unlisted-everywhere.md) (2026-12-05): a lost platform
is now left out of `/api/platforms`, a page filtered to it answers 503, and `/api/roms/identifiers`
answers 503 while any platform is lost. The reading of Argosy below ("deletes nothing on it") is
wrong at Argosy 3.3.0: a full pass removes the unseen rows of every listed platform unless the
delete list names them.*

- **Maintenance** re-imports every lost platform its slice can afford, ahead of format re-imports,
  instead of one per slice. A lost dump platform still waits for a path allowed to read dumps.
- **`/api/roms`** leaves a lost platform out of both `total` and `items`. A blob found gone during the
  walk is marked by the read and the page is computed once more without it.
- **`/api/roms/identifiers`** answers 503 when any platform's ids cannot be stated (no published
  record, and neither `idx:v1:taken` nor the blob holds them). A lost platform that was published is
  listed from its published record, as always.
- **`/api/roms/{id}`** (and the content routes) answer 503 for an id `idx:v1:taken` places on a lost
  platform, not 404. Saves listed by platform still find the platform from the error.

**Why this shape, against the clients.** Grout pages until a short page; Argosy treats a short page
as the end, deletes nothing on it, and reconciles deletions only from `/api/roms/identifiers`. So an
empty, consistent listing for a lost platform costs a sync that platform's updates and nothing else,
while a 503 for the whole listing would stop every client's sync for one of 73 platforms. The two
places where a wrong answer deletes data are the delete list and a 404 for a known game, and those
answer 503: Argosy with no identifiers deletes nothing (docs/romm-api.md, "Degrades (no deletions)").
Ether relays the 503 and body but not `Retry-After` (contract), so the body says
`retry_after_seconds: 900`. `/api/platforms` keeps reporting the platform's count: the games exist,
and a client that saw a count of 0 might drop the platform.

## Consequences

- A five-set multi-disc prepare evicts only temporaries; the index, set indexes and verified files in
  the library namespace are untouched by it (tested with per-namespace quotas in `MemoryHost`).
- Lookups by hash (`/api/roms/by-hash`) for a game on a lost platform still answer 404 until it is
  re-imported.
- Not verified on a live install: that Ether accepts the manifest upgrade on an installed plugin, the
  catalogue-source row as the owner sees it, and the namespace directory appearing under the blob
  cache. All three are read in source at the tag and exercised there with `go test -overlay`.
- When ether#631 ships a delete or a temporary hint, (1) can stay (it costs nothing) and (2)'s ROM and
  catalogue tiers can be dropped.

## Amendment, 2026-11-21: the kind is not shipped

The owner chose not to declare `scratch`. Ether keeps a declared kind for ever
(`ValidateMediaKindsUpgrade` refuses an upgrade that drops it), shows it as a catalogue-source row,
gives it no quota or TTL without a library (`KindCatalog.setQuota`), and does not purge its cache on
uninstall. A fix in Ether ([#631](https://github.com/braedonsaunders/ether/issues/631): a delete, or a
temporary hint) would make it unnecessary, and it could then never be removed.

So `intoTemporary` writes to the library namespace (`useTemporaryNamespace`, off), and the index is
protected by keep-warm alone: before every 64 MiB of large writes the index blobs are opened **last**,
so they are the newest blobs in the namespace and a single write of up to ~960 MiB cannot reach them.
The live failure happened because the index was not in that set at all. The namespace code and its
tests stay, switched on in the tests, for the day Ether can do this without a permanent kind. The
rest of this ADR (keep-warm tiers, lost-index answers, re-importing every lost platform in one slice)
stands.

## Note, 2026-11-21: v0.3.17 can delete

ether#631 is fixed in the v0.3.17 preview (`cache.delete`, `e62c48228`; contract, "v0.3.17 preview").
[ADR-0030](0030-delete-temporaries-on-v0.3.17.md) deletes each large temporary once used on a host that
has the call, and keeps everything here as it is on v0.3.16. Keep-warm stays on both, as the safety
net rather than the protection: on a host that deletes, temporaries are not counted towards its next
refresh. The `scratch` namespace remains unshipped, and with a delete it is not needed.
