# ADR-0008: Adopt Ether v0.3.11

- **Status:** Superseded as the pin: the plugin now targets Ether v0.3.14, recorded in
  [upstream/contract.md](../upstream/contract.md) (2026-11-19)
- **Date:** 2026-11-15
- **Supersedes:** [ADR-0005](0005-adopt-ether-v0.3.10.md) as the current pin
- **Amends:** [ADR-0006](0006-verify-with-published-digest.md) (a `release` source
  is now possible), [ADR-0007](0007-index-sets-ranked-newest-first.md) (the
  hosted 7z limit is unchanged)
- **Related:** [upstream/contract.md](../upstream/contract.md)

## Context

v0.3.11 shipped on 2026-11-15 at tag `cd93361`. Twelve days of this repository's
design rested on it being *unreleased*, and this repository said so in the README,
the plan, the hosted runtime notes, and its own error strings. That framing is now
wrong and had to be removed rather than left to rot.

Two things had to be checked before adopting it, because the tag was cut at
`cd93361` and the pre-release work was read at PR
[#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706`:

1. **Did the behaviours carry over?** A different commit is not the same file.
2. **Did anything we documented turn out to be described wrongly?**

Both were answered by reading the source at `cd93361`, not the release notes.
Recorded in [contract.md](../upstream/contract.md#v0311-at-the-tag-re-read-after-release).

## Findings

- **`release.file` / `release.fileIndex` carried over** — verified in
  `internal/plugins/adapters/kindresolver.go`. A ROM torrent is openable, which is
  what `providers/magnet.py`'s `selects_members` gate waits for.
- **`archive.open` is still ZIP-only** — `openDataZIP` calls `zip.NewReader` and
  nothing else is wired. [#502](https://github.com/braedonsaunders/ether/issues/502)
  is still open, so 7z/rar sets remain unreachable through the hosted path. The
  release notes' "ZIP members can be read in pieces" (#477) is a read-window
  improvement, not a new format.
- **The manifest schema is byte-identical** to what `schemas/` already vendored.
- **`ResolutionCacheMaxTTL` is still 15 minutes.**
- **One claim was simply wrong.** The docs said the viewer paths were "clamped to
  30 s and 10,000 units". `Manager.DeadlineFor` is *per route* — `/ether/view` gets
  **2 s**, `/ether/v1/kinds/…/resolve` **5 s**, `/stream/` **3 s**, and only the
  `default` arm is 30 s. Separately, 10,000 units is `wasm.Limits.UnitBudget`'s
  unset fallback, not a viewer clamp, and the remote runtime has no unit accounting
  at all. Neither half of the sentence was true.
- **New and useful:** `/ether/job/`, `/ether/v1/setup/`, `/ether/action/`,
  `/ether/tool/` and `/ether/event` now get the granted runtime deadline — 12 h by
  default. That is [#475](https://github.com/braedonsaunders/ether/issues/475), and
  it is exactly the budget the build, prefetch and index jobs were written for.

## Decision

Adopt v0.3.11 (`cd93361`) as the current pin. The hosted build targets it and
nothing else. The Python plugin continues to run on **both** releases.

## Consequences

- **The hosted build's hard switch is now legitimate.** It refused v0.3.10 on
  purpose because the data services did not exist; they do now, and that refusal is
  a version check rather than a gap.
- **The Python plugin must keep a v0.3.10 path, and this is not a formality.**
  v0.3.10 shipped **one day** before v0.3.11, so an installed base exists that
  cannot use a v0.3.11 behaviour. `selects_members` therefore stays `false` by
  default: a plugin cannot ask the host its version (the manifest has no
  minimum-version field), so the operator states it.
- **The deadline is the number to design against, and it is per route.** A resolve
  has 5 s, not 30 s. Nothing on the viewer path may do live multi-request work;
  resolution is a cache read or a `blobRef` serve, and the owner page is a static
  render inside 2 s.
- **`INLINE_LIMIT` is really a throughput budget, and 5 s makes it tighter than it
  reads.** 32 MiB verified inline needs **~6.4 MB/s sustained** to finish inside the
  5 s resolve deadline. Measured on live archive.org the real figure is **1.0–2.6
  MB/s** with up to **1.18 s** to first byte, so 32 MiB takes over half a minute.
- **Resolved by using the deadline the host declares, not a constant.** Ether sends
  `X-Ether-Deadline` (RFC 3339, absolute — `manager.go:582`) on every call, so the
  resolve route now derives its inline budget from it (`intake/budget.ts`). At the
  5 s `/resolve` that is **2.50 MiB**; a job passing `Infinity` still gets the full
  coverage. The estimate uses the slowest measured rate as a floor and holds back
  2.5 s for the handshake and hashing, because spending the whole budget on transfer
  times out *after* the bytes are paid for.
- **What that costs, stated plainly.** Measured on `no-intro_snes_example` (5,411 plain
  archives: p50 0.67 MiB, p90 1.61 MiB, p99 2.87 MiB), a 2.50 MiB inline budget
  covers the median and p90 but **not p99** — so roughly the largest 5% of SNES
  archives need a prefetch before first play. That is a real regression against the
  30 s assumption this was designed on, and it is the price of the measured deadline.

- **First play on a cold cache is not reliable inside 5 s, and the trace says so.**
  `scripts/trace_title.ts` walked three SNES games end to end against live
  archive.org:

  | game | result |
  | --- | --- |
  | SNES game 1 | 0 sources in 3.13 s — searched, found nothing in time |
  | SNES game 2 | 1 source, over the deadline |
  | SNES game 3 | 0 sources in **6.03 s** — two searches alone exhausted the budget |

  So a single archive.org search can consume the whole route. The tier guard stops
  the resolver from *adding* to an overrun and turns it into a stated reason, but it
  cannot make a slow search fast — there is no way to abort a host fetch. **The
  reliable path is prefetch**, which is why moving that work to `/ether/job/` (12 h)
  matters more than any tuning of the viewer path.
- **Background work belongs on `/ether/job/`, `/ether/action/` or a schedule.**
  Those are the routes that are promoted to the granted deadline.
- The dual-pin language is collapsed: one released pin now, with v0.3.10 recorded
  as a *supported* version rather than a future one.
