# The Ether contract

*Pinned to **Ether v0.4.2** (`651eb9587`, released 2026-12-27); read on 2026-12-27
([ADR-0122](../adr/0122-adopt-ether-v0.4.2.md)). The plugin follows Ether's finished releases
([ADR-0087](../adr/0087-follow-finished-ether-releases.md)). What changed between v0.4.2-beta.8 and v0.4.2
is under "In the pin since `8f573d029`", and **that section overrides any older line it contradicts**: a
name read as 3D video, `zstd` ZIP members, and a range from another mirror, above all. The contract as it
stood for beta.8 is this file at commit `9a560388`.
What changed between v0.4.1 and beta.8 is under "In the pin since `ddf83ae46`", and **that section overrides any older line it contradicts**:
a ZIP member taken alone, pairing inside the setup, and executable names refused, above all. The
contract as it stood for v0.4.1 is this file at commit `4bbc697d`. What changed between beta.4 and v0.4.1
is under "In the pin since `460655c6b`", and **that section overrides any older line it contradicts**:
settings saved only once accepted, and setup pairing, above all.
What changed between beta.1 and beta.4 is under "In the pin since `696c0ba7d`", and **that section
overrides any older line it contradicts**: where an adapter's download tickets are served above all.
What changed between v0.4.0 and v0.4.1-beta.1 is under "In the pin since `0065701b6`", and **that section
overrides any older line it contradicts**: public paths and the one-time code's length above all. The
contract as it stood for v0.4.0 is this file at commit `c6d485a`.
What changed between v0.3.35 and v0.4.0 is under "In
the pin since `54a8106a7`", and **that section overrides any older line it contradicts**: setup
steps, adapter pairing and accepted-digest lists above all. The contract as it stood for v0.3.35 is
this file at commit `cfdf491`.
What changed between `d4e67b45d`
and v0.3.35 is under "In the pin since `d4e67b45d`", and **that section overrides any older line it
contradicts**: a `range` source's digests above all. Every older entry whose cited file changed was
read again at v0.3.35; the rest stand as read.
What changed between `9e06f652a` (v0.3.28) and `d4e67b45d` is under "In the pin since `9e06f652a`"
(ADR-0072).
What changed between `40492b79c` and `9e06f652a` is under "In the pin since `40492b79c`" (ADR-0064).
What changed between `7b3f6b64b` and `40492b79c`, v0.3.25 included, is under "In the pin since
`7b3f6b64b`" (ADR-0063), and **that section overrides any older line it contradicts**: the cache
quotas, the durable quota and the range stream above all.
What the branch changed between `cca6a01d0` and `7b3f6b64b` is under "In the pin since `cca6a01d0`"
(ADR-0054); what `integration/0324` changed after v0.3.23 was read at `cca6a01d0` (ADR-0052 lists it); what
v0.3.23 changed after `integration/0323` (`1b7451892`) was read at `3ec8d0e88` (ADR-0051 lists
it); what `integration/0323` changed was read at `1b7451892` (ADR-0048); the sections v0.3.22 changed
were read at `37b6e0200` (ADR-0046); the rest
stand as read at the lab head `efc59340f` (ADR-0045), v0.3.20 (`26d15a67b`, ADR-0043) and before it
v0.3.18 (`c4d38c61f`). Every claim below was read in Ether's source, and names the file. A behaviour not
listed here is not assumed. The contract as it stood for `integration/0324` is this file at commit `6131b04`, for v0.3.23 at `d705134`, for `integration/0323` at `e8309a0`, for the lab head at `220a00e`,
for v0.3.20 at `852f94b`, for v0.3.18 at `e041acc`, for v0.3.17 at `c940ec5`, for v0.3.16 at `82f6290`,
and the version-by-version history before v0.3.14 is in
[archive/upstream-contract-history.md](../archive/upstream-contract-history.md).*

**The plugin runs on the pin only** (`AGENTS.md`, "What an upgrade keeps"). It calls what the pin
provides without testing for it, and keeps no path for an older host. Lines that say "On v0.3.17" or
"On v0.3.16" record how an older host behaved, as history; nothing in the plugin handles it. What
stays tested at run time is what the owner's configuration or a permission decides on the pin itself:
`ai.complete` (no model configured), `sources.resolve` (the permission), settings and folders.

**Measured** marks a behaviour seen on the plugin's test instance, which ran the v0.3.18 release from
2026-11-22, v0.3.20 from 2026-11-24, the lab head from 2026-11-25, v0.3.22 from 2026-11-26, and
`integration/0323`, v0.3.23 and `integration/0324` since 2026-11-27, `integration/0326` since
2026-11-29, v0.3.28 since 2026-12-01, v0.3.35 since 2026-12-11, v0.4.0 since 2026-12-12, v0.4.1-beta.1 since 2026-12-13, v0.4.1-beta.4 since 2026-12-14, v0.4.1 since 2026-12-15 v0.4.2-beta.8 since 2026-12-20, beta.10 and beta.11 between 2026-12-23 and 2026-12-27, and v0.4.2 since 2026-12-27;
everything else is read in source.

**When the pin moves:** re-read each section at the new commit, re-vendor `schemas/plugin-manifest.v1.json`,
update this file *before* the code that depends on a change, and write an ADR for the adoption. Set
`.github/ether-release` to the oldest Ether release that contains the new pin: CI and releases run that
release's conformance kit. The daily ether-watch workflow opens an `ether-release` issue for each new
release, with its conformance and schema results; close it when the release is adopted or judged
irrelevant.

## Runtime

- **Hosted (WASM/QuickJS).** The bundle defines a global `handle`; Ether probes `globalThis.handle`
  (`internal/plugins/wasm/js.go`). Native in the guest: `TextDecoder`/`TextEncoder` (#556),
  `__ether_b64_decode`, `__ether_host_binary`. Not present: `fetch`, `URL`, `URLSearchParams`, `Buffer`,
  and no timers (`setTimeout` appears nowhere in `internal/plugins/wasm/`), so a guest pause is a loop
  on `Date.now()` (`spinWait`, ADR-0027).
- **The guest prelude** (`js.go`, `servicePrelude`) gained `http.fetchMany(requests, opts?)` and
  `ai.complete(req)` in v0.3.18. v0.3.17 had added `cache.delete`, `cache.rasterize`, `events.publish`,
  `secret.set` and `secret.delete`, and `frontend.streamURL(itemRef, opts)` taking `{partIndex?,
  source?}` or, as before, a bare part index (`hosted.go`, case `"frontend.streamURL"`). No host version
  reaches a hosted plugin, the resolve request carries none, and the manifest schema has no
  minimum-host field. The plugin calls `cache.delete` and `http.fetchMany` as given; it tests only
  `typeof ether.ai?.complete === "function"` (`romm/ai-search.ts` `askForGames`), with `ai.complete`'s own
  `not_configured` error covering an owner with no model.
- **Randomness in the guest** (read at `696c0ba7d`): there is no `crypto` module and no host call that
  returns random bytes. QuickJS's runtime is instantiated with the system wall and monotonic clocks
  but no random source (`third_party/qjs/runtime.go:153-158`, no `WithRandSource`), and only a hot-path
  instance replaces `Math.random`, with a fixed-seed generator (`hotPrelude`,
  `internal/plugins/wasm/js.go:343-370`); a request instance keeps QuickJS's own. Nothing here relies
  on it for a secret: a new record or device id (`intake/record-keys.ts` `randomHex`) hashes the clocks, `Math.random` and
  a counter so it is unpredictable to a client, and a device answers only its own viewer.
- **Host calls are synchronous** (`internal/plugins/wasm/js.go`, `servicePrelude`): every service
  method is `JSON.parse(__ether_host(name, JSON.stringify(args)))`, so a guest's `Promise.all` over two
  `http.fetch` calls makes them one after the other. Relied on by
  [ADR-0023](../adr/0023-set-index-built-by-build-and-resumable.md), which reads sets in slices.
  v0.3.18's `http.fetchMany` (Data services) is the one way to run requests together; it is itself one
  synchronous host call.
- **`http.fetch` sends Go's default User-Agent** (`internal/plugins/host.go`, `HTTPFetch`, at
  `696c0ba7d`): the request is built with `http.NewRequestWithContext` and only the plugin's own
  headers are set on it, so one naming none goes out as `Go-http-client/1.1`. A plugin header named
  `User-Agent` replaces it. RetroAchievements answers that default with 403 (measured 2026-12-14),
  so `sources/retroachievements.ts` names itself.
- **Every host call has its own ceiling** (`wasm/wasm.go`, `hostCallTimeout`): the host call runs
  under `min(call deadline, ceiling)` and, past it, the guest gets a `timeout` fault
  (`host call <name> exceeded its <d> deadline`) while the call is abandoned. Ceilings:
  `http.fetch` 60 s; **`http.fetchMany` 2 min** (new in v0.3.18); `sources.resolve` and
  **`ai.complete`** (new) 35 s; `http.fetchToCache`, `http.hash`, every `archive.*`,
  `cache.put`/`open`/`read`/`rasterize`/`delete` and every `folders.*` 10 min, except **`http.fetchToCache`
  from a job or schedule**, whose ceiling is the `timeoutMs` it asks for up to the call's deadline
  (`callState.hostCallTimeout`, new in v0.3.19, #730); **everything else 30 s**
  (`kv.*`, `kinds.upsert`, `kinds.delete`, `secret.*`, …). The deadline a job call is granted (the owner's, 12 h by default; the manifest asks none) does not
  bound a single host call. On v0.3.16 the call deadline was the only bound.
- **Declared limits** (`ether.runtime.limits`, `internal/plugins/runtime_limits.go`):
  `memoryBytes`, `deadline`, `unitBudget`, `fetchBytes`, `archiveMemberBytes`, `archiveExpandedBytes`,
  `archiveMembers`, `maxItems` (#582: the per-plugin item ceiling, 2,000,000 by default, owner-set
  with no upper bound), and **`poolSize`** (#620: instances in the plugin's pool, default 2). Each is
  clamped by an owner ceiling. **Changed in v0.3.18:** the owner's pool ceiling is 4 by default
  (`wasm.DefaultPoolCeiling`, `defaultRuntimeCeilings`) and may be raised to 16 (`wasm.MaxPoolSize`;
  4 on v0.3.17). This manifest asks for 4, which the default ceiling grants. Memory stays 32 MiB unless
  declared.
- **`memoryBytes` does not bound a hosted plugin's memory** (checked 2026-11-20 at v0.3.16; at v0.3.18
  `third_party/qjs/runtime.go` still hands it to `New_QJS` as `MemoryLimit`, and the JS runtime is
  still built with no page limit). `newJSInstance` (`internal/plugins/wasm/js.go`) passes it to the
  vendored QuickJS runtime as `qjs.Option.MemoryLimit`; the wazero runtime for JS is built with no
  `WithMemoryLimitPages` (`createGlobalCompiledModule`), and `third_party/qjs/qjs.wasm` declares its
  memory with a minimum of 3 pages and **no maximum**, so the linear memory may grow to wasm32's
  4 GiB. Only raw WASM plugins get a page limit (`internal/plugins/wasm/raw.go`, `rawRuntimeFor`).
  Probed against `third_party/qjs` at v0.3.16, a runtime created with `MemoryLimit: 16 MiB` kept
  400 MiB of live strings, 400 MiB of `ArrayBuffer`s and 200,000 objects without an error, and its
  linear memory grew to match (402 MiB). What `memoryBytes` does decide is the read ceiling below and
  the archive memory budget (`host_archive.go`). Nothing here relies on it as a cap; a guest heap that
  grows past it does not trap, and linear memory never shrinks, so each pool instance keeps its
  high-water mark until it is closed.
- **Strings crossing the guest boundary are freed** (#699, `805f5138f`, new in v0.3.18).
  `Context.NewString` (`third_party/qjs/context.go`) frees its `malloc`ed copy (`defer
  str.handle.Free()`), `Value.String` and `Atom.String` (`value.go`) call `JS_FreeCString` on the
  packed address before freeing the pack (`freePackedCString`), and `js.go` frees every value it
  creates for `__ether_dispatch_handle` and the hot path. This is the patch draft
  [49](49-guest-strings-never-freed.md) proposed.
  - *On v0.3.17 and earlier* every `__ether_host` result, every request and every response body, host
    call name and argument stayed in the instance's memory. Measured in Ether's own runtime: thirty
    1.38 MB `kv.get` answers grew one instance 43 MB a pass, and a browse over every platform 250 MB a
    pass with no plateau; on a live install the viewer instances reached 1–1.2 GB within an hour and
    Ether's process held 28 GB. What the plugin built for it stays only where it is cheaper on the
    pin too: blob reads go through `__ether_host_binary` (`withBinaryReads`, `host.ts`), which answers
    bytes rather than base64 in JSON, and large KV values a browse reuses carry a small revision key
    so they are not read and parsed again (`publishRevKey`, `listingRevKey`). The one-off backfill of
    those keys for values stored before them (`revisions.ts`) was deleted with the pin to v0.3.18.
- **Read size per call** (`cache.read`, `archive.open`, `archive.read`) is
  `clamp(memoryBytes / 4, 8 MiB, 512 MiB)` (`internal/plugins/wasm/wasm.go` `DataReadBytes`).
- **One pool, three lanes** (changed in v0.3.18, #683; `internal/plugins/wasm/wasm.go`, `initPools`,
  `CallDetailed`; `background.go`, `BackgroundPoolPath`, `ResolvePoolPath`, `FrontendAdapterPath`). A
  hosted plugin's calls share a pool of `poolSize` instances, built on demand (`newPool`).
  - **A resolve** (`/ether/open`, `/stream/`, a kind's `/resolve` or `/match`) takes no lane and waits
    for an instance as a *priority* waiter (`getForRoutePriority`): a returned instance goes to a
    waiting resolve before anything else. Its wait (up to the route deadline) is counted apart from
    its run: once it has an instance it gets the full deadline, `X-Ether-Deadline` is moved later by
    any wait of 50 ms or more, and `Manager.callOnce` gives the outer context twice the deadline.
  - **With `poolSize` ≥ 3** (this manifest asks for 4): every other call takes one of `poolSize − 1`
    **non-resolve slots** (`nonResolveSlots`) before an instance, so one instance is always kept for
    resolves; a background call (`/ether/job/…`, a kind's `/browse`, `/changes` or `/expand`, Live TV
    sync, `/ether/event`) takes one of `poolSize − 2` **job slots** (`jobSlots`) before that. Here:
    jobs hold at most 2 instances and non-resolve calls together at most 3, so a resolve always has an
    instance they cannot take, and a RomM request still finds a lane while two jobs run (it may still
    wait for an instance resolves are using).
  - **With `poolSize` 2**, background calls run on an instance of their own (`jobSvc`) and
    frontend-adapter requests take the one `adapterSlots` (v0.4.2; before it, they shared one slot).
  - A job call holds its slots and instance for as long as it runs. A resolver job's calls are marked
    `Foreground` (`action_jobs.go`, `startResolverJob`): they still take a job slot, but are not
    throttled and do not wait for the server to go idle.
  - *On v0.3.17* background calls took `poolSize − 1` job slots (3 here) and every other call, resolves
    included, took instances in arrival order.
- **Busy is not a crash** (#620). A call that cannot get an instance or a slot before its deadline
  fails with `wasm.ErrPoolBusy`, which `Manager.callOnce` maps to `plugins.ErrBusy` **without** closing
  the runtime or counting a failure; the kind media route answers it 503 `source_unavailable` with
  `Retry-After: 5`, as do the adapter proxy and the plugin API.
- **Crash policy** (`internal/plugins/manager.go`, `callOnce`; unchanged at v0.3.18, from v0.3.17's
  #627/#628):
  - **A timed-out call is slow, not a crash.** An error that is a `wasm` timeout or a deadline
    (`isCallTimeout`) is recorded by `recordTimeout`: the plugin's health goes to "attention"
    ("Recent calls were slow."), the runtime stays open, its jobs keep running, and **no failure is
    counted**. The timed-out instance itself is discarded by the pool (a trap or timeout poisons it,
    `wasm.go`).
  - A call the caller cancelled, a request Ether could not encode (`ErrRequestEncode` →
    `ErrUnsupportedBody`), pool contention, and a call caught by a runtime Ether closed meanwhile are
    not counted either.
  - **Any other call error** still closes the runtime for that epoch (`closeRuntimeAtEpoch`), which
    cancels every running job, and counts a failure (`recordFailure`); five within ten minutes disable
    the plugin.
  - On v0.3.16 a timed-out call closed the runtime and counted, which is what the ADR-0019 addendum
    ("a resolve never overruns") was written against. The guard stays on the pin for its other
    reason: a resolve that times out answers nothing, and the play fails.
- **`runtime.limits()`** reports, inside a call, that call's **effective** deadline and unit budget
  (`internal/plugins/host_data.go`, from `wasm.CallLimits`), plus the granted data limits (#572).

## Deadlines and governance

`internal/plugins/wasm/background.go` (`DeadlineFor`, `GrantedLimitsPath`, `ViewerRequestPath`
unchanged at v0.3.18):

- **Per route** (`DeadlineFor`): `/ether/configure` and `/ether/health` 5 s; `/ether/test` 15 s;
  `/ether/view` and `/ether/options` 2 s; `/ether/open`, `/stream/` 3 s; `/ether/tool` 15 s;
  `/ether/job` 5 min; `/meta/`, `/catalog/`, `/ether/metadata/`, `/ether/markers`, `/ether/event`,
  `/ether/action` 10 s; subtitles 5 s; `/ether/v1/setup/` 20 s; `/ether/v1/flow-actions/` 60 s (unused
  here); `/ether/v1/kinds/…/resolve` **12 s** (5 s before `91cf0a5`), `/match` and `/live/resolve` 5 s, other kind routes 10 s; anything else,
  including a frontend-adapter request, 30 s. Sent to the plugin as `X-Ether-Deadline`.
- **A declared search route may run longer** (new in v0.3.18, #702; `Manager.callOnce`,
  `isActiveSearchRoute`, `AISearchRouteDeadline`): with `permissions.ai: "complete+search"` granted, a
  route in `frontendAdapters[].searchPaths` gets at least 22 s. An adapter route already has 30 s, so
  nothing changes for `/api/roms` here.
- **Granted paths** (`GrantedLimitsPath`, applied by `EffectiveDeadline`): `/ether/job/`,
  `/ether/v1/setup/`, `/ether/action/`, `/ether/tool/`, `/ether/event`, a kind's background sync
  (`/browse`, `/changes`, `/expand`) and Live TV sync run on the plugin's **granted** deadline and unit
  budget (the owner's ceiling here, 12 h by default: the manifest asks no deadline). Each host call inside is still bounded by its own ceiling (Runtime, above).
  `TestSetupStep` still caps a setup step at 20 s.
- **Viewer paths** (`ViewerRequestPath`: `/stream/`, `/catalog/`, `/meta/`, `/subtitles/`,
  `/ether/open`, `/ether/metadata/`, `/ether/subtitles/`, `/ether/markers`, and `/ether/v1/kinds/`
  except background sync) get a unit budget matching their deadline (`UnitsForDeadline`, one unit per
  100 µs): a resolve gets **12 s and 120,000 units** (5 s and 50,000 before `91cf0a5`; #572), plus any wait for an instance (Runtime).

## Jobs and the schedule

- **Action jobs** (`internal/plugins/action_jobs.go`): a reply `{job: "<route>"}` from an
  `/ether/action/…` call **or a scheduled call** makes Ether call `/ether/job/<route>` repeatedly. The
  first call's body is empty; each reply may carry `continueInMs` (0–300,000; floor 100 ms),
  `continuation` (≤ 64 KiB, the next call's body), `progress` (≤ 1,024 bytes — **longer fails the
  job**), `done`, `failed`. A reply with neither `done` nor `continueInMs` ends the job. Owner and
  scheduled jobs run on a lowered-priority thread and park while system CPU is above 85%; a **resolver
  job** (a pending resolve's preparation) keeps normal priority and never waits for the server to go
  idle (`startResolverJob`, `isResolver`). A job that ends in error emits a `plugin.job_failed` event
  for Flows. v0.3.18 adds `label`, `kind`, `code`, `outcome` and `finished` to the console's job
  status (`ActionJobStatus`), and lists Ether's own library syncs beside a plugin's jobs
  (`BeginHostJob`) without counting them against the limits below.
- **Limits:** at most **2 owner and scheduled jobs** per plugin (`ActionJobConcurrency`), and
  separately at most **4 resolver jobs** (`ResolverJobConcurrency`, #590).
- **One chain per route** (`startResolverJob`): a job is stored under `plugin|/ether/job/<route>`, and
  starting a route that is already running returns the running job. A job's calls are made one after
  another, never two at once.
- **Only an action, a schedule or a pending resolve starts a job** (`http.go` → `startActionJob`,
  `events.go` `runScheduledCall`, `pending.go`). A job step's reply is read only for `continueInMs`,
  `continuation`, `progress`, `done` and `failed`, so a job cannot start another job
  ([ADR-0022](../adr/0022-parallel-build-with-maintenance.md)).
- **Schedule** (`ether.schedule`, `internal/plugins/events.go`, unchanged): `[{every ≥ "15m", call}]`,
  first run on the first tick after install (#525). The call runs **off the scheduler's pass**
  (`runScheduledCall`); a `{job}` reply starts a background job; a schedule entry never overlaps
  itself, and no new run starts while its job is still running (`scheduleBusyLocked`, #589).

## Pending resolve

`internal/plugins/pending.go` (unchanged at v0.3.18): `/ether/v1/kinds/…/resolve` and `/match` may
answer `{pending: true, retryInMs, job: "/ether/job/<route>"}`. Ether retries within **25 s** in total
(`ResolverTotal`), `retryInMs` clamped to 250–5000 ms; it starts the named job once per plugin, kind,
item, **part** and resolver `source` (`#source:<id>`, set only by a source-scoped ticket, which this
plugin mints for an update or DLC, `source: "extra:<n>"`, ADR-0042, for a disc's whole trusted archive, `source: "archive"`, ADR-0059, and for a one-file game's quicker trusted archive, `source: "quicker:<size>"`, ADR-0070), with the **original resolve request body** as its payload (`startResolverJob`).
A **finished** job is not joined: only a running job with the same key is reused (`action_jobs.go` `startResolverJob`, read at `9e06f652a`), so the next pending reply starts it again. **Seen** 2026-12-01 (FizzWhirl/ether-retro-games-plugin#3): a held download of a Nintendo 64 game whose resolve stayed pending ran `prepare-item` 13 times in six minutes, each finding nothing, and sent the client nothing; so the plugin refuses, rather than answers pending, once a finished job found no source (`intake/no-source.ts`). An empty answer with no `pending` is `no_source` (409), below.
A Live TV `/live/resolve` is excluded. A pending reply is not a plugin failure. When the 25 s run out
the client gets **503 `preparing`** with `Retry-After` (#580); when the job cannot start because all 4
resolver slots are busy, **503 `jobs_busy`** with `Retry-After` and the reason (#590).

**The request itself waits 18 s, not 25** (`DefaultKindPreparingWait`,
`internal/plugins/adapters/kindresolver_wait.go`, wired as `PreparingWait` in
`internal/app/plugins.go`; read at the pin, not measured). A play's shared resolve runs on for up to
55 s (`kindResolveFlightBudget`, `2*ResolverTotal + 5 s`), and a retry joins it or starts another.
The 503 is written before any byte (`frontendadapter/media.go` `ServeGrant`). An adapter route cannot
start a job, and a hosted adapter reply is one buffered body (`frontendadapter/proxy.go`), so the
plugin cannot wait in Ether's place.

**A download ticket may ask Ether to wait** ([#887](https://github.com/braedonsaunders/ether/issues/887),
draft [63](63-adapter-download-wait.md); `de9c35575`; [ADR-0054](../adr/0054-downloads-wait-for-the-file.md)).
`frontend.streamURL(item, {wait: {maxSeconds}})`: positive whole seconds or the call faults
`bad_arguments` (`hosted.go`), capped at 1800 (`frontendadapter/media_wait.go` `maxDownloadWait`).
The media route then holds the request, with no header sent, opening again while the answer is
`preparing`, `preparation_pending` or a queued download (`waitForMedia`), and joins the whole shared
flight instead of leaving it at 18 s (`plugins.WithFrontendPreparationHold`). It ends with the file
(200 or 206), with whatever error the open gave that is not pending, or, when the wait runs out,
with the usual 503 and `Retry-After`. At most **4 held requests per plugin and 32 per server**
(`mediaWaitSlots`); one past either opens the ordinary way, 18 s. A client that disconnects frees its
slot and the job goes on. A ticket without `wait` is unchanged. Sent on every download ticket
(`romm/routes.ts` `downloadWait`), from the owner's `downloadWaitMinutes`. **Measured** 2026-11-28 on
the test instance at `7b3f6b64b`: one request held 116 s (a 121 MB 3DO set) and 67 s (a 635 MB PSP
ISO), then 200 with the whole file; Ether logged `kind media preparation wait ended … ready=true`.
A wait that runs out, and a fifth held request, were not run. Relied on by
[ADR-0067](../adr/0067-the-fastest-first-download.md): every archive.org file a job may download,
however small, is answered pending, so every first download is held here while the job runs. A flight that ends with the resolve still
pending now answers `preparing` with a 2 s `Retry-After`, where it answered `source_unavailable`
with none (`kindresolver_flight.go` `resolveEndError`).

## Data services

- **KV** (`internal/plugins/store.go`, unchanged at v0.3.18): **50 MiB and 10,000 keys per plugin**,
  each key also charged 256 bytes. `get`, `put`, `delete`, `list(prefix)`, and **`usage()` → `{bytes,
  keys, quotaBytes, quotaKeys}`**, whose `bytes` already includes the key charge (#591). Each call is
  atomic on its own (`kvPut` is one SQL transaction, an upsert), and there is **no conditional
  write**: nothing compares a value before replacing it. Exclusion between instances is built from one
  key per writer and a listing (ADR-0022). Each KV call is a host call with the 30 s ceiling (Runtime).
  - **`list(prefix)` is complete, sorted and keys only** (read at `8f573d029`, `kvList`, `kvListLimit`): one
    `SELECT … ORDER BY kkey LIMIT 10000`, no cursor, and the limit is the most keys a plugin may hold.
    `kvPut` refuses a key over **256 bytes** (with the same fault; a client's own device id is checked first), and a write past the quota is the fault `quota_exceeded`
    ("storage quota exceeded"). Relied on to keep a record a key with no index (ADR-0118).
  - **`kv.get` rewrites stored release links** (new in v0.3.22, `1947a44af`; `host.go` `kvGet`,
    `adapters/kindresolver_nzb.go` `NormalizeStoredReleaseLinks`). A value that contains `nzbUrl`,
    `torrentUrl`, `nzb:http` or `magnet:` and parses as JSON is decoded; an `http(s)` NZB or torrent
    link becomes an opaque `ether-nzb:`/`ether-torrent:` reference, a `magnet` or `torrentUrl` field
    holding a full magnet becomes the bare `magnet:?xt=urn:btih:<hash>`, and the whole value is
    re-encoded (Go's encoder: keys sorted, `<>&` escaped). Every other value comes back byte for byte.
    `kinds.items` and `kinds.browse` pages get the same pass over item hints. This plugin's large values
    are `blob:` pointers and its item hints carry no links, so nothing it reads is rewritten; the
    Minerva listings that hold magnets live in the cache, which is not normalised.
- **One writer for the whole database, queued in Go** (`internal/store/write_gate.go`, unchanged at
  v0.3.18). Every write transaction in the process — a plugin's `kv.put`, a `kinds.upsert` chunk,
  Ether's own — takes one gate, a buffered channel of one, so waiters run in arrival order as soon as
  the holder commits. A writer waits at most **10 s** (`writeGateWait`, matching the DSN's
  `busy_timeout(10000)`) and then fails `database is locked (waited 10s for this process's other
  writer)`; `IsWriteContention` treats that, SQLite's `database is locked` and `SQLITE_BUSY` as
  retryable. Through the guest the message arrives in a `host_error` fault (`mapHostError`,
  `internal/plugins/hosted.go`). Relied on by [ADR-0027](../adr/0027-publish-only-what-changed.md):
  publish batch size, and the retry of plugin writes in `withWriteRetry`.
- **SQLite page cache and map sized from the host** ([#643](https://github.com/braedonsaunders/ether/issues/643),
  `internal/store/sqlite_cache.go`, unchanged). `cache_size` per connection is one eighth of effective
  memory (the smaller of the cgroup limit and RAM), clamped to 64 MiB–1 GiB, divided across 8 warm
  connections; `mmap_size` is 1.5 × the database file, clamped to 256 MiB–16 GiB (256 MiB on 32-bit).
  v0.3.16 fixed both at 64 MiB and 256 MiB. Not relied on.
- **Blob cache**: `cache.put`, `cache.read(blob, {offset, length})`, `cache.delete(blob)`, scoped to the
  plugin's library keys. A ref is content-addressed, `blob:<sha256>` of the stored bytes
  (`internal/blobcache/blobcache.go`, `Ref`), and `http.fetchToCache` answers the ref `CachePut`
  returned for the download (`internal/plugins/host_data.go`, `HTTPFetchToCache`), so a download's ref
  is its content hash. `cache.put`'s third argument is stored as its UTF-8 when it is a string, and
  otherwise read as `{body}` or `{bodyBase64}` (`internal/plugins/hosted.go`); a string needs no
  encoding in the guest. Relied on by [ADR-0021](../adr/0021-dump-read-and-convert-formats.md).
  `internal/blobcache/` is unchanged at v0.3.18.
- **`cache.delete(blobRef)`** ([#631](https://github.com/braedonsaunders/ether/issues/631), `e62c48228`,
  since v0.3.17; absent on v0.3.16). Relied on by [ADR-0030](../adr/0030-delete-temporaries-on-v0.3.17.md)
  (`hosted/src/sources/discard.ts`).
  - *Guest call*: `ether.cache.delete(blobRef)` → `call("cache.delete", [blobRef])`
    (`internal/plugins/wasm/js.go`); answered by `case "cache.delete": return result(nil,
    b.h.CacheDelete(ctx, str(0)))` (`internal/plugins/hosted.go`), so it returns JSON `null`. 10 units
    (`wasm.go`, `DefaultCosts`).
  - *Checks* (`host.CacheDelete`, `internal/plugins/host_kinds.go`): `requireWritableToolContext`
    (refused in a read-only tool context, as `cache.put`); the same permission as a cache write (a
    declared media kind plus `catalog_provider` or `kind_resolver`, else `permission denied: cache`);
    `validateBlobRef` (`blob:` plus 64 hex characters).
  - *Effect* (`HostBackends` → `cacheDelete`, `internal/blobcache/blobcache.go`): `Namespace.Delete` in
    **every** namespace `namespacesForPlugin` finds for the plugin (bound keys, and after a restart
    every `pk-<slug>-` namespace): drops the index entry, removes the file, flushes the index, so the
    quota is freed at once. An absent ref is `false, nil` in each namespace: **deleting an absent or
    evicted ref succeeds**.
  - *No reference counting.* A ref is the SHA-256 of the bytes and the cache keeps one entry per hash
    per namespace; nothing records which item, record or descriptor names it. So a plugin **can**
    delete a blob that a published item's `blobRef`, a container volume or a blob descriptor still
    names; the next open of it fails `Namespace.Open` with `ErrNotFound` (the same as an eviction), and
    the item must be resolved again. The plugin's own records are the only guard (`keptRefs`,
    `intake/keep.ts`).
  - The sweep and the shared cap are unchanged (below). The issue's second proposal, a `temporary`
    hint, was not built; #631 is closed.
- **Blob cache quota and eviction** (`internal/blobcache/blobcache.go`). **As read at `7b3f6b64b`; the
  quotas, the shared cap and the owner's override are replaced by the media pool, under "In the pin
  since `7b3f6b64b`".** One namespace per library key,
  and a plugin may write only to the keys of its own media kinds (`cacheWriteCheck`,
  `internal/plugins/host_kinds.go`); `cache.read`/`cache.open` search every namespace the plugin owns
  (`HostBackends`). The quota is the kind's declared **`cache.maxBytes`** and **`cache.ttl`**
  (`KindCacheDecl`, `internal/plugins/contract.go`; applied by `KindCatalog.setQuota`, for a kind with a
  library only), else **2 GiB** (`DefaultMaxBytes`); every namespace also shares a cap of min(10 GiB,
  5% of the cache disk, what the free-space floor leaves) (`EffectiveSharedCap`). The owner can change
  a library's quota and TTL, sweep or purge it from the Libraries console (`PUT /{id}/cache`,
  `internal/app/libraries_console.go`), but **an override lasts until restart**. `Put` sweeps when the
  namespace is over quota: TTL-expired blobs first, then **least recently opened first**
  (`Namespace.Sweep`), with no regard to size or kind; the shared cap evicts the same way across
  namespaces (`enforceGlobalLimit`). A blob's open time is set by `Put` and by every `Open`, which
  `cache.read`, `cache.open` and the `archive.*` calls all go through. **A plugin can delete a blob but
  cannot pin or rank one.** On v0.3.16 the hosted calls were `cache.put`, `cache.open` and
  `cache.read` only. `archive.extract` takes an optional `libraryKey` (`resolveExtractTarget`), and
  reads only a blob already in the cache (`CacheOpen`), never a URL. Relied on by `intake/keep.ts`.
- **A second, library-less media kind is a second cache namespace** (read at v0.3.16 on 2026-11-21;
  relied on by [ADR-0028](../adr/0028-temporaries-namespace.md), which did not ship it). At v0.3.18
  `cacheWriteCheck`, `setQuota` and the `HasLibrary` checks below are unchanged, and
  `namespacesForPlugin` matches the `pk-<slug>-` prefix only for a non-empty slug.
  **No longer true at v0.4.2:** a cache read or write also needs `OwnsCacheLibrary` (`internal/app/plugins.go`), which knows
  only kinds with a library, so a library-less kind's key is refused. That is why the source plugin declares an empty
  library ([ADR-0128](../adr/0128-a-marketplace-version-and-a-source-plugin.md)).
  - **Writes.** `cacheWriteCheck` (`internal/plugins/host_kinds.go`) accepts a `libraryKey` equal to
    `core.PluginLibraryKey(plugin, k.Key)` for **any** declared `mediaKinds[]` entry, with or without
    a `library` block, given `catalog_provider` or `kind_resolver`. `CachePut`, `HTTPFetchToCache`
    (`host_data.go`) and `archive.extract` all go through it; a refused key fails **before** the
    fetch opens (`HTTPFetchToCache` checks, then calls `openFetch`). Refusal reads
    `plugins: permission denied: cache` (`forbidden` in the guest).
  - **Namespace.** `blobcache.Cache.HostBackends` → `Namespace(libraryKey, quotaFor(...))`
    (`internal/blobcache/blobcache.go`): one directory, index and quota per key, created on first put.
    `Put` sweeps **only its own namespace** when that namespace is over quota (`PutWithExpectedSHA256`
    → `Sweep`), so a write to one key never evicts from another — except through the shared cap
    below.
  - **Quota and TTL.** `KindCatalog.setQuota` runs only for kinds with `library.name`
    (`HasLibrary`, `syncPlugin`, `internal/plugins/adapters/kindcatalog.go`), so a library-less kind's
    namespace gets `Quota{}`: **2 GiB, no TTL**, whatever its `cache.maxBytes`/`cache.ttl` say. Its
    declared `cache.maxBytes` still caps a single blob (`CachePut`'s `LimitReader`,
    `HTTPFetchToCache`'s `boundedDataReader`, `resolveExtractTarget`). A TTL on a temporaries namespace
    is therefore **not** available without a library.
  - **Reads.** `CacheOpen` searches every namespace bound to the plugin (`BindPluginLibrary`, called
    by every put) and, after a restart, every namespace whose key starts `pk-<slug(plugin)>-`
    (`namespacesForPlugin`), so `cache.read`, `cache.open` and `archive.*` read a blob in either
    namespace by ref. `archive.extract` with no `libraryKey` writes to the **source blob's**
    namespace (`fileSource.LibraryKey` → `resolveExtractTarget`), else the first kind's
    (`archiveExtractCheck`).
  - **What Ether serves stays in the library namespace.** A playable `blobRef` (and a container
    volume's) is opened from the item's library namespace only (`KindResolver.kindstreamDeps` →
    `kindstream.Deps.Cache`, `internal/plugins/adapters/kindresolver.go`). A frontend blob descriptor
    opens `Namespace(spec.LibraryKey)` and requires `libraries.ByKey(spec.LibraryKey)` to exist and be
    visible (`adapterManager.OpenFrontendBlob`, `internal/app/frontend_adapter.go`), so a library-less
    key can never be served that way.
  - **What the owner sees.** No library (`syncPlugin` and `Libraries console ensure` skip
    `!HasLibrary()`), no install line ("Adds a library", `descriptors.go`), no items, no sync. The kind
    **is** listed as a catalogue source (`handleCatalogueSources`, `internal/app/catalogue_sources.go`:
    every `mediaKinds[]` entry, with its `label`, health "unknown", no count) and in the setup
    payload's `kinds`. Its namespace has no console cache view (that is per library), and
    `removePlugin` purges only library kinds' namespaces, so **uninstalling leaves it on disk**,
    still counted in, and swept by, the shared cap.
  - **One-way.** `ValidateMediaKindsUpgrade` refuses an upgrade that drops any kind ("removing a kind
    needs the owner to replace its library"), library or not. Checked at v0.3.16 by running the tag's
    `ParseManifest`, `Validate` and `ValidateMediaKindsUpgrade` on this manifest with the kind added and
    removed, and a hosted call against a real `blobcache.Cache` (a put to each key, a read of each by
    ref, a refused third key), via `go test -overlay` at the tag.
  - **The shared cap still spans both.** `enforceGlobalLimit` evicts the least recently opened across
    **every** namespace when the total passes min(10 GiB, 5% of the cache disk, what the free-space
    floor leaves). Two full 2 GiB namespaces need a cache disk of at least 80 GiB for that cap not to
    bite; below it, a temporary can still evict the index, which is why the keep-warm guard stays.
- **The adapter proxy relays a plugin's status and body, and only allowlisted headers**
  (`copyResponseHeaders`, `forwardedResponseHeaders`, `internal/plugins/frontendadapter/headers.go`,
  unchanged: `Content-Type`, `Content-Length`, `Content-Disposition`, `ETag`, `Last-Modified`,
  `Cache-Control`, `Accept-Ranges`, `Content-Range`, `Vary`, and since `de9c35575` `Retry-After`). **Until then a plugin's `Retry-After` did not reach
  the client**, and `X-Ether-*` never crosses (`isEtherHeader`). Relied on by ADR-0028's 503s, which
  say when to retry in the body.
- **`cache.read` ranges and eviction** (relied on by [ADR-0024](../adr/0024-index-in-the-blob-cache.md),
  the index in the cache): a range is `{offset, length}` with length 1..the per-call read size
  (`validDataRange`, `internal/plugins/host_data.go`); a range past the end is a **short read, not an
  error** (`readDataRangeBytes` reads through an `io.LimitReader`); a blob the cache no longer holds
  fails the call (`Namespace.Open` → `ErrNotFound`, `internal/blobcache/blobcache.go`). Each library
  namespace holds **2 GiB** by default (`DefaultMaxBytes`); `Sweep` drops TTL-expired blobs, then the
  **least recently opened** until the namespace fits, and every `Open` — so every `cache.read` —
  renews a blob's `LastOpen`. Plugins have no pin. `cache.put` is refused only in a read-only tool
  context (`requireWritableToolContext`, `internal/plugins/host.go`), so a job may write.
- **`http.fetchToCache({url, headers, keepHeadersOnRedirect, libraryKey, name, timeoutMs, resume})`**
  streams a download into the cache and returns `{blob, size, crc32, md5, sha1, status}` from the
  same host-side pass. Non-2xx and over-size fail; the size bound is `min(fetchBytes, the cache
  quota)`. **How long it may run** (`fetchToCacheTimeout`, `allowsLongFetchToCache`,
  `internal/plugins/host_data.go`; new in v0.3.19, #730, `5cbeedc5c`): ten minutes by default; from a
  job, schedule or background call a larger `timeoutMs` is honoured up to the call's deadline (else
  the declared `deadline`, else 12 h); on a viewer or interactive path anything over ten minutes is
  held to ten, without an error. **`resume: true`** keeps a broken download's bytes outside the
  readable index (`blobcache.Partial`) and continues with `Range: bytes=<cached>-` when the server's
  ETag or Last-Modified still match, starting again from byte 0 when they do not or the server ignores
  ranges. A timeout fails as a fetch error naming the host and `context deadline exceeded`. *(Since
  beta.8 an explicit `Range` runs on `connections` too, and a `member` takes one member of a remote ZIP
  alone: "In the pin since `ddf83ae46`".)* **An
  explicit `Range` header is taken only on one connection without `resume`** (read at `ddf83ae46`,
  `internal/plugins/host_data.go`): `httpFetchToCacheResumable`, the path for `resume` or `connections`
  above 1, refuses it (`fetchToCache resume cannot be combined with an explicit Range header`), and the
  plain path stores a `206` body like any 2xx. **`archive.*` reads only a whole ZIP**: listing reads
  every member's local header and refuses an offset before the blob (`parseDataArchive`,
  `internal/plugins/host_archive.go`), so a ZIP's tail fetched from one member's local header onwards
  does not open (ADR-0091, amendment of 2026-12-18). *On
  v0.3.18* every download was cut at ten minutes, which held the plugin's job downloads to 768 MiB. `http.fetch` returns up to 10 MiB (`MaxFetchBytes`; a larger body is an error, `readFetchBody`), with the server's own status and headers under Go's canonical names (`fetchOne`, `host_fetch_many.go`; `FetchResult`, `hosted.go`), so a ranged request answers `206` with `Content-Range`; relied on by `ranged-zip.ts`, which reads a ZIP's member by range. Hosts must be in `permissions.network`,
  or be owner-approved hosts when the manifest declares `"operator"` there (#584,
  `internal/plugins/operator_hosts.go`).
- **Request headers, method, body and redirects** (`internal/plugins/hosted.go` `http.fetch`,
  `internal/plugins/host_fetch_many.go` `wireFetchRequest`, `fetchOne`; `internal/plugins/host.go`
  `openFetchWithOptions`). `http.fetch` takes `{method, url, headers, body, bodyBase64, timeoutMs,
  keepHeadersOnRedirect}`: `method` defaults to GET, `body` is sent as its bytes (`bodyBase64` wins when
  set). An `http.fetch` is bounded at 30 s, and `timeoutMs` may set it up to 60 s
  (`defaultHostHTTPFetchTimeout`, `maxHostHTTPFetchTimeout`; since v0.3.17, before which `timeoutMs`
  could ask for up to a day). `openFetchWithOptions` sets every request header verbatim
  (`hr.Header.Set`), `Authorization` and `Cookie` included; `http.fetchToCache` goes through the same
  function (`openFetch`). The client has **no cookie jar**, so a `Set-Cookie` in an answer is dropped.
  Each hop is re-checked against `permissions.network`. **A `*.domain` entry does not cover the domain
  itself** (`hostAllowed` in `internal/plugins/host.go` at d4e67b45d: `host != p[2:]`), so the manifest
  lists `archive.org` beside `*.archive.org`; they are not a duplicate. A `*.domain` entry covers a
  host of any depth under it (`strings.HasSuffix(host, p[1:])`, `hostAllowed` at ddf83ae46), so `*.dl.playstation.net` covers
  `zeus.dl.playstation.net`; plain `http` is allowed (ADR-0090's links are).
  - **At most 6 plugin fetches to one origin at a time** (new in v0.3.18, #703; `fetchHostLimiter`,
    `DefaultMaxFetchPerHost`, `host_fetch_many.go`): `http.fetch` and every request of an
    `http.fetchMany` wait for one of six slots per `scheme://host:port`, shared by **every plugin** on
    the server and held until the body is read. `http.fetchToCache` and `http.hash` do not take one.
  - **Credentials follow a redirect only to a trusted host** (new in v0.3.18, #688, merge `1290330b9`;
    `internal/safefetch/redirect_headers.go`, `RedirectHeaderState.Apply`, `allowURL`). A hop is
    trusted when it is the same host on a compatible port (the same port, or `http:80` → `https:443`),
    a **strict subdomain of the first host with the same registrable domain** (eTLD+1, by the Public
    Suffix List: `isSafeStrictSubdomain`), or a host the request names in `keepHeadersOnRedirect` (at
    most 16 exact hosts or `*.domain` patterns, each covered by `permissions.network` or a grant:
    `validateKeepHeadersOnRedirect`). Never across an HTTPS → HTTP downgrade. On a trusted hop the
    caller's credentials are restored if Go dropped them; on the first untrusted hop `Authorization`,
    `Cookie`, `Cookie2`, `Proxy-Authorization`, `Proxy-Authenticate`, `WWW-Authenticate`, `Referer`
    **and every other caller header except `Accept`, `Accept-Encoding`, `Accept-Language`, `Range` and
    `User-Agent`** are removed, and stay removed for the rest of the chain, even back on the first host.
    So a signed `archive.org/download/<id>/<file>` keeps its headers on the 302 to
    `dn711507.ca.archive.org` (a strict subdomain of `archive.org`). `FetchRequest` still has no
    option to stop following redirects.
  - *On v0.3.17* (`697a777b1`) any hop off the first exact origin, subdomains included, dropped
    `Authorization`, `Cookie`, `Cookie2`, `Proxy-Authorization` and `Referer` for the rest of the
    chain, so a signed `/download/…` of a restricted file reached the storage node unsigned: `HTTP
    401. The plugin's workaround (`archive-storage.ts`, asking the storage node directly) was
    deleted with the pin to v0.3.18: every signed request, a zip's listing (ADR-0041) included, goes
    to `/download/…` and keeps its headers on the redirect.
  - *On v0.3.16* redirects followed Go's `net/http` rule (`shouldCopyHeaderOnRedirect`): credentials
    were stripped only once a hop's host was neither the first request's host nor a subdomain of it.
- **`http.fetchMany(requests, {concurrency?})`** (new in v0.3.18, #703; `internal/plugins/host_fetch_many.go`,
  `HTTPFetchMany`, `ParseFetchManyArgs`, `FetchManyResultWire`; prelude in `wasm/js.go`). At most **64**
  requests a call (`MaxFetchManyRequests`), each shaped as an `http.fetch` request with its own
  timeout and redirect policy; `concurrency` defaults to and is clamped at 8. The per-origin limit
  above still applies, so archive.org sees at most six at once. Answers come back **in request
  order**: an ordinary `{status, headers, body, bodyBase64?}` for any status, or `{error: {code,
  message}}` for a request that failed. The bodies together are capped at 10 MiB
  (`MaxFetchManyBytes`); a request that would pass it fails. One call costs 100 units per request
  (`FetchManyUnitsPerRequest`) and has the 2-minute host-call ceiling. Used by
  `ArchiveOrgProvider.filesMany` and the set-index build (ADR-0037).
- **Folders** (`internal/plugins/host.go` `folderCheck`, read 2026-11-21, unchanged at v0.3.18):
  `folders.list`, `stat` and `hash` need `permissions.folders: "read"` in the manifest and a `root`
  equal to a folder the owner picked for the plugin (an absolute path on the Ether server); otherwise
  `folder was not picked for this plugin`. This manifest declares no folder permission, so the
  plugin's BIOS-folder lookup cannot succeed and the field was taken off the settings page. Since
  `integration/0324` (`6dc71c629`) `folders.list` answers a page (`{entries, nextCursor, truncated}`,
  at most 1,000); the plugin calls none of these.
- **Secrets** (`internal/plugins/host.go`, `hosted.go`, unchanged at v0.3.18). `secret.get(name)` reads a
  secret named in `permissions.secrets`: the owner's value first, then a derived one.
  **`secret.set(name, value, ttlSec?)` and `secret.delete(name)`** (#660, since v0.3.17) store a
  plugin-derived secret sealed in `plugins_derived_secrets`: the name must be declared in
  `permissions.secrets` and must not be an owner-configured field or hold an owner value
  (`permission denied`); at most 32 per plugin, 16 KiB each, no NUL; `ttlSec` an integer 0–1 year
  (`MaxDerivedSecretTTLSec`); an empty value deletes; refused in a read-only tool context. Not used:
  the archive.org session is kept in instance memory (`archive-account.ts`). Using it would need a
  second declared secret name; the session could then go on sources as `{secret:<name>}` rather than
  in plain text in Ether's resolution caches. On v0.3.16 a plugin could read a secret and not write
  one.
- **A playable source carries request headers** (re-read at v0.3.18; the redirect rule changed).
  `core.PlayableSource` and `core.VolumeRef` each have `Headers map[string]string
  json:"headers,omitempty"` and, new in v0.3.18, `KeepHeadersOnRedirect []string`
  (`internal/core/kinditem.go`). `kindstream.ExpandHeaders` (`internal/kindstream/template.go`)
  replaces `{secret:<name>}` in each **value** with the plugin's secret (a value with an unclosed or
  empty placeholder fails the open), and the result is set with `req.Header.Set` on every request for
  that source: `openRangeSource` (each range request, `httpreader.go` `doRangeRequest`; a server that
  ignores `Range` is demoted to a download from that same response, `downloadFromNoRangeResponse`),
  `openDownloadSource`, `openDirectSource` (`DirectHeaders`), and for a container **each volume's
  own** headers (`openVolumeRef`, `ensureVolumeCached`) — the source-level `headers` are not read for
  volumes. `release` and `file` read none. The download cache key is the URL and item index, not the
  headers (`downloadCacheKey`), and a later open of the same URL finds it without fetching
  (`SingleFlightPut` returns a key already cached, `LookupKey`, `internal/blobcache/blobcache.go`).
  - **Redirects** (new in v0.3.18, `wrapRedirectClient`, `template.go`): range and download requests
    go through the same trusted-host rule as `http.fetch` above (`safefetch.RedirectHeaderState`), a
    header whose declared value holds `{secret:` is always dropped on an untrusted hop
    (`secretHeaderNames`), at most 10 redirects are followed, and **every hop's host must pass the
    plugin's network allowlist** (`allowHost` → `Manager.AllowNetworkHost`), or the open fails
    `ErrHostNotAllowed`. A `keepHeadersOnRedirect` host outside the allowlist fails the open too
    (`validateRedirectHeaderPatterns`).
  - *On v0.3.17 and v0.3.16* the client was `defaultKindHTTPClient` with no `CheckRedirect`, so Go's
    rule applied (credentials kept on a subdomain, dropped elsewhere) and **only the first URL** was
    checked against the allowlist.
  - **`validateNoRawSecretsInHeaders`** (`kindresolver.go`, `callPluginResolve`) fails the **whole
    answer** as `source_unavailable` when any source's own `headers` value equals or contains the raw
    value of a secret in `permissions.secrets` — read through `SecretGet`, so a derived secret counts
    too (volume headers are not checked). Relied on by
    [ADR-0031](../adr/0031-sign-sources-ether-streams.md).
- **How long Ether keeps a resolve** (`adapters/kindresolver.go`, `pluginitems/store.go`; unchanged at
  v0.3.18). Two things are kept per item and part, both until `min(earliest future expiresAt, now +
  15 min)` (`defaultKindCandidateCacheTTL`, `ResolutionCacheMaxTTL`):
  - **The candidate list**: every source a resolve answered, in memory (`storeCandidates`, at most 512
    entries) **and in `plugin_resolutions.candidates`** (`SavePartCandidates`, written by
    `resolveItemSources` when the resolve succeeds; since v0.3.17).
  - **The winning source**, written as JSON, `headers` included, to `plugin_resolutions.source` once
    an open succeeds (`SavePartResolution`) — **unless** an earlier candidate in the same open failed
    on the plugin's own answer, or the winner is a digest-declared source still verifying
    (`openItemByteSourceExcluding`, `saveAndReturn`, #641/#642).
  - `filterAndOrderCandidates` drops a source whose `expiresAt` (unix **seconds**) has passed. A
    response `ttlSec` sets `expiresAt` on sources that have none. `GetPartResolution` and
    `GetPartCandidates` ignore an expired row but **nothing deletes one by age**. A resolve that
    answers no sources is cached as negative for 60 s (`SaveNegativePartResolution`).
- **When the plugin is asked again** (`openItemByteSourceExcluding`; **changed in v0.3.18**, #641's
  remaining gap). An open:
  1. tries the saved winning source; if that open fails it deletes the whole row (winner and
     candidates, `InvalidatePartResolution`) and the in-memory list (`deleteCandidates`), and falls
     through;
  2. on failover (`client.exclude`) or a provider backing off, tries the remaining cached candidates;
  3. otherwise calls `resolveCandidates`, which **reuses the cached candidate list (memory, then the
     database) whenever one is live**, and calls the plugin (`resolveItemSources`, deduplicated per
     item and part by `resolveFlight`) only when none is.

  **New in v0.3.18: a failure on the plugin's own answer drops the cached list.** When any candidate
  of an open failed with `ErrPluginAnswer` (a digest or size mismatch, a named member or file the
  archive or release does not hold), Ether deletes the in-memory list and the database row, whether a
  later candidate then opened (that fallback is still not saved) or every candidate failed
  (`skipped.pluginAnswerFailed`). So the next play calls `/resolve` again. **Any other failure** (a
  timeout, a network error, an uncached torrent) still leaves the list in place, and every later play
  inside its lifetime reopens the same sources without calling the plugin. So the plugin is asked again
  within a resolve's lifetime when a *saved* winner failed to open, when its own answer was wrong, on
  failover with `client.exclude`, or after a restart has lost both lists.
  *On v0.3.17* a plugin-answer failure left the list too, and the broken first choice was replayed
  (the gap #641 named). *On v0.3.16* the candidate list was used only for failover and kept only in
  memory, so a play with no live saved winner always called the plugin.
  [ADR-0032](../adr/0032-stream-what-a-published-digest-proves.md) (`sources/remote-streams.ts`,
  `OFFER_WINDOW_MS`) reads "asked again inside four minutes" as "the stream I offered did not open";
  on v0.3.18 that holds again for a stream whose declared digest or member was wrong, not for one that
  timed out (ADR-0033, ADR-0037).
- **`http.hash`** (`internal/plugins/remote_hash.go`): SHA-256/SHA-1/MD5 of a URL computed by the host,
  up to 64 GiB (`RemoteHashMaxBytes`), `pending` while it runs; the digest is cached per URL (the
  headers are not part of the key). `HashRequest` is `{url, algo, expectSize, headers,
  keepHeadersOnRedirect}`:
  - **Headers** (#660, since v0.3.17): at most 32, `{secret:<name>}` expanded in values, hop-by-hop
    and framing headers refused, never logged or stored. **New in v0.3.18** (#688): they follow a
    redirect only to a trusted host, by the rule under "Request headers" above, with
    `keepHeadersOnRedirect` checked against the network permission (`hashPermission`); on an untrusted
    hop every caller header is removed (`stripCrossOriginHeaders`). *On v0.3.17* every caller header
    was stripped on any redirect off the first origin, so a signed hash of a restricted archive.org
    file had to name the storage node. Used for restricted items, signed, at the `/download/…` URL
    (`withArchiveAccount`, ADR-0037). On v0.3.16 the request carried only `Accept-Encoding` and a
    conditional header.
  - **A 10-minute bound** (since v0.3.17): `computeRemoteHash` reads under
    `context.WithTimeout(…, 10*time.Minute)`; on v0.3.16 the worker had 12 h. A file that takes longer
    to read fails, the error is answered to repeat asks for 30 s, and the next ask starts the read
    again from the beginning. At 1.0–2.6 MB/s that is roughly 600 MB to 1.5 GB.
  - A non-200 answer is an error from a later `hash` call, never a digest.
- **Archives** (`internal/plugins/host_archive.go`, `host_data.go`, unchanged at v0.3.18):
  `archive.list`, `archive.open`, batched `archive.read` (1–4,096 reads per call), and
  `archive.extract`, which returns a member's digests. ZIP, 7z, RAR4 and RAR5, detected by signature;
  multi-volume RAR refused. The parsed directory is cached (#530).
- **Member names, and reading flagged members by index** ([#632](https://github.com/braedonsaunders/ether/issues/632),
  `f1365adaa`, since v0.3.17). `archiveNameReason` (`host_archive.go`) flags a name that, after one
  trailing `/` is trimmed, is empty, over 1,024 bytes, contains NUL or a **backslash**, is absolute
  (`/…` or `X:/…`), or is noncanonical (`path.Clean` changes it). **A colon is allowed** (since
  v0.3.13, #536).
  - **`archive.list` still flags them**: every member gets `unsafeReason = archiveNameReason(name)` and
    `unsafe` (`omitempty`, so a clean member has neither; `host_data.go` `ArchiveMember`).
  - **Flagged members open by index.** `readArchiveMemberRange` (behind `archive.open` and every item
    of `archive.read`) has no name check, nor has `OpenFrontendArchiveMember` (`frontend_blob.go`).
  - **`archive.extract`** names the cache entry `options.name`, else `path.Base` of the member name
    **only for a member that is not flagged**, else `member-<index>` (`host_data.go`).
  - **`archive.read` still fails the whole call on any error**: its loop returns on the first error. A
    flagged member is not one; a bad range or corrupt member still costs the batch.
  - **RAR5**: the stored name is kept as `StoredName`, `Name` has `\` replaced by `/`, and
    `UnsafeName` is set when the stored name had a backslash (`internal/archive/rar5.go`). ZIP names are
    not normalised: a Hasheous `<set>\<title>.json` member is still listed with its backslash and
    flagged.
  - **`cache.read` checks no member name** (a raw range of the blob), and **`archive.*` reads a blob
    the plugin stored with `cache.put`** (`CacheOpen` checks only the `blob:<sha256>` shape and the
    plugin).
  - *On v0.3.16* every archive call refused a flagged member with `UnsafeArchiveMemberError`
    (`plugins: unsafe archive member <i> "<name>": <reason>`), and `archive.read` lost the whole batch
    to one. The plugin's read-around for that host (`zip-rescue.ts`) was deleted with the pin to
    v0.3.18; flagged members are read in the batch like any other.

## The owner's language model

`ai.complete` ([#669](https://github.com/braedonsaunders/ether/issues/669), and on search routes
[#702](https://github.com/braedonsaunders/ether/issues/702); new in v0.3.18; `internal/plugins/host_ai.go`,
`hosted.go` case `"ai.complete"`).

- **Guest:** `ether.ai.complete(req)` → `call("ai.complete", [req])`, synchronous like every service
  (`wasm/js.go`). `req` is `{messages: [{role, content}], schema?, maxTokens?, temperature?, timeoutMs?,
  searchQuery?}`; the answer `{text, json?}`, `json` only with a `schema`, validated against it
  (`ValidateAICompleteRequest`, `executeAIComplete`). 200 units a call.
- **Permission** `permissions.ai`: `"complete"` or `"complete+search"` (`manifest.go`,
  `validatePermissions`), each shown to the owner as a revocable grant ("Uses your configured language
  model", and for the second "Uses your language model while a viewer searches";
  `web/src/pages/plugins/types.ts`, `buildGrantItems`). This manifest declares `"complete+search"`.
  On v0.3.17 the field is unknown to the Go validator and ignored, and v0.3.17's schema does not
  restrict permission names, so declaring it there is inert.
- **Where it may run** (`AICompleteAllowedPath`, `Host.AIComplete`): every background call, actions,
  **jobs**, flow actions, events, tools, setup, test, feeds, kind syncs and declared schedule calls.
  On a client path (every viewer and frontend-adapter route) it is refused, **except** a declared
  search route with `"complete+search"` granted: a path in `frontendAdapters[].searchPaths` (at most
  16, `MaxAdapterSearchPaths`), a kinds search or a Stremio catalog search.
- **On a search route** the call needs a non-empty query: `req.searchQuery`, else the request's `q`,
  `query` or `search` parameter (`extractCallSearchQuery`, `queryParamFromRequest`), else it is
  refused `forbidden`. RomM's `search_term` is none of those, so the plugin sends `searchQuery`
  (`romm/ai-search.ts`). The query is at most 1,000 bytes; the completion is bounded at **20 s**
  (`MaxAISearchTimeout`), cached **10 minutes** per normalized query (`DefaultAISearchCacheTTL`, at
  most 256 entries a plugin), deduplicated while in flight, and limited to **10 uncached calls a
  minute per viewer** (`DefaultAISearchCompletePerMin`), apart from the background budget.
- **Bounds elsewhere** (`host_ai.go` constants): 20 completions a minute per plugin (sliding), at most
  20 messages, 32 KiB of message text, 32 KiB of schema, `maxTokens` 1–4096 (1024 by default),
  `timeoutMs` at most 30 s, a reply of at most 64 KiB. A model failure refunds the rate slot.
- **Errors:** `not_configured`, `forbidden`, `rate_limited`, `invalid_input`, `invalid_output`,
  `timeout`, `unavailable` (`mapHostError`).
- Used by [ADR-0036](../adr/0036-owner-model-in-maintenance.md) (maintenance) and
  [ADR-0038](../adr/0038-requests-answered-by-the-model.md) (`/api/roms` requests), only where
  `ether.ai?.complete` is a function.

## Kinds and playback

- **Items** (`kinds.upsert` / `kinds.delete`, `internal/pluginitems/`): declared fields are indexed for
  facets; `year`, `released` and `rating` are envelope keys usable as facets. Text facet values sort
  alphabetically, numbers by count, `truncated` when cut (#555). Library Rules accept a kind's declared
  indexed fields (#521). Facet queries gained "without" and "all of" in v0.3.17 (#626, unused).
- **Upsert skips unchanged items, commits in chunks, and reports what it did**
  ([#646](https://github.com/braedonsaunders/ether/issues/646), [43](43-unchanged-upsert-holds-writer.md);
  since v0.3.17).
  - *Answer.* `kinds.upsert` answers `{accepted, added, updated, unchanged}` (`internal/plugins/hosted.go`,
    `KindUpsertWithResult` in `host_kinds.go`). `accepted` counts the items sent; the other three
    count them after deduplication by id (`UpsertStats`, `internal/pluginitems/upsert_hash.go`). On an
    error the guest gets the fault, not partial counts. On v0.3.16 the answer was `{accepted}`; the
    plugin reads the four counts as given (`intake/publish.ts`, `upsertCounts`).
  - *Content hash.* `itemContentHash` is a SHA-256 of the kind declaration's hash and exactly what would
    be stored: parent, level, **`index`**, title, sort title, summary, year, released, rating,
    playable, child and leaf counts, unavailable, hints, fields, etag, the indexed field rows (sorted)
    and the art rows in the order sent, computed with validation and encoding **before** the first
    write transaction. Migration 10 added `plugin_items.content_hash`, so every stored item was
    rewritten once by its first upsert after the v0.3.17 upgrade.
  - *Unchanged item.* Matching hash: no row, FTS, field or art rewrite; only one `UPDATE plugin_items
    SET seen_at = ?, missed_walks = 0 … WHERE item_ref IN (…) AND (missed_walks <> 0 OR seen_at <> ?)`
    per chunk (`writeUpsertChunk`, `internal/pluginitems/upsert_chunk.go`).
  - *Chunks.* At most `upsertChunkSize` = **200**, but a call's first chunk is **8**
    (`upsertChunkFirst`) and each next one is scaled towards a **25 ms** hold (`upsertChunkTarget`,
    `nextUpsertChunkSize`), at v0.4.1 and at v0.4.2 alike (read 2026-12-27). A transaction of two or
    more new items has a fixed cost of about 25 to 30 ms (measured), so for new items the size falls to 1
    to 3, the dearest; a call of exactly 8 is one transaction and never resized, which the publish relies
    on (`UPSERT_BATCH_ITEMS`, ADR-0027; [79](79-upsert-chunks-shrink-to-one-item.md), filed as [#2032](https://github.com/braedonsaunders/ether/issues/2032)). Each
    chunk is its own transaction, so the write gate is released between chunks while the per-kind lock is held across the whole call. A failure leaves
    earlier chunks committed. The sync-state bump runs only in the last chunk, and counts come from
    `plugin_item_tally` rather than a `COUNT(*)` of the kind.
  - *Bounded.* `MaxKindUpsertItems` = 1,000 a call (`host_kinds.go`), and the call is a host call with
    the **30 s** ceiling (Runtime): an upsert whose chunks queue behind other writers long enough is
    abandoned as a timeout fault, with the chunks already committed kept.
  - *Unchanged.* Every upsert call still reads the stored copy of each item sent
    (`snapshotKindItems` → `KindItemsByID`) and writes a journal entry holding them, changed or not.
    `kinds.delete` is still **one transaction a call** (`deleteItemsLocked`, `store.go`).
  - *v0.3.18* adds a `pinned` column (migration 14, `pluginitems.go`): an item found by live search or
    facet expansion, or opened by a viewer, is never dropped by a pull sync's re-walk (`sync.go`). A pushed item is unaffected: Ether
    does not expire a pushed item that is not upserted again, since `missed_walks` only moves in a pull
    sync's re-walk, and this plugin serves no `/browse`.
  - *Measured* on 2026-11-21 against the v0.3.17 preview tree (a Go test driving
    `UpsertItemsWithStats` on a file database, 186,000 items shaped like this plugin's): an unchanged
    item **~0.02 ms** at 1,000 a call; a changed item **~0.25 ms** at 200 or 1,000 a call. The same
    test against v0.3.16: 1,000 unchanged items **864 ms**, 1,000 changed 292 ms.
- **Multi-part items** (`internal/core/kinditem.go` `ExtractKindItemParts`): `hints.parts` is an array of
  filenames or objects; a part's name is read from `name`, `file`, `filename`, `path`, **`rom`**,
  `label`, `title` or `id`, its size from `size`, `sizeBytes` or `byteSize`.
- **Resolve request** (`core.KindResolveRequest`, unchanged): `{libraryKey, item, partIndex, source,
  client}`. For an item with parts, Ether resolves **one part per call** with a zero-based
  `partIndex`; a single-part item is resolved as `partIndex: 0`. A whole-item open of a multi-part item
  plays every part in order as one byte-rangeable stream; resolutions are cached per item and part
  (#576). `source` (#661) is set only for a source-scoped stream ticket, which this plugin mints for an extra (ADR-0042), for a disc's whole trusted archive (ADR-0059) and for a one-file game's quicker trusted archive (ADR-0070).
  **Nothing else in the request says who opened it** (`kindresolver.go` `callPluginResolve`, read at
  `9e06f652a`): a download ticket minted without `source` and Ether's own player resolve the same
  unscoped request, and `client` carries only `accept` (the retrieval patterns the opener takes) and
  `exclude` (failover), neither naming the opener. Relied on
  by ADR-0070's #5 amendment: a copy the RomM listing does not describe (a trusted archive served
  whole, a disc platform's Minerva release in another format) is withheld from the unscoped resolve,
  since it would reach a client's download of the listed file as well as the player.
- **Opening sources** (`kindstream.OpenSources`, `RunRankedWindow`, `routeTieredSources`; new in
  v0.3.19, #734/#736, `8bd0db15a`): **two opens in flight** in rank order, a failure advancing at once,
  an equivalent backup overtaking a stalled lead after a 2 s grace, the window widening to four after
  two confirmed failures; losing opens are cancelled. A source may carry an integer **`tier`**: within
  a contiguous run of one tier Ether reorders by its routing (owner's setting, measured startup,
  known-cached debrid copies, stall demotion); different tiers keep the plugin's order, and a source
  with no tier keeps its exact place. A release whose file is missing (`ErrNoUsableFile`) no longer
  makes Ether skip later releases of the same shape (`0d5e938c4`).
  - **Who may overtake whom** (checked at `9e06f652a`): the grace is `resolver.RankedSourceGrace`, 2 s
    (`internal/resolver/ranked_hedge.go`); a ready later source overtakes a running lead only when
    `Equivalent` holds (`RunRankedWindow`, `internal/resolver/ranked_window.go`), which `OpenSources`
    answers with `sourcesEquivalent` (`internal/kindstream/kindstream.go`): two nil tiers or two equal
    tiers are equivalent, distinct tiers or one nil and one set are not. A later tier may still be
    opened beside the lead (the window is two wide), but wins only once every source ahead of it has
    failed. A `download` source is ready when the whole file is cached, a `range` at its first bytes.
    Relied on by [ADR-0050](../adr/0050-quickest-load-first.md) and
    [ADR-0067](../adr/0067-the-fastest-first-download.md) (archive.org's stream and the debrid's copy
    race in one tier); ADR-0066, which ordered a whole download before its own stream, is superseded.
- **Failover across sources** (`kindresolver.go`, `OpenKindExcluding`; `kindstream.OpenSources`):
  candidates are tried in the plugin's order (expired ones dropped, ones whose provider is backing off
  moved last). **Each candidate's open is bounded at 30 s** (`defaultKindCandidateOpenTimeout`, passed
  as `kindstream.Deps.CandidateOpenTimeout`, and applied with `withHardTimeout` to the saved winner's
  reopen; since v0.3.17, `5b7cab902`); a candidate that runs out fails and the next is tried. Every
  failed candidate is logged at WARN with plugin, library, item, source, pattern and error
  (`OnSourceFailed`, `OnSourceSkipped`; #641). When an open fails mid-stream Ether tries the next
  candidate, and when the list is spent it resolves again with **`client.exclude`**: Ether's own ids
  for the sources already tried (a hash of pattern, URL, path and container,
  `playableSourceRelease`), not the plugin's `id`. Ether drops those sources from the answer itself
  (`filterAndOrderCandidates`), so a plugin need not.
  - **New in v0.3.18:** when every candidate failed and every failure is permanent (`ErrReleaseRejected`,
    `ErrArchiveUnstreamable`, `ErrNoUsableFile`, a missing volume, a corrupt, encrypted, solid or
    unsupported archive; `isPermanentRejection`), the error wraps `core.ErrReleaseRejected` rather than
    `ErrSourceUnavailable`, and the media route answers **422 `source_unplayable`** (below).
- **What a 30 s open bounds.** Everything `kindstream.Open` does before it returns a byte source runs
  inside that open: a `download` source's whole download into the cache (`openDownloadSource`), a
  digest-declared `container` member or `release` file read whole into the cache through the check
  (`applyDigests`), a compressed member's extraction (`ExtractMember`; and, new in v0.3.18, a deflated
  member of a debrid's own zip, `extractCompressedZipMember`), a solid 7z volume's caching. Run out,
  and it is cancelled and leaves nothing in the cache (the blob cache's singleflight retries a put
  whose leader was cancelled; `blobcache.go`). At 1.0–2.6 MB/s from archive.org, 30 s is roughly 30
  to 75 MB. On v0.3.16 no such bound existed; the client's own timeout was the ceiling.
- **Playable sources** (`internal/core/kinditem.go`, `internal/kindstream/`): `download` or `range` with a
  `url` or a **`blobRef`** (served straight from the cache); `container` naming archive volumes and a
  member — stored members stream by range, compressed ZIP, non-solid 7z and RAR4/5 members decode from
  ranged reads into the library cache, a solid 7z caches its volume first, and anything else fails
  `archive_unstreamable` (#573); `release` with `magnet`/`infoHash` and `file`/`fileIndex` — a plugin's
  explicit selector **may choose a non-video file** (`openRelease` sets `AllowNonVideo`, #574).
  - **A ZIP container reads its directory and one local header** (new in v0.3.18,
    `archive.ReadZIPDirectory`, `ResolveZIPEntry`; `kindstream/container.go`, `listContainerMembers`,
    `resolveZIPMemberAt`): opening a member of a remote ZIP no longer reads every member's local
    header, so a set of thousands of files costs a few range requests.
  - **A torrent release's `infoHash` is read from its magnet** when absent (`releaseFromHint`,
    `newznab.InfoHashFromMagnet`, since v0.3.17); debrid `Acquire` (`internal/debrid/service.go`)
    refuses an empty one with `has no info hash`, now as `ErrReleaseRejected`. The plugin sends
    `infoHash` on every release, which works on every host.
  - **A release of an archive is unwrapped only with a `container` or a `fileHint` naming something
    else** (`kindstream.shouldAutoComposeReleaseArchive`; v0.3.18 adds `fileHintMatchesFile`: a
    `fileHint` equal to the selected file's own base name serves that file); otherwise the archive
    itself is served. The plugin names the file with `release.file`, an explicit selector, so a
    Minerva `.zip` is served as the `.zip`.
  - **A named member must match exactly**, case and extension included, or by unique base name
    (`kindstream/container.go`, `selectArchiveMember`); a miss fails the open with `archive member
    "<name>" not found` wrapped in `ErrPluginAnswer`, an out-of-range `memberIndex` likewise, and
    `OpenSources` moves on to the next candidate, logging it. v0.3.18 counts a release whose named
    file **or container member** is missing as the plugin's wrong answer too
    (`hasExplicitReleaseOrMemberSelector`, `openReleaseSource`; #641's second gap), so the cached list
    is dropped (above). `memberIndex: 0` takes the first non-directory member. Measured live on
    v0.3.16 (2026-11-21): a Japanese release's zip was asked for a member whose name
    differed in case and extension, failed, and the USA release was served.
  - **Range sources read ahead** ([#666](https://github.com/braedonsaunders/ether/issues/666),
    `0b81a06ca`, since v0.3.17). `kindstream.ReadAhead` wraps the source per response in both serve
    paths (`frontendadapter/media.go`, `kindstream.go` `Handler`), with windows growing to
    `seqBufMaxWindow` = 4 MiB (`httpreader.go`). A whole-file read costs about one upstream request per
    4 MiB instead of per 32 KiB. Measured on `dfbdedb78` (v0.3.17's parent): a range stream ran at
    32–71% of a direct download (20 MB in 24.8 s against 11.0 s; 223 MB in 179 s against 126 s),
    first byte in about 3 s.
- **Release and container digests** ([#642](https://github.com/braedonsaunders/ether/issues/642), since
  v0.3.17; `kindstream/digest.go` unchanged at v0.3.18): `core.PlayableSource` has `sha1` and `crc32`
  beside `sha256`, `size` and `maxBytes`. `digestsOf` trims and lower-cases all three, so hex case does
  not matter; CRC32 is IEEE, parsed as hex with an optional `0x`, and a value that does not parse fails
  as a mismatch. Every declared digest and a `size` above 0 are checked against the bytes served:
  - a `release`'s selected file (`openReleaseSource` → `applyDigests`) and a member of a release that
    composes with an archive (`openContainerOverVolumes`, `extractFromOpenVolumes`);
  - a `container` source's member: `kindstream.Open`, case `PatternContainer`, calls `OpenContainer`
    and then `applyDigests`. Each URL volume is opened by `openVolumeRef` (ranged reads, with the
    volume's own `headers`); the member is chosen by `selectArchiveMember`; a **stored** member is read
    by range, a **compressed** ZIP (deflate), non-solid 7z or RAR4/5 member is decoded over the ranged
    volumes by `ExtractMember` into the library cache, and a **solid 7z** over a URL volume caches the
    whole volume first (`ensureVolumeCached`). `ExtractMember` refuses a member whose unpacked size
    exceeds `maxBytes` (`ErrSizeLimitExceeded`);
  - a `blobRef` — **on every open**, the whole blob is read and hashed before it is served
    (`kindstream.Open`'s fast path, `verifyReaderAt`);
  - a `range` source **only when it is demoted to a download** (`downloadFromNoRangeResponse`); a
    ranged `range` read checks the size only (`openRangeSource`). *(Changed in v0.3.34: a ranged read
    is checked too; see "In the pin since `d4e67b45d`".)*

  **`maxBytes` decides read-whole or stream** (`applyDigests`, `digest.go`). A member whose directory
  size disagrees with `size` is refused before any data is read. When the source's size is within
  `effectiveDownloadMaxBytes` (the source's `maxBytes`, else `Deps.MaxDownloadBytes`, which
  `kindresolver.go` sets from the library quota: 10 GiB here, 2 GiB by default) the bytes are read
  into the library cache and checked before anything is served, all inside the open and its 30 s
  bound; above it they stream behind `verifyingByteSource`, which fails the read that completes the
  file on a mismatch and is not saved as the winner. **But a compressed member larger than `maxBytes`
  is refused, not streamed**: `ExtractMember`, `extractFromOpenVolumes` and v0.3.18's
  `extractCompressedZipMember` each fail `ErrSizeLimitExceeded` before decoding. **Measured** on
  v0.3.18, 2026-11-23: both behaviours, as read. A mismatch is `ErrDigestMismatch` wrapped in
  `ErrPluginAnswer`: `OpenSources` tries the next candidate, a fallback that opens after it is not
  saved as the winner, and on v0.3.18 the cached list is dropped.
  - *On v0.3.16* `sha1` and `crc32` are ignored, not refused: the resolve answer is decoded with plain
    `json.Unmarshal` into `core.KindResolveResponse`, `PlayableSource` has neither field, and a
    release's `size` only becomes `core.Release.Size`, metadata.
  - **Used**: Minerva release sources and the `range`/`container` tiers declare the catalogue's
    `sha1`/`crc32`, and `size` where the source has none of its own (`hosted/src/sources/declared.ts`);
    a Minerva release over 16 MiB that is not a container member declares `maxBytes` of 16 MiB, so it
    streams behind `verifyingByteSource` rather than being read whole inside the 30 s open
    (`STREAM_VERIFIED_ABOVE`, `sources/debrid.ts`; ADR-0034, addendum 2026-11-23); nothing else declares
    one. See ADR-0010, second addendum, and ADR-0032.
  - The plugin relies on the check without testing for it: on the pin every declared digest is
    checked (ADR-0032).
- **Debrid release sources** (`internal/debrid/service.go` `Acquire`; `adapters/kindresolver.go`
  `settleUncachedReleases`; `internal/debrid/torbox.go`, `torbox_zip.go`).
  - **They follow the owner's "Cached torrents only"** (new in v0.3.18, `0b0c04357`, #708). With the
    setting on (the default, `internal/config/defaults.go`: `Debrid{CachedOnly: true, ...}`) an
    uncached torrent is skipped (`ErrNotCached`) and nothing is sent to the service. With it off, when
    every candidate of an open failed and each failure was an uncached torrent or a permanent failure,
    Ether queues **one** uncached torrent download (up to three tries on a refusal,
    `maxKindQueueAttempts`) and
    answers **503 `preparing`** with `Retry-After` until it is ready (`preparingQueuedError`). Not on
    background checks, speculative or warm-up opens (`allowUncachedReleaseQueue`). A release may opt
    out with **`release.cachedOnly: true`** (`core.ReleaseHint.CachedOnly`); this plugin sends none, so
    its Minerva releases follow the owner. A successful archive.org fallback in the same list means
    nothing is queued. *On v0.3.17* `Service.Acquire` always asked the provider cached-only, whatever the
    setting.
  - **TorBox** (#667, #709; `bd5529210`). Ether adds a torrent with `allow_zip=false`, but TorBox
    still holds a torrent of 100 files or more that it cached earlier **only as one zip**. When the
    torrent comes back as a single zipped file, Ether reads the zip's central directory over range
    requests (`acquireFromZip`, at most 20 s, cached 15 minutes), chooses the named file inside it, and
    streams that member: a stored member directly, a deflated one (allowed for an explicit non-video
    selection, `AllowCompressedZip`) inflated into the library cache inside the open and checked
    against its CRC (`extractCompressedZipMember`), refused above the source's `maxBytes`. TorBox's
    cache check reports such a torrent as not cached, so for a torrent known to have 100 files or more
    (`release.fileCount`, a `release_files` answer, or a file list Ether recorded) Ether ignores a
    "not cached" verdict and tries the cached-only add (`likelyZipOnly`,
    `knownUncachedForRelease`, `zipOnlyCheckThreshold`). **Measured** on v0.3.18, 2026-11-23: a
    zip-only torrent is readable file by file; 32–64 MB N64 games play from TorBox in 4–8 s.
    **A download TorBox queues** (no free slot: `createtorrent` answers a `queued_id` and no torrent id)
    is followed on later opens until TorBox starts it, and the viewer is told "queued at TorBox behind
    N active downloads" (`internal/debrid/torbox.go`, `core.ErrDownloadQueued`; new in v0.3.19, #746,
    `2514110a0`). *On v0.3.18* it read as refused and was left in TorBox's queue.
  - **A "cached" torrent may be partial.** **Measured** 2026-11-23: TorBox reported a torrent cached
    whose files were a `.<hash>.parts` placeholder and one game. `cached` therefore says nothing about a
    particular file; the plugin checks that the file it names is listed (`sources/release-files.ts`).
  - *On v0.3.17* a zip-only torrent read `cached=0` and, when added, failed "file matched 0 files".
- **Release files** (#644, since v0.3.17; `kindresolver.go`, `ResolveSources`, case `"release_files"`):
  `sources.resolve({kind: "release_files", infoHash|magnet|torrentUrl|candidate, fileCount?})` lists a
  release's files in Ether's selection order; archive `members` are read only for NZB archives. For a
  debrid torrent the list is the provider's (`ListReleaseFiles`): on v0.3.18 the files inside a
  TorBox zip-only torrent, on v0.3.17 the one zip. The answer is `{candidates: [{infoHash, magnet,
  cached, cachedBy?, files: [{index, path}], fileCount}]}`, `path` prefixed with the torrent's folder;
  `cached`, `files` and `fileCount` are `omitempty`, so an uncached torrent answers neither `cached`
  nor `files` (`core.SourceCandidate`). **Measured** on v0.3.18, 2026-11-23: a 1,193-file N64
  torrent lists every file; 0.3–0.7 s for a 32-file set (2026-11-22, v0.3.17). Used by
  [ADR-0034](../adr/0034-debrid-first-for-small-files.md) (`sources/release-files.ts`).
- **A source plugin's release whose job finds no place** (v0.4.3-beta.3, `dced6daa1`): Ether's guide says `release_files` fails with
  `jobs_busy`, but `pluginSourceError` (`host_kinds.go`) leaves that error out and the plugin reads `plugins: host service
  unavailable`. `releaseFiles` (`intake/source-plugins.ts`) takes either as still being prepared.
  Reported with a fix in [ether#2260](https://github.com/braedonsaunders/ether/pull/2260), open on 2027-01-02.
- **Media route** (`internal/plugins/frontendadapter/media.go`, `openFailure`): `?part=N` opens one part;
  errors as `{error: {code, message}}` with `X-Ether-Media-Error`: `invalid_part` 400, `ticket_invalid`
  404, `item_not_found` 404, `no_source` 409, `archive_unstreamable` 422, **`source_unplayable` 422**
  (new in v0.3.18: a permanent rejection, above), `open_failed` 502, `source_unavailable` 503,
  `preparing` 503 (and `preparation_pending` 503 since `integration/0323`, below), `jobs_busy` 503. A source-scoped ticket (#661) opens that one source with no
  failover.
- **What a source-scoped open keeps, and when it asks again** (read at `9e06f652a`,
  `internal/plugins/adapters/kindresolver.go` `openExactPartSource`, `storeCandidates`,
  `kindresolver_diagnostics.go` `recordKindDecision`). The source that opened is kept in memory per
  item, part and source id (`flightKeyForItemSource`) for `defaultKindCandidateCacheTTL` (15 min, or the
  source's earlier `expiresAt`), and later opens reuse it without calling the plugin; one that then
  fails is dropped and the plugin asked once more. A source that failed to open is not kept, so the
  next open asks the plugin. Ether tells the plugin nothing about a failed open (the decision trace is
  Ether's own). Relied on by `sources/debrid-offers.ts`: an ask within ten minutes of offering a debrid
  copy is read as that copy's failed open (ADR-0059, [ADR-0071](../adr/0071-the-debrids-copy-of-the-listed-archive.md)).
- **Ether forgets a plugin's kept sources when it syncs the plugin, and sends the next runtime
  `/ether/configure` first** (read at `9e06f652a`). A sync, on install, update, rollback, enable,
  disable, auto-disable or remove and for every installed plugin at Ether's start
  (`Manager.OnSync`, `internal/plugins/manager.go`), runs `KindResolver.InvalidatePlugin`
  (`kindresolver.go`), which deletes every kept source of the plugin; the cache is in memory, so a
  restart loses it too. A runtime opened afterwards is sent the stored settings as
  `POST /ether/configure` before the call that opened it (`deliverSettings`, from
  `runtimeForWithEpoch`), and only when the plugin has settings stored (`len(settings) > 0`). So a
  re-ask after a configure is Ether having forgotten a source, not a failed open: seen 2026-12-02, an
  install four minutes after a debrid copy opened (Ether logged "opened release") made the next
  download ask again. Relied on by `sources/debrid-offers.ts` (`noteRuntimeOpened`, written by the
  configure route) and ADR-0071's amendment of 2026-12-02.
- **A release with an archive MIME is served as the selected file itself** (read at `9e06f652a`,
  `internal/kindstream/kindstream.go` `shouldAutoComposeReleaseArchive`: `nzb.IsArchiveMIME` of the
  declared MIME returns false before any member is considered). So a `release` with `mime:
  application/zip`, a `file` and no `container` streams that ZIP whole. Relied on by ADR-0059's disc
  archives and ADR-0071's `debridWholeSource`.
- **`debrid_check` without `cached` is "unknown", not "no"**, with Real-Debrid, AllDebrid and Debrid-Link:
  their `CheckCached` is `ErrUnsupported`, and the answer drops the `definitive` that says so
  (`internal/debrid/realdebrid.go`, `internal/plugins/adapters/kindresolver.go`, read at v0.4.2, 2026-12-28).
  Asked for in [ether#2120](https://github.com/braedonsaunders/ether/issues/2120). In a foreground call `release_files` does find out, by adding the torrent to the account.
- **`sources.resolve`** with `permissions.sources: "search"` allows `debrid_check`, and `indexer_search`
  with a score per video candidate (#581) and category-only searches (#583), `release_files` and
  `usenet_check` (since v0.3.17; on demand only, 20 a minute). v0.3.18 adds `fileCount` to the query
  and `cachedBy`, `category` and `fileCount` to candidates. `release_files` is used once per torrent
  every six hours (ADR-0034), and a refused call keeps the usual order. The host call has a 35 s
  ceiling. Since v0.3.19 the answer is Ether's whole result (`core.SourceResolveResult`,
  `internal/plugins/hosted.go`): `candidates` always (`[]` when none), and `indexers`, `pending`,
  `searchId` and `done` only for the streamed `indexer_search` (#733); this plugin searches without
  streaming (ADR-0044). **Measured** 2026-11-27: the one-shot answer also carries `indexers` (each
  configured indexer's `status` and `results`), which the plugin logs.
  - **A search with no `category` is a film search** on a Cardigann indexer (`internal/cardigann/search.go`,
    `attempts`: `wanted = movieCats`, else `[2000]`, mode `movie-search`). With a category the wanted list
    is exact, and a family code (`1000`) keeps its subcategories (`w%1000 == 0`, line 569). Measured
    2026-11-27: a torrent indexer answered 0 for a GameCube game's name without a category, 7 with `1000`.
    Relied on by [ADR-0047](../adr/0047-every-indexer-on-every-platform.md), which always sends one.
  - **A viewer's `indexer_search` waits at most 65% of the call's remaining time**
    (`defaultIndexerWaitBudget`, `indexerSearchReservePct` 35 and `indexerSearchReserveFloor` 1.5 s,
    `internal/plugins/adapters/kindresolver.go`; checked at `9e06f652a`): 7.8 s of a 12 s resolve, and
    a slow indexer uses all of it (measured 2026-12-01). A background call with more time left than the
    search's ceiling (`sourceIndexerSearchTimeout`, 30 s) is not capped. The job a pending reply names is started only once that reply is back
    (`startResolverJob`, above), so a search inside a pending resolve delays the job by as long.
    Relied on by [ADR-0067](../adr/0067-the-fastest-first-download.md), which searches only when the
    answer is neither sources nor pending.
  - **`onlyIndexers` and `skipIndexers`** on `indexer_search` restrict the fan-out by indexer id or name,
    case-insensitive (`core.SourceQuery`, `internal/core/kinditem.go`). Used for the plugin's own
    indexer choice (ADR-0047).
  - **`release_files` with a torrent `candidate`** answers `cached` and `files` with exact `size`s
    (`core.ReleaseFile`); a torrent the debrid does not hold answers neither.
  - **`cachedOnly` on a release hint** requires a debrid copy already cached, whatever the owner's
    "Cached torrents only" setting (`core.ReleaseHint.CachedOnly`). Set on every indexer torrent (ADR-0047).
  - **A pending reply's sources are ignored**: `Manager.Call` (`internal/plugins/pending.go`) treats any
    body with `pending: true` as pending, so a resolve answers either sources or pending, never both.
  - **Release links are opaque since v0.3.22** (`19c6066da`, `be818f6fa`; `adapters/kindresolver_nzb.go`
    `publicReleaseLinks`, `internal/core/kinditem.go`). An `indexer_search` candidate's `nzbUrl` is
    `ether-nzb:<ref>` (with `nzbRef` beside it) and a torrent's `torrentUrl` `ether-torrent:<ref>`, not
    the indexer's URL; a release hint carrying either is resolved through Ether's NZB vault
    (`kindstream.NormalizeNZBSource`, `releaseFromHint`). The plugin treats `nzbUrl` as an opaque
    string, so it passes through unchanged. A usenet release's id is now its reference.
  - **A plugin may not reach a configured indexer itself** (v0.3.22; `host.go` `CheckIndexerNetwork`,
    `internal/debrid/direct.go`): `http.fetch`, a redirect, or a plugin stream to an indexer's host is
    refused, "must use the indexer host API". The plugin fetches no indexer directly.
- **`usenet_check` from a job** (new in v0.3.19, #735, `8c16dfe39`): allowed with
  `permissions.sources: "search+check"` (or `"acquire+check"`), which the owner approves once.
  `{kind: "usenet_check", candidate}` answers one candidate with `usenetCheck: {available, checked,
  missing, cached?, playbackFailed?, reason?}`: a sampled STAT/BODY check of at most 32 articles at
  background NNTP priority, its verdict shared with Ether's own checks and Play (15 min for available,
  30 min for missing). Uncached checks spend a daily allowance per plugin (default 20 a UTC day,
  Sources › Indexers › Daily budgets), then 429. **This manifest declares `"search+check"`** (ADR-0044).

- **A container volume whose URL ignores `Range` is downloaded whole** (read 2026-11-23 at the tag
  `v0.3.18`, `c4d38c61f`; relied on by ADR-0041): `openVolumeRef` (`internal/kindstream/container.go`)
  probes with a range, and a `200` answer (`noRangeSupportError`, `httpreader.go` `probe`) is handed to
  `downloadFromNoRangeResponse` (`kindstream.go`), which reads it into the cache within the volume's
  `maxBytes`; the archive is then opened from that copy. archive.org's extraction of one member of a zip
  (`/download/<id>/<zip>/<member>`, served by `view_archive.php`) is such a URL: no `Range`, no
  `Content-Length`.
- **`archive.list` and the other `archive.*` calls take a blob reference only** (read at the same tag,
  `internal/plugins/host_data.go`: `archive.list takes one blob reference`): a plugin cannot list a
  remote zip's directory by range through the host. ADR-0041 reads archive.org's own listing instead.

## Frontend adapter

- `contributes.frontendAdapters[]` with `auth: "none_lan"` mounts at `pathPrefix` and resolves the
  viewer from the LAN (#520). An `ether_token` or `basic` adapter appears in Connect apps with its own
  address, per-viewer token and QR code (#579). v0.3.18 adds **`searchPaths`** (#702): routes under
  the adapter that are search routes for `ai.complete` and the longer search deadline. This manifest
  declares `["/api/roms"]`.
- A hosted adapter may answer with a **blob descriptor** that Ether streams with Range support, and a
  local **`Location`** is forwarded (#541).
- **Request bodies** ([#645](https://github.com/braedonsaunders/ether/issues/645), since v0.3.17;
  `frontendadapter/` proxy and headers unchanged at v0.3.18).
  - `frontendadapter/proxy.go`, `proxyHandler`: when the body is non-empty, `req.BodyBase64` is the
    standard base64 of the exact bytes and `req.ContentType` is the client's `Content-Type` header;
    `req.Body` is set **only** when `json.Valid(body)`. An empty body sends none of the three.
  - `internal/plugins/contract.go`, `Request`: `bodyBase64` and `contentType` (`omitempty`);
    `hosted.go` copies both into `wasm.Request`, which reaches the guest's `handle` as one parsed
    object, so the guest reads `request.bodyBase64` and `request.contentType` beside `request.body`.
    `Content-Type` is also forwarded in `headers` (`forwardedRequestHeaders`).
  - **1 MiB cap, outside declared upload routes.** `frontendadapter/adapter.go`, `MaxRequestBodyBytes =
    1 << 20`; above it `413 request body too large`, before the plugin is called. Since v0.3.23 a route the
    manifest declares in `uploadPaths` is staged instead (below, "In the pin since v0.3.23").
  - **Encoding failures are 415, never a crash** (`wasm.go` `ErrRequestEncode`, `manager.go`, `proxy.go`
    `writePluginError`: `415 unsupported request body`).
  - How the plugin uses it: `routes/envelope.ts`, `requestBody`, decodes `bodyBase64` (an empty body
    has none, and is empty bytes) and keeps `body`'s meaning whenever `body` is present; `romm/saves.ts`
    parses multipart from those bytes with the boundary from `contentType` (or the forwarded header).
    *On v0.3.16* only `body` was sent and a non-JSON body failed to encode.
- **An adapter cannot answer a WebSocket upgrade** (checked 2026-11-21 at v0.3.16, at `5521241e7`, and
  at v0.3.18, where `internal/plugins/frontendadapter/proxy.go` and `headers.go` are unchanged).
  `proxyHandler` reads the request body, makes one `CallStream`/`Call`, and writes a status, headers
  and body; nothing hijacks the connection. `Upgrade`, `Connection` and `Sec-WebSocket-*` are not in
  `forwardedRequestHeaders` and none of them is in `forwardedResponseHeaders`, so the plugin never sees
  an upgrade and cannot send a `101`. Ether's own Jellyfin frontend accepts sockets
  (`internal/frontends/mediabrowser/socket.go`), but that path is not offered to plugins. A client
  socket to the adapter therefore always fails the handshake with whatever the plugin answers to the
  plain GET (here, RomM's 404). Upstream draft [47](47-adapter-websocket.md), not filed.
- **The proxy relays every sub-path under the prefix, the plugin's own `/ether/…` routes included**
  (read at `696c0ba7d`): `proxyHandler` (`internal/plugins/frontendadapter/proxy.go:57`) strips the
  prefix (`stripPrefix`, `:490`), authenticates the viewer, and calls the plugin at
  `pluginPath(key, subpath)` (`:104`), which is always `/ether/v1/frontend/<key>` + the sub-path
  (`adapter.go:168-173`); nothing filters the sub-path. So `GET /romm/ether/configure` with a
  viewer's token reaches the plugin as `/ether/v1/frontend/romm/ether/configure` with
  `X-Ether-Viewer`, and Ether's own calls to a plugin route never carry that prefix. **Measured**
  2026-12-13 with viewer 2's adapter token, on 0.60.71: `/romm/ether/health`, `/romm/ether/configure`,
  `/romm/ether/test` and `/romm/ether/v1/setup/device/test` all answered 200 from the owner routes.
  **Used**: `splitPath` reports `viaAdapter`, and `dispatch` (`hosted/src/plugin.ts`) answers such a
  request from RomM's routes only, RomM's 404 otherwise.
- **`frontend.streamURL(itemRef, partIndex | {partIndex?, source?})`** mints a short-lived,
  viewer-scoped media URL for one of the plugin's items, or one zero-based part of it
  (`internal/plugins/hosted.go`, `host_kinds.go` `StreamURLWithOptions`, #576); `itemRef` is
  `pk:<pluginID>:<kindKey>:<externalID>`. A `partIndex` on a playable item with **no** parts is `not
  found` (`App.adapterStreamURLOptions`, `internal/app/frontend_adapter.go`; since v0.3.17); the
  plugin passes a part index only for a multi-file set (`romm/routes.ts`, `serveContent`). `source`
  (#661) is unused.
- **`kinds.visible(kind, ids)` and `kinds.browse(kind, query)`** (#615, `internal/plugins/host_kinds.go`):
  which of up to 500 item ids, or which page of a browse or search, the library's Rules and viewer
  limits allow for the **requesting adapter viewer**. Only on `/ether/v1/frontend/…` calls that carry
  `X-Ether-Viewer`; the viewer comes from Ether's request context, never from the plugin.
  Used by [ADR-0025](../adr/0025-library-rules-reach-the-romm-api.md), which relies on the following,
  read at v0.3.16 (checked 2026-11-21; at v0.3.18 `MaxKindVisibleIDs`, the costs and
  `adapterKindVisible` are unchanged):
  - **Shape.** The guest prelude is `ether.kinds.visible(kind, ids)` → `call("kinds.visible", [kind,
    ids])` (`internal/plugins/wasm/js.go`, `servicePrelude`); the host answers a bare JSON array of
    strings, never `null` (`host_kinds.go`, `KindVisible`; `hosted.go`, case `"kinds.visible"`). `kind`
    is the manifest's kind key (`platform`); the ids are **external ids** (`game.<slug>.<n>`), not
    `pk:` item refs — the backend builds the ref itself (`pluginitems/batch.go`, `FilterVisibleIDs`,
    `core.NewItemRef`).
  - **Who may ask.** `kindCheck` requires the `frontend_adapter` capability, then
    `ViewerFromContext` must give a positive viewer, or the call fails `ErrPermissionDenied`
    (`forbidden` in the guest). `Manager.bindAdapterViewer` sets that viewer only when the request
    path starts `/ether/v1/frontend/` and carries a numeric `X-Ether-Viewer`; the adapter proxy sets
    the header from its own authentication on every request and never copies an inbound `X-Ether-*`
    (`frontendadapter/headers.go`, `outboundHeaders`). Job calls, kind syncs and resolves have no
    viewer and are refused.
  - **Limits and cost.** More than `MaxKindVisibleIDs` (500) ids is a validation error; an empty list
    answers `[]` without a backend call. `kinds.visible` costs 15 units, `kinds.browse` 20
    (`wasm/wasm.go`, `DefaultCosts`). A host whose app wiring has no backend answers
    `ErrUnavailable`.
  - **What "visible" means.** `App.adapterKindVisible` (`internal/app/frontend_adapter.go`): an empty
    answer when the plugin's library is missing, hidden, or not allowed to the viewer
    (`adapterKindLibrary`); otherwise `FilterVisibleIDs`, which **selects from `plugin_items`** — so an
    id the store does not hold is never returned — keeps the request's order, drops duplicates and
    invalid ids, and applies the library's compiled Rules (`LibraryPolicy`) unless the policy is
    passive. A viewer with a content-rating or genre/keyword filter then has each item projected and
    checked (`safety.PolicyAllowed`).
  - **`kinds.browse` is not a drop-in for offset paging.** It pages by an opaque keyset cursor in
    Ether's sort order (`pluginitems/browse.go`, `Browse`). v0.3.18 (#682) adds a `total` query field:
    `"cheap"` (the default) answers a total only when it costs nothing (tallies, a cached exact count,
    a single page) and omits it otherwise, `"none"` never, `"exact"` always (cached per library
    generation) (`core.KindBrowseRequest.Total`, `adapterKindBrowse`). Not used here; ADR-0025 says
    why.
  - **`frontend.streamURL` does not apply Rules.** The mint checks the item exists, its library is not
    hidden and the viewer may see the library, but not the library's Rules, so a plugin that does not
    check visibility itself hands out a stream for a hidden item.

## Settings

`internal/plugins/settings_public.go` (unchanged at v0.3.18): the settings schema is rendered from
`fields` or `groups`; JSON-Schema `properties` is read only for defaults and secrets. `settings.get()`
answers flat keys. A field of `kind: "secret"` (or a name in `permissions.secrets`) is stored as a
secret, never returned by `settings.get()`, and read with `secret.get(name)`. A field's `default` is
applied from `fields` and `groups` too (`NonSecretSettings`, `visitSettingsFields`).

**How the console renders a plugin's fields** (`web/src/pages/plugins/types.ts` `toFieldDef` and
`schemaToFieldGroups`, used by `pages/plugins/drawer/PluginSetup.tsx`; read 2026-11-21; at v0.3.18
`types.ts` changes only the permission grants and `components/fields.tsx` is unchanged). The help line
under a field is `hint ?? help ?? description`; a group shows its `description`. `placeholder` is used
by `text`, `secret`, `duration`, `url` and the list kinds. **`list`, `orderedList` and `multiSelect`
all render as one comma-separated text box** (`ListInput`, `components/fields.tsx`) that saves an
array of strings; `options` are not shown. `ListInput` calls `value.join`, so a stored value that is
not an array (a string saved by an earlier `text` field under the same key) throws while the drawer
renders. `folder` has no case there and renders as a plain text box. The linter
(`internal/plugins/manifest.go` `lintSettingsNode`, `LintCopy`) checks kinds against `settingKinds`
and `label` (40 characters) and `hint` (120, one sentence) copy: sentence case, no em or en dashes, no
`!`, no "simply/just/easily". `description` is not linted. Relied on by `hosted/src/settings.ts` (the
1G1R list fields use new keys).

## Manifest

`schemas/plugin-manifest.v1.json` is vendored from v0.3.28 (`9e06f652a`), unmodified, and
`manifest.json` (0.60.5) validates against it (`scripts/check_manifest.py`, also run in CI). Ether's Go
validator (`internal/plugins/manifest.go`) runs at install; installing on the test instance is its check.

**The icon** (`ether.icon: "icon.svg"`; checked at `cca6a01d0`, 2026-11-28):

- `ether.icon` is an SVG path inside the package or an `http(s)` URL (`manifest.go:218`). A path is
  fetched beside `manifest.json` on a URL install (`install.go` `fetchSiblings`) and served
  rasterised to a 128×128 PNG at `/ether/api/plugins/<id>/icon` (`http.go` `handleIcon`).
- The Integrations card for the plugin's catalogue, and the library, take a kind's `library.icon`,
  else `ether.icon` (`http.go` `CatalogueIconURL`, `af34556`, #885). The manifest sets neither
  `library.icon` nor `logo`.
- An adapter without its own `icon` shows the plugin's (`http.go` `AdapterIconURL`), so the RomM adapter
  declares none.
- Install refuses an SVG the rasteriser calls unsafe (`internal/artwork/svg.go` `validateSVG`):
  - no `script`, `foreignObject`, `image`, `use`, `text` or `style` element, no `on*` or `href`
    attribute, no DOCTYPE, and `url()` only as `url(#id)`;
  - at most 512 KiB, 1,024 elements, depth 64 and 128 paths;
  - each path's `d` at most 8,192 bytes, and 32,768 in all.

  The plugin's three icons are paths with `fill` attributes and no `<style>` block.

## Not used here

New in v0.3.15 and deliberately unused: poster badges (#594), library cards and tabs, collection and
people tabs, `maxItems` (the catalogue is far below the default), operator hosts (#584), indexer
search (#581, #583), and `ether_token` adapter auth (#579, which needs a decision on ADR-0001).

New in v0.3.16 and not used yet: `kinds.browse` (#615) — `kinds.visible` is, since
[ADR-0025](../adr/0025-library-rules-reach-the-romm-api.md), and applies the owner's library Rules to
the RomM API; browse's cursor pages cannot answer RomM's offsets (see Frontend adapter above). Also
unused: on-demand facet expansion (`browse.expand`, `/expand`) and Live TV channels from a content
plugin.

New in v0.3.17 and not used: derived secrets (`secret.set`/`delete`, #660), `cache.rasterize` (#630),
Flows (`events.publish`, `contributes.flowActions`), source-scoped stream URLs (#661), `usenet_check`
(#665), facet "without"/"all of" (#626), music, book and audiobook library shapes.

New in v0.3.18 and not used: `keepHeadersOnRedirect` (archive.org's storage nodes are strict
subdomains, which need none), `release.cachedOnly` and `release.fileCount`, `cachedBy` (#704),
`kinds.browse`'s `total` (#682).

**The `matcher` capability and `/ether/v1/kinds/<kind>/match`** (v0.3.22, `37b6e0200`). Ether calls
`/match` only from the console's **Match** button on one item (`internal/app/libraries_console.go`
`handleMatchRun`), and only for a plugin that declares `matcher`. The candidates it sends are the
plugin's own resolved sources (`ResolveForMatch`), not indexer results. Without `matcher`, Ether
scores those same sources in the plugin's own order (1.0, then 0.05 less each, `scoresFromResolvedSources`)
against `match.thresholdDefault`, which the manifest keeps. The stored rows (`plugin_matches`) are shown
in the console and keep a chosen item from being pruned (`pluginitems/sync.go`). Nothing reads them
when an item plays: `BestMatch` has no caller. So the plugin declares no `matcher`, and the route it
once had for it, scoring sources by title, was removed (2026-11-27): it was never called, and the
plugin's own order is the better ranking.

## In the pin since v0.3.20

- **#770, a resumable download makes room** (`2f8c90ffd`; `internal/blobcache/partial.go`,
  `blobcache.go`): `http.fetchToCache` with `resume` sweeps least-recently-opened blobs until the write
  fits, reserves the declared length, and keeps a partial refused for quota. Before it, a 1.08 GB file
  failed three times at 500–600 MB with 7.8 GB of 8 GiB held (**Measured** 2026-11-24;
  [54](54-partial-download-sweep-makes-no-room.md)). **Measured** at the pin, 2026-11-25: with the
  namespace at 8.0 GB, a 900 MB PSP archive downloaded whole and was unpacked, and the namespace fell to
  6.9 GB as older blobs were evicted.
- **#766, `sync.undo`** (`856f1413c`; `internal/plugins/contract.go`, `internal/pluginitems/store.go`):
  a push kind may declare `"undo": "ids"`, journalling created and touched ids without reading the
  previous copy of each item; undo then removes only the items a batch created. The live journal is
  bounded (10,000 entries, 30 days, 256 MiB). The plugin declares `"ids"`: its catalogue is rebuilt
  from its sources, never restored by undo.
- **An adapter request's `path` is already decoded, and never holds the query** (read at `8f573d029`;
  `internal/plugins/frontendadapter/proxy.go`: `pluginPath(key, stripPrefix(r.URL.Path))`, Go's decoded `URL.Path`,
  with the query apart in `query`). So `%`, `?`, `#` and `+` in it are a file name's own, and decoding it again
  breaks `100% Star` and turns `%41` into `A`. A `%2F` arrives as a plain `/`.
- **A repeated query key reaches a hosted adapter as an array** (`06fb054cc`;
  `internal/plugins/frontendadapter/proxy.go`, `RepeatedQuery`): `?platform_ids=1&platform_ids=2` arrives
  as `["1","2"]`, at most 500 values; a single value stays a string. A string body is written as the
  document itself, unquoted.
- Not used: `frontend.streamURL(..., {absolute})` and `X-Ether-Origin` (#772; Argosy and Grout follow a
  root-relative redirect), `kinds.browse` `anyGroups` (#767), multiSelect settings chips (#771),
  `frontendAdapters[].icon`, an item's `recording`, `kinds.get`/`kinds.expand`/`kinds.search` for
  adapters, source plugins answering category searches.

## In the pin since the lab head (v0.3.21, v0.3.22)

- **#805 fixed** (`6b661cafa`, v0.3.21; `internal/pluginitems`): a facet value's representative is
  recomputed by share within a bounded walk, so one `kinds.upsert` on a large library no longer passes
  its 30 s deadline on PostgreSQL. #641 is closed upstream.
- **An update that changes a kind's levels asks first** (`9b35b45c5`, `05dd4b10c`; `install.go`,
  `manager.go`, `adapters/kindcatalog.go`): the install answers **409 `library_levels_changed`** with the
  fields, and goes ahead only with `replaceLibraries: true` and the `rebuildConfirmation` it named; the
  next catalogue sync then rebuilds only the kinds whose shape changed, keeping item and part
  identities. This plugin's levels have not changed since it was published, so its installs answer 201
  as before (**Measured** 2026-11-26).
- **Debrid** (`internal/debrid/`): a torrent whose cache check missed its deadline is kept rather than
  dropped (`1f93421fb`, #826); only a `206` of the asked range or a `200` of exactly the file wins a
  hedged read, and a `429` lowers that host's connection cap (`5745db619`); a file every account
  confirms lost reports `ErrOriginalLost` (`f59a5d961`, #823). No plugin change: `debrid_check`'s
  answer keeps its shape, and an unchecked candidate still reads as not cached (`sources/debrid.ts`).
- **Logs redact source identities** (`internal/logredact`, `kindstream.go`, `kindresolver.go`): the
  `release` and `name` of "opening release", "release open failed" and "kind source open attempt
  failed" are redacted, so a play is traced through the plugin's calls log, not Ether's stdout.
- Not used: plugin screens and surfaces (`screens.invalidate`, `screens.putRecords`), Recommendations
  shelves (`purpose`, `layout`), `kinds.browse` `empty` (#807), lyrics, `viewers.setWatchState`'s new
  arguments.

## In the pin since `integration/0323`

- **(How the ranges are fetched changed at `d4e67b45d`, #1024: see "In the pin since `9e06f652a`".) [#851](https://github.com/braedonsaunders/ether/issues/851), `fetchToCache` `connections`** (draft
  [55](55-fetch-to-cache-parallel-ranges.md); `63a8a178f`, `internal/plugins/host_data_ranges.go`).
  1–8, default 1, applied only from a job or background call (`allowsLongFetchToCache`), never with a
  caller's `Range` header, and capped at `DefaultMaxFetchPerHost` (6) per host
  (`fetchCacheConnections`). Parallel only when the first response is a 200 with `Accept-Ranges: bytes`,
  a `Content-Length` and a strong validator (`canFetchCacheRanges`); ranges are written at their offsets
  in the partial with per-range progress, and the blob is hashed and published once whole; otherwise
  one connection. The slots are keyed by the host after a redirect (`fetchHostKey`, `host.go`), so an
  archive.org download holds its storage node's slots, not `archive.org`'s. The plugin asks for 6
  (`FETCH_CONNECTIONS`, `sources/blob.ts`; ADR-0048). The multi-source half is not in it.
  **Each range must land on the probe's final URL** (`fetchCacheRange`: `fetchCacheRangeSource(resp) !=
  meta.RangeSource` falls back), and archive.org redirects requests for one file to different replicas,
  so a download sometimes continues on one connection. **Measured** 2026-11-27 (a diagnostic build's
  log): probe on `dn711205.ca.archive.org`, a range on `ia801807.us.archive.org`, same strong ETag and
  length. When the ranges stay on one node, 6 ran at 3.2–5.0 MB/s against 0.58 on one. Filed as
  [#855](https://github.com/braedonsaunders/ether/issues/855). The documented 1–8 is in effect 1–6:
  the per-host cap is the constant 6 (noted on #851).
- **A waiting play** (`90885c296`): retries join the resolve already running
  (`adapters/kindresolver_flight.go`), and the media route answers it through
  `frontend.WritePlaybackPending` (`internal/frontend/playback_pending.go`): 503 `preparing` with
  `Retry-After` and a localized message, or 503 `preparation_pending` (`core.ErrPrepareSlow`) for a
  preparation still running.

## In the pin since v0.3.23

- **Upload routes** ([#856](https://github.com/braedonsaunders/ether/issues/856), draft
  [58](58-adapter-uploads-over-1-mib.md); `064130e7f`, `3ec8d0e88`). `frontendAdapters[].uploadPaths:
  [{path, maxBytes}]`: at most 16, each a clean subpath glob (`path.Match`, so `*` stays inside one
  segment) and 1 byte to 64 MiB (`manifest_kinds.go`, `MaxAdapterUploadBytes`); the smallest matching
  limit applies to the whole HTTP body (`UploadLimit`). On such a route `proxy.go` stages any non-empty
  body on disk (`frontendadapter/upload.go`, `readUpload`) and sends the plugin `upload` instead of
  `body`/`bodyBase64`: `{contentType, blob: {ref, size, contentType}}` for a body that is not
  multipart, or `{contentType, files: [{ref, size, field, filename, contentType}], fields: {name:
  [values]}}` for multipart, at most 64 parts and 128 KiB of text and headers. Over the limit is Ether's
  413 before the plugin is called; a full staging area (512 MiB, 64 uploads at once,
  `blobcache/durable.go`) is 507. A staged ref is readable with `cache.read` (`CacheOpen` looks in the
  staged uploads first, `host_kinds.go`) and is deleted when the response ends (`Upload.Close`).
  Until then it can be promoted again: `Promote` (`blobcache/durable.go`) links it and leaves it staged, so bytes
  deleted meanwhile are kept once more. Relied on by `intake/kept-bytes.ts` (ADR-0118).
  **Measured** 2026-11-27: a 14 MiB body on a 13 MiB route answered 413 in under a millisecond.
  Since `integration/0324` each staged file also carries its digests, and the route limit is capped
  by the owner's per-plugin upload limit (below).
- **Durable blobs** (#856; `host_storage.go`, `blobcache/durable.go`). `permissions.storage:
  "durable"`, which the owner confirms on update (a permission increase: Ether answers 409
  `permission_increase` until the update is accepted, `install.go`). `cache.put("", name, data,
  {durable: true})` keeps bytes, and `{durable: true, fromBlob: <staged ref>}` with `data` null links a
  staged upload in without a copy (`Promote`); both answer `durable:<sha256>`. 1 GiB and 10,000 blobs per
  plugin by default, which the owner may raise ("In the pin since `7b3f6b64b`"), never evicted, deleted only by `cache.delete` or
  uninstall. Identical bytes share one ref and one charge. `cache.read`/`cache.open` read a durable ref
  (`CacheOpen`); **an adapter reply cannot serve one**: `OpenFrontendBlob` (`app/frontend_adapter.go`)
  takes a library-cache ref only (`ParseRef`, `blob:`). The plugin serves a copy cached under the same
  SHA-256, which is what both refs name (`blobcache.go` `Put`; `intake/durable.ts`).
- **The owner's debrid policy** ([#853](https://github.com/braedonsaunders/ether/issues/853), draft
  [56](56-plugin-cannot-see-cached-only.md); `551db9971`). `sources.resolve({kind: "debrid"})` answers
  `{enabled, cachedOnly}` (`adapters/kindresolver.go`, `ResolveSourcesWithResult`), under the search or
  acquire permission; `debrid_check` carries `cachedOnly` too.
- **`sources` beside `pending`** (#853; `plugins/pending.go`, `kindresolver.go`). A `/resolve` reply
  with both is tried as sources first; the pending job starts (`tryPendingFallback`) **only when every
  source failed as an uncached torrent the debrid may not fetch** (the owner's cached-only, or the
  release's `cachedOnly`). Any other failure ends the play without it, so the plugin sends both only
  when every source is a torrent (`intake/play.ts`). An uncached torrent the owner allows is queued
  at the debrid as before (`settleUncachedReleases`).
- **`release_files` on an uncached torrent** lists its files from the `.torrent` metainfo with
  `cached: false` (`docs/plugin-kinds.md`, read at `3ec8d0e88`).
- **A release whose debrid copy does not list its `file` ends the play** (read at `9e06f652a`;
  measured 2026-12-01). The debrid answers `debrid: file … matched 0
  files` as `core.ErrWrongContent` (`internal/debrid/provider.go`), `openRelease` wraps it as
  `kindstream.ErrPluginAnswer` for a source that names its file (`internal/kindstream/kindstream.go`),
  which is a permanent failure (`isPermanentReleaseFailure`, `adapters/kindresolver.go`), so it starts
  no pending job; with no other source the client gets **409 `no_source`**. So the resolve never offers
  a release whose torrent `release_files` says the debrid holds without the file (`intake/play.ts`,
  `withoutUnlisted`), and answers pending instead when that was every release.

## In the pin since `integration/0324`

- **Digests on staged uploads** ([#870](https://github.com/braedonsaunders/ether/issues/870), draft
  [59](59-upload-digests.md); `a488e709e`). `upload.blob` and every `upload.files[]` carry `sha256`,
  `sha1`, `md5` and `crc32`, lowercase hex (CRC32 as 8 digits), computed in the one pass that stages
  the body (`blobcache/stat.go` `copyWithDigests`, `frontendadapter/upload.go` `stagePart`,
  `wasm.go` `FrontendUploadBlob`). The plugin records the MD5 as RomM's `content_hash` and never reads
  a staged file. **Measured** 2026-11-27: a 40 MiB staged state stored in 0.3 s, its hash correct.
- **`cache.stat(ref)`** (#870; `host_storage.go` `CacheStat`, `host_data.go`) answers `{size, sha256,
  sha1, md5, crc32}` for a cache, staged or durable ref the plugin owns. Staged and promoted refs reuse
  the digests from staging (an LRU of 4,096, `rememberStat`); a cold blob is hashed up to 1 GiB from a
  job, 256 KiB from a viewer or client call (`InteractiveStatBytes`), two at a time across the process.
  20 units. Not used: every blob the plugin keeps arrives staged or as bytes it hashes itself.
- **The upload limit** (#870; `host_storage.go` `BeginAdapterUpload`, `manifest_kinds.go`,
  `config/plugins.go`). A route may declare up to 512 MiB (`MaxAdapterUploadBytes`); what applies is
  the smaller of that and the owner's per-plugin `uploadBytes` (Limits drawer, 0 to 512 MiB), which
  defaults to 64 MiB (`DefaultAdapterUploadBytes`). The durable quota is unchanged: 1 GiB
  (`DurableMaxBytes`).
- **At `cca6a01d0` an adapter reply served a library-cache ref only** (`app/frontend_adapter.go`
  `OpenFrontendBlob`, `ParseRef`), so the first download of a durable blob was copied through the
  plugin, which held a save or state to 24 MiB. **Measured** then, 2026-11-27: 7.4 s at 8 MiB, 21.6 s
  at 24 MiB, and 40 MiB hit the adapter's 30 s (502). Since `399b657` a reply names the durable ref
  and nothing is copied ("In the pin since `cca6a01d0`").
- Also in the pin, not used here: kind-resolver rejection reasons in logs and release history
  (`8ad080812`), video fingerprints and searchable page forms (`6dc71c629`).

## Open upstream

- **[#851](https://github.com/braedonsaunders/ether/issues/851)**, its second half: one download from
  several mirrors. Closed with only `connections` released; not built.
- #891, #894, #895 and #896 are in the pin ("In the pin since `7b3f6b64b`").
- #882, #855, #884, #885 and #887 are merged and in the pin ("In the pin since `cca6a01d0`"); their
  issues are still open upstream.
- #1618 (one member of a remote ZIP) and #1446 (pairing inside the setup) are in the pin since
  v0.4.2-beta.7 ("In the pin since `ddf83ae46`").
- **Executable names refused** (since v0.4.2-beta.1, not filed): a source whose file name ends in
  `.exe`, `.com`, `.jar` and the rest is never opened, with no opt-out for a plugin whose items are
  such files ("In the pin since `ddf83ae46`").

- Draft [47](47-adapter-websocket.md): a frontend adapter cannot accept a WebSocket. Not filed; still
  absent at beta.8 (no upgrade handling in `internal/plugins/frontendadapter`).
- Draft [71](71-scoped-fallback-and-failed-source.md): a scoped link's fallback that keeps its scope,
  or a failed-source notice. Not filed; unchanged at beta.8 (`frontendadapter/tickets.go`).

## In the pin since `cca6a01d0`

Read on 2026-11-28 from the diff of `internal/plugins`, `internal/app/frontend_adapter.go` and the
manifest schema (which did not change): first at `bcf7d2873`, then at the head `7b3f6b64b`, which adds
only a priority hint to a plugin-selected Usenet check (`adapters/kindresolver_usenet_check.go`) and
indexer traffic budgets outside the plugin host.

- **Download tickets that wait** (#887, `de9c35575`): under "Pending resolve". Adopted.
- **`Retry-After` crosses the adapter proxy** (`de9c35575`, `frontendadapter/headers.go`). Not relied
  on: the plugin's own 503s still say when to retry in the body (ADR-0028).
- **A resolve has 12 s** (`91cf0a5`, `wasm/background.go` `DeadlineFor`): under "Deadlines and
  governance". The plugin reads `X-Ether-Deadline`, and `routeDeadlineMs` mirrors the figure.
- **An adapter reply may name the plugin's own durable ref**
  ([#882](https://github.com/braedonsaunders/ether/issues/882), `399b657`;
  `app/frontend_adapter.go` `OpenFrontendBlob`): `blob: {ref: "durable:<sha256>"}` with no
  `libraryKey` and no `memberIndex` (either one is a 404). Ether opens it through the plugin's own
  host (`CacheOpen`, which checks the durable permission and ownership) and streams it from disk,
  with HEAD and single ranges (`frontendadapter/blob.go`). Adopted
  ([ADR-0055](../adr/0055-adopt-what-the-pin-already-holds.md)): saves, states and thumbnails are
  served this way, and the plugin sets no size limit of its own ([ADR-0056](../adr/0056-one-pool-for-saves-and-states.md)).
  **The durable quota is fixed**: `DurableMaxBytes` 1 GiB and 10,000 blobs are constants
  (`blobcache/durable.go`), refused past them with `blobcache: quota reached`; no host call reports
  durable usage. An owner-set quota is asked for in [#891](https://github.com/braedonsaunders/ether/issues/891) (draft [64](64-durable-quota.md)) and does not exist. **Measured** 2026-11-28: 62 MiB
  downloaded byte-identical in under 0.1 s, a range answered 206, and a 65 MiB upload was refused.
- **Ranges from another replica** ([#855](https://github.com/braedonsaunders/ether/issues/855);
  `host_data_ranges.go` `matchesFetchCacheRangeSource`): a range on a different final URL is accepted
  when the strong ETag and the total length match. `connections` is 1 to 6
  (`DefaultMaxFetchPerHost`). **Seen** 2026-11-28: five connections to one archive.org server and one
  to another during a single download, 635 MB in 67 s end to end.
- **Library icon and adapter-only library settings**
  ([#884](https://github.com/braedonsaunders/ether/issues/884),
  [#885](https://github.com/braedonsaunders/ether/issues/885); `af34556`). The catalogue and library
  cards take `CatalogueIconURL` (`internal/plugins/http.go`): a kind's `library.icon` (a
  package-relative SVG or PNG, `ValidAdapterIconPath`), else `ether.icon`, else the top-level `logo`.
  The console hides Tabs, card shape and Releases for an adapter-only library
  (`libraries_console.go` `HasVideo`). Adopted (ADR-0055): `logo` is gone from the manifest and no
  `library.icon` is set. **Seen** 2026-11-28 in the API: the catalogue source and the library carry
  the plugin's icon URL, and the library reports `adapterOnly`. The console pages were not looked at.
- Also in the pin, not used here: `folders.roots()` and `plugin.folders.changed` (`4adf9c4`),
  adapter-read Inspector samples written off the request path (`adapter_calls.go`), a host call's
  record and grants read in one statement (`store.go` `hostAccess`).

- **An adapter is passed the client's `User-Agent`** (`internal/plugins/frontendadapter/headers.go`, `forwardedRequestHeaders`, verified at the pin 2026-11-29). The plugin reads it to tell Argosy from Grout (ADR-0062).
- **The plugin mints `source: "archive:<disc>"`** for one disc of a multi-disc game (ADR-0062), answered like `archive` with that id on the source.
- **`archive.list` refuses a whole ZIP for one member** past its compression ratio (1000:1, `maxArchiveRatio`) or member size (`internal/plugins/host_data.go`, "ZIP member exceeds size or compression-ratio limit"; verified at the pin and seen live 2026-11-29 on a disc with a near-silent track). The plugin reads a served ZIP's central directory itself (`zipDirectory`).
- **A held download re-reads the item on each retry**: the media wait re-opens (`frontendadapter/media_wait.go`, `waitForMedia`) and each open loads the item again (`loadAuthorized`), so an item the job upserts mid-wait is the one served (verified at the pin 2026-11-29; ADR-0060 depends on it).
- **An adapter's redirect must stay on Ether's origin** (`frontendadapter/headers.go`, `copyRedirect`; verified at the pin 2026-11-29), so a file cannot be passed through to another site (ADR-0061).

## In the pin since `7b3f6b64b`

Read on 2026-11-29 at `40492b79c` from the diff of `internal/plugins`, `internal/blobcache`,
`internal/kindstream`, `internal/segcache/file_pool.go`, `internal/app/frontend_adapter.go`,
`internal/app/media_files.go` and the schemas: 73 commits to v0.3.25 and 117 after it. Where a line
elsewhere in this file disagrees, this section is the pin.

- **Plugin library files live in Ether's media cache** (#894; `5475f3979`, `4d27ad2a3`, `34400058f`,
  `7016c9810`; `blobcache/pool.go`, `app/media_files.go`, `segcache/file_pool.go`). The store is
  `<cache dir>/plugin-media`; an existing `<data dir>/blobcache` is renamed into it at first start, or
  imported when on another volume (`openMediaFiles`, `ImportLegacy`), keeping cache keys and
  `blob:<sha256>` refs. Plugin files and playback segments are admitted against **one budget, the
  owner's media cache budget** (`MediaFileCapacity`: unbounded when the owner set none, **0 when the
  media cache is off**, in which case a write is refused, `makeRoom`). The 2 GiB default quota, the
  10 GiB shared cap and the 5%-of-disk rule no longer apply (`applyQuotaLocked`,
  `EffectiveSharedCap` when `Unified`). **Seen** 2026-11-29 on the test instance: the 8.8 GB
  `blobcache` was gone from the data folder after the first start and present under the cache
  folder's `plugin-media`; an 8 MiB game then downloaded through the adapter (43 s, held in one
  request) matched the catalogue's SHA-1, and its blob was written there.
  - **A library's limit** is the owner's, set under Cache → Libraries and kept in the namespace's
    `quota.json` across restarts (`readOwnerQuota`); else the kind's declared `cache.maxBytes`; else
    none, the pool alone (`KindBackends.libraryLimit`, `host_kinds.go`; `app/plugins.go`
    `CacheLimit`). **A declared `cache.maxBytes` now only lowers** what the owner's pool would allow.
    The plugin declares none (ADR-0063). A kind without a library (`scratch`) has no owner limit
    (`OwnsCacheLibrary`) and no default.
  - **Eviction** takes idle files least recently used first, plugin files and playback segments in one
    order (`fileCandidates`, `makeRoom`); a file being read or written is not taken. The plugin's
    keep-warm guard still orders what is taken first.
  - **A write names its size when known**: `http.fetchToCache` refuses on `Content-Length` before
    reading (`fetch size N exceeds library cache quota M`, `quota_exceeded`, when the library limit is
    the smaller; else the size-limit error), and `archive.extract` passes the member's size
    (`sizedCacheInput`). `cache.put` past the limit is `quota_exceeded` (`CachePut`).
  - **A source Ether downloads or expands** is capped by the plugin's download grant and the smaller
    of its member and expanded grants (`kindresolver.go` `CacheWriteLimits`, `SourceDataLimits`), then
    the library limit (`effectiveCacheWriteLimit`); it was the library quota alone.
- **The download ceiling is still 8 GiB by default** (`defaultRuntimeCeilings`): `fetchBytes` and
  `archiveMemberBytes` 8 GiB, `archiveExpandedBytes` 32 GiB. The owner may raise each under the
  plugin's Limits (`applyRuntimeCeilings`, to 2^60), and the grant is the smaller of the owner's
  figure and the manifest's (`grantedRuntimeLimits`); a manifest that omits one takes the owner's. The
  manifest asks none of the three since 0.60.6, nor a `deadline` since 0.60.7 (ADR-0065), so the
  owner's figures are the grant.
- **The durable quota is the owner's** (#891; `857401e2d`; `blobcache/durable.go`,
  `runtime_limits.go`). Default 1 GiB and 10,000 blobs (`DurableDefaultBytes`, `DurableDefaultFiles`);
  raised per plugin in the Limits drawer (`durableBytes`, `durableFiles`), up to a share of the
  volume's free space (25% by default, `DurableFreePercent`; 4 KiB a file). A lowered quota keeps
  what is stored and refuses new blobs. Both refusals are the fault `quota_exceeded`, "plugins:
  storage quota exceeded" (`storageError`: `ErrQuotaFull` and `ErrTooLarge`); it was "blobcache:
  quota reached". The permission line reads "Stores saved data until deleted".
- **The errors a plugin is handed** by `http`, `cache`, `archive` and `kv` (read at the pin, 2026-12-25). Each is thrown with
  the message `__ETHER_FAULT__{"code","message"}` and its `code` (`wasm/js.go`; `hosted.go`, the fault mapping: `quota_exceeded`,
  `rate_limited`, `unavailable`, `forbidden`, `not_found`, `timeout`, else `host_error`). `sources/retry-wait.ts`
  tells them apart by the message.
  - **May pass.** A request that got no answer: `plugins: request failed: <host>: ` and `network error`, `canceled` or
    `context deadline exceeded` (`host.go`, `fetchError`). A status: `plugins: fetchToCache HTTP <n>` for 408, 425, 429, 5xx.
    A body that broke off is Go's own error, unwrapped (`host_data.go`): `unexpected EOF`, `EOF`, `read tcp …: connection
    reset by peer`, `stream error: stream ID …`, `http2: …`, `context canceled`. `plugins: could not verify the file range`
    (`host_data_ranges.go`). `plugins: rate limit exceeded`, `plugins: plugin is busy`, `plugins: host service unavailable`
    (`contract.go`), and `host call timed out`. The database: `database is locked` or `SQLITE_BUSY`.
    The cache: `blobcache: blob not found` (evicted), `blobcache: cache closed`, `plugins: storage quota exceeded` alone
    (`CachePut`, KV and saved blobs), or followed by `blobcache: blob exceeds quota: namespace quota … reached` or
    `cache cap … reached` (`quotaFullErrorf`: full of files in use). The machine's: `no space left on device` and `too many open
    files`, unwrapped (`CachePut`).
  - **A fixed limit, the same every time.** `plugins: storage quota exceeded: fetch size <n> exceeds library cache quota <n>`
    and `…: archive member (<n> bytes) exceeds library cache quota (<n> bytes)`, `plugins: data exceeds size limit`,
    `plugins: archive member exceeds size grant`, and `blobcache: blob exceeds quota: ` with `size …`, `partial …` or `stream …`.
  - **Damaged or unsupported archives** (`host_archive.go`, `host_data.go`, `archive.*`): `plugins: ` with `ZIP …`, `RAR …`, `invalid …`,
    `split …`, `encrypted …`, `unsupported …`, `inconsistent …` or `archive …`; the decoders' own `zip: checksum error`, `zip: not a valid
    zip file`, `flate: corrupt input …`, `sevenzip: …`, `rardecode: …`; and `unexpected EOF` for data shorter than declared.
  - **A plugin cannot ask how full its cache is, or its limit**: `cache.usage` answers for saved blobs only. An evicted blob is the only sign
    (`CACHE_TIGHT_KEY` in `blob.ts`).
- **`cache.usage({durable: true})`** (#891; `host_storage.go` `CacheUsage`, `host_data.go`, `js.go`)
  answers `{bytes, files, quotaBytes, quotaFiles}` for the plugin's durable blobs; any other argument
  is a validation error; needs the durable permission; 5 units. Staged uploads and cache blobs are
  not counted. Adopted: a 507 for a full store gives these figures (`intake/durable.ts`). **Seen**
  2026-11-29 in the owner API only (`GET /ether/api/plugins/runtime-limits?plugin=<id>`,
  `durableStorage`): 41 MB in 23 files of 1 GiB and 10,000, with a ceiling of 29 GB (25% of free
  disk). The plugin's own call was not exercised: no store was full.
- **A `range` source may ask `connections`, 1 to 6** (#896; `4ca08ddc1`; `kindstream.go`,
  `httpreader.go`, `schemas/plugin-sources.v1.json`). Over 1, Ether splits each read-ahead window of
  256 KiB or more into up to that many concurrent range requests of at least 64 KiB, when the URL is
  a plain one (no range placeholders) and the first answer carried a strong ETag, or a Last-Modified
  date at least a minute before the answer's `Date` (`rangeValidator`); otherwise it reads over one. The requests share the six-per-origin limit
  with `fetchToCache` (`LimitRangeTransport`). More than 6 fails the open. **With a validator set,
  every read must end on the probe's final URL** (`readRange`, `resourceURL`), so a range the origin
  redirects to another server fails the read and ends the stream; `fetchToCache` accepts that case
  on a matching ETag (#855), this reader does not. **Not used**: archive.org redirects one file to
  several servers. **Measured** 2026-11-29 (0.60.0, a 14.35 GiB file asking 6): three requests ended
  after 2.8 MB, 0 and 32 KiB; six redirects went five to one server and one to another. The same
  file without `connections` (0.60.1) delivered all 100 MiB asked for in 71 s, 1.47 MB/s. Filed as [#946](https://github.com/braedonsaunders/ether/issues/946) (draft [67](67-range-connections-break-on-another-replica.md)).
- **`frontend.streamURL(item, {source, fallback: true})`** (#895; `4ca08ddc1`; `hosted.go`,
  `tickets.go`, `kindresolver.go` `OpenKindPartSourceWithFallback`) opens the named source first,
  then the item's other sources for the same part; `fallback` without `source` is `bad_arguments`;
  `source` alone stays strict. **Not used, because the fall-back leaves the ticket's scope** (read
  2026-12-02 at `9e06f652a`, `openItemByteSourceExcluding`, `kindresolver.go:3001`): when the named
  source fails, Ether opens, in order, the item's saved resolution from an earlier unscoped play
  (`GetPartResolutionForOpen`, kept in its database across restarts), then the stored candidates of
  an earlier unscoped resolve less the failed id, and only then asks the plugin, unscoped, with the
  failed id in `client.exclude` (`clientMap["exclude"]`, `:3703`). The first two never reach the
  plugin. A scoped ticket names one exact copy whose name and size a client was told (the listed
  archive, ADR-0070; a set's or disc's archive, ADR-0059, ADR-0062; an extra, ADR-0042), and the
  unscoped answer for the same game is often another file: after a play in Ether's own player, the
  saved resolution is the catalogue's file (ADR-0070 decision 6). A fall-back could therefore send it
  under the listing's name and size without the plugin seeing the request. Archive.org's copy of a
  listed archive has the same name and size as the debrid's (ADR-0071), so the name is not the
  obstacle; the scope is. Asked for upstream in draft
  [71](71-scoped-fallback-and-failed-source.md) (not filed).
- **A playable source declares one digest of each kind** (read 2026-12-09 at `d4e67b45d` and v0.3.33:
  `core.PlayableSource`'s scalar `SHA1`/`CRC32`, `internal/core/kinditem.go:988-994`, `:1014-1020` at
  v0.3.33; `digestsOf`, `internal/kindstream/digest.go:54-76`). A list of accepted digests does not
  exist; asked for in draft [72](72-a-source-with-several-accepted-digests.md) (not filed).
- **A pending resolve's reply may name its job with `label`** (#974, read 2026-12-02 at `9e06f652a`,
  `internal/plugins/pending.go:184` → `startResolverJob`, `action_jobs.go`): plain text (or a `$t:`
  key), trimmed, and dropped whole, not cut, past 1,024 bytes (`jobLabelLimit`); the Background jobs
  card shows it instead of the job's route. Only the reply that starts the job is read: while that job
  runs, a later reply's label is ignored. Relied on by `intake/request.ts` (`jobLabel`).
- **A reply that is not 2xx is recorded as a route failure** (`943be09bc`; `route_failure.go`
  `DiagnoseRouteResponse`, `manager.go` `callOnce`, `store.go`). The calls log gains `failure`
  (`plugins_calls.failure_json`: `{code, message, body, route, status, retryAfterSeconds}`), and for
  such a call **stores no `response` and the route without its query**. The code is the body's
  `error.code` when it is `auth`, `rate_limited`, `upstream_unavailable`, `not_found` or
  `invalid_settings`, else from the status (401/403, 429, 503/504, 404), else `rejected`; the message
  is `error.message`, else `message`. The owner console shows it on the plugin's card. This covers
  adapter replies, so the plugin's ordinary 404s and 503s appear there, **and so does every 302**: a
  redirect is not 2xx, so each download's ticket redirect is recorded as `rejected`. A timeout is
  `timeout`, a crash `crashed`. Nothing here changes what a client receives. **Seen** 2026-11-29
  (0.60.1): a 404 recorded `{"code":"not_found","body":"{\"detail\":\"no rom with id 1\"}",…}` and a
  download's 302 recorded `{"code":"rejected","body":"\"\"",…,"status":302}`, both with an empty
  `response`. Filed as [#947](https://github.com/braedonsaunders/ether/issues/947) (draft [68](68-redirect-recorded-as-route-failure.md)).
- **A reply of JSON `null` is a malformed response** (`wasm.go` `CallDetailed`,
  `ErrMalformedResponse`), handled as a crash of that call.
- **A package path** with `:`, `\`, a NUL or a `..` segment refuses the whole package
  (`manifest.go` `unsafePath`, `install.go` `readPkg`); it was skipped. The package's four files
  have none.
- **Jobs**: `ActionJobStatus` gains `failure` (`action_jobs.go`). Not read.
- **Pull sync** may checkpoint an upsert-only `/changes` feed and resume it (`7fbfec2cb`,
  `pluginitems/sync_delta.go`). Not used: the plugin pushes with `kinds.upsert`.
- **Indexer search**: a busy indexer host is `host_busy` and passes through `sources.resolve`'s public
  errors (`pluginSourceError`, `core.ErrIndexerHostBusy`); a lookup counts as budget exhaustion only
  when no host was merely busy (`shouldReportBudgetSkip`). Not relied on.
- **The manifest schema** adds the capability `debrid_cache_hints` (route `/ether/debrid/hints`,
  500 ms; `debrid_hints.go`) and reorders the upload route's keys. Not used.
- Also in the pin, not used here: local `file` sources in the versions list and a rejected file
  dropped from a resolve instead of failing it (`kindresolver.go`), `kv.list` matching a prefix by
  its byte length in SQL (`store.go`), a proposal decision delivered once with an idempotency key
  (`proposals.go`), an install preview's `durableQuota` (`install.go`).

## In the pin since `40492b79c`

Read on 2026-12-01 at `9e06f652a` (v0.3.28) from the diff of `internal/plugins`, `internal/kindstream`,
`internal/blobcache` and the manifest schema: 181 commits. Where a line above disagrees, this
section is the pin.

- **A parallel range read accepts another replica** (#946; `d9ae02722`; `kindstream/httpreader.go`
  `readRange`). With a strong ETag as the validator, a range whose final URL differs from the
  probe's is accepted when the ETag, the exact byte range and the total size match; a Last-Modified
  validator still needs the probe's URL. A strong ETag must hold no space, quote or control
  character (`rangeValidator`). A failed read is logged, "kind media read failed", with the item and
  the offset (`frontendadapter/media.go` `mediaReadLogger`). Adopted: every `range` source asks
  `connections: 6` (`RANGE_CONNECTIONS`). **Measured** 2026-12-01 (0.60.5, the 14.35 GiB file of
  2026-11-29): 510 MB in 420 s in one request, 57 s of it before the first byte, and 116 MB in 73 s
  from 1 GiB in; neither broke. Six connections to one archive.org address were counted during the
  second. **The rate, 1.4 to 1.6 MB/s, is no better than one connection's 1.47**; why is not known
  (archive.org's rate that day was not measured apart).
- **An adapter's valid redirect and a 304 are not route failures** (#947; `590f127ae`;
  `route_failure.go`, `frontend_redirect.go` `FrontendRedirectLocation`), on frontend adapter routes
  only. The redirect rule is the one the proxy relays by (`copyRedirect`): root-relative, no
  credentials in the query. **Seen** 2026-12-01: a download's 302 recorded with no `failure`.
- **An instance that ends a call with queued promise jobs is retired** (`5359b9352`, `305f97715`;
  `wasm/js.go` `finishJSCall`, `wasm.go` `putLease`): the next call on it would fail "plugin
  instance has pending jobs", so the pool drops it. **A bundle that leaves jobs queued at load fails
  to load** ("plugin initialization left pending jobs", `newJSInstance`). The bundle is evaluated as
  a script (`EvalScript`). **Seen** 2026-12-01: the package check passes at this commit and the log
  held no such line after a maintenance slice, an install, a resolve and two streams.
- **Adapter replies and media carry `Content-Security-Policy: sandbox` and `X-Content-Type-Options:
  nosniff`** (`dd1238607`, `f833da56d`; `frontendadapter/proxy.go` `SetSandboxHeaders`, `media.go`).
  A plugin may ask exactly `sandbox allow-scripts allow-forms`; any other CSP of its own is dropped.
  Media whose type is HTML, XHTML, SVG or JavaScript is served as `application/octet-stream`, an
  attachment. Not relied on: the RomM clients read JSON and files.
- **`archive.list` and ZIP reads parse only the validated central directory** (`b25e1f0e5`;
  `host_data.go` `zipDirectoryReader`), so an archive comment holding ZIP signatures no longer
  confuses the reader; the comment is still reported.
- **Saved settings declared as secrets are sealed at start** (`17e4b98cd`, `359343f39`,
  `4a16be0a9`; `settings_recovery.go`). A plugin whose stored settings cannot be prepared is
  quarantined: disabled, health `settings_quarantined`, host calls `ErrDisabled`, retried up to
  seven times. **Seen** 2026-12-01: the plugin came up enabled and healthy with its archive.org
  account still set.
- **A limit the manifest leaves out is the owner's ceiling** (`runtime_limits.go`
  `grantedRuntimeLimits`, unchanged since `40492b79c`): `fetchBytes`, `archiveMemberBytes` and
  `archiveExpandedBytes` are 8, 8 and 32 GiB unless the owner sets an override for the plugin
  (`PUT /ether/api/plugins/runtime-limits`, `{plugin, limits}`, which replaces the plugin's whole
  override), and `runtime.limits()` reports the grant. Adopted
  ([ADR-0065](../adr/0065-the-download-limit-is-the-owners.md)): the manifest asks none of the three
  and a job downloads up to the reported `fetchBytes`.
- **(Superseded at `d4e67b45d` by #1018's fix: see "In the pin since `9e06f652a`".) A range stream's rate is set by its 4 MiB window** (`kindstream/httpreader.go`
  `seqBufMaxWindow`; each piece of a split window is a request on a new connection, `req.Close`).
  **Measured** 2026-12-01 against archive.org directly: one plain connection 3.63 MB/s; 4 MiB
  windows each over six new connections through the redirect 1.54 MB/s; 32 MiB windows 5.65 MB/s.
  Filed as [#1018](https://github.com/braedonsaunders/ether/issues/1018) ([69](69-range-stream-window-and-fresh-connections.md)).
- **A download a deadline cuts short is kept and resumed.** **Seen** 2026-12-01: a 14.35 GiB
  `http.fetchToCache` with `resume` and six connections was at 98.8% when its job's deadline ended
  the call; `.partials/<key>.partial` and its `.meta.json` (`rangeProgress`, one figure a connection)
  stayed, survived a plugin update, and the next job fetched only the missing 190 MB (90 s)
  (`blobcache/partial.go`).
- **A held download request answers 503 after 30 minutes** while the job carries on (**seen** the same
  day: `kind-media`, 1800.5 s): `frontendadapter/media_wait.go`, `maxDownloadWait`, the most a
  declared wait may be.
- **A library at its owner's limit evicts to make room**, **seen** 2026-12-01: limit set 4 MiB over
  use (`PUT /ether/api/libraries/{id}/cache` `{maxBytes, ttlSeconds}`; `0` removes it), a 16 MiB
  download succeeded and three idle files (0.66 GB) were taken.
- **`Number.prototype.toLocaleString` does not group digits in the guest** (QuickJS without locale
  data; **seen** 2026-12-01: "read 20300 of 22419 members", "10000 files"; no Ether source states
  it, it is the engine's build). The plugin groups them itself (`numbers.ts`).
- **`runtime.limits()` reports the archive grants on every path**: `archiveMemberBytes`,
  `archiveExpandedBytes` and `archiveMembers` beside `fetchBytes` (`runtime_limits.go`,
  `grantedRuntimeLimits`; only memory, deadline, units and pool are a call's own, `host_data.go`).
  The plugin checks an archive and its game against them before downloading (`ownerLimits`).
- **An owner's deadline is at most 365 days** (`runtime_limits.go`, `applyRuntimeCeilings`:
  `min(d, 365*24*time.Hour)`), and `http.fetchToCache` takes the smaller of the `timeoutMs` asked and
  the time its call has left (`fetchToCacheTimeout`). The plugin asks a year, so the owner's deadline
  is what bounds a download.
- **An archive is refused whole for its files' sizes**, on listing or opening it: each member must
  fit `archiveMemberBytes` and all members together `archiveExpandedBytes` (`host_archive.go`,
  "archive directory or member size exceeds grant"; ZIP in `host_data.go`, "ZIP member exceeds size
  or compression-ratio limit", "ZIP expanded size exceeds limit"). The messages name no number, and
  the second is shared with the 1000:1 ratio check. `SourceDataLimits` (above) is the separate rule
  for a source Ether expands itself.
- **The manifest schema** adds `browse.sorts` entries `field:<key>` for an indexed number field, a
  kind field's `rules: false`, and a source's `fileCoverage`. Not used.
- Also in the pin, not used here: job labels and route-aware job history (`093fc8ad1`), a viewer
  rating in shelf filters (`c62de8ffb`), a cached Usenet verdict answered when the daily allowance
  is spent (`host_kinds.go`), Live TV network grants (`host.go` `AuthorizeLiveStreamURL`).
- **Ether will not start without its `.credentials-key`** ("encrypted credentials require the
  original credential key", `config/credentials.go`). **Seen** 2026-12-01 on the test instance,
  whose data folder is under `/private/tmp`: macOS had removed the file, and the running process
  carried on until its next restart.

## In the pin since `9e06f652a`

Read at `d4e67b45d` (2026-12-04). Overrides any older line it contradicts.

- **#1018, a parallel range stream reuses its connections** (`kindstream/httpreader.go`, v0.3.29): its
  workers keep connections over HTTP/1.1 (`req.Close = dedicated` is gone; a source's idle connections
  close with it), follow the redirect once to a strong-ETag final URL, and overlap read-ahead windows.
  **Measured** 2026-12-04 on the test instance, a 209,911,808-byte PSP ISO streamed whole through the
  RomM adapter by a `range` source with `connections: 6`: 1.50 MB/s (139.6 s, byte-exact), where one
  plain connection to the same archive.org file gave 0.93 MB/s that hour (64 MiB in 72.4 s), so 1.6
  times one connection, and two more plays of it 1.86 and 1.84 MB/s (Ether reopened its saved range
  source without asking the plugin); on 2026-12-01 Ether's range read was 0.42 of one connection (1.54 against
  3.63 MB/s). archive.org itself was slower on the day.
- **#1024, `fetchToCache` with `connections` keeps its first GET** (`plugins/host_data_ranges.go`,
  v0.3.29): the first response's body is used for the first range, the other ranges go to its final URL
  with the headers it received, connections are reused, and a file is split only into parts of at least
  4 MiB (`minCacheRangePartSize`). **Measured** 2026-12-04 on the test instance: a disc's own
  150,031,925-byte archive, fetched by the job and delivered whole in 49.9 s end to end (3.0 MB/s, the
  wait and the serve included, byte-exact), on the morning one plain connection gave 0.93 MB/s. So a
  job's download is still about twice the range stream's rate (ADR-0067 stands).
- **#1025, a Usenet check and a playback failure apply to the selected file** (v0.3.29), not the whole
  NZB. The indexer step's `usenet_check` names one release; nothing in the plugin changes.
- **A source-scoped download keeps its original byte contract** (`plugins/frontendadapter/media.go`
  `serveGrant`, `9e0dbc934` for #1069): a kind-media ticket is served through the shared playback
  session (`PrepareTicket` → `prepareAdapterTicket`, `app/frontend_adapter.go`: source generations and
  mid-play recovery) only when it carries **no `wait` and either no `source` or `fallback: true`**, and
  only for a kind whose media class is video, music, audiobook or podcast. A kind that declares no
  `media` and no level role is video (`inferMediaClass`, `libraries/presentation.go`), as this
  plugin's is. Every download ticket the plugin mints carries `wait` (`downloadWait`, the owner's
  `downloadWaitMinutes`, 30 by default), so none takes that path; with the wait set to 0, an unscoped
  ticket would (not measured). On that path a replacement after a failed open is opened unscoped
  (`OpenKindPartExcluding`), which a strict scoped ticket never reaches. **Seen** 2026-12-04 on the
  test instance: a 256 KiB cartridge game from the debrid, a listed 863,455,489-byte zip, a disc's own
  446,833,525-byte archive, a 1 MB range from the middle of that zip, and a disc fetched by the job
  (150 MB in 50 s) all arrived byte-exact.
- **The resolve request carries `client.host_refused`** (`a0f2cd591`, `e55c7e6c0`; v0.3.30 notes;
  `adapters/kindresolver_refused.go`, `docs/plugin-kinds.md` "Resolver source exclusions"): ids Ether
  refused with `ErrPluginAnswer` while opening (a wrong length, an archive without the track) are
  remembered per plugin, kind, item and part for 10 minutes and sent in `client.exclude`, the
  host's own refusals also in `client.host_refused`, and Ether asks the plugin once more in the same
  press with a deadline of at most 3 s when 4 s remain. Only the unscoped open
  (`openItemByteSourceExcluding`) does this; `openExactPartSource` is unchanged, so a source-scoped
  ticket still neither excludes nor re-asks. Not used: the plugin answers the re-ask as any resolve,
  and Ether leaves out the excluded ids itself (`filterAndOrderCandidates`).
- **`X-Ether-Deadline` and `runtime.limits()` are cut to the caller's deadline** when that comes
  sooner (`d9ab6fe1e`). The resolve already budgets from it (`intake/budget.ts`).
- **New and not used:** `release_files` `skipProbe` (Usenet sizes become approximate, and the indexer
  step matches a file by its exact size); the capability `debrid_cache_hints_search` and a source's
  `season` (re-vendored in `schemas/plugin-manifest.v1.json`); the `playback.release.outcome` Flows
  trigger (Usenet); operator policy and per-host outbound proxies (owner settings, transparent to a
  plugin's `http.fetch`).

## In the pin since `d4e67b45d`

Read at v0.3.35 (`54a8106a7`, 2026-12-11). Overrides any older line it contradicts.

- **A `range` source's declared digests are checked on every read** (`ce3093713`, v0.3.34;
  `kindstream.go` `openRangeSource` → `digest.go` `applyDigests`). Before, a ranged read checked the
  size only. Now a source with a declared `sha1`, `crc32` or `sha256` whose size fits
  `effectiveDownloadMaxBytes` (its `maxBytes`, else the library's download limit, 2 GiB by default)
  is read whole into the library cache and checked before a byte is served, inside the candidate's
  30 s open (`defaultKindCandidateOpenTimeout`, `adapters/kindresolver.go`); a larger one streams
  behind `verifyingHTTPSource`, which keeps the reads concurrent and fails the read that completes the
  file on a mismatch. A read past the hashed frontier no longer gives the check up: it stays pending
  until the gap is read. A source with only a `size` is checked for that and served as before.
  **Used**: every `range` source that declares digests also declares `maxBytes` of 16 MiB
  (`streamedRange`, `sources/declared.ts`; ADR-0078). A cache key now carries the digests it was
  checked against (`expectedDigests.cacheKey`), so a cached copy is reused only under the same check.
- **A 429 or 503 from any route, or an `error.code` of `rate_limited` or `upstream_unavailable`, or
  `retryable: true`, is a temporary upstream failure** (`8910b76d6`, v0.3.30; `route_failure.go`,
  `manager.go` `recordUnhealthy`): the plugin's health turns `error` with a retry time of at most
  5 minutes, not counted towards the five failures that switch it off, and the next 2xx clears it.
  The plugin answers 503 on a lost platform's routes (ADR-0073), so the drawer shows an error while
  one is lost. Nothing else changes.
- **A view's answer can start a job** (`4fdf496bc`, v0.3.30; `action_jobs.go` `QueueViewJob`): a 2xx
  view body with a top-level `job: "/ether/job/<name>"`. The plugin's views answer no `job`; its action
  replies name a job without the `/ether/job/` prefix, which this ignores.
- **A job an `/ether/action/*` answer starts is interactive** (`490cf348b`, v0.3.30): it never yields to
  playback and its calls are foreground. Scheduled and resolver jobs are unchanged.
- **Content integrations, three `enrichment` entries** (`cac1bbfec`, v0.3.30; field order `b3375d451`,
  v0.3.33; `internal/plugins/content_integrations.go` at `54a8106a7`, used since
  [ADR-0079](../adr/0079-metadata-services-as-integrations.md)). `ether.contributes.integrations` is
  validated at install (`validateContentIntegrations`: key shape, `label` and `description` through
  `LintCopy`, so a label must be sentence case, `role`, `mediaKinds` of the plugin's own kinds). Each
  entry's switch is the setting `integration.<key>.enabled`, answered on every runtime settings read
  (`runtimeContentSettings`): stored value, else `defaultEnabled`, else on when it has required fields;
  an environment variable `ETHER_PLUGIN_<ID>_<KEY>` (`.` → `_DOT_`, `-` → `_DASH_`) wins
  (`contentEnvironment`). The owner's settings API leaves these keys out (`publicPluginSettings`); the
  plugin's own `host.settings` and `/ether/configure` get them. Saving a card (`PUT
  /plugins/{id}/content-integrations/{key}`, body `{enabled, settings}`) calls `/ether/configure`. The
  badge reads the plugin's KV key `integration.<key>.status`, JSON ≤ 1 KiB `{count, lastSync, health}`,
  `health` one of `ok|error|loading`, `lastSync` not in the future (`contentIntegrationStatus`).
  **Verified live on v0.3.35** (2026-12-11): the cards list under `GET /ether/api/libraries/catalogue-sources`
  as `plugin:<id>:platform:<key>`, a PUT turns one off, `/ether/configure` accepts the document holding
  the switches, and the plugin then reads the switch as `false`.
- **An integration with owner fields and a test** (read at `54a8106a7` for the IGDB card, ticket #18;
  `internal/plugins/content_integrations.go`, `settings_public.go`, `host.go`,
  `web/src/pages/settings/ContentIntegrations.tsx`). `requiredFields` name settings-schema keys (the
  install refuses an unknown one, `validateIntegrationFiles`) and may not sit beside `defaultEnabled`
  (`validateContentIntegrations`). The switch is forced off while any required field is empty, a secret
  counting as filled when saved (`runtimeContentSettings`), and reads on when filled with no stored
  value. A secret field is `kind: "secret"` (`secretFieldNames`); the plugin reads it with
  `secret.get`, which also needs the name in `permissions.secrets` (`checkSecretAccess`) and throws when
  none is saved. `http.fetch` does not expand `{secret:<name>}` (only `http.hash` and sources do,
  `remote_hash.go`), so a secret a request body needs is read into the guest. **The drawer prune
  removes fields, never groups** (`publicPluginSettings`): a group whose every field an integration
  owns is left empty, so the IGDB fields sit in an existing group. `testRoute` is
  `/ether/v1/setup/<one segment>`; **Test connection** (`POST
  /plugins/{id}/content-integrations/{key}/test`, `ContentIntegrations.tsx`) calls it by POST with no
  body, against the saved values, under the setup routes' 20 s deadline, and returns only
  `{"ok": bool}`: a non-200 or unparsable answer is `false`, and any message is dropped. Not seen live.
- **Not used here**, read and recorded: `ether.search` (global search opt-out), a `catalog`
  integration and `library.catalogueField` (see the [audit](../audits/2026-12-08-plugin-integrations.md)),
  `minEther` (v0.3.34: an older Ether refuses the install), `library.when` (a library on a schedule),
  `levels[].presentation` and `launchable`, `viewers.watch_history: "own_items"`, a source answer's
  `incomplete: true` (`b87283e36`), a request's `hostApiVersion` and `searchPurpose`, and
  `folders.matchNFO`. Plugin settings are cached and cleared on save (`c6020395d`); fetch traffic is
  counted in memory and flushed in batches (`fetch_traffic.go`); a read-only tool call may not fetch
  (`host.go` `rejectReadOnlyTool`; the plugin declares no tools).
- **Unchanged for the plugin**, read again: `cache.read` and the blob cache (a `Retained` flag for
  Ether's own entries), job progress clipped at 1,024 bytes now on a character boundary
  (`textclip.Bytes`), the pool's exhaustion count, a frontend adapter's media reply (a library on a
  schedule is hidden from adapters too), the debrid's file choice (a disc release without a file scope
  must name one image; plugin releases always name their file), and an install over an existing
  plugin, which keeps its settings and grants. No database migration touches plugin data.

## In the pin since `54a8106a7`

Read at v0.4.0 (`0065701b6`, tagged 2026-12-12; [ADR-0082](../adr/0082-adopt-ether-v0.4.0.md)).
**Overrides any older line it contradicts.** Paths are in Ether's repository; `file:line` is at
`0065701b6`. v0.4.0 is 1,581 commits past v0.3.35. What follows is everything under
`internal/plugins`, `internal/kindstream`, the adapter pairing in `internal/identity` and
`internal/admin`, and the setup wizard, that the plugin calls or that calls it; what it does not use
is listed at the end.

### Guided setup (`contributes.setup.steps`, ether#1358)

- **A step's shape** (`SetupStep`, `internal/plugins/contract.go:1348`): `key`, `fields` (settings
  keys the step collects), `test` (a plugin route, or `""`), `required`, and new: `title`, `body`,
  `fieldHelp` (`{fieldKey: text}`), `testLabel`, `continueLabel`, `skipLabel`, `action`,
  `actionLabel`, `waitFor`, `optional`, `grant`, `appToken`, `link`, `linkLabel`. `label` and `hint`
  stay; `label` is required only when there is no `title`. `SetupMeta` (`contract.go:1341`) holds
  `steps` only at v0.4.0: no wizard-wide intro or closing page (the beta adds both; see "In the pin since `0065701b6`").
- **Install rules** (`validateSetup`, `internal/plugins/setup.go:44`). Every copy string goes through
  `LintCopy` (sentence case; no em or en dash, `!`, "simply", "just", "easily"): `title` ≤ 60,
  **`body` ≤ 300 characters and one paragraph, no line break** (`:66-71`), each label ≤ 40,
  each `fieldHelp` ≤ 120 and naming a field of this step (`:80-85`), `hint` one sentence ≤ 120.
  `action` must be `/ether/action/<key>` (`:104-108`). **`waitFor` or `link` needs a `test`**
  (`:109-111`). `link` must be a console route such as `/sources`: relative, not `//`, no `..`, not
  under `/ether` (`:112-120`). `grant` may only be `"folders"`, with `permissions.folders: "read"`
  (`:121-123`). **`appToken` must name one of the plugin's adapters whose `auth` is not
  `none_lan`** (`:124-128`).
- **The test** (`TestSetupStep`, `setup.go:353`): `POST <test>` with body
  `{"step": "<key>", "fields": {<this step's saved values>}}` (secrets reach the plugin only through
  `secret.get`), under a **20 s deadline** (`:380`). The answer is `{ok, detail?, fields?}`
  (`SetupTestResult`, `:38`; `fields` is `{settingKey: problem}`, shown under the field). A non-2xx
  is a failure, "The plugin answered with status N" when there is no `detail`; a call error is "The
  plugin did not answer". `detail` passes through the secret redaction. A step with no `test` passes
  when run. Results are stored per step (`plugins_setup`); **a `waitFor` step records only a change
  of status or detail** (`saveSetupTestResult`, `:401`).
- **The action** (`RunSetupAction`, `setup.go:278`): `POST <action>` with body `{}` and the
  console's locale. The answer is `{ok?, detail? | toast?, job?}`: a non-2xx or `ok: false` fails
  the step with the detail (or "The action did not work"); a `job` is started as an interactive
  action job (`startJob`, so it never yields to playback) and the wizard shows its progress
  (`ActionJobs`). A step with an action and no `test`, `grant` or `appToken` passes once the action
  succeeds (`:321-325`).
- **The wizard** (`web/src/pages/libraries/SetupWizard.tsx`): `body` is Markdown limited to
  paragraphs and links (`:268`, `ReactMarkdown skipHtml allowedElements={["p","a"]}`). A step is
  ready once its action has run, its folder grant is saved and its app sign-in is made; **a ready
  `waitFor` step calls its test every 4 s** until it passes or is skipped (`:186-199`), after its
  fields are saved if it has any. `link` saves the fields and navigates; coming back runs the test
  again. Fields are drawn by the drawer's own `SchemaField`, so `kind: "secret"`, `bool` and the
  rest look as they do in Settings. Saving a step's fields
  (`PUT /api/plugins-setup/{plugin}/settings?step=<key>`, `ConfigureSetupStep`, `setup.go:269`)
  **may save integration-owned fields the step lists**, which an ordinary settings save skips
  (`configure`, `install.go`).
- **The app sign-in** (`SetupAppToken`, `SetupWizard.tsx:462`): the owner picks a viewer and the
  wizard calls `POST /api/viewers/{id}/apps/plugin:<pluginId>:<adapterKey>`, which answers the
  adapter's Server address and an access token for that viewer. While the adapter is switched off
  under Apps (its state after install, which a plugin can neither change nor read) that call answers
  404 "app unavailable" (`internal/admin/connect_apps.go:200-203`), and the address is derived from
  the console request's own (`resolveAppAddress`), so a console opened at `localhost` shows a
  loopback address (ether#1358 comment, 2026-12-12).
- **What a step knows of Ether's own address: nothing** (read at v0.4.0, 2026-12-12). The test is
  called with method, path and body only (`m.Call(..., Request{Method: "POST", Path: step.Test, Body:
  body})`, `setup.go:382`), so no `Host` or `X-Ether-Origin` reaches it. `X-Ether-Origin` (#772) is
  set on adapter requests alone, which come from a device that already has the address.
  `frontend.streamURL` with `absolute` would fall back to the adapter's published address
  (`adapterStreamOrigin`, `internal/app/frontend_adapter.go:221`), but it needs a viewer
  (`StreamURLWithOptions`, `internal/plugins/host_kinds.go`: "stream url needs an authenticated
  viewer"), which a setup test has none of, and a published address exists only when the owner set
  one. So the *Connect a device* step's body gives no address. Relied on by `intake/guided-setup.ts`.
- **The pairing panel shows the address itself** (read at v0.4.2, 2026-12-28). *Create one-time code* in
  a setup's adapter pairing answers `{code, expiresAt, url, qr}`, and the panel draws `url` with a copy
  button and the QR code (`PairingCodeField`, `showAddress`, `web/src/components/AdapterPairing.tsx`).
  `url` is `resolveAppAddress` (`internal/admin/connect_apps.go`): the address the console was opened at,
  its port and the adapter's path. **Measured** on the test instance: opened at its network address it
  gives that address, its port and `/romm`; at `localhost` or `127.0.0.1` it gives a loopback one.
- **Offered after install**: the console opens the drawer with `?setupOffer=1` after installing
  (`web/src/pages/plugins/Plugins.tsx:131`); the drawer then says **Run setup**, and **Continue
  setup** later while a step is pending (`InstalledPluginDrawer.tsx:747-750`).
- **Required steps hide the library**: `SetupBlockers` (`setup.go:227`) lists steps with
  `required: true` and not `optional` that have neither passed nor been skipped; content libraries
  stay hidden and sync stopped while it is non-empty.
- Console routes (`internal/app/libraries_console.go:2289-2336`): `GET /api/plugins-setup/{plugin}`,
  `PUT …/settings?step=`, `POST …/{step}/test`, `POST …/{step}/skip`, `POST …/{step}/action`.

### Device pairing on a token adapter (ether#1371)

- **`frontendAdapters[].pairingPaths`** (`contract.go:1316`): at most 16 exact subpaths, each
  unique, clean, not `/`, not starting `/.`, without `%*[]{}` (`manifest_kinds.go:902-912`).
  **Only on an `ether_token` (or unset) or `basic` adapter** (`SupportsPairing`, `contract.go:1324`);
  on `none_lan` or `query_credentials` the install is refused. The schema has the field
  (`schemas/plugin-manifest.v1.json`).
- **Which request reaches the plugin uncredentialed** (`proxyHandler`,
  `internal/plugins/frontendadapter/proxy.go:76-80`): only a **POST** to a declared pairing path that
  carries **no `Authorization` header** and so fails authentication as unauthenticated. A request
  with a valid token takes the ordinary authenticated way to the ordinary route, with
  `X-Ether-Viewer`. Anything else still gets 401 before the plugin, **an uncredentialed GET included**:
  measured 2026-12-12, `GET /romm/api/heartbeat` with no header answered 401 once the adapter was
  `ether_token` (draft [74](74-adapter-public-heartbeat.md)). **Used**: `romm/pairing.ts`, three
  paths.
- **What the plugin sees** (`relayPairing`, `proxy.go:202-251`): path
  `/ether/v1/frontend/<adapterKey>/.pairing<subpath>` (`FrontendPairingPath`,
  `internal/plugins/host_pairing.go:14`), the body, the query without credential parameters, the
  allow-listed request headers only, **no viewer**, and an `X-Ether-Pairing-Token` (stripped from
  any other request, `host_kinds.go:1265`). Anonymous pairing calls share one rate-limit bucket.
  The reply is sent `Cache-Control: no-store`; a call error, a 404, a blob, media or art becomes 401.
- **The host calls** (`host_pairing.go:16-18`; argument shapes in
  `internal/app/frontend_adapter.go:806-861`, an argument ≤ 4 KiB):
  - `frontend.quickConnect.initiate({deviceId, deviceName?, client?, version?})` →
    `{code, secret, expiresAt}`. `deviceId` 1 to 256 characters, `deviceName` and `client` ≤ 256,
    `version` ≤ 128. The code is 6 characters of `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (`quickCode`,
    `internal/identity/quickconnect.go:105`), valid **10 minutes** (`internal/app/frontend_runtime.go:103`).
  - `frontend.quickConnect.poll(secret)` → `{status: "pending"}`, `{status: "expired"}` or
    `{status: "approved", token}`. The approved poll consumes the request and mints the grant.
  - `frontend.exchangeCode(code)` → `{token}`; an unknown, used or expired code throws permission
    denied. The code is 10 characters of the same alphabet (`ExchangeAdapterCode`,
    `internal/identity/adapter_pairing.go:114`).
  - Bad input throws `invalid_input` (`ErrInvalidPairingInput`, `internal/plugins/hosted.go`).
- **One host call per pairing request, and nothing else** (`WithFrontendPairing`,
  `host_pairing.go:25-38`; `hostBridge.CallHost`, `internal/plugins/hosted.go:416-421`): on a
  pairing path every host call goes to the pairing service, so `kv.*`, `log`, `kinds.*` and the rest
  are refused, and so is a second pairing call in the same request. **A pairing route cannot store
  anything**: a device record has to be made on the client's first authenticated request.
- **Who approves a Quick Connect code**: a signed-in, active person (not a DLNA guest), on Connect
  apps; never the plugin. The pending requests for the plugin's surface
  (`plugin:<pluginId>:<adapterKey>`, `AdapterID`, `frontendadapter/adapter.go:26`) are listed there
  (`PendingAdapterPairings`, up to 20, `adapter_pairing.go:29`; `connect_apps.go:185-188`) and
  approved or denied with `POST /api/me/apps/{surface}?pairing=approve|deny` `{code}` (a viewer, in
  the portal) or `POST /api/viewers/{id}/apps/{surface}?pairing=approve|deny` (the owner, for that
  viewer) (`connect_apps.go:207-240`, `internal/admin/admin.go:623,656`). The token belongs to the
  viewer who approved (`approve`, `quickconnect.go:205`).
- **Where a one-time code comes from**: the same page, `POST …/apps/{surface}?pairing=code`, mints
  one for that viewer (`CreateAdapterCode`, `adapter_pairing.go:76`), valid **5 minutes** (`:91`);
  the device sends it to a pairing path and the plugin exchanges it. Always **10 characters**
  (`:84`), and `ExchangeAdapterCode` refuses any other length (`:114`); spaces and dashes are dropped
  and the code upper-cased first (`normalizeQuickCode`, `quickconnect.go:195`).
- **The approval page**: a viewer sees the pending requests on their own account page, the console's
  `/me` ("Approve a TV", `web/src/pages/me/Me.tsx:613`, `ConnectApps base="/me"`), served at
  `/ether/me` (`BrowserRouter basename="/ether"`, `web/src/main.tsx:21`). Measured 2026-12-12: the
  owner's `GET /ether/api/viewers/1/apps` listed the pending request with its code, device name and
  client, and `?pairing=approve` (with `X-Ether-Request: 1`) let the next poll answer the token.
- **The token** is an Ether grant on that surface for that viewer (`insertGrant`), listed and
  revocable like any app sign-in, valid **30 days and extended on use** (`frontend_runtime.go:103`,
  `internal/identity/grant_touch.go:114`). The client sends it as `Authorization: Bearer` (or as a
  Basic password) and the adapter resolves it as before (`authenticateToken`,
  `frontendadapter/auth.go:93`). The adapter's descriptor reports `Pairing`, which makes Connect apps
  show the pending requests and the code button.
- **No pairing inside guided setup** (v0.4.1-beta.2 `f1cbf75b2`, ether#1446, filed 2026-12-13). The
  only built-in setup panel is `appToken` (`web/src/pages/libraries/SetupWizard.tsx:313,472`), which
  hands out credentials to paste; approving a device's code or making a one-time code is only in
  Connect apps (`web/src/pages/me/ConnectApps.tsx:107,338`). So "Connect a device" links to Viewers
  until #1446 lands. *(Landed in v0.4.2-beta.7 and used since beta.8: "In the pin since `ddf83ae46`".)*

### Accepted-digest lists on a playable source (ether#1331)

- `core.PlayableSource` gains `sha256s`, `sha1s` and `crc32s` (`internal/core/kinditem.go:1026-1031`),
  **at most 64 each** (`digestSet`, `internal/kindstream/digest.go:104-126`); a longer list, or a value
  of the wrong length or not hex, fails the open as the plugin's answer. Values are lowercased, sorted
  and de-duplicated. The scalar `sha256`, `sha1` and `crc32` stay and are **merged into their kind's
  list** (`digestsOf`, `:58-101`).
- **Each kind declared must match one of its values, and kinds are checked independently**
  (`checkHashes`, `:246-254`; `checkDigest`, `:212-217`). A copy whose SHA-1 is dump A's and whose
  CRC32 is dump B's passes; a dump the source lists a SHA-1 for but no CRC32 **fails** whenever any
  CRC32 is declared. So a source lists a kind only when every dump it accepts has one. A mismatch
  reads "The file matched none of the copies listed by the plugin" (`NoMatchingDumpMessage`, `:30`).
- **`size` is one value**: an exact `size` refuses every dump of another size (`checkSize`,
  `:189-209`). A source accepting dumps of different sizes declares no `size`.
- A **`direct`** source with any list is proxied through the range path so Ether sees the bytes
  (`kindstream.go:294-298`); with scalars alone it still redirects. `range`, `download`,
  `container` and `release` check the merged lists where they checked the scalars (`applyDigests`).
  The cache key covers every list (`cacheKey`, `digest.go:170`).

### Other changes the plugin meets

- **The viewer a request carries** (`outboundHeaders`, `internal/plugins/frontendadapter/headers.go:94-95`):
  on every authenticated adapter request the proxy sets `X-Ether-Viewer` to the viewer's numeric id
  (`strconv.FormatInt(auth.viewer.ID, 10)`) and `X-Ether-Viewer-Name` to its title, else its username
  (`viewerName`, `headers.go:125`); an inbound `X-Ether-*` is never copied. **Used**: the viewer every
  device, save, state, sync mark and collection is filed under, and `/api/users/me`'s `id` and
  `username` (`intake/viewer.ts`, [ADR-0085](../adr/0085-saves-are-each-viewers-own.md)).
- **`minEther`** is compared with the running version at install and update (`CheckMinEther`,
  `internal/plugins/manifest.go:29`): an older Ether refuses with "This plugin needs Ether 0.4.0 or
  later". **Used**: `minEther: "0.4.0"`.
- **An adapter's `pathPrefix` may not overlap a built-in app path** (`ValidateAdapterPrefix`,
  `internal/builtinfrontends/frontends.go:97`), at install and at mount; a trailing `/` is trimmed.
  `/romm` passes (v0.4.0's `ether plugin check`, 2026-12-12).
- **An install carries the preview's review fingerprint** (`handleInstall`, `internal/plugins/http.go`):
  a JSON or **multipart** install without the `reviewFingerprint` of `POST /ether/api/plugins/install/preview`
  for the same bytes answers 409 `plugin_review_changed`; only a raw `application/zip` body, which
  takes no options, skips it. The preview takes the package as `application/octet-stream` from the
  same origin (`csrfOK`, `internal/admin/http.go:145`). **Measured** 2026-12-12: `install-test.sh`
  failed with 409 until it previewed first.
- **Settings values are type-checked on save** (`settingValueProblem`, `install.go`): `bool` a
  boolean, `number` a number, `url` http(s), text ≤ 64 KB, `rows` ≤ 200 objects.
- **Every hop of a source's URL is authorized** against the plugin's network permission
  (`AuthorizeLiveStreamURL`, `internal/plugins/host.go:330`, through `authorizeRequest`,
  `kindstream/template.go`), redirects included. `AllowHost` already held this rule; the plugin's
  hosts (`archive.org`, `*.archive.org`, GitHub's release hosts) are declared.
- **A copy that fails from itself is the plugin's refusal** (`bc5f69964`): a 404 or 410 on a stream
  URL's open probe, or a release rejected for its own contents, is remembered, sent back as
  `client.exclude`/`client.host_refused`, and the plugin is asked again once in the same press.
- **Plugin jobs and hashes run under Ether's background gate** (`Background.Enter`,
  `action_jobs.go`, `remote_hash.go`, `hash_jobs.go`): at shutdown they are cancelled and joined,
  and a start refused there fails as cancelled.
- A `sources.resolve` of `debrid_acquire` or `release_files` from a background call is marked as
  background analysis (`host_kinds.go:981-983`). **Such a call never adds a torrent to the account**, so
  `release_files` cannot be answered for a held torrent that is not on it, nor, on TorBox, for one of 100
  files or more its cache check denies (it may be held as one ZIP). Both are `errBackgroundUndecided`
  (`debrid/service.go` `acquireOn`), which `pluginSourceError` turns into "plugins: host service
  unavailable", the same words as an outage (read at `0e9887a2e`; seen hourly on the test instance,
  2026-12-24). A job an owner's action started is a foreground call (`action_jobs.go`, `interactive`).
- **`sources.resolve({kind: "indexers"})` and `({kind: "debrid"})` are local reads** (read 2026-12-12
  for the guided setup's sources step, `intake/guided-setup.ts`): `host_kinds.go:824` skips the
  network check for both, and `kindresolver.go:2493-2499` answers `indexers` with the owner's
  **enabled** indexers (`resolveIndexersList`, `kindresolver_stream.go:870`; each
  `{indexerId, indexer, kind, …}`, `[]` when none) and `debrid` with `{enabled, cachedOnly}`.
  Both need `permissions.sources` (this plugin's `search+check`). Ether says nothing of a Usenet
  provider.
- **Not used here**, read and recorded: `contributes.seasons` (seasonal decoration), a `metadata`
  provider as a library's Details source (`adapters/metadata_source.go`), the `source` integration
  role, `httpBasicAuth` on a range source (signed-in shares, `share_http.go`), collection kinds,
  `calendar.active`, the localmedia store and the retired Local folders plugin.
- **The first start migrates the database one way** (`internal/store/premigrate.go`); no migration
  touches plugin data. The test instance's data folder was copied before the swap.

## In the pin since `0065701b6`

Read at v0.4.1-beta.1 (`696c0ba7d`, a pre-release tagged 2026-12-12;
[ADR-0084](../adr/0084-adopt-ether-v0.4.1-beta.1.md)). **Overrides any older line it contradicts**:
which uncredentialed requests reach an adapter, and the one-time code's length, above all. Paths are
in Ether's repository; `file:line` is at `696c0ba7d`. The beta is 259 commits past v0.4.0. What
follows is everything under `internal/plugins`, the adapter pairing in `internal/identity` and
`internal/admin`, and the setup wizard that changed and that the plugin calls or that calls it; what
it does not use is listed at the end.

### Public paths on a token adapter (ether#1387)

- **`frontendAdapters[].publicPaths`** (`PublicPaths`, `internal/plugins/contract.go:1320-1321`):
  exact subpaths an uncredentialed **GET** may reach. Validated as `pairingPaths` are: at most 16,
  unique, clean, not `/`, not starting `/.`, without `%*[]{}`, and only on an `ether_token` (or unset)
  or `basic` adapter (`SupportsAnonymousPaths`, `contract.go:1333`; `validateFrontendAdapters`,
  `internal/plugins/manifest_kinds.go:905-922`). The vendored schema has the field.
- **Which request is relayed** (`proxyHandler`, `internal/plugins/frontendadapter/proxy.go:78-86`): one
  that carries **no `Authorization` header** and fails authentication as unauthenticated; a **GET** to
  a declared public path goes to the plugin at `/ether/v1/frontend/<adapterKey>/.public<subpath>`
  (`:80-81`), a **POST** to a declared pairing path as before (`:83-84`). A POST to a public path, or a
  GET to a pairing path, is still 401 before the plugin. **Measured** 2026-12-13: an uncredentialed
  `GET /romm/api/heartbeat` answered 200, a POST to it and a GET of `/romm/api/roms` 401.
- **What a public request is given** (`relayAnonymous`, `proxy.go:222`): the query without credential
  parameters, the allow-listed headers, **no viewer** (`bindAdapterViewer` returns early,
  `internal/plugins/host_kinds.go:1270`), no body, `Cache-Control: no-store` on the reply, and the same
  shared anonymous rate-limit bucket as pairing requests (`:224`).
- **A public request may make no host call at all** (`hostBridge.CallHost`,
  `internal/plugins/hosted.go:376-377`: "public adapter paths cannot call host services"): no KV, no
  log, no pairing call. Relied on by `romm/pairing.ts` (`publicRoute`), which answers the heartbeat from
  constants, and by `routes/romm.ts`, which notes nothing for setup on a `/.public` or `/.pairing` path.

### The one-time code's length (ether#1387)

- **`frontendAdapters[].pairingCodeLength`** (`PairingCodeLength *int`, `contract.go:1318-1319`): 6 to 10,
  only with pairing paths (`manifest_kinds.go:923-924`). Reported on the adapter's descriptor
  (`Describe`, `internal/plugins/frontendadapter/adapter.go:106-108`).
- **Used for the codes Connect apps makes** (`POST …/apps/{surface}?pairing=code`,
  `internal/admin/connect_apps.go:247`; `CreateAdapterCode`, `internal/identity/adapter_pairing.go:82-86`);
  unset is the default 10 (`DefaultAdapterCodeLength`, `:20`). `ExchangeAdapterCode` accepts any length
  from 6 to 10 of the code alphabet (`:132`) and matches the stored hash of the full code, so a code made
  before a length change runs out normally. Quick Connect's device-flow code is unchanged (6
  characters). **Used**: 8, Argosy's field length. **Measured** 2026-12-13: a code made on Connect apps
  was 8 characters and exchanged once.

### Other changes the plugin meets

- **Settings pickers and row editors** (read at `696c0ba7d`, 2026-12-13; supersedes "How the console
  renders a plugin's fields" under Settings). `settingKinds` (`internal/plugins/manifest.go:493-499`)
  allows `multiSelect`, `orderedList`, `rows` and `textarea` among others; a `rows` field needs
  `columns` of the kinds in `rowColumnKinds` (`:503-506`: `text`, `textarea`, `number`, `bool`,
  `select`, …, never `secret`) and its value is a list of at most 200 objects
  (`settingValueProblem`, `install.go:1698`). The drawer draws `multiSelect` as a picker
  (`StaticMultiSelectRow`, `web/src/pages/settings/SchemaForm.tsx:983`) and `rows` as an editor of
  collapsible rows titled by the first `text` column (`RowsControl`, `:551`, `:1947`). A `select` or
  `multiSelect` with no `options` and no `search` is asked `GET /ether/options/{key}` once when the
  drawer opens (`selectFieldsNeedingOptions`, `web/src/pages/plugins/types.ts:945`), and the guided
  setup asks it the same way for its step fields (`loadPluginStaticOptions`,
  `web/src/pages/libraries/SetupWizard.tsx:123`); a saved value missing from the answer still shows as
  its raw value. An option's `hint` is linted as one sentence of 120 (`manifest.go`
  `lintSettingsNode`). `sources.resolve({kind: "indexers"})` is a local read allowed outside jobs
  (`host_kinds.go:824`). A step with fields and a `waitFor` test polls only after its test button is
  pressed (`SetupWizard.tsx:146-150`, `armed`); an `action` saves the step's fields first (`:347`).
  No field kind or schema key shows or hides a field by another's value (no such key in
  `toFieldDef` or `SchemaField`; still so at v0.4.1-beta.4 `460655c6b`), so the 1G1R orders stay
  visible with it off, and say in their descriptions that they act only with it on. Asked in
  ether#1464 (filed 2026-12-14): a `visibleWhen` key, a disabled state, or a group folded by a switch. **Used** since 0.60.83:
  `listedKinds` (a `multiSelect` with fixed options), `platformsLeftOut` (a `multiSelect` answered by
  `/ether/options/platformsLeftOut`, so its console names escape the label copy check), `indexerSkip` (a
  `multiSelect` answered by `/ether/options/indexerSkip` from the `indexers` read), `aiCollections`
  (`rows` of `name` and `ask`), and the catalogue and collections setup steps.
- **Integration descriptions are not shown** (read at v0.4.1-beta.4 `460655c6b`): `IntegrationAppCard`
  stopped rendering `description` in `fd8e12604` (`web/src/components/IntegrationAppCard.tsx:156`; it
  feeds only the Integrations filter), and `ContentIntegrationPanel` (`ContentIntegrations.tsx:350`)
  draws the switch, status, test, catalogue rows and a fixed "Settings" group with no text, so the
  LaunchBox and Libretro cards' details are empty. Asked in ether#1478 (filed 2026-12-14): the
  description at the top of the details, and optionally on the card behind a manifest flag.
- **A plugin item's age rating and release date** (read at v0.4.1-beta.4 `460655c6b`): the envelope
  carries `released` (Unix seconds) and `rating` (`core.KindItem`, `internal/core/kinditem.go`).
  Parental controls read the item field `contentRating`, else `certification`, else `mpaa`
  (`pluginitems.ItemContentRating`, `internal/pluginitems/store.go:866`), stored as `rating_level`
  through `contentrating.EnforceLevelOf`, whose tables are film and TV labels (`US`: G, PG, PG-13, R,
  NC-17, AO; `internal/contentrating/systems.go`), not ESRB; an unrated item never passes a viewer's
  cap (`browse.go`, `MaxContentRating`). **Used** since 0.60.103: items send `released`, `rating`, and
  a declared `contentRating` mapped from ESRB to the US film label (`items.ts`, `contentRatingOf`).
- **`minEther` with a pre-release**: `CheckMinEther` (`internal/plugins/manifest.go:29`) compares with
  `updater.CompareVersions`, semver precedence with pre-release identifiers
  (`internal/updater/version.go:94-114`): `0.4.1-beta.1` accepts itself, later betas and `0.4.1`, and
  refuses `0.4.0`. **Used**: `minEther: "0.4.1-beta.1"`.
- **Guided setup gains an intro and a closing** (`SetupMeta.Intro`, `.Closing`, `contract.go:1351-1352`;
  the vendored schema has both, `maxLength` 300). **Used** since 0.60.69: the manifest's
  `contributes.setup` has both, and `test/guided-setup.test.ts` ("keep Ether's copy rules") holds them
  and every step's copy to the limits below.
  - **Limits** (`validateSetup`, `internal/plugins/setup.go`): `intro` and `closing` at most 300 each
    (`:49-54`), and unlike a body they may hold more than one paragraph; a step's `title` at most 60
    (`:67-69`), its `label` 60 (`:70-72`), its `body` 300 and one paragraph, a line break refused as
    "must be one short paragraph" (`:73-78`); `testLabel`, `continueLabel`, `skipLabel`, `actionLabel`
    and `linkLabel` 40 each (`:79-86`); each `fieldHelp` 120 (`:87-92`); `hint` one sentence of 120
    (`:93-100`). Each goes through the `label` closure (`internal/plugins/manifest.go:685-699`):
    `LintCopy` (`manifest.go:89`) counts **runes of the trimmed text**, Markdown and link targets
    included, and refuses em and en dashes, `!`, "simply", "just", "easily" and anything not in sentence
    case. A `$t:` string is checked only for its key, not linted or measured.
  - **Served** by `GET /api/plugins-setup/{plugin}` (`setupFor`, `internal/app/libraries_console.go:2098-2101`,
    `:2159-2164`): `intro` and `closing` resolved from `$t:` and sent as written, only when non-empty; a
    step's `body` has its whitespace collapsed (`strings.Fields`, `:2109`).
  - **Shown** (`web/src/pages/libraries/SetupWizard.tsx`): one renderer, `SetupCopy` (`:21-29`,
    `ReactMarkdown skipHtml allowedElements={["p","a"]} unwrapDisallowed`), for the intro, every
    step's body (`:280`) and the closing; anything but paragraphs and links is unwrapped to its text.
    The intro sits above the step list on every step (`:245`); the closing appears under the open
    step's detail once every step is `ok` or `skipped` (`finished`, `:232`, `:338`).

  A step's shape, the app sign-in (`SetupAppToken`) and "What a step knows of Ether's own address" are
  unchanged: a step with a `title` needs no `label` (`validateSetup`, `setup.go:70`; the vendored
  schema's steps are plain objects), so the manifest's steps carry none. **Checked** 2026-12-13:
  the beta's `ether plugin check` passes the package without them.
- **Approving a pairing re-checks the approver** (`QuickConnect.beforeApprove`,
  `internal/identity/quickconnect.go`; `CreateAdapterCode`, `ExchangeAdapterCode`): the hook checks an
  external sign-in provider's membership (`SetViewerRecheck`, wired in `internal/app/frontend_runtime.go`).
  With no provider, as here, nothing changes.
- **A job a press promotes wakes at once, and jobs no longer run at lowered OS priority** (`promoted`,
  `internal/plugins/action_jobs.go:60,541,626`): a background job waiting on a busy server is woken by
  the first interactive or view-demand promotion instead of the next one-second poll.
- **An allow-only parental tag list hides plugin items** (`viewerHasPluginContentFilter`,
  `internal/app/frontend_adapter.go:315`): plugin items carry no owner tags.
- **Not available at beta.1: an adapter's media tickets under its own mount** (ether#1413). A ticket
  was `/ether/v1/kind-media/<ticket>` (`StreamURL`, `internal/plugins/frontendadapter/tickets.go:171`).
  Available from beta.2; see "In the pin since `696c0ba7d`".
- **Not used here**, read and recorded: the `sign_in` capability (sign-in provider plugins, remote
  runtime only; `internal/plugins/signin.go`, `manifest.go`), windowed read-ahead for audio plugin
  streams (`internal/kindstream/windowed_readahead.go`, used only for audio,
  `kindresolver_plugin_release.go:413`), audiobook part selection, provider cooldowns, viewer reports.
- **The first start migrates the database one way** (`internal/store/premigrate.go`,
  `internal/cluster/migrations.go`); no migration touches plugin data. The test instance's data folder
  was copied before the swap.

## In the pin since `696c0ba7d`

Read at v0.4.1-beta.4 (`460655c6b`, a pre-release tagged 2026-12-13;
[ADR-0088](../adr/0088-adopt-ether-v0.4.1-beta.4.md)). **Overrides any older line it contradicts.**
Paths are in Ether's repository; `file:line` is at `460655c6b`. The beta is 593 commits past beta.1;
what follows is what changed under `internal/plugins`, `internal/pluginitems` and the adapter routes
in `internal/app` that the plugin calls or that calls it. The manifest schema is unchanged.

- **An adapter's download tickets are served under its own mount** (ether#1413, from beta.2).
  `frontend.streamURL` from an adapter request returns `<mount>/.ether-media/<ticket>`, here
  `/romm/.ether-media/<ticket>` (`adapterTicketURL`, `internal/app/frontend_adapter.go:220`;
  `AdapterMediaPath`, `internal/plugins/frontendadapter/media.go:28`). The adapter's proxy serves that
  prefix itself before authenticating or relaying (`proxyHandler`, `frontendadapter/proxy.go:58`), so
  the plugin never sees it and the ticket is still the only credential. A ticket is refused there
  unless the same plugin and adapter issued it (`ServeTicket`, `media.go:89,96`). The server-wide
  `/ether/v1/kind-media/<ticket>` still serves every ticket (`frontend_adapter.go:631`). **Measured**
  (2026-12-15): the content route's 302 is `/romm/.ether-media/<ticket>`; a 1 MiB range of it answered
  206 with and without the client's token, and the same ticket at `/ether/v1/kind-media/` 200.
- **A ticket stays valid while its play is live** (beta.4, ether#1451): each successful response
  renews it (`TicketIssuer.renew`, `frontendadapter/tickets.go:213`), so a seek past the ticket's
  lifetime in a long play no longer fails.
- **A successful call clears a plugin's recent failures** (beta.3, `003b090bc`,
  `internal/plugins/manager.go`), so a bad stretch no longer adds up to an automatic disable.
- **A reinstall or update keeps the plugin's grants** unless new picks are given (`Grants.keepOmitted`,
  `internal/plugins/store.go:150`, applied in the grant transaction); `install.go` no longer reads them
  itself.
- **Host authorization is cached per plugin** (beta.3, ether#1434; `internal/plugins/host_access.go`),
  invalidated on any write to grants or the record, so a revoke or disable still applies on the next
  call.
- **A catalogue sync that ends early fails instead of pruning** (beta.4, `d7a07e844`,
  `internal/pluginitems/sync.go`): a repeated page, or more than 1,000 `/changes` pages or 10,000
  `/browse` pages, fails the sync. **Not used here**: the plugin publishes by `kinds.upsert` and serves
  no `/changes` or `/browse`.
- **The first start migrates the database one way** (`plugins` schema 14, `migrateDeclaredPublicIPGrants`);
  no migration touches plugin data. The test instance's data folder was copied before the swap
  (`~/.ether-test/romm/backups/pre-beta4`).

## In the pin since `460655c6b`

Read at v0.4.1 (`ddf83ae46`, released 2026-12-15; [ADR-0089](../adr/0089-adopt-ether-v0.4.1.md)).
**Overrides any older line it contradicts.** Paths are in Ether's repository; `file:line` is at
`ddf83ae46`. The release is 2,211 commits past beta.4, nearly all outside plugins (playback, Live TV,
PostgreSQL, Plex); what follows is what changed that the plugin calls or that calls it.

- **Settings are saved only once `/ether/configure` accepts them** (`9d73eabb5`; `Manager.Configure`,
  `internal/plugins/install.go:1453`, `deliverSettingsEdit` `:1554`). An edit is staged and delivered
  first; a reply that is not 2xx, or whose `errors` names any field (`configureResponse`, `:1593`),
  leaves the saved settings as they were and shows the errors on the fields. The delivered document
  carries **secrets in plain**, opened from their sealed form (`settingsForDelivery`, `:1408`), so
  `/ether/configure` can check a secret's shape. **Used**: `settingsErrors` refuses a RetroAchievements
  key that is not 32 letters and digits. Read in source; a refused edit was not tried on the test
  instance.
- **A settings field may declare `visibleWhen`** `{key, equals}` or `{key, in}` naming another field
  of the same form; the console hides the field while the value does not match and keeps its saved
  value (schema description; `lintFieldVisibility`, `internal/plugins/manifest.go:615`). **Used** on the
  three 1G1R choices. **Measured**: Ether serves the settings schema with them; the console's drawing
  was not looked at.
- **A guided-setup step may pair a device** (`pairing: {start, poll}`, two plugin routes under
  `/ether/v1/setup/<step>/`; `SetupPairing`, `internal/plugins/contract.go:1378`;
  `internal/plugins/setup_pairing.go`). `start` answers `{code, verificationUrl, expiresAt, handle,
  intervalSeconds?}`; Ether shows the code, a QR code of `verificationUrl` and "Scan the QR code or
  open the link and enter the code", and posts `poll` `{step, handle}` until it answers `paired`,
  `expired` or `failed` (`StartSetupPairing` `:73`, `PollSetupPairing` `:122`). It cannot be combined
  with a test, action, link or `appToken`. **Not used**: the code is the plugin's, while Grout and
  Argosy pair with codes Ether mints and a person approves; the frontend host calls are still only
  `streamURL`, `quickConnect.initiate/poll` and `exchangeCode`, none of which makes or approves a code
  (ether#1446, followed up 2026-12-15).
- **A plugin search answer may carry an NZB it built** (`238a00669`, ether#1309), kept in Ether's NZB
  vault. Not used here.
- **The manifest schema** gains `setup.steps[].pairing` and the `visibleWhen` note; re-vendored.
- **The first start migrates the database one way**; no migration touches plugin data. The test
  instance's data folder was copied before the swap (`~/.ether-test/romm/backups/before-ether-0.4.1`).

## In the pin since `ddf83ae46`

Read at v0.4.2-beta.8 (`8f573d029`, a pre-release tagged 2026-12-19;
[ADR-0106](../adr/0106-adopt-ether-v0.4.2-beta.8.md), a one-off exception to ADR-0087).
**Overrides any older line it contradicts.** Paths are in Ether's repository; `file:line` is at
`8f573d029`. The beta is 5,879 commits past v0.4.1, most of them outside plugins (upgrades in the
background, SQLite writes, Plex, Vela); what follows is what changed that the plugin calls or that
calls it. The manifest schema only gains optional fields (`schedule[].name`, `source.search.background`,
`permissions.tcp` and others), and `setup.steps[].pairing` becomes `{adapter}` or `{start, poll}`;
re-vendored.

- **`http.fetchToCache` takes one member of a remote ZIP** (ether#1618, from beta.7). With `member`
  (the exact stored name; Go's `zip.File.Name`, so a name whose bytes are not UTF-8 cannot be named),
  the host probes the last 22 bytes by range, refuses a server without byte ranges and a strong ETag or
  Last-Modified, reads the directory by range, finds the one entry of that name (two of the same name
  fail), and downloads only its compressed span, on `connections`, into a staged partial; a stored
  member is CRC-checked and committed, a deflated one inflated, CRC-checked and stored, and the result's
  digests are the member's, `status` 206 (`HTTPFetchToCache`, `internal/plugins/host_data.go:329-337`;
  `fetchCacheZIPMember`, `host_data_zip_fetch.go:103-187`). From a job or background call only
  (`ZIP member downloads require a job or background call`); no `Range` or `If-Range` header with it;
  the member must be an unencrypted stored or deflated file within the fetch, cache, archive-member
  and compression-ratio limits. **Used** by `BlobStore.fetch` with `member`, for an En-ROMs disc in a
  ZIP and for a file of a large indexed ZIP or a pack (`verifyZipMember`, `ranged-zip.ts`).
  Every range must come from the first range's final URL (`rangeSource`, `host_data_zip_fetch.go:51`;
  `host_data_ranges.go:343`), else `could not verify the file range`; archive.org changes mirror about
  once in fifteen requests, so `BlobStore.fetch` starts such a download again from one server
  ([#1882](https://github.com/braedonsaunders/ether/issues/1882), [78](78-zip-member-other-mirror.md);
  fixed in v0.4.2, and the second try is gone).
- **Until v0.4.2, Ether's ZIP readers supported only `store` (0) and `deflate` (8)** (verified 2026-12-21 at
  `8f573d029`): `internal/archive/zip.go:16-18` declares `ZIPMethodStore` (0) and `ZIPMethodDeflate`
  (8) as the only supported methods, and `internal/plugins/host_data.go:1141` refuses any member whose
  `Method` is neither (or encrypted). `zstd` (method 93) is named for error reporting (`zip.go:49`)
  but refused with `ErrUnsupported` (`archive: unsupported archive feature`). Seen live 2026-12-21 on
  `ef_tosec_backup_2024`, whose sampled ZIPs use method 93 (`zstd`), whereas `tosec-main` and
  `tosec-2025-03-13-update-pack-commodore-amiga` use method 8 (`deflate`).
- **A `container` member's declared digests are checked before a byte is served** (read 2026-12-20 at
  `8f573d029`; unchanged in substance since v0.3.18, re-read for ADR-0107). `openSource` reads the
  source's `sha1s`, `crc32s` and `size` (`digestsOf`, `internal/kindstream/kindstream.go:243`;
  `digest.go:58-100`) and hands them to `openContainer` (`kindstream.go:308-312`). The member is chosen
  by its exact stored name first (`selectArchiveMember`, `container.go:758`, `entry.RawName == wantName`;
  of two entries with that same stored name, the first, which the declared digests then judge), else by
  its normalised path, refusing a path two entries share (`:768-778`); a member of another size
  than the declared one is refused before it is read (`checkMemberSize`, `container.go:132`, `:175-183`;
  `checkSize`, `digest.go:189-197`). A stored member then goes through `applyDigests`
  (`container.go:172`): at or under the download limit (no `maxBytes`: the library cache quota) it is read
  whole into the cache and checked against every declared kind before it is served (`digest.go:448-490`);
  only above it does it stream behind a verifying reader (`:457`). A deflated member is extracted into
  the cache through `PutVerified`, which checks size and digests before the blob exists
  (`extractResolvedMember`, `container.go:293`, `:319`; `put`, `digest.go:256-265`). A mismatch is
  `ErrDigestMismatch` wrapped in `ErrPluginAnswer`: the open fails and Ether moves on. **Used** by a
  pack's member served at once (`intake/early-pack.ts`, ADR-0107), at most 8 MiB, so every byte
  is checked before one is served.
- **An explicit `Range` runs on `connections` and with `resume`** (from beta.7;
  `fetchCacheExplicitRange`, `host_data.go:339`, `host_data_bounded_ranges.go:69`). Not used: a member
  is fetched by `member`, and `readRange` reads headers through `http.fetch`.
- **A setup step may pair through the plugin's adapter** (ether#1446, from beta.7): `pairing:
  {adapter: "<key>"}`, naming a frontend adapter with pairing paths, or the earlier `{start, poll}`
  (`SetupPairing`, `internal/plugins/contract.go:1421`). Either cannot be combined with a test,
  `waitFor`, action, grant, `appToken` or link (`setup.go:137-160`), and a pairing step has no test
  (`TestSetupStep`, `setup.go:426`). For an adapter, the setup draws Connect apps' own panel: a viewer
  picker (the Owner first), the device's pending codes to approve and the one-time code button, then
  "Waiting for a device to connect" (`SetupAdapterPairing`, `web/src/pages/libraries/SetupWizard.tsx`);
  it posts `/pairing/complete` with the viewer, and the step passes once that viewer has a live,
  unrevoked pairing grant on `plugin:<id>:<adapter>` (`CompleteAdapterSetupPairing`,
  `setup_pairing.go:176`; `HasAdapterPairing`, `internal/identity/adapter_pairing.go:30`). **Used** by
  "Connect a device" (`pairing: {adapter: "romm"}`); the plugin's device test route is gone. Not yet
  seen in the console.
- **Executable file names are refused** (from beta.1). The kind resolver drops a source it reads as an
  executable before ranking, from saved winners and on open (`ErrNotMediaFile`;
  `executableKindSource`, `internal/plugins/adapters/kindresolver.go:4649`, at `:513`, `:988`, `:3246`,
  `:4118`). It judges the release `playableSourceRelease` (`kindresolver.go:4680`) builds, by
  `releaseparse.HasExecutableName` (`internal/releaseparse/nonvideo.go:45-51`): files by
  `releasename.IsExecutableFile` (`internal/releasename/executable.go:45`; `.exe .scr .bat .cmd .com
  .msi .lnk .vbs .js .jar .apk .ps1 .pif .hta`, volume and password tags after it allowed, `:12-15`),
  the title by `IsExecutable` (`:26`, where `.com`, `.js` and `.jar` count only after a media
  extension, `:35-37`). For a source other than `release` the title is the label and the file its
  path, else `container.member`, else its URL's path (`:4715-4738`). For a `release`
  (`releaseFromSource`, `:4579`) the title is the candidate's `title`, else the label (`:4392`, `:4451`,
  `:4589`); the files are `file` or `fileHint` (`:4686`), `file` else the candidate's `file`
  (`:4368-4372`), and, unless the MIME is `video/*`, the target's member: `fileHint` when a container
  comes with no `file`, else `container.member`, and `fileHint` with no container (`:4598-4633`). So a
  Minerva release whose named member is an `.exe` (a Windows set, a Redump PC disc) is refused. A
  `download` of a `blobRef` has no file name and passes. No opt-out. **Met** by `sources/executable.ts`,
  release members and candidates included: a play drops those sources and waits for the job's verified
  blob (ADR-0106, decision 5).
- **An update stops the plugin's jobs and re-runs interrupted schedules** (from beta.1). Running and
  queued jobs end `canceled` with code `stopped_for_plugin_update` and no failure event; a schedule
  whose call was in flight is made due right after the update (`stopActionJobs`,
  `internal/plugins/action_jobs.go:1068`; `requeueScheduledJobs`, `install.go:1088`); `startJob` answers
  busy while the runtime is replaced. So `maintain` resumes at once after an install.
- **A download through an adapter ticket is a play** (ether#1505, from beta.1): a plain GET of a ticket,
  a held download included, opens a playback session for Activity and History once bytes flow
  (`frontendadapter/media.go:221`; `internal/app/frontend_adapter_playback.go`). `frontend.streamURL`
  takes a `deviceName`, and `frontend.reportPlayback` exists on adapter routes (`host_kinds.go:1485,1520`).
  Not used yet.
- **Settings and secrets:** the console masks a saved secret, but `/ether/configure` still receives
  secrets in plain (`settingsForDelivery`, `install.go:1463`); saved settings a fresh runtime answers
  with `errors` are logged as refused (`manager.go:707-728`). Nothing changes here.
- **`schedule[].name`** labels a schedule's jobs; unnamed ones fall back to the plugin's label or route.
  Not used.
- **The first start migrates the database one way and finishes the rest in the background** ("the rest
  of this upgrade finishes in the background"; the Overview's Database line reads "Finishing update"
  meanwhile). The test instance's data folder was copied before the swap
  (`~/.ether-test/romm/backups/before-ether-0.4.2-beta.8`). **Measured** (2026-12-20, plugin 0.60.179
  as installed): healthy with its settings unchanged; heartbeat, platforms and games listed to a paired
  client; a Game Boy game's download redirected and answered 206.
- **The release's `checksums.txt` does not match its archives** (checked 2026-12-20): the
  `darwin_universal` and `linux_amd64` archives hash to GitHub's recorded asset digests
  (`1b7022f8…`, `3e406bb0…`), not to the file's lines (`6d0d8367…`, `8cf5fb3a…`), which was uploaded 50
  minutes later. `scripts/ether-check.sh` refuses the download, so the kit step of CI and local CI fails
  at this pin; the kit passes the package with the binary built from source.
- **What the owner's page and setup rely on** (read at the pin, 2026-12-25; the same at `0e9887a2e`).
  - A page answer's `nextRefreshSec`, beside `spec` and `data`, has the console ask again after that long, held to 5
    to 60 s (`web/src/viewspec/PluginView.tsx:203-207`). An action's reply that names a `job` shows its toast and stops
    there, so its `refresh` does nothing (`:264`): a page that starts a build must already be asking.
  - `ether.healthStrip` takes `items` of `{level, label, value}`, the level `ok`, `warn`, `error`, `off` or `unknown`;
    `warn` and `error` pulse (`internal/viewspec/widgets.go:106`, `web/src/viewspec/widgets.tsx:451`). A `page-header`
    takes `actions` (`internal/viewspec/blocks.go:21`), a column `align` (`:423`), a badge cell a `variant` and a text
    cell `numeric` and `suffix` from the row (`internal/viewspec/cells.go:42,69`). A link cell is a plain link, so a
    console page needs its `/ether` prefix.
  - `/ether/plugins/installed?plugin=<id>&tab=setup` opens the plugin's settings and `&setupStep=<key>` its guided setup
    at that step (`web/src/pages/plugins/InstalledPluginDrawer.tsx:118-142,454`).
  - A `label` beside `job` names the job in the console's list, for a schedule's reply too; without one the name is
    made from the route (`startJob`, `internal/plugins/action_jobs.go:700-720`).
  - The settings page's Test button draws `message` and never `details` (`PluginSetup.tsx`).
  - A media kind's `label` is drawn as the name of its content ("<label>: 95,076",
    `web/src/pages/settings/ContentIntegrations.tsx:440`), so it says what the items are.

## In the pin since `8f573d029`

Read at v0.4.2 (`651eb9587`, released 2026-12-27; [ADR-0122](../adr/0122-adopt-ether-v0.4.2.md)).
**Overrides any older line it contradicts.** `file:line` is at that commit.

- **A name can be read as 3D video, and that copy is left out of a play.** `releaseparse.StereoName`
  (`internal/releaseparse/stereo.go`) finds a 3D tag in the source's label or file name: "3D", "TAB" and
  others after a year count, so games by Tab Books or 3D Realms do. `kindAutoSource`
  (`internal/plugins/adapters/kindresolver.go:4860`) then drops the source unless the resolve reply, or the
  item, says `allowStereo`, which lets it through whatever the client, unless the viewer's 3D mode is off.
  **Used**: every reply says it (`wireReply`, `routes/kinds.ts`). The flag is kept with the saved list of
  copies (`plugin_resolutions`), so a list saved without it is refused until it expires, 15 minutes at
  most. **Measured** 2026-12-27: a streamed Amiga game named so answered 409 before and 200 at its listed
  size after.
- **`zstd` ZIP members (method 93) are read everywhere** (ether#1766): `ZIPMethodSupported`,
  `internal/archive/zip.go:349`.
- **A range from another mirror is accepted** when both carry the same strong ETag and the length agrees
  (ether#1882; `matchesFetchCacheRangeSource`, `internal/plugins/host_data_ranges.go:69`). Two weak or
  missing ETags still fail with `could not verify the file range`.
- **A plugin's jobs leave one connection a host free** and never queue ahead of a viewer
  (`internal/plugins/host_fetch_many.go`, `acquireKey`): of the six a host allows, a job's downloads get
  five. `connections: 6` stays right: the sixth part waits for one of the five.
- **Idle instances are closed.** One unused for 10 minutes is closed, the first apart; one that has grown by
  16 MiB is replaced at most every 6 hours, its replacement given `/ether/configure` first
  (`internal/plugins/wasm/wasm.go:910`). What an instance keeps in memory, such as a read index, goes with it.
- **Added and not used:** `frontend.artURL`, an item's `hidden` and `allowStereo`, `metadataOnly` kinds,
  `presence` and `facetValues` fields, a source's `subtitles`, `pendingOutboxPlugins`. `HostedAPIVersion` is
  3 (`internal/plugins/contract.go:38`); hosted plugins need declare nothing.
- **Unchanged:** the executable rule (`kindresolver.go:4855`, before `:4649`), the size of an upsert's
  transactions (ether#2032), and a setup step's links to other sites, which open in the same tab (ether#2034).
- **The first start** took 6 s on the test instance's data and finished its database update in the
  background a minute later. It keeps a copy of the database from before, `ether.db.pre-migrate.bak`.
- **The release's `checksums.txt` matches its files.**
