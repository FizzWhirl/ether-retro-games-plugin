# Architecture review — 2026-11-18

Branch `audit/2026-11-full-audit`, following [the full audit](2026-11-18-full-audit.md). This
reviews the **shape** of `hosted/src`: layers, seams, state and the paths that matter. It is a
review, not a refactor. §7 lists the changes, each small enough to land on its own.

**Method.** Read every module's purpose and imports. Used esbuild's metafile to see what reaches
the bundle. Followed the play path from the RomM route to Ether's resolver and back, and listed
every KV key family. Figures are from this tree at `93ea2cc` plus the CI-independent changes in
this commit.

---

## Status at 2026-11-19

All nine steps in §10 are done on `main`; §2–§8 describe the code as it was when reviewed (the
budget table in §8, for instance, lists constants that step 5 removed). The current layout is in
[docs/architecture.md](../architecture.md). Two items stay open from step 7:

- **NoPayStation reaching a first play** the way the Internet Archive set index does.
- **Minerva behind the same lookup path** as the verified sources, rather than a `release` call
  after the tiers.

---

## 1. Summary

The code is well tested, and its comments record measurements honestly. Its **architecture has
drifted** the same way the docs did. It was built as a port that grew one measured fix at a time,
so most problems are cross-cutting rather than local:

1. **The provider seam is not real.** The core imports the Internet Archive provider directly in
   four places, and the resolver's tiers are written against it. Every other provider is a special
   case in `plugin.ts`.
2. **One file holds every Ether route.** `plugin.ts` is 2,234 lines across six route families, with
   three doc comments that now sit above the wrong function.
3. **No mechanism carries an import-format change to existing installs.** Publish has one
   (`ITEM_SHAPE`); ingest does not. B1 and B8 just needed it.
4. **Each platform's state is split across five KV records,** and no type ties them together.
5. **About 1,180 lines of tested production code never ship,** and docs describe them as working.
6. **Time-budget numbers are scattered** across five modules, and some are stale.
7. **RomM rom ids are unique per platform only,** but looked up globally (§5.1). This is a latent
   correctness bug.

None of this needs a rewrite. The layers below already exist in the directory names; the work is
making the imports obey them.

---

## 2. What the code is

```
           Ether host (QuickJS guest; kv, http.fetchToCache, cache, archive, kinds, frontend, settings)
                                         │  host.ts — typed surface + MemoryHost for tests
 ┌───────────────────────────────────────┼─────────────────────────────────────────────────┐
 │ plugin.ts  — dispatch(): every route, both envelopes, job steps, setup tests, page      │
 ├──────────────┬───────────────────────────┬──────────────────────────────────────────────┤
 │ romm/        │ intake/                   │ providers/                                   │
 │ RomM adapter │ maintain · publish ·      │ archiveorg · collections · minerva ·         │
 │ routes,      │ resolve · items · 1G1R ·  │ nopaystation · opendirectory · magnet ·      │
 │ payload,     │ saves · devices · budget  │ registry                                     │
 │ enrich,      │                           │                                              │
 │ firmware     │                           │                                              │
 ├──────────────┴───────────────────────────┴──────────────────────────────────────────────┤
 │ sources/ — DAT/softlist/Hasheous parsing, titles, ids, ingest, index store (KV), blobs, │
 │ verify, metadata (LaunchBox, OpenVGDB, artwork, clone lists), BIOS, platform table      │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ packed.ts · bytes/qs/guest-limits (guest polyfills) · settings.ts · library.ts          │
 └─────────────────────────────────────────────────────────────────────────────────────────┘
```

**Two catalogues, deliberately.** The KV index (`sources/store.ts`) holds every record and is
what the RomM adapter browses (`index-catalogue.ts`). Ether's item store holds what was
**published**, after 1G1R. `IndexCatalogue` subtracts the hidden records so the two agree. The
design is sound: a hidden variant stays resolvable by id. But it is documented nowhere outside
code comments, and it is the first thing a new reader needs to know.

**Bundle.** 598 KiB. The largest inputs are the BIOS manifest (68 K, generated), `plugin.ts`
(48 K), the platform table (44 K) and LaunchBox (29 K).

---

## 3. Layering — where the imports go the wrong way

The intended direction is **host → sources → providers → intake → adapters (romm, Ether
routes)**, with each layer importing only from layers to its left. These imports break that:

| Import | Problem | Fix |
|---|---|---|
| `sources/ids.ts` → `romm/payload.ts` (`platformId`) *(fixed)* | The catalogue's id scheme depends on the RomM adapter, so the core cannot be read without it. | `platformId` is a CRC32 of a string. Move it to `sources/ids.ts`; `romm/payload.ts` imports it from there. |
| `sources/verify.ts` → `providers/archiveorg.ts` (`containerFormat`) *(fixed)* | Shared verification depends on one provider. | Move `containerFormat` into `sources/` (it inspects a file name). |
| `intake/publish.ts` → `romm/enrich.ts` (`Listings`, `coverUrlsFor`) *(fixed)* | Ether's console gets its cover art through the RomM adapter. | Cover resolution belongs in `sources/artwork.ts`; both `publish` and `romm/enrich` call it. |
| `intake/resolve.ts`, `intake/maintain.ts` → `providers/archiveorg.ts`, `providers/collections.ts` | The orchestration layer names a concrete provider (§4). | Go through the registry. |
| `dev-server.ts` → `../scripts/probe_host.ts` *(fixed)* | Production `src/` imports a script. It is not in the bundle, but `tsc` checks it as source. | Move `guestShapedLiveHost` into `src/testing/`. |
| `plugin.ts` → `catalogue.ts` `FIXTURE_GAMES` / `InMemoryCatalogue` *(fixed)* | Four demo games ship in the bundle. They are what a host with no `kv` silently serves, and serving those four games was a live defect once already. | Move the fixtures to `src/testing/`. With no `kv`, raise `HostServiceMissing` instead of falling back. |

`plugin.ts` also keeps **module-level mutable overrides** (`configure({catalogue, host})`) so
tests can inject. That works, but it couples every route to a global. When routes split into
modules (§7), pass a `Context` that carries host and catalogue explicitly, which most handlers
already take.

---

## 4. The provider seam

ADR-0002 promises that providers are separate units behind a contract and that the core names no
source. The code has a contract (`PlaybackProvider` in `providers/registry.ts`) and a registry
that builds providers from settings. The resolver, however:

- **types its first argument as `ArchiveOrgProvider | readonly PlaybackProvider[]`**, and its tiers
  call archive.org-specific methods;
- **uses `providers/collections.ts` (archive.org's set index) as tier 2,** the only tier that fits
  a viewer request. Every play therefore depends on archive.org sets;
- **is reached by Minerva and the magnet list only through special cases in `plugin.ts`**
  (`isMinerva`, `magnetFallback`), after the tiers, with their own reason strings.

NoPayStation and the open-directory provider are built by the registry and only take part if they
expose `candidates`/`verified`. Their reach is not tested end to end.

**This is a decision, not a cleanup.** It is the same question the audit raised about default-on
NoPayStation and Minerva. There are two honest end states:

- **(a) Make the seam real.** A provider exposes `index(platform)` (entries by name and digest,
  built in a job), `lookup(part)` (local and fast, safe on a viewer path) and
  `acquire(entry) → {blob, digests}` (job path). The resolver iterates providers in configured
  order; archive.org collections become one provider among several. Minerva and magnets become
  providers whose `acquire` yields a `release` source, flagged unverified.
- **(b) Say archive.org is built in.** Supersede ADR-0002: archive.org is the core source, the
  other providers are optional extras, and the docs and README stop claiming agnosticism.

(a) is more work, but it is the only way NoPayStation, open directories and future sources reach
the fast path. Either way, the current mixture is the worst option: it carries the cost of a
registry without its benefit.

---

## 5. State: what is stored, and how it changes

| Family | Where | Grows with | Bounded? |
|---|---|---|---|
| `idx:v1:<slug>:…` — shards, roster, id buckets, title list | KV | games | per platform; rewritten whole |
| `ingest:v1:progress` | KV | platforms | yes |
| `publish:v1:<slug>` — builtAt, shape, selection | KV | platforms | yes |
| `refresh:v1:print:<slug>`, `maintain:v1:checked:<slug>` | KV | platforms | yes |
| `collections:v1:<slug>` → blob refs | KV + blob | platforms | yes |
| `meta:v1:<identifier>` — archive.org file lists | KV | **every item ever read** | **no** — expires on read, never deleted (audit B3). *Replaced on this branch by `files:v2:<0–127>` → blob shards; old keys reclaimed per tick.* |
| `verified:v2:<sha1>` | KV | games played | grows with plays; no eviction |
| `vgdb:v1:*`, `lb:v2:*`, `clonelists:v1:*`, `bios:v1:*`, `metadata:v1:*` | KV + blob | fixed sources | yes |
| `minerva:v1:*`, `minerva-list:v1:*` | KV | configured sets | yes |
| `save:v1:*`, `device:v1:*` | KV | users' saves | budgeted in `intake/saves.ts` |
| `avail:v1:*`, `avail-item:v1:*`, `artwork:v1:*` | — | — | **written by code that never ships** (§6) |

**Every family shares one budget: 50 MiB and 10,000 keys** (`store.go:513`). Two families grow
without bound, and saves are what fails when the store fills.

**A platform's lifecycle has no single record.** Whether a platform is ingested, published,
current with its source, current with this build's item shape, current with the operator's 1G1R
setting, and indexed for playback is spread across five keys and three modules, and `maintain.ts`
puts the picture back together on every tick (§5.2). Bringing them into one `PlatformState`
record, with a pure function from state to next action, would make `maintain.ts` mostly a
dispatcher and the transitions testable as a table.

### 5.1 RomM rom ids can collide across platforms — latent bug (fixed on this branch)

`sources/ids.ts` derives a game's RomM id as a 31-bit CRC32 of `slug|titleKey`. `assignIds`
resolves collisions **within one platform only**. `IndexStore.locate(id)` searches platforms in
ingest order and returns the **first** platform whose bucket holds the id. If two platforms ever
issue the same id, the second game cannot be reached by `/api/roms/{id}`, and
`/api/roms/{id}/content/…` serves the first game's bytes.

Ether's own item ids include the slug, so the console is unaffected; only the RomM adapter is.
The expected number of colliding pairs is n² / 2³²: **≈ 0.2 at 31,101 items, ≈ 1.1 at
68,928**, both sizes this catalogue has had. The chance is small but not zero, and the failure
is silent. Fix: at ingest, check new ids against the other platforms' buckets and take a suffix
on collision (`assignIds` already knows how), or make the id space platform-scoped (for example,
platform index × 2²⁴ + local id).

### 5.2 An upgrade cannot force a re-import (fixed on this branch: `INGEST_FORMAT`)

Publish has `ITEM_SHAPE`. When it changes, `maintain` republishes each platform without being
asked. Ingest has nothing equivalent: a platform is re-imported only when its **source** changes
upstream. B1 and B8 changed what an import produces, and existing installs keep the old tables
until an owner presses *Build*. That is now the third time this class of change has come up
(`ITEM_SHAPE`, the 1G1R selection fingerprint, and now this).

Fix: store an `INGEST_FORMAT` number in each platform's meta. `maintain` treats a mismatch the
way it treats a stale shape: one platform per slice, reported in progress. Bump it when grouping,
packing or ids change.

---

## 6. Code that never ships

Not reachable from `entry.ts` (esbuild metafile), but present in `src/` and tested:

| Module | Lines | Doc that describes it as live |
|---|---|---|
| `sources/assembly.ts` — building a multi-file ZIP | 302 | `docs/assembly.md` ("implemented and tested; refuses past 4 GiB") |
| `sources/availability.ts` — `avail:v1:` availability index | 220 | `docs/catalogue.md`, ADR-0004 |
| `sources/identity.ts` — "is this file the game" rules | 301 | `docs/matching.md`, `docs/pipeline.md` |
| `sources/release.ts` — judging a release name | 357 | `docs/debrid-usenet.md` |

The total is **1,180 lines plus their tests**, and the tests run on every gate. Either wire each
one into a path or move it out. `assembly.ts` in particular is the natural home for a
plugin-side answer to multi-file items if Ether never adds one (#576). Note too that
`artwork:v1:` (`artworkKey`) has no caller.

---

## 7. The play path, as it actually runs

```
Grout ── GET /romm/api/roms/{id}/content/{file}
          plugin: romm/routes.ts content() — checks file belongs to item
          → host.frontend.streamURL("pk:…:platform:game|slug|id") → 302 Location
Grout ── GET /ether/v1/kind-media/{ticket}
          Ether kindresolver → Manager.Call, 25 s pending loop (pending.go)
            → POST /ether/v1/kinds/platform/resolve       [≈1 s guest budget on v0.3.14]
                 resolveItem(localOnly, mayDefer):
                   1. verified:v2:<sha1> in KV        → download source with blobRef     ✔ fast
                   2. collections index (KV/blob)
                        no index for platform         → pending + job prepare-item
                        archive > 512 KiB             → pending + job prepare-item
                        small archive                 → fetch, verify member, remember ✔
                   (3–5 never run on this path: they search the network)
                 Minerva / magnet special cases (release sources, unverified)
            ← {pending, retryInMs:1500, job:"/ether/job/prepare-item"}
          Ether starts the job once (max 2 jobs per plugin, shared with owner jobs)
            → POST /ether/job/prepare-item  [granted 2 h]
                 build platform index if missing; resolveItem(no limit) — tiers 1–5,
                 remembers verified:v2
          Ether re-calls resolve every ≤ 5 s until 25 s; then 202 → 409 no_source to client
```

The path is coherent, and the deferral protocol is used correctly. Three architectural
consequences:

- **Tiers 3–5 run only inside a job,** so they are really part of "prepare", not "resolve". Splitting
  `resolveItem` into `answerFromLocal()` (tiers 1–2, viewer) and `prepare()` (index + tiers 3–5,
  job) would make each path's budget a property of its type rather than of the `localOnly` and
  `mayDefer` flags. It would also delete the `streamable` branch, which neither path reaches
  today.
- **The first play of anything large fails visibly** whenever preparing it takes more than 25 s,
  and the client is told "no source" (audit B6, upstream U2). That is a product decision about
  warming, not a code defect, so the design should name it. The old prefetch sweep was the other
  answer, and it was deleted.
- **Multi-file items stop at the top of `resolveItem`.** Real ones are disc sets and MAME
  multi-chip carts. The second kind needs **joining** (concatenation or interleaving), which no
  Ether change provides; that belongs in the plugin, via a job that writes the joined blob.

---

## 8. Time budgets *(consolidated on this branch; see step 5 in §10)*

| Constant | Where | Value | Status |
|---|---|---|---|
| `VIEWER_GOVERNANCE_MS` | `intake/budget.ts` | 1,000 | Right for v0.3.14; wrong from v0.3.15 (#572) |
| `ROUTE_BUDGET_MS.resolve/sync/job/browse` | `intake/budget.ts` | 5 s / 30 s / 2 h / 10 s | `sync` belongs to an unused route |
| `VIEWER_DEADLINE_MS` | `intake/resolve.ts:142` | 30,000 | Stale: describes a flat 30 s that no route has |
| `MAINTAIN_BUDGET_MS`, `MAINTAIN_JOB_BUDGET_MS` | `intake/maintain.ts` | 12 s, 240 s | The first serves the unused `/ether/maintain` |
| `SETUP_BUDGET_MS`, `SETUP_ROUTE_BUDGET_MS` | `intake/maintain.ts` | 12 s, 20 s | Kept as "what was tried" |
| `TIER_RESERVE_MS`, `INDEX_RESERVE_MS`, `VIEWER_DOWNLOAD_BYTES` | `resolve.ts`, `budget.ts` | — | — |

**Recommendation.** One `budget.ts` exposing `budgetFor(ctx)`: it reads `X-Ether-Deadline`, then
`runtime.limits()` where the host reports the effective figure (v0.3.15), then the per-route table
as a fallback. Every handler asks it; nothing else holds a number.

---

## 9. What is good and should stay

- **`host.ts` as the one seam to Ether, with `MemoryHost` behind it.** Tests run the real
  download, parse, pack and store path offline. This is why 1,086 tests mean something.
- **Guest constraints isolated** in `bytes.ts`, `qs.ts` and `guest-limits.ts`, plus a build that
  refuses Node built-ins.
- **One exit point for envelopes and body shapes** (`forEther`, `withoutBodyWhenBlob`).
- **Packed binary index plus KV shards,** sized from measurement.
- **Reasons as data:** every refusal says why, all the way to the client.

---

## 10. Changes, in order

Each step is independently shippable and keeps `npm run check` green.

1. ~~**CI runs the gate**~~ — done on this branch: `validate.yml` runs `npm ci && npm run check`
   plus `check_manifest.py`, and the dead Python steps and `pack_golden.py` are gone.
2. ~~**Fix the latent bugs, then make upgrades re-import**~~ — done on this branch:
   - **Ids unique across platforms:** an import treats ids other platforms hold as taken
     (`assignIds(…, reserved)`, `IndexStore.idsHeldElsewhere`). Ids that do not collide are
     unchanged, so remembered ids and saves survive.
   - **`INGEST_FORMAT`** (`sources/ingest.ts`, now 2) is recorded on each platform. `maintain`
     phase 3b re-imports one older platform per slice, so B1, B8 and the id fix reach existing
     installs without anyone pressing Build.
   - **The archive.org file-list cache is out of KV:** `providers/files-cache.ts` keeps it in 128
     blob shards behind 128 fixed KV keys (≤ 512 KiB per shard, oldest dropped first). `maintain`
     deletes the old `meta:v1:` keys in batches of 500 per tick.
3. ~~**Fix the import direction**~~ — done on this branch, except the provider imports that
   belong to step 7:
   - `platformId` lives in `sources/ids.ts`; `romm/payload.ts` imports and re-exports it.
   - `containerFormat` lives in `sources/containers.ts`; verification and the open-directory
     provider import it from there.
   - `Listings` and `coverUrlsFor` live in `sources/artwork.ts`; publish and the RomM routes both
     import them from there.
   - `InMemoryCatalogue` and `FIXTURE_GAMES` moved to `src/testing/fixture-catalogue.ts`, and the
     probe host to `src/testing/probe-host.ts`. A host with no KV now answers 503 on catalogue
     routes (`/ether/health` still answers), and `build.mjs` refuses any `src/testing/` input.
   - **Found on the way:** the dev server crashed on its first `/api/` request. It passed the
     object body `forEther` returns straight to `res.end`, then wrote headers twice in its error
     handler, so the server the Grout harness drives has been unusable since object bodies were
     introduced. Its default mode had also served the empty KV index rather than the demo games.
     Both are fixed.
4. ~~**Split `plugin.ts`**~~ — done on this branch. `plugin.ts` is 211 lines (was 2,234):
   configuration, `catalogueInUse`, and `dispatch` as a route table that tries
   `routes/romm.ts`, then the Ether routes, then a 404 in the caller's envelope. Route families
   live in `routes/romm.ts`, `routes/kinds.ts` (resolve, prepare-item, match), `routes/jobs.ts`,
   `routes/owner.ts` and `routes/envelope.ts`. Nothing in `routes/` imports `plugin.ts`.
   - Deleted `/ether/maintain`, `/ether/sync` and `/ether/v1/setup/metadata/test`, and
     `sync.test.ts`. Its one rule `maintain.test.ts` did not already pin (a moved platform stays
     stale when publishing fails) is ported there.
   - The orphaned and wrong doc comments are fixed: setup steps only report; `/ether/job/*` gets
     the granted 2 h, not 5 min; prepare-item receives the resolve **request**; `indexStep` no
     longer says `archive.open` reads only ZIP.
   - Left for step 5: comments and constants in `intake/budget.ts` and `intake/maintain.ts` that
     still describe the deleted routes' budgets (`ROUTE_BUDGET_MS.sync`, `MAINTAIN_BUDGET_MS`).
5. ~~**One budget module**~~ — done on this branch. `intake/budget.ts` answers `budgetFor(ctx)`:
   `X-Ether-Deadline`, then — on a viewer path only — the governance allowance
   `runtime.limits()` reports, then a route table mirroring `DeadlineFor` at v0.3.14 with the
   background prefixes promoted to the granted 2 h.
   - **Ready for v0.3.15 without a release of ours.** The reported limits are believed only
     when the reported deadline is viewer-sized, so v0.3.14's report of the grant falls back to
     the measured one-second clamp, and v0.3.15's `deadline: "5s", unitBudget: 50000` is used
     as is. The playback download allowance follows the budget (`viewerDownloadBytes`): 512 KiB
     at one second, 2.5 MiB at five.
   - Every handler asks `budgetFor` (or `deadlineMsFor` where it cannot await). Deleted
     `ROUTE_BUDGET_MS`, `ASSUMED_BUDGET_MS`, `viewerBudgetMs`, `inlineLimitFor` (never called in
     production), `VIEWER_DEADLINE_MS`, `MAINTAIN_BUDGET_MS`, `SETUP_BUDGET_MS` and
     `SETUP_ROUTE_BUDGET_MS`. Policy caps (`MAINTAIN_JOB_BUDGET_MS`, the resolver's tier
     reserves, `SLICE_TARGET_MS`) stay with the code that chooses them.
   - **Fixed on the way:** the Minerva lookup in the resolve route planned against the
     advertised 5 s while governance would stop the call at 1 s; it now shares the call's one
     budget. Comments that still called a job's deadline "five minutes" are corrected.
   - **Behaviour that changes only without a header** (tests, or an older host): a RomM browse
     falls back to 30 s rather than 10 s; a set-index build to the granted 2 h rather than 30 s;
     `maintain()` with no budget to its 4-minute cap rather than 12 s. Each resolve now makes
     one `runtime.limits()` host call.
6. ~~**Split `resolveItem` into local-answer and prepare**~~ — done on `main`:
   - **`answerFromLocal(host, blobs, request, {budgetMs})`** is playback: tier 1 (a remembered
     verified blob) and tier 2 (the collection index, downloading and checking an archive that
     fits `viewerDownloadBytes(budgetMs)`), otherwise `pending`. It takes **no provider**, so a
     playback request cannot start a search by construction. The resolve route calls it.
   - **`prepare(…)`** is the job: every tier with no download limit. The prepare-item job
     calls it.
   - **`resolveItem`** stays as the engine under `prepare`, and what tests and probe scripts
     drive one tier at a time. It lost its `localOnly`/`mayDefer` flags.
   - **The `streamable` outcome is gone.** It handed an index entry too large to check to Ether
     as an unverified remote container. Production never reached it (playback defers, the job
     has no limit), and the design was measured to fail at play time (ether#573). A bounded
     caller now gets "over the N bytes this call may download and hash" and the later tiers.
     The two `cold-resolve.test.ts` cases that exercised it are rewritten.
   - **Fixed on the way:** when an index entry was found but could not be fetched, playback
     replied that the game "is not in the indexed sets", which sent an operator looking for a
     missing game that was there. The reply now gives the actual failure. Also removed an
     unused `matches` import.
7. ~~**Decide the provider seam**~~ — decided and done on `main` as
   [ADR-0014](../adr/0014-indexers-and-providers.md): sources are set finders, expanders and
   providers (`providers/roles.ts`).
   - **The r-Roms megathread is an indexer built at runtime** (`sources/rroms.ts`, a port of
     the generator), stored in the blob cache and rebuilt weekly in a job. Checked live against
     the bundled snapshot before deleting it: 318 sets, none lost, 10 more. Internet Archive
     discovery and Minerva both read it; it has its own toggle.
   - **Removed:** the open-directory and magnet-list providers, the source-descriptors setting,
     `community.ts`, `emit_community.py`, `megathread.ts` and the stale `providers` secret. The
     bundle went from 596 KiB to 574 KiB.
   - **Fixed on the way:** the old runtime fetch did not HTML-decode Minerva paths (so
     `Mega CD &amp; Sega CD` 404'd), followed broken megathread paths the generator had
     measured and renamed, and offered Minerva's Internet Archive mirrors, which publish no
     listing. Debrid cache ranking now applies to Minerva, the remaining debrid path.
   - **Still open:** NoPayStation's catalogue reaching a first play like the Internet Archive
     index does, and Minerva behind the same lookup path rather than a `release` call after the
     tiers.
8. ~~**Bring each platform's state into one record**~~ — done on `main`, as a **read model**
   rather than a storage migration (`intake/platform-state.ts`):
   - `readPlatformState` gathers the five records — import progress, stored index metadata,
     publish record, last source check, set-index age — into one `PlatformState`.
   - Five pure functions decide each phase's work: `publishWork` (rebuilt / shape / selection),
     `importWork` (import / wait / defer), `reimportWork`, `checkWork` (check / fresh) and
     `indexWork` (build / rebuild). They are pinned as a 28-row table in
     `platform-state.test.ts`.
   - `maintain` reads every platform's state once per tick and keeps only budgets, caps and
     counting; the per-record helpers it had (`publishedBuiltAt`, `publishedShape`,
     `publishedSelection`, `lastChecked`, `collectionBuiltAt`) are gone. Every existing
     maintenance test passes unchanged.
   - **Why not one stored record:** each record is written by the module that owns it (ingest,
     the index store, the publisher, the refresher), and merging them would mean a migration on
     every install plus one writer touching four modules' data. The decisions were the tangled
     part, and they are now in one place; storage can still be merged later behind the same type.
9. ~~**Wire or remove the unshipped modules**~~ — done on `main`: all four deleted with their
   tests (about 1,180 lines of source).
   - `availability.ts` was superseded by the collection index and the playback path;
     `identity.ts` by `verify.ts` and the resolver's tiers; `release.ts` judged indexer release
     names for Ether's `indexer_search`, which ADR-0014 does not use.
   - `assembly.ts` could not be wired: it builds the ZIP in guest memory, which no disc set fits,
     and multi-chip cartridges need joining rather than zipping. Multi-file items stay refused
     until Ether can resolve per part (ether#576); `assembly.md` keeps the design.
   - Two tests used `zipStore` only to build fixtures; they use `zipBuild` from `src/testing/`.
   - `assembly.md` and `pipeline.md` carry a status note; the rest of the docs follow in the
     consolidation.

Steps 1–5 are mechanical and low-risk. Steps 6–9 change behaviour and want an ADR each.

**The docs consolidation should follow step 4,** so the new reference docs describe the module
layout that will exist rather than the one being dismantled.
