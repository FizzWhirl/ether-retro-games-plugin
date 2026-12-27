# ADR-0040: Adopt Ether v0.3.18

- **Status:** Accepted
- **Date:** 2026-11-23
- **Supersedes:** the v0.3.17 pin ([ADR-0033](0033-adopt-ether-v0.3.17.md))
- **Completes:** [ADR-0037](0037-prepare-for-ether-v0.3.18.md) (use v0.3.18's changes, keep v0.3.17
  working), whose code was written against `main` at `140d36602` and is now checked at the tag
- **Related:** [upstream/contract.md](../upstream/contract.md), [upstream/README.md](../upstream/README.md),
  [ADR-0036](0036-owner-model-in-maintenance.md), [ADR-0038](0038-requests-answered-by-the-model.md)

## Context

Ether v0.3.18 (tag `v0.3.18`, commit `c4d38c61f`, released 2026-11-22) is 51 commits past the
`140d36602` that ADR-0037 read; the plugin's test instance has run it since 2026-11-22. Read in source
at the tag, it ships every request that was open at v0.3.17:

| Request | What shipped |
| --- | --- |
| [40](../upstream/40-failed-candidates-not-logged.md), #641 | A failure on the plugin's own answer drops the cached candidate list; a missing named member is that failure |
| [46](../upstream/46-torbox-zips-large-torrents.md), #667, [52](../upstream/52-read-inside-debrid-zip.md), #709 | `allow_zip=false`, and the named file is read from inside a zip-only TorBox torrent |
| [48](../upstream/48-plugin-fetch-drops-credentials-on-subdomain-redirect.md), #688 | Credentials follow a redirect to a strict same-site subdomain, or to a `keepHeadersOnRedirect` host |
| [49](../upstream/49-guest-strings-never-freed.md), #699 | Strings crossing the guest boundary are freed |
| [50](../upstream/50-concurrent-host-fetches.md), #703 | `http.fetchMany`, at most six plugin fetches to one origin |
| [51](../upstream/51-plugin-release-sources-always-cached-only.md), #708 | Release sources follow the owner's "Cached torrents only" (`0b0c04357`) |

Plus `ai.complete` (#669) and its search-route opt-in (#702), which ADR-0036 and ADR-0038 already use.

Re-reading every contract section at the tag found these changes the plugin did not ask for, and which
reach it:

1. **The pool has lanes** (#683). With `poolSize` 4, background calls hold at most **2** instances (3 on
   v0.3.17), every non-resolve call at most 3, and a resolve waits first in line with its wait not
   counted against its deadline. Owner and resolver jobs share the 2 job slots.
2. **Kind stream sources check every redirect hop** against the network allowlist, and carry headers
   across a redirect by the same trusted-host rule as `http.fetch` (`wrapRedirectClient`). On v0.3.17
   only the first URL was checked.
3. **A debrid's zip member is inflated inside the open** (`extractCompressedZipMember`) when it is
   deflated, and refused when larger than the source's `maxBytes`; a stored member streams directly.
4. **All-permanent failures are a new 422 `source_unplayable`** on the media route.
5. Smaller: a ZIP container's member is found by reading the central directory and one local header;
   the owner's pool ceiling can be raised to 16; `kinds.browse` gains `total`; `pinned` items survive a
   pull sync's re-walk.

Measured on the test instance on 2026-11-23: a zip-only TorBox torrent is readable file by file; a
1,193-file N64 torrent lists every file in `release_files`; 32–64 MB N64 games play from TorBox in
4–8 s; a "cached" torrent can be partial (a `.<hash>.parts` placeholder and one game); `release_files`
omits `cached` and `files` when they are empty; `http.fetchToCache` stops at ten minutes whatever
`timeoutMs` asks (filed as [#730](https://github.com/braedonsaunders/ether/issues/730), draft
[53](../upstream/53-fetch-to-cache-ten-minute-cap.md)); a source within its `maxBytes` is read whole
and checked, a larger one streams behind `verifyingByteSource`, and a compressed archive member larger
than `maxBytes` is refused.

`schemas/plugin-manifest.v1.json` at the tag adds `permissions.ai` and `frontendAdapters[].searchPaths`
and rewords `poolSize`. `manifest.json` (0.52.0) validates against both it and v0.3.17's schema.

## Decision

**Pin v0.3.18, and change no behaviour in this adoption.**

- `docs/upstream/contract.md` is re-read at the tag; the "v0.3.18 candidate" section and the "Open
  upstream" entries that shipped are folded into the pinned sections, and `ai.complete` gets its own
  section. `schemas/plugin-manifest.v1.json` is re-vendored from the tag.
- **Detection stays.** `typeof http.fetchMany === "function"` (`canBatch`), `host.ai?.complete`
  (`modelOf`, `romm/ai-search.ts`), `typeof cache.delete === "function"` and the rest of ADR-0033's
  tests. Nothing tells a plugin which host it runs on, and a host can be older than the pin.
- **The v0.3.17 and v0.3.16 paths stay**: `archive-storage.ts` (signed downloads to the storage node),
  binary reads and revision keys against the string leak, one-at-a-time `/metadata` reads, and
  everything ADR-0033 kept. Each is harmless on v0.3.18.
- **Not adopted here**, each needing its own decision: `release.fileCount` and `release.cachedOnly`,
  `keepHeadersOnRedirect` (archive.org's storage nodes are strict subdomains and need none), `cachedBy`,
  `kinds.browse`'s `total`.

## Consequences

What the plugin now relies on, at the pin:

- Signed archive.org downloads and hashes may go through `/download/…`; the storage-node lookup is an
  optimisation there, not a workaround.
- ADR-0032's re-ask rule fires again **for a stream whose declared digest or named member was wrong**:
  Ether drops its cached list and asks the plugin. A stream that timed out or failed on the network
  still replays the cached list, so it is still not held back (ADR-0033's first open point).
- Minerva sets TorBox holds only as a zip play from TorBox, and `release_files` lists their games, so
  ADR-0034's "held, inside the debrid's zip" verdict now usually reads "held".
- Guest memory no longer grows with every call, so the instance high-water marks measured on v0.3.17
  are not expected; not re-measured.

What this adoption leaves open, for a later decision:

- **Job lanes are narrower.** ADR-0022 counted on three job slots: two for background work
  (maintenance and the parallel build) and the third for a play's preparation. v0.3.18 gives owner and
  resolver jobs 2 together. While two long job steps run, a pending resolve's preparation job cannot
  start a call until one ends, so a first play can wait the length of a background step, and its
  resolve may answer 503 `preparing` after Ether's 25 s. Not measured. `poolSize` 5 would restore 3 job slots, but the owner's default
  ceiling is 4, so it needs the owner to raise it.
- **The 16 MiB `maxBytes` on a debrid release** (`STREAM_VERIFIED_ABOVE`, `routes/kinds.ts`) is skipped
  for container members but not for a file inside TorBox's own zip. If TorBox stores that file
  deflated, Ether inflates it inside the open and refuses it above 16 MiB (`extractCompressedZipMember`,
  `ErrSizeLimitExceeded`), and the archive.org source behind it is served instead. The measured N64
  plays suggest TorBox stores members; not checked member by member.
- **Every redirect hop of a stream must be an allowed host.** archive.org's storage nodes are covered
  by `*.archive.org`; a Minerva or GitHub source that redirects to a host outside
  `permissions.network` now fails its open where v0.3.17 served it. No such failure has been seen.
- **TorBox's cache check is blind to zip-only torrents** unless Ether knows the torrent has 100 files
  or more. The plugin knows each Minerva set's file count and could send it as `release.fileCount` or
  `fileCount` on `release_files`; it sends neither, and relies on Ether having seen the torrent's file
  list before (`likelyZipOnly` reads a recorded list).
- A play whose every source failed permanently answers 422 `source_unplayable`, which Grout and
  Argosy see as a plain failure. Not tested in either client.
- Not verified at the tag: Ether's Go manifest validator was not run on `manifest.json`; only the JSON
  Schema was.

## Addendum, 2026-11-23: no path for an older Ether

`AGENTS.md` now says the plugin keeps no code that exists only for an older Ether, an old settings
key or an old stored format. Applied to this pin:

- **What v0.3.18 always has is required and called as given**: `http.fetchMany`, `http.fetchToCache`,
  `http.hash`, `cache.read`, `cache.delete`, `archive.read`, `archive.extract`, `kinds.visible`,
  `kv.usage`, `runtime.limits` (with `readBytes`), `__ether_host_binary`, the upsert counts and the
  request's `bodyBase64`. The run-time tests ADR-0030, ADR-0032 and ADR-0037 described
  (`canDeleteCache`, `verifiesDeclaredDigests`, the flagged-member probe, `canBatch`) and the paths
  behind a negative answer (`zip-rescue.ts`, the guest CRC check, fixed 25-item upsert batches, the
  one-by-one metadata reads, a JSON-only request body) are deleted. What a permission or the owner
  decides on v0.3.18 itself is still tested: `ai.complete`, `sources.resolve`, settings, folders.
- **Stored formats from older builds are rebuilt, not read**: the index's KV layout, the set index's
  version-1 lookup record and its re-keying, the LaunchBox layout-1 blob, a dump cursor's KV chunks,
  Minerva's inline values, the old single lease key, and the revision backfill. Each now reads as
  absent, which is what makes maintenance rebuild it; no import format moved.
- **Workarounds for bugs v0.3.18 fixed are deleted**: `archive-storage.ts` (#688; ADR-0041's
  addendum). The binary reads and revision keys built against #699 stay, because they are cheaper on
  v0.3.18 too.

Kept deliberately: the ADR-0019 guard (a resolve never overruns), because on v0.3.18 a resolve that
times out still answers nothing; the save records' FNV-1a to MD5 upgrade, because saves are the
owner's data and cannot be rebuilt.
