# Maintenance slices that overrun and starve imports (2026-12-05)

*Investigation on the test instance at 0.60.34, Ether pinned to `d4e67b45d`. Read-only: nothing was
installed, and the test Ether's KV and blobs were only read. The fix described here is a
recommendation; the branch also holds a prototype of its first part, marked as such.*

## What was seen

On 2026-12-05 the disk filled at about 12:35. 67 of 73 platforms' index blobs were evicted and marked
lost, and their re-imports failed with ENOSPC. Space came back, and the owner's Build re-imported
platforms (cancelled by an install at 14:38, restarted about 14:50). Meanwhile maintenance's 20 s
slices ran 20–27 s, with outliers of 50–245 s, and its own import phases got no time:

| From the plugin log (`db.sh logs`) | |
| --- | --- |
| 14:58–15:03, every slice | `cover maps 10.4–13.4 s`, then `media maps 7.8–8.6 s` or `aliases 7.6–8.3 s`; slices 20–23 s |
| Same slices' summaries | `55 pending`, `57 deferred for time`, smart collections due rising 12 → 40 over the hour, none built |
| Overruns in the `build` phase | 53 s (14:57:47), 55 s (15:10:10), 49 s (15:12:38), 54 s (15:15:41), 38 s (15:16:40) |
| Publish lines from the same hour | Amiga `25 of 41362 items, this call 244.1 s (games 24.4 s, 1g1r 215.7 s)`; NDS `84.5 s (1g1r 77.1 s)`; GBA `40.8 s (1g1r 18.3 s)`; GameCube `23.2 s (1g1r 17.9 s)` |
| First dump slice after a restart | NES `500 members in 43139 ms (read 845, parse 31118, store 11175)` |
| KV, 15:15 | 27 platforms `failed` (ENOSPC) **and** `idx:v1:<slug>:lost`; Amiga's cover map in 16 parts (≈3,670 games a slice), its media map in 7 (≈8,400 titles a slice) |

The plugin log and the call log each keep only their newest 200 rows: at 15:10 the oldest log row was
14:54. The 14:27:55 `build 142.8 s` and 14:36:31 `cover maps 84.9 s` lines named in the brief had
already gone, and Ether's own log (`db.sh ether`) records no plugin timings.

## Where a map piece spends its time

### How it was measured

`hosted/scripts/maintain_bench.ts` loads the test instance's KV (`sqlite3 -readonly`) into a
`MemoryHost`, reads blobs from its blob directory, runs each step of the cover map, media map and
alias phases (the real `buildCoverMapPiece`, `buildMediaMapPiece`, `IndexStore`, `Listings`,
`LaunchBox` code, in `maintain_bench_steps.ts`), counts host calls and bytes, and with `--record`
writes every KV value and blob range the steps read. `maintain_bench_guest.ts`, bundled with esbuild,
replays that recording **inside Ether's own QuickJS**: a small Go program on `third_party/qjs` at the
pin, with Ether's native `TextDecoder` and `__ether_b64_decode` copied from
`internal/plugins/wasm/js.go` (kept outside the repository, under the worktree's `.scratch/qjsbench`;
it only reads the Ether source). Each KV answer and write argument crosses as JSON, as Ether's does;
the cost of a real host call (wazero, SQLite, the cache's file read) is not in the guest figures.

Node runs this code 65–120 times faster than the guest, so only the guest's figures are used.

### Guest figures, Amiga (58,771 games, 3,339-file listing), this Mac

| Step | ms |
| --- | --- |
| Cover: `matcherFor`, cold (KV listing + `new Matcher`) | 974–1,052 |
| Cover: `matcherFor`, cold, NES (786 KB listing) | 6,507 |
| Cover: `store.games(offset, 1000)` | 155–190 |
| … of which the read and UTF-8 decode | 9 |
| … of which `unpackGames` | 165–178 |
| Cover: `resolveArtwork` × 1,000 | 718–779 |
| Cover: `JSON.stringify` of a 1,000-game piece (55 KB) | 2 |
| Cover: `buildCoverMapPiece`, 4,000 games, one call | 4,959–5,260 (≈1.0 s matcher + 0.98 ms a game) |
| Media: `store.searchTitles` (read + split 58,771 lines) | 712–788 |
| Media: `store.searchTitles` again (text memoised, split again) | 518–565 |
| Media: `mediaTable`, cold | 284–306 |
| Media: `databaseIds` × 500, cold / warm | 329–349 / 106–110 |
| Media: `buildMediaMapPiece`, 4,000 titles, one call | 993–1,028 (≈0.25 ms a title) |
| Aliases: `alternateNames`, cold; `reverseFor` | 647–687; 151–161 |
| Aliases: `databaseIds` + `aliasLinesFor` × 500 | 145–149 |
| Publish plan: `store.games`, all 58,771 | 8,747 |
| Publish plan: `oneGameOneRom`, 14,692 / 58,771 games | 16,496 / 63,115 (linear) |

Host calls a 1,000-game cover piece makes: two `kv.get` (the platform's 8 KB meta, `added:v1`) and one
`cache.read` of ≈290 KB; a slice adds three `kv.get` (the 106 KB listing among them), one `cache.put`
(≈55 KB a 1,000 games) and one `kv.put`. They are not where the time goes: the guest's compute alone,
scaled by the factor below, accounts for the live slices.

**The live/guest factor is about 3.** The Amiga publish line above gives two direct pairs: the plan's
read, 24.4 s live against 8.7 s in the guest (2.8×), and its 1G1R, 215.7 s against 63.1 s (3.4×). A
live cover slice of ≈3,670 games in ≈12.5 s against a modelled 1.0 s + 3,670 × 0.98 ms = 4.6 s gives
2.7×. What makes up the factor (host calls, the Build's job running at the same time, CPU) was not
separated. A heap held alive (1,000,000 small objects) slowed the steps by under 5%, except one step
that a cycle collection landed in (518 → 1,323 ms): the garbage collector adds spikes, not the factor.

### So, per piece

- **Resolving is three quarters of a cover piece; decoding games the rest.** Matching is not cheap in
  the guest: `resolveArtwork` is 0.72–0.78 ms a game here, 13 µs under Node (the brief's 14 ms per
  1,000 was a Node figure).
- **The setup is paid in nearly every slice.** Ether hands a call the pool instance idle longest
  (ADR-0035), so consecutive slices land on different instances and the module memos (matcher,
  search lines, image table, LaunchBox index, alias table) are usually cold. Live that is about 3 s
  for Amiga's matcher, about 18 s for NES's, and about 4 s of media-map setup.
- `searchTitles` splits 58,771 lines on every call, memo or not, and the media and alias phases each
  call it: 0.5–0.8 s in the guest, twice a slice.

## Root causes, ranked

### 1. The scheduler lets the map phases take the whole slice, and more

Cover maps, media maps and aliases each have their own `share: 1/2` and their own guaranteed first
piece (`pieceStopAt` floors the stop at the phase's estimate: 8, 6 and 6 s). `canStart` ignores the
reserve (`maintain-schedule.ts`), so a second map phase starts with 6–8 s left; its floor then
overrides the reserve, and the last piece runs whole past the stop time. With two map phases due on a
large platform:

- cover maps: stop at 20 − 0.8 (setup) − 10 (publish window and tail) ≈ 9 s, plus setup inside the
  window and the last 1,000-game piece (≈2.6 s live) past it: **11–13 s**;
- media maps: 7–8 s left ≥ 6 s, so it starts; its stop is floored at 6 s from after its title list
  (≈2 s live): **≈8.5 s**;
- then `publish` (needs 10 s), `build`, `import`, `re-import`, `check` (6 s each), set indexes,
  Minerva, series, extras, smart collections: **all deferred**.

`test/maintain-overrun.test.ts` reproduces it on the real `runPhases` with the live costs: 11.3 s and
8.6 s, 20.7 s with the setup, and the import never starts.

**Not a regression.** The 0.60.26 refactor (`040044c`) reproduced the hand-written arithmetic
exactly: before it, `stopAt = now + max(ESTIMATE, min(remaining − PUBLISH_WINDOW − PUBLISH_TAIL,
budget/2))` and `canStart = remaining ≥ estimate` (`040044c^:hosted/src/intake/maintain.ts`, lines
802–893). The rule dates from `564a4f7` (2026-11-22, cover maps and aliases in pieces) and `f035390`
(2026-11-23, media maps "as cover maps"). Each guarantee was right alone; three of them sum to more
than a slice. It shows only when two or more map kinds are due on a large platform at once, which is
what a mass re-import makes: a new index `builtAt` makes all three maps of every platform stale.

### 2. A lost platform whose restore failed leaves the restore phase

Phase 0 restores lost platforms first (ADR-0028), but through `reimportWork`, which answers only for
an `ingested` platform. A restore that failed (ENOSPC) leaves the platform `failed`, so after its hour
it is `importWork`'s, in the import phase after the maps: the phase cause 1 starves. 27 platforms
were in exactly this state at 15:15. A lost platform is unlisted everywhere, and while any is lost
Argosy removes nothing from the delete list for any platform (ADR-0073), so this is the costliest
work to leave waiting.

### 3. Steps no stop time bounds

- **Map setup**, before a piece checks its clock: the matcher (up to 6.5 s guest, ≈18 s live for NES,
  more under contention), the title split, the tables. Cold on most slices (above).
- **The publish plan**: every game read and 1G1R over the whole platform, in one call, whenever a
  platform's generation moves (`Publisher.publish`): Amiga 72 s guest, 240 s live; NDS 77 s live.
  Every re-imported platform pays it once, in whichever call publishes it first: the Build's job, or
  maintenance's `restore`, `build`, `import`, `re-import` or `check` phase through `surface`.
- **A dump's first slice after a restart** is sized by `FIRST_SLICE_MS_PER_MEMBER` (20 ms), since a
  re-read forgets the measured cost: NES then reads 500 members at 86 ms each, 43 s.
- **A dump's conversion** runs against the call's own deadline, not the slice's (ADR-0017, "a slice is
  not a deadline"). By design.

These are what the 38–55 s `build` slices are made of, and the Amiga plan alone explains a 244 s call.

### 4. Everything runs about three times slower during a Build

Measured above, and the brief's dump batches went from 2.7 s to 17 s while two jobs ran. Not the
plugin's to fix, but every estimate in milliseconds (`COVER_MAP_ESTIMATE_MS`, `PUBLISH_WINDOW_MS`, …)
is then a third of the truth, which is why stop times that only ever check *before* a step are not
enough.

## The two outliers

**`cover maps 84.9 s` (14:36:31) and `build 142.8 s` (14:27:55) cannot be attributed now**: their
log rows were gone before this investigation began, and nothing else records per-step times. What the
code allows, consistent with the figures above:

- **Cover maps, 84.9 s.** The phase moves on to another stale platform while it is under its share and
  8 s of the slice remain, and each platform pays its own cold matcher before any stop check. One
  large listing's matcher (NES: 6.5 s guest, 18 s at 3×, about 40 s at the 6× the dump batches
  showed) plus the guaranteed 8 s window and its last piece reaches 60–85 s. Not the cause then, but
  coming: `buildCoverMapPiece`'s `Listings` has no deadline, and the oldest stored listing passes its
  7-day TTL at about 00:20 on 2026-12-06, after which a piece may fetch a listing from GitHub
  inside the slice.
- **Build, 142.8 s.** It coincided with Atari ST's dump read and publish (`14.6 s, prepare 12.1 s`,
  covers 11.8 s: a cold matcher and resolving, because its cover map was stale). The other ≈125 s is
  a first dump slice sized by the 20 ms guess, the conversion, the plan's 1G1R, or another platform
  the `build` loop started while 6 s remained; which one, the log no longer says.

**Instrumentation that would decide it** (recommended below): the overrun line naming, per phase,
the platform and its steps (setup, read, resolve, write; dump slice, conversion, `writePlatform`,
publish), and the overrun lines kept beyond the log's 200 rows.

## What else is starved

From the same summaries: publishing (it runs only once the maps are done; 15:04–15:09 it published
Amiga, 25 items to 4,000 a slice), the Build helper, imports, re-imports, the daily source checks, set
indexes (except the alternate early-index ticks), Minerva warming, series and extras (they also need
no index due), smart collections (12 → 40 due, none built) and the model's collections (they also wait
for publishing). Clone lists are not: they have no time check.

## Priorities

- **A lost platform comes first, whatever its import state.** ADR-0028 already decided it; cause 2 is
  a gap in carrying it out, not a new decision.
- **A missing platform against slow searches.** ADR-0035 put maps before publishing because a
  cover-source sweep left no map built for an hour while searches failed at 30 s. A stale map is not
  read at all, so until a platform's maps are rebuilt its searches pay the matcher on the viewer's
  clock. A pending platform lists nothing. Neither should wait for the other indefinitely: the
  recommendation alternates them while both are due, as the early index already alternates with
  publishing.
- **The maps' half is for all maps together.** This amends ADR-0035's "at least one map, then more
  while under half the slice", which its addendum and ADR-0036 copied "as cover maps" to two more
  phases without adding the guarantees up. The evidence is cause 1.

## Recommended fix

**Done in 0.60.35:** steps 1–4 and the overrun line's platform names (part of step 6), with the
family and reserve rules tested in `test/maintain-schedule.test.ts` and ADR-0035 amended. **Step 7,
0.60.36–0.60.38:** the listing fetch bounded by the caller's stop time, and cover maps kept through the
weekly re-fetch (found while doing it: every map went stale each week); a dump's re-read sized by its
last measured cost; the plan's 1G1R in pieces. Still open: step 5, keeping overrun lines beyond the
log's 200 rows, and memoising a map's search lines.

### 1. Maps as one family (prototyped)

`Phase.family`: phases of one family share one `share`, counted from the first of them to start, and
only the family's first piece in a slice is guaranteed its minimum; after that a family phase starts
only when the family's share still holds its estimate. Cover maps, media maps and aliases are the
family.

- *Slows:* map building when other work is due: at most ≈10 s a slice for all three, so a mass
  re-import's maps take about twice as many slices. Estimated for the whole catalogue (≈110,000 games
  at ≈2.6 ms cover and ≈0.65 ms media, live): ≈50–60 slices, roughly 20 minutes of continuous job
  time; searches pay the matcher on stale platforms for that long.
- *Keeps:* ADR-0036's "did work": a map phase that advanced still answers true, so the job goes on.
- *Tests:* `maintain-schedule.test.ts` (share, `overShare`, `pieceStopAt` and its minimum, unchanged
  and passing), new family tests there, `maintain-overrun.test.ts`, `cover-map.test.ts`.

### 2. `canStart` keeps the reserve (prototyped)

`canStart(est)` is `remaining − reserve ≥ est`. For that not to cost every earlier phase 8 s when there
is nothing to publish, a hold may be a function, and publishing holds its window only while a platform
is due to publish. The tail the publish and smart-collection phases added by hand comes out.

- *Changes:* every phase now needs its estimate plus the tail (2 s) to start; before publishing, plus
  the publish window when one is due. One test changed for it: `maintain.test.ts`, "stops between units
  when the budget runs out", whose 6 s budget becomes 8 s.
- *Keeps:* the model's gate (ADR-0036 amendment: started with 16 s left, allowed the tail) reads
  `remaining()` as before; without that, "asks the model once in a default slice…" fails.
- *Slows:* late, optional phases (r-Roms repair 8 s, series 8 s, Minerva 8 s, extras 12 s) start 2 s
  less often; they run only in slack slices anyway.

### 3. A piece starts only if it would end in time (prototyped)

Cover, media and alias pieces stop when the last piece's measured time would cross the stop time
(the first piece always runs). Removes the last-piece overrun (≈2.6 s live for a cover piece). With
1 and 2, the reproduction's slice is 15.5 s: cover maps 8.7 s, media maps waiting for a later slice,
the import run.

### 4. Lost platforms stay first (prototyped)

Phase 0 restores a lost platform whatever its import state: an `ingested` one by `reimportWork`, a
`failed` one by `importWork` once its hour is up. Test added to `maintain.test.ts` (fails without the
change). *Risk:* a platform whose restore fails every hour (the disk still full) spends the head of a
slice hourly, the same cadence a failed import already has.

### 5. Imports first on alternate slices while any platform is pending (not prototyped)

While any platform is importable (`importWork` = `import`) or the Build has platforms left, alternate
slices run `restore`, `build` (the Build helper) and `import` before the maps, with the
`INDEX_FIRST_KEY` mechanism. Both families then advance at least every other slice.

- *Slows:* maps and publishing's first window on import-first slices; a first install's searches stay
  on the matcher longer.
- *Build helper (ADR-0022):* moves with the imports, which is where its work belongs.
- *Tests:* modelled on "builds a due set index before publishing on alternate ticks" and "publishes
  first on the other ticks"; "restores a lost index before resuming any publish" and "publishes an
  ingested platform first, and only then pays to index it" must still pass.

### 6. Instrumentation (no behaviour change)

The overrun line names, for each phase over 0.5 s, the platform(s) and their steps: for a map, setup,
read, resolve and write and games done; for an import, the dump slice (members, ms), conversion,
`writePlatform` and the publish's laps. Keep the last few overrun lines somewhere that outlives the
log's 200 rows (a capped KV record, which needs its `kv-doc-baseline.txt` line, or a file if Ether
offers one; not checked).

### 7. Bound what no stop time bounds (separate changes, each needs its own design)

- **The publish plan in pieces.** 1G1R is linear (16.5 s for a quarter of Amiga, 63 s for all, in the
  guest), so the per-game work (title parsing, keys) can be done a range at a time into a stored
  table and the grouping, which needs every game, done once over the compact keys. Measure that split
  before deciding. Biggest single cost found: 240 s live for Amiga.
- **Keep a dump's measured cost across a re-read**, instead of the 20 ms guess (NES: 86 ms a member).
- **Cheaper map setup:** remember the parsed search lines with their text (saves 0.5–0.8 s guest per
  map phase); measure whether a stored matcher index beats rebuilding a 786 KB listing's matcher
  (6.5 s guest); give `buildCoverMapPiece`'s listings the piece's stop time as their deadline.

### What this does not change

- **The lease and plays (ADR-0017, ADR-0022).** A play takes the third seat at once beside two work
  calls; shorter slices only shorten a second play's wait. The uncuttable steps in 7 hold a work seat
  for minutes today; 1–5 do not touch them.
- **Publishing's first window** is still held for it while it is due, and only then.
- **`sliceDidWork`**: unchanged. A slice where the family's share was spent did map work; a slice
  that deferred everything still ends the job after two idle slices.

## Should a Build survive an install?

Not by the plugin's own means. Ether cancels every job when a runtime closes, and nothing in the
contract lets a plugin start a job (`docs/upstream/contract.md`: an adapter route cannot start a job),
so a cancelled Build stays cancelled until the owner presses Build again; the plugin deletes
`build:v1:run` on `/ether/configure` for that reason (ADR-0022). What matters is that its remaining
platforms still get imported, and maintenance's import phase does that on its own once fixes 4 and 5
stop it being starved, at one import at a time instead of the Build's two. Restarting a cancelled job
would be an upstream request; installs mid-Build are a test-instance pattern more than an owner's.

## Open questions

- What the 84.9 s and 142.8 s slices were (needs 6).
- What the live/guest factor of about 3 is made of: host calls, the second job, CPU.
- Whether the map family's half should grow when nothing else is due (phases would have to say
  whether they have work before they run).
- Whether Ether keeps plugin log lines anywhere beyond the 200 rows (`data/logs` not read).
