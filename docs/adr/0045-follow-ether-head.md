# ADR-0045: Follow Ether's head, not its releases

*2026-11-25. Supersedes the "latest release" pin of [ADR-0043](0043-adopt-ether-v0.3.20.md).*

## Context

Fixes this plugin waits on land on Ether's `lab/0317-preview` branch a day or more before a release.
On 2026-11-25 there was no release after v0.3.20, while the branch held 246 commits more, among them
#770 (a large resumable download could never finish in a near-full cache, so PSP discs over ~600 MB
failed) and #766 (the undo journal copied every item a republish touched).

## Decision

The plugin pins to a commit of Ether's head, built from source, recorded in
[`contract.md`](../upstream/contract.md): now `efc59340f` with v0.3.20's install review fix
(`26d15a67b`, not on the branch) applied on top, built as `0.3.20-lab.c8dbabfa1`. The rules of the
release pin still hold: every host claim is read at that commit, nothing is kept for an older host, and
the pin moves by re-reading what changed.

Adopted at this pin:

- `sync.undo: "ids"` for the catalogue kind (#766).
- Every value of a repeated query key: `mergeQuery` keeps them all and `/api/roms` reads every
  `platform_ids` (`06fb054cc`).
- #770 needs no plugin change; large downloads simply finish.

## Consequences

- The test instance runs the head build. Its database was migrated; the copy taken before is
  `backup-pre-head` beside the data directory, and Ether's own `ether.db.pre-migrate.bak`.
- A head commit can carry a regression a release would have caught; the gate and a live check on the
  test instance are the guard.
- Not adopted, with reasons in the contract: absolute stream URLs, `anyGroups`, adapter icons (the
  package ships no logo), `recording`.
