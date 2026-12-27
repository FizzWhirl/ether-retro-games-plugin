# ADR-0022: A Build imports two platforms at once, sharing its work with maintenance

- **Status:** Accepted
- **Date:** 2026-11-20
- **Amends:** [ADR-0017](0017-one-long-job-call-at-a-time.md) (one long job call at a time),
  [ADR-0019](0019-adopt-ether-v0.3.16.md) (what the lease is for)
- **Related:** [upstream/contract.md](../upstream/contract.md#jobs-and-the-schedule),
  `hosted/src/intake/lease.ts`, `hosted/src/intake/build-run.ts`

## Context

A live full Build on Ether v0.3.16 reached 1 of 73 platforms in 12 minutes. At that rate it takes
hours, mostly reading and converting Hasheous dumps. It also ran one platform at a time while most of
what Ether grants sat idle:

- The manifest asks for `poolSize: 4`. Ether keeps one instance for viewer calls and gives background
  calls `poolSize − 1` = **3 job slots** (`wasm.go` `jobSlots`). Each instance may use 384 MiB, and the
  guest is single-threaded per instance, so separate instances can use separate cores.
- The long-work lease (ADR-0017) admitted **one** long job call at a time, so the other two slots were
  never used by work.

What Ether allows, read at `2bc7c71d0` (`internal/plugins/action_jobs.go`, `events.go`, `pending.go`,
`http.go`):

- **A job is one chain of calls, keyed by its route.** `startResolverJob` stores a job under
  `plugin|/ether/job/<route>` and returns the running one for a second start. The Build job can never
  have two calls in flight.
- **A job cannot start another job.** Jobs are started only by an owner's action (`http.go`), a
  scheduled call's reply (`events.go` `runScheduledCall`) and a pending resolve (`pending.go`). A job
  step's reply is read for `continueInMs`, `continuation`, `progress`, `done` and `failed` only.
- **At most two owner or scheduled jobs per plugin** (`ActionJobConcurrency`), and separately four
  resolver jobs (plays).
- **KV has no conditional write.** `kvPut` is one SQL transaction that upserts the row (`store.go`);
  `kvGet` is one query. Each call is atomic, but nothing compares before writing.

So the options the task listed come down to one:

| Option | Allowed? |
| --- | --- |
| Two calls of the Build job at once | No: one chain per route. |
| The Build's first call starts sibling work | No: a job reply cannot start a job. |
| Build split across two owner jobs | Only if the owner starts both: two actions, two buttons. Rejected as an owner-facing change. |
| **Maintenance takes the Build's platforms too** | **Yes.** It is the second of the two owner/scheduled jobs, and the schedule already starts it every 15 minutes and keeps it running while it has work. |

## Decision

### Seats: three in all, two for work, a play first

The lease becomes a small counting semaphore of **seats** (`intake/lease.ts`):

- **`SEATS = 3`**, Ether's job slots. One more and the call would only wait inside Ether for a slot.
- **`WORK_SEATS = 2`**: owner and maintenance calls fill at most two. That equals
  `ActionJobConcurrency`, so work never waits for work: the seats exist to order plays ahead of it.
- **A play's preparation may take any free seat.** Work can fill only two of three, so a play is
  admitted at once beside a Build and maintenance. When three seats are full (two work calls and a
  play), a second play leaves the existing priority claim, and no work call takes a freed seat while
  that claim is fresh. Priorities are unchanged: play, then owner, then maintenance.
- **One key per holder** (`lease:v2:held:<holder>`). A single shared record written and read back can
  be won by two callers at once (A writes, A reads its token, B writes, B reads its token). Each
  holder now writes only its own key, then lists the seats; a holder that finds them over capacity
  counting itself deletes its key and waits. Of two callers that both write, the later write's
  listing includes the earlier key, so at least one backs off: capacity is never exceeded. Both may
  back off, and both retry within one or two seconds. Tested under randomly interleaved KV calls.
- `workSeats: 1` gives back ADR-0017's single lease, should two at once ever need undoing.

### A Build run that maintenance helps with

`intake/build-run.ts`:

- **The run.** The Build's first call records `build:v1:run = {startedAt, aliveUntil}`. Every Build
  call refreshes it, including a call that is waiting for a seat, and so does a long conversion
  (`keepAlive`). It lives for five minutes past the last refresh: an owner who cancels the Build stops
  maintenance helping within that time. A new runtime (`/ether/configure`) deletes it, since the
  Build was cancelled with the old runtime. A Build still running after a settings save writes it
  again on its next call, from `run` in its continuation. The Build deletes it when no platforms are
  left, before the descriptions pass, which stays the Build's own.
- **Done means imported since the run began.** A platform whose progress `at` is at or after
  `startedAt`, in any state but `pending` or `partial`, is done, whichever job imported it. The
  Build's own `done` list stays in its continuation, and old tokens still work.
- **Maintenance phase 2.** While a run is alive, each maintenance slice, after publishing, takes the
  run's next unclaimed platform, imports and publishes it, and repeats while its 20-second budget
  allows. It then does its routine work. A dump part-read by either job is continued by whichever
  claims it next, because the cursor is in KV.
- **Platform claims.** Before importing or publishing a platform, a job claims it:
  `claim:v1:platform:<slug>:<job>`, written by that job alone, then a listing of the platform's
  claims, backing off if another job's claim is live. This is the same argument as the seats, with a
  capacity of one. Every import and publish in maintenance (phases 1, 2, 3, 3b and 4) and in the Build
  runs under a claim, so maintenance cannot publish a platform from shards the Build is rewriting. A
  claim lasts ten minutes and is renewed with the seat by a long conversion. A Build whose remaining
  platforms are all held by maintenance answers "maintenance is importing …" and asks again in two
  seconds.
- A maintenance phase that read its platform states at the start of the slice skips a platform
  another job imported since then, rather than importing it again.

### Shared records stay consistent

Three records are written by every platform's import. Without a conditional write, a
read-modify-write by two platforms finishing together loses one of them:

| Record | Before | Now |
| --- | --- | --- |
| Ingest progress (`ingest:v1:progress`) | Read at the start of `Ingest.platform`, written back minutes later: the other platform's entry was erased. | Each platform's entry is also written to its own key, `ingest:v1:platform:<slug>`. The shared record is rebuilt from a fresh read with every per-platform key laid over it, then read back and written again while it disagrees with any key. Whichever write lands last, its writer reads back after every key was written, so the record it leaves holds them all. `platformProgress(slug)` reads the platform's own key first. |
| Index meta (`idx:v1:meta`) | `writePlatform` reads, adds its platform and writes. A lost entry left the platform missing from `platforms()` and `locate()`. | `IndexStore.reconcile(slugs)` re-adds any platform whose own meta key is missing from the shared record or differs from it. It runs before each import reserves ids, after each import writes, and once when a Build finishes. |
| Game ids | Each import reserved the ids other platforms held when it started. Two imports at once could each take the same 31-bit id. | An import notes which revision of each other platform was visible when it read the reserved ids. After writing, if any platform is now visible at a different revision, it reads the ids again, and on a clash takes new ids and writes again, for at most three rounds. The later writer finds the earlier one's revision new, so at least one moves. Comparing `builtAt` times instead was tried first and lost a clash under test: a platform stamps `builtAt` before its meta lands, so both sides could miss each other. |

Publish records (`publishKey(slug)`), set indexes and dump cursors are per platform. Ether's item store
upserts by item id, and two platforms' items never share an id. The claim keeps one platform's own
records to one writer.

## Parallelism, memory and viewers

- **Parallelism.** Up to two platforms import at once: the Build's call and a maintenance call, in two
  instances. A play's preparation may run as a third. Ether permits no more owner or scheduled work
  per plugin (`ActionJobConcurrency` = 2). Another owner job (Index, BIOS, descriptions) running beside
  the Build takes the second slot instead of maintenance.
- **Memory.** Each instance may use the 384 MiB grant. During a shared Build, two work instances are
  busy (768 MiB), or three with a play (1.15 GiB), plus whatever viewer instance is in use: at most
  1.5 GiB, the ceiling ADR-0019 already accepted for `poolSize: 4`. What changes is how often it is
  reached. A Build used to hold one background instance and now usually holds two.
- **Viewers keep their instance.** Ether enforces it: background calls take one of `poolSize − 1` job
  slots before an instance, whatever the plugin does. What viewers lose is the spare capacity. While a
  Build runs with a play, one instance serves viewer calls (browse, resolve, health). Before, three
  could. A burst of concurrent viewer requests now waits for that instance, and a wait past a call's
  deadline answers 503 `Retry-After`, not a crash (v0.3.16). RomM browse calls are short, so this
  should be rare, but it is new. On a two-core host, two busy jobs can also push system CPU over the
  85% at which Ether parks jobs, and that slows the jobs, not the viewers.

## Expected speed-up

**At most 2×, by Ether's job limit. Expected 1.6–1.9× on a host with four or more cores, for the
platform-import part of a Build.**

Measured without a live Ether:

- **The coordination costs nearly nothing.** Running the real job routes in-process, each platform's
  download held for a fixed time, with the driver honouring `continueInMs`: a 73-platform Build took
  7.97 s alone and 3.92 s shared with maintenance at 100 ms a platform (2.03×), and 29.9 s and 15.0 s
  at 400 ms (2.00×).
- **Bookkeeping per import.** Counting KV calls for a 73-platform Build of 200 games each: 1,204 reads
  per platform before and 1,599 after (+395: the reconcile passes, the progress merge and its
  read-back), +4 writes, +5 listings. Most of the 1,204 were already the id reservation's reads. At a millisecond or so per read inside Ether, that is a fraction of a second against
  minutes per platform.

What keeps a live Build below 2×:

1. **Maintenance joins at its next tick.** A Build started while maintenance is idle runs alone for
   up to 15 minutes, until the schedule starts maintenance. On a first install, maintenance is
   usually already running.
2. **Maintenance has its own work.** Each slice publishes, checks sources and builds one set index
   before or after the Build's platforms. When nothing is due that is cheap. On a fresh catalogue the
   set index (a search plus a metadata read per set) takes seconds of each slice.
3. **The largest platform is the floor.** A platform is not split between jobs, so a Build lasts at
   least as long as its slowest platform. Shared time is about `max(T / (1 + m), t_max)`, with `T` the
   serial import time, `m` the share of maintenance spent on the Build (0.6–0.9 by points 1–2), and
   `t_max` the largest platform.
4. **The host is shared.** Dump reads cost host CPU in Go (`archive.open` re-lists the archive per
   member) and guest CPU in each instance. Both parallelise across cores, but on a two-core host Ether
   parks jobs above 85% system CPU. KV writes serialise in SQLite, a small share of the work.
5. **The descriptions pass stays serial** at the end of the Build (ADR-0020).

With the 12 minutes for the first platform as a guide, a Build of several hours should take roughly
55–65% as long. The faster dump reading and conversion being done in parallel sessions multiply with
this.

## Consequences

- An owner's Build and maintenance appear to run at the same time. Maintenance's progress line names
  the platforms it imported "for the owner's build" and those it skipped as "held by the owner's
  build". The Build's line names what maintenance is importing when it waits.
- A cancelled Build is helped for up to five minutes more.
- Two KV prefixes are new (`lease:v2:held:`, `claim:v1:platform:`), as are `build:v1:run` and up to 73
  `ingest:v1:platform:` keys, against the 10,000-key quota.
- **Not verified live.** The parallelism, the memory figures and the speed-up are reasoned from
  Ether's source and measured in-process. The first live Build should be watched for two platforms
  moving at once, and for any 503s on browse calls.
