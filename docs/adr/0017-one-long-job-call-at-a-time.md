# ADR-0017: One long job call at a time, in short slices

- **Status:** Accepted; amended by [ADR-0019](0019-adopt-ether-v0.3.16.md), after which the lease decides
  order rather than keeping a play alive, and by [ADR-0020](0020-launchbox-title-index-and-resumable-pass.md),
  after which the LaunchBox pass runs in resumable slices, and by
  [ADR-0022](0022-parallel-build-with-maintenance.md), after which two work calls and a play may hold
  seats at once
- **Date:** 2026-11-20
- **Amends:** [ADR-0015](0015-adopt-ether-v0.3.15.md) (the four-minute maintenance slice),
  [ADR-0016](0016-multi-file-sets-as-stored-zip.md) (a set prepared in one call)
- **Related:** [upstream/contract.md](../upstream/contract.md#runtime),
  [upstream request 37](../upstream/37-instance-wait-counts-as-crash.md)

## Context

The first live install on Ether v0.3.15 lost a play and everything else running with it. A
maintenance slice (up to four minutes) and a play's `prepare-item` job were both running. A Play on a
third game waited for an instance, timed out "waiting for a plugin instance", and 8 ms later both jobs
were cancelled with `context canceled`, the preparation that the earlier play was waiting for
included.

What Ether does at v0.3.15 (`ecd2517b8`):

- A hosted plugin's calls share **two instances** (`wasm.PoolSize`); a manifest cannot raise it.
- A job call holds its instance for the whole call.
- Any call error the caller did not cancel, an instance wait included, is a **crash**: Ether closes
  the runtime, which cancels every job, and counts a failure. Five in ten minutes disable the plugin.

Ether allows two owner and scheduled jobs plus four resolver jobs at once, so the plugin can easily
have more long calls running than it has instances.

## Decision

**Hold at most one long job call at a time, and keep each one short.**

- **A lease in KV** (`intake/lease.ts`, `lease:v1:long-work`). Every job call except the conformance
  check takes it first. A call that finds it held answers at once: its own continuation, a retry in 1 to
  15 seconds, and the progress line "waiting for <job> to finish". KV has no compare-and-swap, so a
  call writes and reads back; a lease past its time-to-live is taken over, and a job may always re-take
  its own.
- **A play goes first, then an owner's job, then maintenance** (`PRIORITY`). A refused call with a
  priority above maintenance leaves a claim (`lease:v1:claim`) and retries within 2 seconds. No job of
  equal or lower priority takes a free lease while someone else's claim is less than 30 seconds old,
  so maintenance running slice after slice cannot keep a play or a Build waiting. A higher priority
  replaces a lower claim. Owner jobs were added after a live Build waited nine minutes behind
  maintenance, which retook the lease the moment each slice released it.
- **Short slices.** `MAINTAIN_JOB_BUDGET_MS` is 20 seconds, down from four minutes, and a build call
  reads a platform for at most that long before resuming from its cursor. The largest step estimate is
  10 seconds, so every step still starts. A slice that ran out of time before finishing any step
  does not end the job, as a slice with nothing to do does: up to two such slices in a row go on
  (`nextMaintainSlice`). Found live, where a 20-second slice spent itself on one failed publish and
  deferred 31 platforms to the next tick. A slice that part-read a dump counts as work, because a
  large dump is many slices of nothing else.
- **One file per call** when preparing a multi-file set, resuming from `continuation.next`.

Short slices exposed two older faults, fixed with them:

- **A failed publish waits an hour before it is tried again** (`maintain:v1:publish-failed:<slug>`),
  as a failed import already did. Publishing runs first in every slice, so a publish Ether refused
  every time used each 20-second slice in full, and nothing else ran. Seen live with Commodore PET.
- **An item's parts always fit Ether's 16 KiB hints** (`itemParts`, `sources/zip-layout.ts`). The PET
  publish failed because one title's files did not fit even without ZIP headers. Before giving up,
  the plugin now drops CRC-32 where a SHA-1 identifies the file. A set too large for that is
  published with no parts: it is listed, and the resolver says it cannot be played through Ether.

**A new runtime clears the lease.** Ether sends `/ether/configure` to every runtime it opens
(`Manager.deliverSettings`), and a runtime opens only after the last one closed, which cancels every
job. A job cancelled mid-call by an upgrade or a crash otherwise left its lease behind, and every
other job waited for it to expire. Seen live: a reinstall during a preparation left one, and the
fix cleared it the moment the next runtime started. A settings save also sends `/ether/configure`,
so two long calls can overlap once then, as they could before the lease.

**Preparing a set is fast enough to hold the lease.** Measured on the first live run: about 90 s a
file, because each call searched archive.org afresh, downloaded the set's archive again, and CRC'd
every same-sized member in the guest. Now a call checks the archive the previous file was found in
first (carried in the continuation), reuses a copy fetched within the hour
(`BlobStore.archiveForChecking`), and has the host hash the member with the file's own name
(`archive.extract`). Measured on a 12-file Neo Geo set: 32 s for the first file, then 60 to 85 ms
each.

The lease is advisory. If reading it fails (a budget fault, for example), the job runs as it would
have without it.

## Consequences

- **Verified live** on v0.3.15, 2026-11-20. A 13-file arcade set and a 3DO play were prepared at the
  same time as maintenance. The plays took the lease in turn by their claims, and maintenance waited.
  The set prepared one file per call. Grout's validation passed throughout, apart from save-sync
  negotiation, which is not implemented. The set then downloaded as a 6.2 MB stored ZIP whose 13 CRCs
  all check. No job was cancelled.

- One of the two instances is free for viewers whenever only this plugin's jobs are busy.
- Jobs that would have run side by side now take turns. A manual build during maintenance shows
  "waiting for maintain to finish" for a few seconds at a time. Two plays being prepared also take
  turns. Seen live: a 3DO play waited while an arcade set's first call built the arcade set index.
- Some calls still cannot be split: the LaunchBox pass, the BIOS pack download, a dump's conversion,
  and a single large file in `prepare-item` each hold the lease for as long as they take. Viewers still
  have the other instance. **Such a call renews its lease** (`Context.keepAlive`): the LaunchBox pass
  after every chunk, and a conversion for twice its estimate before it starts. Seen live before
  renewal existed: the LaunchBox pass outlived its 20-minute lease, maintenance started beside it, a
  health check found no free instance, and Ether's crash policy cancelled the pass.
- **A slice is not a deadline.** A build reads in 20 s slices, but its conversions are measured against
  the call's own two hours (`IngestOptions.callBudgetMs`). With only the slice to go on, the build
  postponed 3DO's 26 s conversion "for a build with a longer deadline" on every call.

## Addendum, 2026-11-20: the LaunchBox pass

The pass took more than an hour and never finished; under Node the same scan takes about 5 s. Timing
each phase inside Ether showed why: any per-character loop in the guest costs about 5 µs a character,
and two of them ran over every byte. Fixed, measured live on the same install:

| Phase | Before | After |
| --- | --- | --- |
| Reading the 496 MiB member | 32 MiB chunks, each re-inflated from the start (12 s each) | Extracted once (`archive.extract`), then 4 MiB ranges (`cache.read`, ~1.4 s each) |
| Scanning a 32 MiB chunk | `split` into ~700,000 strings, over nine minutes | `indexOf` per line, ~8.5 s per 4 MiB |
| Writing a platform | UTF-8 and base64 in JavaScript, up to 86 s | the JSON string handed to `cache.put`, about 1 s per MB |
| Counting a blob's bytes | `utf8Length`, ~5 s per MB | the native `TextEncoder` |

The whole pass now takes about ten minutes, and Build runs it **last**, after every platform, rather
than first: run first, it held the lease for ten minutes while no game was playable. The scan is the
remaining cost. Making the pass resumable across calls, or reading only the fields it keeps, would
shorten it further; neither is done.
- The lease cannot help when viewer requests alone fill both instances. Only Ether can fix that, which
  is what [request 37](../upstream/37-instance-wait-counts-as-crash.md) asks for.
