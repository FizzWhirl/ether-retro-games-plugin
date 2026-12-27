# ADR-0014: Sources are indexers and providers; the r-Roms index is built at runtime

- **Status:** Accepted
- **Date:** 2026-11-19
- **Supersedes:** the "names no source" and operator-directory parts of [ADR-0002](0002-provider-agnosticism.md)
- **Related:** [ADR-0010](0010-stream-unverified-as-last-resort.md), [architecture review](../audits/2026-11-18-architecture-review.md) step 7

## Context

ADR-0002 said the plugin is agnostic: it names no source, ships one general provider, and loads
anything else from operator directories. The code had stopped matching that:

- It names four sources — Internet Archive, NoPayStation, Minerva and the r-Roms megathread — and
  three of them were on by default.
- It shipped a list of links: `sources/community.ts`, 309 sets generated from the r-Roms pages at
  one commit and bundled into the build. A second copy of the same data was fetched at runtime by
  `sources/megathread.ts`.
- It carried two generic "bring your own source" mechanisms — an open-directory reader and a magnet
  list — that were inert until an operator wrote JSON into an advanced setting, and that fitted
  neither the model the operator holds nor the one the code used.
- The provider contract (`PlaybackProvider`) was only one of three paths to bytes; Minerva and the
  magnet list were special cases in the resolve route.

The operator's model is the one this records: **a source finds content, delivers it, or both.**

## Decision

**Three roles, named in code (`hosted/src/providers/roles.ts`):**

| Role | Question it answers | Sources |
| --- | --- | --- |
| Set finder (indexer) | Which sets exist for this platform? | Internet Archive search; the r-Roms index |
| Expander | Which files does this set hold? | Internet Archive (item metadata, published digests); Minerva (its listing, one torrent per set) |
| Provider | Deliver the bytes for this file | Internet Archive and NoPayStation over HTTP — hashed and checked against the DAT; Minerva through Ether's debrid as a `release` — never held, so never checked |

NoPayStation finds and delivers from one published catalogue. Verification is not a role: it stays
in the core (`sources/verify.ts`) and no source vouches for its own bytes. ADR-0010's ordering
stands — unverified answers (Minerva) only after every verified one.

**The r-Roms megathread is an indexer, built at runtime, not a bundled list.** `sources/rroms.ts`
is the generator's extraction ported to the plugin: the same decoding, per-link attribution,
hand-checked alias and rename tables, and refusal of mirrors that publish no listing. A job fetches
the 32 pages that carry sets, stores the index in the blob cache, and rebuilds it weekly; a page that
fails keeps its previous entries; a lookup reads the stored index and never touches the network. It
names Internet Archive items (expanded by Internet Archive) and Minerva sets (Minerva's only source of
sets). It has its own toggle, on by default.

Checked live on 2026-11-19 against the bundled snapshot before it was deleted: **318 sets across 41
platforms; all 76 Minerva sets and every Internet Archive set the old runtime fetch found are
present**, plus 10 more. One rule deliberately differs from the generator: an Internet Archive item
that holds several systems (`example-ni-roms`, `ExampleCubeSet`) is indexed for every platform whose row names
it, where the generator's global dedupe gave it to the first page only.

**Removed:** the open-directory and magnet-list providers, the `sourceDescriptors` advanced setting,
`sources/community.ts`, `scripts/emit_community.py`, `sources/megathread.ts`, and the stale
`providers` secret. Ranking results by whether the operator's debrid already holds them moved from the
magnet list to Minerva, which is now the only debrid path.

## Consequences

- What ships is code and routing — which r-Roms page covers which console, the same kind of fact as a
  pinned DAT URL — and no list of links. The README's statement to that effect is true again.
- A fresh install needs `raw.githubusercontent.com` (already in the network allowlist) once, inside a
  job, before the curated sets exist; until then Internet Archive search still works and Minerva has
  nothing to look in.
- Turning r-Roms off leaves Internet Archive on search alone and Minerva with no sets. That is said in
  Minerva's reasons rather than looking like "no match".
- Minerva cannot play a ROM until Ether can select a non-video file from a torrent
  ([ether#574](https://github.com/braedonsaunders/ether/issues/574), open). It indexes correctly and
  says so in its reasons.
- Adding a source is now a change to this repository: a new finder, expander or provider implementing
  the role types. Operator-supplied directories (ADR-0002) are not part of the hosted build.
- Still open: making NoPayStation's catalogue reach a first play the way the Internet Archive collection
  index does, and putting Minerva behind the same lookup path rather than a `release` call after the
  tiers. Both are follow-ups in the architecture review, not part of this decision.
