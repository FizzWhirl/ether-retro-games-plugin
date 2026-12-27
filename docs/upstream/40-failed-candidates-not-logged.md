---
labels: enhancement
---

> Filed: [#641](https://github.com/braedonsaunders/ether/issues/641) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`), which is also `main` (`0537672ad`) on that date:
> `internal/kindstream/kindstream.go` and `internal/plugins/adapters/kindresolver.go` are identical at
> both. No open or closed issue asks for this.
> **Fixed for v0.3.17: skipped failures logged at WARN with plugin/library/item/source/pattern/error, and a fallback after a failure that contradicts the plugin's answer is not saved as the resolution.** Reported 2026-11-20/21 by the maintainer on the issue. **Released in v0.3.17** (tag `15b186afa`, 2026-11-21) as described, re-read at the tag. The issue stays open: on 2026-11-21 the maintainer named two gaps fixed for v0.3.18 — a plugin-answer failure leaves the cached `/resolve` candidate list to be replayed for 15 minutes, and a missing named member counts as "release down" rather than the plugin's wrong answer.

**kinds: a source that fails to open is not reported when a later source opens, and the fallback is saved as the item's resolution**

## What happens

A kind resolve can answer with several playable sources, best first. `kindstream.OpenSources` tries
them in order and returns the first that opens. The errors from the sources before it are collected
and then dropped: nothing is logged, the console shows nothing, and the plugin is not told. The
source that opened is then saved as the part's resolution, so later plays use it directly without
resolving again.

So when the first choice fails for a reason that is the plugin's mistake, the item still plays, but
it plays a different source from the one chosen, nothing says so, and that source sticks.

## Example

Two release sources for one title, one per regional release of it, each a torrent of a ZIP with a
`container` naming the member to serve. The first source named a member that was not in its ZIP
(the name differed in case and extension), so `selectArchiveMember` failed with `archive member "…"
not found`. Ether opened the second source and served the other region's file with a 200.

The log showed two `debrid release ready` lines 1.5 s apart and nothing else. Finding the cause
meant reading `OpenSources` and `selectArchiveMember`.

## Where

- `internal/kindstream/kindstream.go`, `OpenSources`: on the first success it returns
  `bs, cand, nil`, and the errors gathered so far are discarded. They are joined into the returned
  error only when every source fails.
- `internal/plugins/adapters/kindresolver.go`, both `OpenSources` calls in the part resolve (the
  stored-candidate failover and the fresh resolve): the winning source goes to `saveAndReturn`, which
  calls `SavePartResolution`, with no record that an earlier candidate failed.

## Proposed

1. **Log each candidate that failed when a later one opened**, at `WARN`, with the plugin, library,
   item, the failed source's id and pattern, and the error. These are the fields the resolver already
   logs for `ErrArchiveUnstreamable`.
2. Optionally, **return the skipped errors along with the winning source**, so the resolver can show
   them in the console's item view. It could then also decline to save a fallback as the item's
   resolution when an earlier candidate failed for a reason that points at the plugin's answer (a
   missing archive member, an out-of-range index) rather than at a host being unavailable.

The first is enough to make this kind of failure findable.
