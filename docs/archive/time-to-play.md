# Time to play, measured

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The goal is to start a game as quickly as possible **with certainty that it is the
game asked for**. Those two pull against each other, so this measures how much the
certainty actually costs, on real data, rather than assuming.

Everything below was measured on 2026-11-13 against live services and a real
provider. Numbers are min–max over repeated runs, not a single sample.

## Does the certainty cost anything?

**No. It costs about half a millisecond.**

| Step | Measured |
|---|---|
| Hash a 128 KB ROM (CRC32+MD5+SHA-1 in one pass) | **0.3 ms** |
| Hash a 512 KB ROM | 1.0 ms |
| Hash a 32 MB DS ROM | 66 ms |
| Local catalogue lookup (2,340 records) | **0.14 ms** |
| Verify against the record + write to cache | **0.5 ms** |
| Second request, cache hit | 0.1 ms |

Hashing runs at **~500 MB/s** single-threaded. Verifying a handheld-sized ROM is
therefore free in human terms — it is 0.01% of the time the network takes.

The download-then-verify design was chosen over streaming with late verification
because late verification serves bytes before knowing whether they are right. The
measurement says that caution costs 0.5 ms, which settles the trade: there is no
latency argument for the risky version.

## Where the time actually goes

Time to first play of one Game Boy game, warm path:

| Step | Cost | Share |
|---|---|---|
| Provider search | 511–580 ms | ~13% |
| Provider `describe` (560-file listing) | **1027–1107 ms** | ~25% |
| Download, first byte | **1410–3936 ms** | **~60%** |
| Download, remaining bytes (128 KB) | ~0 ms | — |
| Hash + verify | 0.5 ms | ~0.01% |
| **Total** | **~3–5.5 s** | |

**The network is 99.9% of it, and archive.org's first-byte latency is the single
largest term.** A cold item measured 3.9 s to first byte; a warm one 1.4 s. That
variance is the whole story, and it is not something verification can fix.

A Hasheous `ByHash` round trip costs **261–886 ms**. That is worth knowing,
because the obvious design — check locally, then ask Hasheous — pays it twice for
nothing when the local catalogue already has the hash.

## What the real-data run proved

Two live tests, both against real provider content.

### Certainty: no false accepts

546 real Game Boy files from a public provider set, checked against a No-Intro
catalogue built from a Hasheous dump:

| Result | Count | Share |
|---|---|---|
| SHA-1 matched a No-Intro record | **429** | **79%** |
| Hash known but disagreed | **0** | **0%** |
| Hash absent from the catalogue | 117 | 21% |

**Zero false accepts.** The 117 unmatched files were inspected: 47 fan
translations, 22 colourisation/enhancement hacks, and the rest other ROM
modifications. Every one of them is a *different file* from the canonical dump,
and every one was correctly refused rather than served as the game.

That is the certainty requirement demonstrated rather than asserted: a modified
ROM does not verify, so it cannot be served.

### A finding worth keeping

One game's `(USA)` file has the **same SHA-1** as its `(Europe)` record.
The bytes are identical; only the label differs. So the catalogue item's name and
the provider's filename disagree while the hash agrees — and the hash is what
decided it.

This validates the whole architecture: **identity is the hash, the name is a
label.** A design that matched on titles would have got this wrong in both
directions — rejecting a correct file, or accepting a hack with a similar name.

### End-to-end with real bytes over HTTP

A freely distributed homebrew Game Boy ROM, full path:

```
downloaded     7,285 bytes in 1.41 s      (archive.org latency, not size)
record built   '<homebrew game> (World)' size=7285
selection      the item's one ROM file, on sha1
verified       0.5 ms  -> sha1 the record's
second request cache hit in 0.1 ms
```

## The optimisations, implemented and measured

All three are now in the code. What each actually bought, re-measured after the
change against the same live provider:

| Optimisation | Before | After | Saved |
|---|---|---|---|
| **`describe` cache** (`providers/describecache.py`) | 1026 ms per game | **0.0 ms** | **1026 ms per game after the first from a set** |
| **Local-first identification** (`providers/identify.py`) | 641 ms per unknown hash | **0.32 ms** for a hash the catalogue knows | **~2,000x**, and 0 network calls |
| **Prefetch on game page** (`providers/prefetch.py`) | 1141 ms at Play | **1 ms at Play** | **1140 ms**, moved off the critical path |

A realistic flow — three games browsed from one 560-file set — went from **4511 ms
to 2722 ms**, a 40% cut, with the remainder now dominated by `search` rather than
`describe`.

The prefetch measurement, with real bytes over HTTP:

```
A  play without prefetch :    1141 ms      <- viewer waits
B  page open (returns)   :       0 ms      <- download starts in background
   play after prefetch   :       1 ms      <- already verified and cached
```

Play delay removed: 1140 ms. The verification still happens — the prefetched file
hashes to the record before it is served — it simply happens while the viewer is
reading the game page instead of after they press Play.

### What each one does and does not do

- **`DescribeCache`** memoises `provider.describe` per `(provider, item)` with a
  600 s TTL and a bounded size. It does **not** cache `resolve` URLs, because a
  provider may mint a short-lived signed URL that would 403 on reuse, and it does
  not cache bytes, which `content` owns with a different invalidation rule.
- **`Identifier`** asks the local index first and the authority second, and caches
  answers — including misses, because otherwise every unrecognised file would ask
  forever. A service failure returns the local answer with the failure noted, so an
  outage never becomes a verdict about a file.
- **`Prefetcher`** has two workers, a 64 MiB ceiling, one fetch in flight per item,
  and fires only on a detail view. Failures are silent: nobody asked for the
  download, so nobody is told it failed, and it must never become an error path.

### The dead-tap problem, and the index that fixes it

Measured: a Game Boy catalogue built from a No-Intro dump holds **2,340 games**, and
one real provider set can supply **419 of them**. Listing all 2,340 means four taps
in five end in a 503 — worse for a viewer than a smaller library, because the first
is a broken promise and the second is just a smaller shelf.

`providers/availability.py` is a hash → location index, populated for free from the
listings that `describe` already returns. It fixes both problems at once:

| | Before | After |
|---|---|---|
| Games listed | 2340 (82% unusable) | **419, all servable** |
| Resolving a known game | ~1,500 ms (search + describe) | **0.005 ms** |
| Cost to build | — | **1.6 s**, one `describe` |

The index is the same structure in both cases: if we know *which file on which item*
holds a hash, there is nothing to search for and nothing to describe.

`hide` is the default, per [ADR-0004](../adr/0004-catalogue-universe-and-availability.md);
`availabilityGate: "badge"` lists everything for an operator debugging a provider.

### What it is not

- **Not a promise.** "Available" means a provider listed that file when we last
  looked. A set can be taken down in between, and a failed fetch still fails
  honestly. The gate hides dead entries; it cannot keep a live one alive.
- **Not a substitute for verification.** A hit says *where* the bytes should come
  from. They still have to hash to the record before serving.
- **Not keyed on CRC32.** Only SHA-1. A collision would send a viewer to the wrong
  file, and saving time is not worth that.

## Where the optimisations are next

Since verification is free, every worthwhile improvement is network-side. In order
of payoff:

1. **Schema-driven discovery instead of title search.** The availability index
   removes `search` for games it knows; the remaining cost is the first lookup for a
   game it does not. Enumerating a provider's sets once per platform (rather than
   searching per title) would populate the index for everything at once.
2. **Byte ranges for large files.** Already supported. A range request can show the
   first frame while the rest downloads, once streaming verification exists.
3. **Persist the describe cache across restarts.** The availability index already
   persists; the listing cache does not, so a restart re-pays ~1 s per set for the
   listings the index does not remember.

What is *not* worth optimising: the hash. It is already 0.01%.

## What this says about the design

- **Verify-before-serve is the right default.** The certainty is free at handheld
  sizes, and the alternative trades a real guarantee for latency that the network
  is consuming anyway.
- **The bottleneck is discovery, not identification.** Search plus `describe` is
  ~1.6 s against a 0.14 ms local lookup, so caching and prefetching are where the
  work is.
- **The `authority` policy is a latency win only in a narrow case.** For a platform
  with no DAT it avoids needing one at all. For a platform where we hold a DAT it
  adds a remote round trip and proves less, so `exact` is both cheaper and stronger
  there.

## Limits of this measurement

- **One provider, one platform, one run.** Archive.org and Game Boy. A debrid
  source with cached content would behave very differently, and a disc-system
  title would move the bottleneck from latency to bandwidth.
- **No handheld measurement.** These are desktop timings; the client's own
  unpacking and launch time is not included.
- **Cold-start variance is large** (1.4 s to 3.9 s for the same host), so the
  totals are indicative rather than a service-level promise.
- **The 79% figure is a property of that provider set**, not of No-Intro coverage.
  A different upload would produce a different number against the same catalogue.

## Related

- [pipeline.md](pipeline.md) — the four steps these timings break down.
- [content-serving.md](content-serving.md) — the verify-before-serve trade.
- [authenticity.md](authenticity.md) — what a hash match does and does not prove.

## Measured against live archive.org, 2026-11-16

Two numbers decide whether a resolve fits its 30-second budget, and they pull in opposite
directions.

**Candidate discovery is the expensive half.** Resolving one Game Boy game against a
real catalogue record made **~30 archive.org calls in 13.6 s** — one advancedsearch plus a
`/metadata` read per candidate, each taking 175–680 ms. It returned no source: no item
publishes a digest matching the record, and the wrapper tier could not run in the harness
because `http.fetchToCache` was not shimmed. That is the ADR-0006 coverage figure
(5–12% verified by published digest) reproduced on live data, with the wall clock attached.

**A per-game wrapper is cheap once found.** The Game Boy sets are one `.7z` per game:

| File | Time | Bytes |
| --- | --- | --- |
| a Game Boy game's `.7z` | 1.76 s | 32,691 |
| a PlayStation 2 Redump set (metadata only) | 1.08 s | — |

So tier 4's own cost is ~2 s for a cartridge wrapper — fine. The risk is the **sum**: 13.6 s
of discovery plus a download plus `archive.open` sits close to the 30-second viewer deadline,
and the code already has to refuse a large file rather than time out.

**What this means.** The budget is not endangered by what a tier costs; it is endangered by
how many candidates are examined before one matches. The index exists to replace that search,
which is why the index — not the download — is the thing worth optimising.

### The budget is five seconds, not thirty

`DeadlineFor` gives `/ether/v1/kinds/<kind>/resolve` **five seconds**
(`internal/plugins/manager.go`), and `wasm.ViewerRequestPath` names the same prefix. Thirty
seconds is the `default` arm, which this path never reaches. Our own budget table has always
said 5 s; the ADR prose said 30 and has been corrected.

That makes the discovery measurement above decisive rather than marginal: **13.6 s of metadata
reads against a five-second deadline is a killed call**, and on the same run one single
`/metadata` response took **21.1 s**. No between-call guard can survive that, because the guard
runs between calls and the problem is one call.

Two mitigations, in order of value:

1. **Do not search on the viewer path when an index exists.** That is what the index is: a KV
   read instead of a search plus a metadata read per candidate.
2. **Bound the provider's reads anyway** (`deadlineAt`, now passed into `verified`, `candidates`
   and `wrappers`), so a slow-but-finite run stops and answers rather than being killed with
   nothing.

What this does not fix: a single `/metadata` read that takes 21 s. Only a per-request timeout on
`http.fetch` would, and that is Ether's to offer.

### Why one metadata read can take 21 seconds

`/metadata/{id}` returns the **whole item**: 121–133 top-level keys (server list, reviews,
flags) and every file with every field it has — name, source, format, size, md5, crc32, sha1,
mtime. Measured on live archive.org:

| Item | Files | Payload | Time |
| --- | --- | --- | --- |
| `No-Intro_GB_example` | 1,905 | **523 KB** | 1.8 s |
| a PlayStation 2 Redump set | 708 | 271 KB | 1.7 s |
| a small skins item | 8 | 3 KB | 0.6 s |

So payload scales with file count at ~270 bytes per file, and we need four fields from each.
**There is no field filter on that endpoint** — `/advancedsearch` has `fl[]`, but it returns
per-item rows, not file lists. We are already asking for the smallest thing that answers the
question.

The 21-second response was therefore a slow server answer on a mid-sized payload, not us
requesting too much. Three things reduce its *frequency*, in order of effect:

1. **Do not search on the viewer path when an index exists** — the KV read replaces the search
   and every metadata read behind it.
2. **Bound the reads** (done: `deadlineAt` stops between reads), so a slow run answers with what
   it has instead of being killed.
3. **Cache item metadata** — built. `/metadata` answers are kept in KV for 24 hours, reduced to
   the four fields matching needs (`name`, `size`, `sha1`, `crc32`), which is about a fifth of
   the payload. Nothing is stored for an item above 4,000 files: evicting a library's worth of
   KV to save one request is a worse trade than the request. A corrupt entry is a miss, never an
   empty listing — a cached `[]` would silently delete a set.

## Proven against live archive.org, 2026-11-16

Two real catalogue records, resolved through the shipped tier ladder with a host shim that
provides `http.fetchToCache`, `cache.read`, `archive.list` and `archive.open`:

| Record | Result | Time |
| --- | --- | --- |
| Game Boy game 1 (Japan) | **`pattern=range`**, `<item>/<file>.gb (verified by the provider's sha1)` | **1.09 s** |
| Game Boy game 2 (World) | **`pattern=container`**, member `<Game Boy game 2> (World) (Rev 1).gb`, labelled `unverified:` | 36.1 s |

The first is tier 2 working exactly as ADR-0006 intended: no download, one `/metadata` call,
a digest match, and the URL handed to the client. **1.09 s is comfortably inside the five
second deadline.**

The second is tier 5b: nothing could confirm the bytes, so the wrapper was opened and the
member chosen by name and extension. **This is the case that returned zero sources before**,
and the client receives a `.gb` rather than a `.7z` — which is the requirement.

**36.1 s is the problem.** That call would be killed on a real host at five seconds. The time
is not the fallback; it is the candidates examined before it:

- three separate searches (`verified`, `candidates`, `wrappers`);
- a `/metadata` read per candidate in each;
- a **download and member scan per wrapper** in the verified-container tier, before the
  unverified tier is reached.

The `deadlineAt` guard bounds the metadata reads but not `verifyInArchive`, which downloads
inside its own call. So the remaining fix is a deadline inside the container tier, or a
decision to skip verification for a wrapper already known to be a fallback candidate.

The numbers also confirm the ranking: the fast path is fast because the index and the digest
both work, and every second of the slow path is spent deciding a file cannot be proven.
