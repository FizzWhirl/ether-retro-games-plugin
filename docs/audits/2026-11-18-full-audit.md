# Full audit — 2026-11-18

Branch `audit/2026-11-full-audit`, from `main` at `309ea1b`. Upstream read at Ether **v0.3.14**
(`356726402`), which is the latest tag and is identical to `origin/main`. The unreleased
`integration/0314` branch (to become v0.3.15) was also read where it changes something here.

**Method.** Ran the gate. Read the plugin's routing, resolve, ingest, settings and storage code
against Ether's source at the tag. Reproduced one suspected defect offline. Checked every doc for
references to files that no longer exist, and the main claims for drift against the code and the
tag. Checked the state of every upstream issue the docs cite.

**Not done.** Nothing was run against a live Ether or a live Grout. Statements about runtime
behaviour come from reading source at the tag, and each one names the file. Live measurements
quoted below come from the repository's own commits, not from this audit.

---

## Status at 2026-11-19

The audit below is kept as written; this is what has happened to each finding since. All of it is on
`main`. The upstream rows were re-checked against Ether's unreleased `main` (`1f143a155`,
2026-11-18, the same commit as `integration/0314`), not only the v0.3.14 tag. **v0.3.15 was
released on 2026-11-19** with every upstream fix below; the plugin adopted it the same day ([ADR-0015](../adr/0015-adopt-ether-v0.3.15.md)).

| Finding | State |
| --- | --- |
| B1 alternates merged into fake multi-part games | **Fixed**; upgrades re-import through `INGEST_FORMAT` |
| B8 a hash lookup answering with a neighbour | **Fixed** |
| B2 multi-part items described falsely to clients | **Fixed** |
| B3 the file-list cache could fill KV | **Fixed**: the cache is sharded blobs (`providers/files-cache.ts`). KV use on a live install not yet measured |
| B4 CI broken | **Fixed**: `validate.yml` runs `npm ci && npm run check` and `check_manifest.py`; `pack_golden.py` deleted |
| B5 multi-file items cannot play | Fixed in v0.3.15 (#576) and adopted: they play in Ether's console, and RomM clients download a set as the stored ZIP Ether streams from its parts (ADR-0016). The live re-measure after B1 is not done |
| B6 "preparing" reaches the client as `no_source` | Filed as U2 → [#580](https://github.com/braedonsaunders/ether/issues/580), fixed in source for v0.3.15. Documented in [operating.md](../operating.md#when-something-looks-wrong) |
| B7 a pending job cannot start while two jobs run | Documented in [operating.md](../operating.md#jobs). v0.3.15 gives playback jobs their own limit (#590) |
| D1 read the viewer budget from the host | **Done** with v0.3.15: a resolve gets its 5 s, and the 1 s fallback is gone |
| D2 a longer maintenance slice | **Rejected.** Ether makes a scheduled call synchronously inside its one scheduler pass over every plugin (`events.go` `runOnce`, unchanged on `main`), so a longer slice stalls every plugin's health checks and schedules. Recorded in `intake/maintain.ts` and the contract. U1 is the real fix, and shipped in v0.3.15 (#589): the schedule now starts a job (ADR-0015) |
| D3 serve a verified part from the adapter, around #576 | Not done; a spike |
| D4 routes nothing calls | **Done**: `/ether/maintain`, `/ether/sync` and the metadata setup test are gone |
| D5 the stale `providers` secret | **Done** |
| D6 split `plugin.ts` | **Done** (architecture review step 4) |
| D7 TextDecoder fallback comments | **Done**: the comments say native first, hand-written fallback for an older Ether |
| D8 workarounds v0.3.15 retires | Reviewed in ADR-0015; serving compressed 7z/RAR members as containers (#573) is the one left as a follow-up |
| §5 docs drift | **Done** by the consolidation: one contract at the pin, four reference docs, everything else archived with its links fixed |
| ADR-0002 conflict (§5.2, step 6) | **Decided** by [ADR-0014](../adr/0014-indexers-and-providers.md); the bundled community list is replaced by an index built at runtime |
| U1 scheduled call starts a job | Filed as [#589](https://github.com/braedonsaunders/ether/issues/589); **fixed in v0.3.15** and adopted ([ADR-0015](../adr/0015-adopt-ether-v0.3.15.md)) |
| U2 preparing vs no source | Filed as #580, fixed in source |
| U3 a resolver job slot | Filed as [#590](https://github.com/braedonsaunders/ether/issues/590); **fixed in v0.3.15** (own limit of 4, 503 `jobs_busy`) and adopted |
| U4 `kv.usage()` | Filed as [#591](https://github.com/braedonsaunders/ether/issues/591); **fixed in v0.3.15** and adopted ([ADR-0015](../adr/0015-adopt-ether-v0.3.15.md)) |

---

## 1. Verdict

The product works on the path it was built for: a single-file ROM on a platform whose collection
index already exists streams, and the bytes match the catalogue's SHA-1. The engineering
discipline is high: 1,079 tests, a bundle staleness gate that can actually fail, and comments
that record measurements. The weak points are:

- **Two ingest defects:** alternate versions merged into unplayable "multi-part" games (B1), and
  hash lookups that could return a neighbouring game's file (B8). Both are fixed on this branch.
- **The docs no longer describe the product.** The pin, the runtime and several "blocked" items
  are each stated three different ways (see §5).
- **CI would fail if it ran,** and it does not run the gate that `AGENTS.md` names (see B4).

---

## 2. What is working (verified)

| Area | Evidence |
|---|---|
| Gate | `npm run check`: typecheck clean, `dist/plugin.js` current (596 KiB), **1,079/1,079 tests pass**, 0 skipped. |
| Manifest | Validates against `schemas/plugin-manifest.v1.json` (`scripts/check_manifest.py`, with jsonschema). The vendored schema is **byte-identical** to v0.3.14's. |
| Single-file play | Cold and warm plays served the right bytes for `atari2600` and `gb` (commit `309ea1b`, comparing served bytes with the catalogue's SHA-1). |
| Pending-resolve protocol | Matches `internal/plugins/pending.go`: `/resolve` answers `{pending, retryInMs, job}` and gets retried for up to 25 s. `readPlatformSlug` correctly reads the platform from the *request* body, which is what `startResolverJob` sends (`action_jobs.go:113`). |
| Error envelopes | `/ether/*` routes use `{error:{code,message}}` and `/api/*` routes use RomM's `{detail}`, applied at the single exit point (`plugin.ts:482–518`). |
| Body shapes | Ether parses some route bodies itself (`PARSED_BY_ETHER`), so those get an object body, and blob responses carry no body. Both rules match how Ether consumes responses. |
| Settings | The flat `groups` schema matches Ether's `visitSettingsFields` (`settings_public.go:38`). Defaults and secrets are applied. Older nested settings are still read. |
| Job deadline | `/ether/job/maintain` is promoted to the **granted 2 h** deadline (`manager.go:590`). The 4-minute slice is a choice the plugin makes for itself, and the code says so correctly (`maintain.ts:70–81`). |
| Budget faults | The plugin absorbs budget faults instead of counting them against plugin health (`plugin.ts:731–757`). Without this, repeated faults led Ether to disable the plugin. |
| KV saves budget | `intake/saves.ts` knows about the 50 MiB / 10,000-key limit, which `store.go:513` confirms (each key also costs 256 bytes). |
| Upstream engagement | 29 of the 34 issues the docs cite are closed as completed, and two of the open ones (#572, #575) are already fixed on `integration/0314`. |
| Grout | v5.4.1.0 is still Grout's latest release, so the adapter targets the current client. |

---

## 3. Not working, or wrong — ranked

### B1. Alternate dumps of one game were merged into a fake multi-part game, which then could not be played — **confirmed and fixed on this branch**

`hasheous.ts` `disambiguate()` deliberately **split** records that share a game name by appending
an 8-hex tail: `"Game (USA) [aaaaaaaa]"`. Then `ingest.ts` `groupGames()` keyed on
`titles.ts` `baseName()`, and `DUMP_HASH = /\s*\[[0-9a-fA-F]{8}\]\s*$/` **stripped exactly that
tail**, so the split was undone.

**Measured on six live Hasheous dumps** (Arduboy, Commodore PET, 64DD, GameCube, Supervision; the
PSP dump would not download):

| Dump | Games before | Multi-part before | Multi-part after the fix |
|---|---|---|---|
| Arduboy | 404 | 112, all merged alternates | 5 |
| Commodore PET | 246 | 23, all merged alternates | 2 |
| Nintendo 64DD | 27 | 8, all merged alternates | 2 |
| GameCube | 1,733 | 206, all merged alternates (e.g. `Spider-Man (Europe)` + its `(Rev 1)`) | 77, of which 65 are numbered disc sets |
| Supervision | 80 | 6, all merged alternates | 0 |

So 355 of 2,490 Hasheous games (14%) were refused at play time for no good reason.

**Correction to the first draft of this report.** GBA, Genesis and C64 are **not** Hasheous
platforms. They are ingested from MAME software lists, so B1 does not explain the 409s for
two cartridge games in `309ea1b`. Running the plugin's own parser
over `gba.xml`, `megadriv.xml` and `c64_cart.xml` at `mame0289` gives multi-part shares of
0.1%, 3.4% and 14.8%. Those are **genuine multi-chip cartridges**: `6-Pak (USA)` is `ic1` + `ic2`,
and a 2-in-1 cartridge is two chips. This matters for ether#576: chip
halves have to be concatenated or interleaved to make a ROM a client can load. Option 1 in that
issue (ask per part) therefore would not make these playable, and the issue should say so.

**The fix** (`titles.ts` `groupName`, `hasheous.ts` `disambiguate`):

- Grouping keys on the name with the disc qualifier removed and the hash tail **kept**. Only the
  displayed title drops the tail.
- `disambiguate` now separates two cases the live dumps showed:
  - **Alternates** are split. A shared name counts as alternates only when every file name
    extends the game's own name (compared with accents folded) and none marks a disc, side or
    track. Each alternate takes its own file name when that name is unique to it
    (`Spider-Man (Europe) (Rev 1)`), and a hash tail otherwise (two `ArduSaver.hex` files).
  - **Pieces of a set** stay together, exactly as before. Examples: `ArduGolf.hex` + `fxdata.bin`,
    and discs filed under one undated title. This also stops the one PET member carrying 1,261
    other platforms' signatures from turning into 1,261 junk items.
- Tests run real-shaped records through `dumpRecords` → `groupGames` together. No test did that
  before, which is how the two halves could disagree.

**An existing install keeps its merged items until it re-imports.** Ingest runs again only when a
source changes. Pressing *Build or refresh the catalogue* re-imports every platform and applies
the fix. Items that are now separate get new ids; the first alternate keeps the old id.

### B8. A hash lookup could answer with a neighbouring game's file — **confirmed and fixed on this branch**

The packed SHA-1 and CRC32 tables numbered records in **DAT order**. `IndexStore.gameOfRecord`
maps a record number to a game through the roster, which counts records **game by game, in
grouped order**. `groupGames` reorders: it brings a set's records together and sorts discs by
number. So whenever a DAT listed a set out of order, `/api/roms/by-hash` (and every identity
lookup) answered with another game's part.

Reproduced: a softlist listing `Beta (Disc 2)`, `Alpha`, `Beta (Disc 1)` made `alpha`'s SHA-1
return `beta disc 2.bin`. The fix packs the tables from the grouped games' parts
(`ingest.ts`). As with B1, an existing install needs a re-import to rewrite its tables.

### B2. Clients are told something false about multi-part items — **fixed on this branch**

`resolve.ts:225–226` says "Ether assembles a multi-file item itself", and the reason sent back to
the client says *"a N-part set: assemble it in Ether rather than resolving one part"*
(`resolve.ts:299`). Commit `309ea1b` established that Ether does no such thing (ether#576), and
fixed the same claim in `romm/routes.ts`, but missed this one. The reason should say that Ether
cannot serve multi-file items yet, and name #576.

### B3. The archive.org file-list cache can fill the KV store that saves depend on — **likely, not measured; fixed on this branch**

`archiveorg.ts:536` writes `meta:v1:<identifier>` for every item it reads, with up to 4,000 files
(about 400 KB) per entry. Collection indexing reads every set (`collections.ts:552`), and resolves
read more. Entries expire only when read (`FILES_CACHE_MS`) and are **never deleted**. Write
failures are swallowed.

All of this shares one per-plugin KV store: **50 MiB and 10,000 keys**, plus 256 bytes per key.
Saves, publish records and index pointers live there too. The 32 MiB "reserved" for saves is an
intention, not something the host enforces. A full index sweep can therefore leave no room, and
the first sign would be a save upload refused with a quota error. The client deletes its local
save after a successful upload, so a refused upload is safe, but sync stops working.

**Fix.** Move the cache to the blob cache, the way `collections.ts:694` already stores its large
documents, or bound the number of entries and delete expired ones. Then measure KV use on the live
install.

### B4. CI is broken and does not run the gate — **fixed**

`.github/workflows/validate.yml`:

- `python3 -m unittest discover -s tests` fails: there is no `tests/` directory (`ImportError:
  Start directory is not importable`).
- `python3 scripts/pack_golden.py` fails: it imports `probe_hosted_index`, which was deleted.
- It never runs `npm run check`, so neither the bundle staleness check that `AGENTS.md` makes the
  gate nor the build guard runs in CI.
- `gh run list` shows no runs at all on this private repository, so nothing has been catching
  this.

**Fix.** Replace the job with `npm ci && npm run check` plus `check_manifest.py`. Delete or repair
`pack_golden.py`: either the golden file is still needed and its generator must be rebuilt, or it
should go.

### B5. Multi-file items cannot be played — upstream, filed as #576 (open)

This is correctly diagnosed: `openItemByteSource` passes `nil` for the part number. There is also
a possible workaround inside the plugin, described in D3.

### B6. When Ether gives up on a pending play, the client sees "no playable source" — upstream, not filed

In `kindresolver.go:622`, the 202 `{pending:true}` that Ether returns after 25 s becomes
`core.ErrNotAvailable`. `frontendadapter/media.go:107` maps that to **409 `no_source`**, which is
identical to "this game has no source". That is the `nes` row in `309ea1b`: 503 at 8.4 s, then
409 at 27 s. Neither Grout nor the person playing can tell "still preparing, try again" from "this
will never work". See U2.

### B7. The pending job silently fails to start while two other jobs are running

`action_jobs.go:95`: a plugin may run **two** background jobs at once, counting owner action jobs
and resolver jobs together. If an owner is running Build catalogue and Build metadata,
`startResolverJob` errors and the play gets a bare 202, so no preparation ever starts. This is not
fixable in the plugin; see U3. It is worth adding to `known-issues.md` so an operator knows that
plays started during a manual build may fail.

---

## 4. Could be better, faster or better designed

| # | Change | Why |
|---|---|---|
| D1 | **Read the viewer budget from the host instead of hard-coding it.** `budget.ts` `VIEWER_GOVERNANCE_MS = 1000`. | #572 is fixed on `integration/0314`: v0.3.15 derives the unit budget from the route's deadline, so a resolve gets its real ~5 s. A hard-coded 1 s then throws away 80% of the budget and defers plays that could have been answered on the spot. Use `runtime.limits()` or `X-Ether-Deadline` when the host reports the effective figure, and keep 1 s only as the fallback for v0.3.14. |
| D2 | **Speed up the first build.** The scheduled maintain uses 4 minutes out of every 15. | The 2 h grant would allow ~13 minutes, which would build roughly 3× faster with no upstream change. The 4-minute cap was chosen so a heartbeat cannot occupy the plugin for long; ~13 minutes keeps that property. Better still is U1. |
| D3 | **Possible plugin-side route around #576 for Grout.** | `/api/roms/{id}/content/{file}` receives the exact file name, and since v0.3.13 (#541) a hosted **adapter** may answer with a blob descriptor that Ether streams with byte ranges. For a part that `prepare-item` has already verified into a blob, the adapter could serve that blob directly instead of minting an item URL that ends in Ether's one-source resolver. Worth a spike. It does not help Ether's own console. |
| D4 | **Remove routes nothing calls.** `/ether/maintain`, `/ether/sync`, `/ether/v1/setup/metadata/test`. | None is in the manifest's `schedule` or `setup.steps`. They keep their own budget constants (`MAINTAIN_BUDGET_MS`, `ROUTE_BUDGET_MS.sync`) and their own docs, and those docs are where much of the drift in §5 comes from. |
| D5 | **Remove the stale secret.** `manifest.json` `permissions.secrets` lists `"providers"`. | That settings key no longer exists. It is harmless today, but it would hide any future setting called `providers` from `settings.get()`. |
| D6 | **Split `plugin.ts` (2,234 lines).** | It holds routing, five job steps, setup tests, the page and the resolve route. It also contains three **orphaned doc comments** that now describe the wrong function: lines 1130–1150 (above a second comment for `prepareItemStep`), 1315–1324 (above `firstString`, describing resolve at v0.3.11), and 762–777 (the `setupTest` comment above `testRoute`). One module per route family would make the drift visible in review. |
| D7 | **Simplify text decoding now that TextDecoder exists.** | v0.3.14 shipped native `TextDecoder`/`TextEncoder` (#556, `wasm/js.go:155`). `bytes.ts` already prefers it, so this is not a bug. The JS fallback and its "the guest has no TextDecoder" comments (`bytes.ts:110,126`, `launchbox.ts`) can shrink to a v0.3.13 fallback. |
| D8 | **Get ready to remove workarounds when v0.3.15 ships.** | `integration/0314` also contains "serve a plugin item's own artwork URLs" (`cab69172d`), "run kind catalogue sync on the plugin's granted limits" (`c71f4548b`) and "cancelled calls are not plugin failures" (`3006dec98`). Check which plugin-side workarounds each one makes unnecessary. |

---

## 5. Docs that are out of date, contradict each other, or are wrong

### 5.1 Which Ether version is pinned — stated four ways

| Where | Says |
|---|---|
| `README.md` | "The current pin is **v0.3.11**" |
| `docs/upstream/contract.md:3` | "v0.3.11 is now the current pin" |
| `docs/architecture.md:16,24`, `plan.md`, ADR-0009 | v0.3.11 (plan.md's opening paragraph still says v0.3.10) |
| Code (`host.ts`, `blob.ts`, `archiveorg.ts`) and commit `42ebeef` | **v0.3.14 adopted** |

`contract.md` has grown by appending a new section per release. Later sections contradict earlier
ones and nothing reconciles them:

- **"v0.3.13 — answered, not yet released" and "Not adopted — the pending reply"**
  (`contract.md:923,1003`). v0.3.13 is released, and the pending reply was adopted in `747310f`.
- **"`/ether/job` is likewise 5 minutes per call, not the plugin's granted 2 h"** (`:301`) is
  **wrong**. `manager.go:590` promotes `/ether/job/*` to the granted deadline, and `:696` of the
  same file says so. Repeated in `plugin.ts:427,445` and `maintain.ts:217`.
- **"The job is called with the plugin's own resolve response body"** (`:325`) is **wrong**. It is
  the request body (`action_jobs.go:113`). The plugin's own code knows this (`plugin.ts:1224`),
  but two comments still say otherwise (`plugin.ts:1141`, `1503`). That second comment is why the
  reply carries a `platformSlug` field that nothing reads.
- **"Facet values are ordered by count … A plugin cannot change this"** (`:151–167`) is out of
  date. #555 shipped in v0.3.14: text fields now sort alphabetically and the response carries
  `truncated` (`browse.go:356–436`).
- **"`TextDecoder` does NOT exist in the guest"** (`:452`) is out of date: #556 shipped in v0.3.14.
- **"`archive.open` is still ZIP-only"** (`:647`) is out of date: 7z and RAR have been supported
  since v0.3.12, as the section at `:874` itself says.
- **"BLOCKED: a plugin frontend adapter cannot mount"** and **"BLOCKED: library Rules cannot
  filter on a plugin's own facets"** (`:803,855`): both were fixed in v0.3.13 (#520, #521).
- §01, §02 and "What is not in v0.3.10" still describe the plugin as a **remote sidecar**, which
  was removed by ADR-0009.

**Recommendation.** Rewrite `contract.md` as *the contract at the current pin* (one section per
host service, each citing a file at the tag). Move the per-release history into
`docs/upstream/history.md`. The "When the pin moves again" checklist (`:900`) already asks for
this ("collapse the dual pin"), and it was never done.

### 5.2 Other documents

| Doc | Problem |
|---|---|
| `docs/known-issues.md:122` | "Blocked upstream: the adapter cannot mount … the only item that stops Grout connecting". Fixed in v0.3.13 (#520), and recorded as fixed in `upstream/v0.3.13-adapter-mounts.md`. |
| `docs/README.md` | Its "code in this tree" table lists `plugin.py`, `providers/`, `tests/`, `scripts/verify_provider.py`, `probe_*.py` and `check_platforms.py`, all deleted. It says "Nothing has been exercised through a real Ether listener yet", which contradicts the README. The ADR list stops at 0010, so 0011–0013 are missing. It quotes "742 hosted tests" (there are 1,079) and an upstream count of "6 shipped; 6 filed" (there are 33 request docs, 4 still open). The last paragraph says "the sidecar implements only the adapter, so Ether's item store is empty", which has been false since publish shipped. |
| `README.md` | Says "This repository contains one general-purpose provider (Internet Archive) … It names no other source and ships no source list or endpoints for one." **This conflicts with the code.** NoPayStation and Minerva ship and are **on by default** (`settings.schema.json`), their hosts are in the manifest's network allowlist, and community set lists are generated into the build (`emit_community.py`, `megathread.ts`). Either ADR-0002's claim was abandoned, which needs a superseding ADR, or the defaults should change. This is the one doc conflict with a legal and product dimension, so it is a decision for you rather than an edit. |
| `hosted/README.md` | Says 313 tests; says the manifest names `src/plugin.ts` (it names `hosted/dist/plugin.js`); says it is generated by `scripts/emit_manifest.py` (which does not exist); lists `/ether/sync` "every 24 h" and `/ether/job/prefetch` (the schedule is `/ether/job/maintain` every 15 min, and prefetch was deleted in `6e2a48d`); says firmware is "not implemented" (the routes exist); says Ether compiles the entry with esbuild (the plugin ships its own IIFE bundle). |
| `tools/grout-validation/README.md` | Says to run `python3 scripts/serve_adapter.py`, which was deleted. Should be `node hosted/src/dev-server.ts`. Its "what it found" section describes Python SQLite threading bugs in code that no longer exists. |
| `docs/plan.md`, `architecture.md`, `phases.md` | Still describe the sidecar plan, v0.3.10 and v0.3.11, and "local files deferred because this plugin is a remote sidecar". |
| `architecture.md:42`, `contract.md:745` | Describe a **two-level** `platform → game` kind. The manifest declares **one** level (`game`) under kind `platform`. |
| `setup.md`, `known-issues.md`, `plugin.ts` | "Starts ingesting within 15 minutes". Since #525 (v0.3.13) the first run is immediate; `contract.md:1017` lists this as a change still to make. |
| 28 docs | About 50 references to deleted Python modules and scripts, and 6 broken relative links: `catalogue.md`, `metadata-sources.md`, `hosted-plan.md`, `hosted-runtime.md`, `upstream/09-…md`, `upstream/hosted-support.md`. `docs/README.md` asks readers to translate `providers/x.py` mentally, which is a workaround for drift rather than a fix. |
| `docs/upstream/README.md` | Says "**Both are fixed for v0.3.14 … but they are on a branch, not on main**". Both are now in the v0.3.14 tag. |

---

## 6. Upstream Ether

### 6.1 Status of what has been filed

| Issue | State at the time of this audit | Action here |
|---|---|---|
| #572 viewer resolve told 5 s, killed after 1 s | **Fixed on `integration/0314`, ships in v0.3.15** | D1: drop the hard-coded 1 s on adoption |
| #575 a passing Test's message is discarded | **Fixed for v0.3.15** | None needed. `/ether/test` already returns a message |
| #573 7z/RAR members cannot be streamed to a client | Open | Workaround in place (`memberBlobSource`) |
| #574 a release source can only select video files | Open | Magnet and Minerva paths say so in their reasons |
| #576 multi-file items | Open | Re-measure after a re-import (B1 inflated it), and note that MAME multi-chip cartridges would not become playable by asking per part |
| #447–#556 (29 issues) | Closed, completed | Docs still describe several of them as open (§5) |

### 6.2 New requests that are reasonable to make

Each is small, has a concrete measurement or source line behind it, and fits how earlier requests
were accepted.

| # | Request | Evidence | What it unlocks |
|---|---|---|---|
| U1 | **Let a scheduled call start a continuation job**: honour a `{job: …}` reply from a `schedule` entry the way an action does. | `events.go:341` makes a plain `m.Call` and drops the reply. | A first build that runs continuously at low priority (`lowerJobPriority`, `WaitBackground`), with progress and a cancel button, without anyone clicking. Removes the D2 trade-off entirely. |
| U2 | **Keep "still preparing" separate from "no source" on kind-media.** When the resolve deadline expires with a job still running, answer 503 + `Retry-After` (or a `pending` code), not 409 `no_source`. | `kindresolver.go:622` maps 202 to `ErrNotAvailable`, which `media.go:107` maps to 409. | Grout and the console can retry automatically. Today the first cold play of a large platform fails permanently from the user's point of view (B6). |
| U3 | **Give resolver jobs their own slot, or report why one did not start.** | `action_jobs.go:95` counts owner jobs and resolver jobs together against a limit of two. | Plays during a manual build start their preparation instead of silently failing (B7). |
| U4 | **Let a plugin see its own KV usage** (`kv.usage()` → `{bytes, keys, quotaBytes, quotaKeys}`). | Quota enforced at `store.go:513`; the guest has `get/put/delete/list` only (`wasm/js.go:267`). | Saves can refuse early with a clear message, and caches can evict before they starve saves (B3). |

Not recommended: asking for a larger KV quota. The blob cache already exists for large data, and
the plugin should use it (B3).

---

## 7. Suggested order of work

1. ~~Fix B1 and B8~~ — done on this branch. Next: re-import the live install, then update ether#576
   with the re-measured share, and note that MAME multi-chip cartridges would not become
   playable by asking per part.
2. ~~**Fix CI (B4)**~~ — done.
3. ~~B2~~ done on this branch. ~~**Fix the misleading comments**~~ (`plugin.ts:1141,1503`, `resolve.ts:225`, the
   "five-minute" comments) — done.
4. ~~**Move the archive.org file-list cache to the blob store (B3)**~~ — done; KV use on the live
   install is still to be measured.
5. ~~**Rewrite `contract.md` for the current pin**, then sweep the README, `hosted/README.md`,
   `docs/README.md` and `known-issues.md` (§5)~~ — done in the docs consolidation.
6. ~~**Decide on the ADR-0002 conflict**~~ — ADR-0014.
7. **File U2 and U1;** U3 and U4 can go together. All four are filed: U2 as #580, U1, U3 and U4 as #589–591.
8. **When v0.3.15 is tagged:** D1, D8, and re-read the #572 fix at the tag.
