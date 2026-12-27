# Known issues

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Measured against a real Ether v0.3.11 instance, not inferred. Each entry says what was
observed, what it cost, and what fixed it or would fix it.

## What a first install does, and what it cost to get there

Four things were wrong on a real install. Every one of them passed the whole unit suite and only
appeared on the one runtime the plugin ships to, so each is recorded with the measurement.

### 1. The scheduled ingest read every file as empty — fixed in 0.6.0

Observed:

```
POST /ether/maintain  200  12035 ms
{"ok":true,"progress":"ingested 0 of 73 platforms; 0 published, 73 pending;
 skipped 24 with no pinned source, 49 deferred for time, 2 waiting to retry;
 64dd: failed (the dump has no readable ROM records (21 unreadable of 21 members));
 acpc: failed (the file is empty); amiga: failed (the file is empty); ... 17 more"}
```

Both messages are the same defect. The QuickJS prelude does not hand the guest a `Uint8Array`:
`cache.open`, `cache.read` and `archive.open` answer `{bodyBase64, size}`. The code read
`.length` from that object, which is `undefined`, so a text source looked like zero chunks
("the file is empty") and a Hasheous member threw inside `Uint8Array.set` and was counted as
unreadable.

`toBytes` in `hosted/src/sources/bytes.ts` normalises all three boundaries, and `decodeChunks`
now refuses a zero-byte answer for a blob the host said had a size, so this failure names itself
instead of blaming the source.

**Why no test caught it:** Node provides a real `Uint8Array` where the guest provides that
envelope. `hosted/test/hostenvelope.test.ts` gives the `Host` the guest's shape, so the boundary
is covered without Ether. A parity test at a runtime boundary is worth more than more unit tests
inside it.

### 2. The heartbeat was killed mid-download — fixed in 0.8.0

```
POST /ether/maintain  30003 ms  wasm: timeout: call exceeded its deadline
```

`Manager.Call` gives an unlisted route 30 s and promotes `/ether/job/` to the plugin's granted
runtime deadline — `2h` here. A Hasheous dump is 28 MB and 5,760 members, and `archive.open`
reads one member per host call, so a single unit ran past 30 s and the tick was lost with no
answer at all.

The fix came from that promotion: a scheduled call goes through the same `Call`, so the schedule
now points at `/ether/job/maintain`, where `MAINTAIN_JOB_BUDGET_MS` caps the work at four minutes
of the two hours available. `maintain` also costs a unit by its shape (`heavy` for a pinned
`zip`) and declines to start one it cannot finish.

### 3. The bundle staleness gate could not fail — fixed in 0.8.0

`esbuild` writes `outfile` as part of building, so `scripts/build.mjs --check` compared the
artifact against the copy it had just written. It reported "current" for every possible edit, and
it also rebuilt `dist/plugin.js` during `npm run check` — which is why a tree that had never been
built looked clean afterwards. `write: false` plus `outputFiles[0].text` fixes it, and
`hosted/test/buildgate.test.ts` runs the real script to prove the check is read-only and that it
fails on a changed string.

### 4. The setup step cannot do network work — measured twice, so it does none

A required setup step that times out hides the plugin's library behind `SetupBlockers`, with no
explanation and no way to proceed. `Manager.TestSetupStep` wraps the call in
`context.WithTimeout(ctx, 20*time.Second)`, set explicitly, so the promoted-deadline rule never
applies and a hosted guest cannot leave a goroutine behind.

Tried on the real install, at two sizes:

| Budget | Result |
| --- | --- |
| `MAINTAIN_BUDGET_MS` — 18 s of the build | `The plugin did not answer` |
| `SETUP_BUDGET_MS` — 12 s, with heavy units declined | `The plugin did not answer` |

A budget decides *which* unit starts, not how long one `fetchToCache` takes. So the step reads the
index and answers in about a millisecond, and `/ether/job/maintain` does the work on its own
deadline with no button and no decision.

**What that costs the operator:** the first sources land within 15 minutes of adding the add-on
rather than during setup. That is the honest limit of a 20 s call: "no decisions required" holds,
"finished before the wizard closes" does not, and cannot while the cap is 20 s.

### 5. Item ids used a colon, which the host forbids — fixed in 0.15.0

The 0.14.0 heartbeat ingested 21 platforms and published nothing:

```
amiga: publish failed (plugins: kind item "platform:amiga":
       id must start with a letter or digit and use letters, digits, dot, dash,
       underscore or tilde, at most 128 characters)
```

`internal/plugins/host_kinds.go` validates `^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$` (spec §2.2, "no
`:` or `/`"). Every id this plugin built used a colon: `platform:gb`, `game:gb:1752639789`. The
colon lived in **three** places — the two id helpers and `Publisher.containerId`, which duplicated
the format instead of calling the helper — and all three agreed with each other and with every
test, so nothing caught it.

The separator is a dot, `containerId` delegates to `platformItemId`, and `test/items.test.ts`
validates every id against Ether's real regex instead of against our own format.

### 6. Publishing went one platform at a time in only two batches' worth of budget — measured, not a defect

The first three heartbeats after the fixes above, all on a real instance:

| Version | Time | Ingested | Published |
| --- | --- | --- | --- |
| 0.13.0 | 255 s | 2 platforms | 0 |
| 0.14.0 (id buckets) | 256 s | 21 | 0 |
| 0.15.0 (id separator) | 291 s | 13 more (34 total) | 13 |

**The library is filling.** `plugin_items` reached 12,211 rows with ids like `platform.genesis`
and `platform.n64`, and the report reads:

> ingested 34 of 73 platforms; 13 published, 39 pending; skipped 24 with no pinned source,
> 81 deferred for time

No failure line at all, which is what a healthy tick looks like.

## Blocked upstream: the adapter cannot mount

The plugin is healthy, the library fills (19,903 items / 40 platforms, browsable in Ether's own
console), and **no external client can reach it**. Ether's Apps page lists the adapter, switches it
on, and reports:

```
RomM API   On
frontendadapter: none_lan adapter needs a LAN viewer resolver
```

`internal/app/frontend_runtime.go:262` supplies a LAN viewer resolver only for the built-in DLNA
frontend (`if id == "dlna"`), and `frontendadapter.Mount` refuses any `none_lan` adapter without
one. The three auth modes are `ether_token`, `basic` and `none_lan`; the first two resolve the
credential through Ether's identity surface *before* the plugin runs, so they gate even
`POST /api/client-tokens/exchange` — the route a RomM client must reach to get its own token. Only
`none_lan` works for a RomM client, and it is the mode a plugin cannot have.

No manifest value fixes this, so it is recorded in
[upstream/contract.md](upstream-contract-history.md) with the exact lines and the one-line change Ether
would need. This is the only item that stops Grout connecting; everything below it is polish by
comparison.

## Open

### Nine r-Roms sets point at archive.org items that are dark

Every emitted set was requested on 2026-11-15: all 233 archive.org items and all 77 minerva paths.

**Minerva: 4 of 77 answered 404, and all four are fixed.** The megathread is a human-edited page,
so a directory renamed upstream leaves the link behind:

| Emitted | Real directory |
| --- | --- |
| `No-Intro/Atari - 2600/` | `No-Intro/Atari - Atari 2600/` |
| `No-Intro/Atari - 5200/` | `No-Intro/Atari - Atari 5200/` |
| `No-Intro/Atari - 7800/` | `No-Intro/Atari - Atari 7800 (BIN)/` |
| `Redump/Sony - PlayStation PorTable/` | dropped — the page also links the real path |

`hosted/scripts/emit_community.py` now carries a `MINERVA_RENAMES` table, because that script owns
the generated file and regenerating undoes a hand edit. 76 sets, none unreachable.

**archive.org: 9 items return no files because the source took them down.** `PS3_EXAMPLE_PART_7`,
`rvz-gc-{asia,europe,usa}-example`, `PSP-DLC-example`, `chd_segacd_example` and three others report
`"is_dark": true`, which is archive.org's way of saying the item is unavailable to the public. The
provider treats the empty file list as an empty set, which is the correct answer — there is nothing
to fetch. Nothing in this repository can fix it; the sets would have to be re-pointed at a mirror.

The other ceilings in the same sweep, for context:

```
files listed        99,968 across reachable archive.org items
files indexed       72,132 (72%)
unreadable format   4,037 (7z 3,878, rar 1, other 158)
minerva rows        38,632 across reachable listings (0 without a magnet)
```

The 7% in `7z`/`rar` is the guest's missing inflater: those archives are indexed and counted but
unreadable ([hosted-runtime.md](hosted-runtime.md)).

### The 500 and the "wrong error shape" were one bug, and it was ours

Two things were recorded here as separate, unexplained problems. They are the same defect, and the
earlier diagnosis of it was wrong.

`internal/plugins/kit/check.go` requires SPEC §5.1.2's `{"error":{"code","message"}}` on any
`/ether/…` response of 400 or above, and reports a violation as:

```
/ether/view/catalogue
error response must use shape {"error":{"code":"...","message":"..."}}
```

That message reads like *"your page document is malformed"*, so an afternoon went into
`viewspec.ValidatePlugin`. **The document was fine.** Running Ether's own validator against it:

```
$ go run ./tmp_vcheck /tmp/page.json
{ "OK": true, "Errors": null }
```

The route had *thrown*, and the defect was the envelope:

- the generic `catch` returned `error(500, detail)` — RomM's `{detail}` shape — for **every** route,
  including `/ether/…`;
- and because `try { … return roms(ctx) }` returns a promise without awaiting it, the catch never
  saw an async rejection at all. Measured by making `kv.get` throw: `/api/roms` escaped `dispatch`
  entirely, so the caller got an unhandled rejection rather than an error response.

Both are fixed: the catch splits on the route prefix like the 404 path already did, and the route
body is one awaited expression so the catch can see it. `hosted/test/envelope.test.ts` asserts both
halves — `/ether/…` gets `{error:{code,message}}`, `/api/…` keeps `{detail}`.

What that probably also explains: the report of `/ether/action/build` answering 200 and the caller
getting 500. A throw anywhere in that path produced a RomM-shaped 500, which Ether's conformance
check then rejected with the sentence above. The action route itself is verified to answer a correct
108-byte `{job, toast, refresh}` object.

### The owner page

`/ether/view/catalogue` serves the four action buttons (build, index, prefetch, metadata) and its
document passes Ether's real validator. It is now declared:

```json
"pages": [{ "key": "catalogue", "label": "Game catalogue", "route": "/ether/view/catalogue" }]
```

The earlier claim — that it could not be declared because the document failed
`viewspec.ValidatePlugin` — was wrong, and the retraction is the entry above. `hosted/src/page.ts`
mirrors only part of the validator, which is why it was blamed; the actual defect was the 500
envelope, and the correct check is to run Ether's own validator rather than reason about the mirror.

### Declaring the page exposed four rules nothing local checks

The document validated, and the page still failed. Each of these was found by using it:

| Symptom | Cause | Fix |
| --- | --- | --- |
| `502 invalid_view` | response body was a JSON **string**, not an object | `pageResponse()` returns the object |
| `unexpected literal` | user-visible strings were literals | `$t:key` plus `ether.strings.en` |
| `cannot read property 'length' of null` | `kv.list` returns `null` when a prefix is empty | wrapped at `etherHost()` |
| `invalid plugin action result` | action body stringified, same as the view | `forEther()` converts for the three parsed routes |
| `cannot unmarshal string … into struct` | job body stringified | same `PARSED_BY_ETHER` list |

The conformance kit is the lenient half: `unwrapResponseBytes` accepts a JSON string, so every local
test passes. Three runtime consumers — `handleView`, `saveActionProposal` and the action-job runner —
unmarshal strictly. A string body is therefore invisible until it is used.

### A declared capability with no route answers 502, not 404

The manifest declares `mediaKinds[0].match.thresholdDefault`, which is what makes Ether's
library show a **Match** control. Ether POSTs `/ether/v1/kinds/{kind}/match` with the item
and the candidate releases its indexers found, and expects
`{matches:[{candidateRef, score}]}`. The route did not exist, so the control answered
**502** — measured on a real library, `route=/ether/v1/kinds/platform/match status=404` in
`plugins_calls` producing a 502 at the browser.

It is the same class of defect as declaring a page with no handler, and the lesson is the
same: **a manifest declaration is a promise the runtime will exercise**, and nothing local
checks that the promise is kept. Fixed by implementing the route, which scores each
candidate with the same `nameSimilarity` the unverified resolve tier uses.

Two things worth knowing beyond the fix:

- **The kind key is `platform`, not `game`.** The flattening removed the `platform` *level*
  but kept the kind *key*, because `ValidateMediaKindsUpgrade` is additive only and changing
  a key would have forced a reinstall. So Ether calls `/ether/v1/kinds/platform/…` while the
  only level is `game`. Anything keyed on the kind must use `platform`.
- **An empty candidate list is the normal case here.** Ether's indexers are for video
  releases; for an Amstrad CPC game they return nothing. `{matches:[]}` is the honest answer
  and must not be an error.

### The plugin filled its own storage and wedged

Found on a real install: three consecutive scheduled ticks failed with

```
host_error: plugins: storage quota exceeded
```

Ether gives a plugin **50 MiB of KV** (`KVQuotaBytes`, `internal/plugins/store.go`), and the
usage check is a live `SELECT SUM(size) … WHERE plugin=?`. We were at **49 MB**, for two
reasons that compounded:

| Cause | Measured |
| --- | --- |
| A 600-member dump slice was written as **one value** | 5.6 MB |
| The part-read 3DS dump held 12 such chunks | **18 MB** |

The second is the fatal one. A dump read in slices holds every signature it has collected
until the *last* slice assembles them, so a dump that cannot finish never gives the space back
— and once the quota is full **every write fails, including the writes that would have cleared
it**. The plugin had no way out.

Three fixes, each measured rather than assumed:

- **Size-bounded chunks** (256 KiB pieces) instead of one value per slice.
- **`md5` and `sha256` are no longer stored.** Nothing reads them back; they nearly doubled
  every record.
- **A 12 MB per-platform budget** for a dump's signatures, with the refusal naming the limit,
  and a refused write discarding the partial read.

**And one recovery rule that took a second attempt to get right.** The first version of the
cleanup trusted a `chunkBytes` field on the cursor — which the wedged cursor did not have,
because it was written by an older build. It read as zero and cleared nothing, so the fix
deployed and the install stayed broken. The working rule is: **a cursor that cannot be measured
cannot be trusted.** Clearing one costs a re-read, not a game.

Verified live after clearing by hand: 49 MB → 30 MB, and the key count then *grew* again from
1562 to 1565, which is the proof that writes succeed rather than merely that reads do.

The lesson worth keeping: a bounded resource that is consumed per *step* of a resumable
operation needs a budget that is checked against the resource, not against the step. We had a
per-call budget and no per-platform one.

### There is no install-time hook

Searched the pinned tag for `onInstall`, `postInstall` and any install callback: none exist. The
host-initiated calls a plugin can receive are the health check (≥15 s, default 1 min), the schedule
(≥15 min, first run a full period out) and the setup test (**20 s**, and its answer is unmarshalled
into `SetupTestResult{OK, Detail}` so it cannot return a job). Nothing fires at install.

That makes the 15-minute schedule the only button-free path to a populated catalogue, which is what
[`setup.md`](setup.md) now states with the code that proves the first-run delay.

### A kind change cannot be applied by reinstalling the same version

`ValidateMediaKindsUpgrade` accepts additions only; a level cannot be removed or reordered. The
flattening from `platform → game` to a single `game` level therefore needed the plugin **removed**
before reinstalling — an upgrade in place is refused. `InstallOptions.ReplaceLibraries` exists to
allow it but no console HTTP handler sets it, so there is no supported way to do it from the API.

## Worth knowing

### A plugin update needs a version bump

`POST /{id}/update` only applies when the manifest's `version` is greater than the installed one;
"Check for updates" alone re-fetches and reports "vX is available" without replacing files. An
install that keeps running yesterday's bundle after a re-fetch looks identical to a bug in the new
code — which is exactly how an hour was lost here. Always bump `version` when testing a change
inside a running Ether.

### A schedule that appears to do nothing may be in the wrong object

This one wasted an hour, and the lesson is that the wrong diagnosis is worse than none.

`manifest.json` was changed to heartbeat `/ether/job/maintain` instead of `/ether/maintain`. The
running instance kept POSTing `/ether/maintain` and timing out at 30,003 ms, tick after tick, so
the conclusion drawn was "a changed schedule takes about half an hour to take effect, because the
next-run map is keyed by `pluginID|call` and a new route registers one pass and fires one interval
later". Plausible, consistent with `internal/plugins/events.go`, and **wrong**.

Ether reads `ether.schedule`. The edit had gone into a top-level `schedule` key, which is not in
the schema and which Ether never looks at. Nothing had changed, so nothing took effect, at any
latency. The instance was running exactly the manifest it had been given.

`test/manifest.test.ts` now asserts the schedule is under `ether` and names the job route, because
this is a defect class no Go code and no TypeScript check can see: the plugin is healthy, the
bundle is current, and it does nothing.

### Read the outcome from the database, not the log

Ether discards the result of a scheduled call (`_, _ = m.Call(...)` in
`internal/plugins/events.go`), so a failing tick leaves no error anywhere unless the route logs
it. Ask the database what actually happened:

```
sqlite3 /tmp/ether-data/ether.db \
  "select route, datetime(created,'unixepoch'), status, ms, error, substr(response,1,200)
     from plugins_calls order by id desc limit 10;"
sqlite3 /tmp/ether-data/ether.db "select count(*) from plugin_items;"
```
