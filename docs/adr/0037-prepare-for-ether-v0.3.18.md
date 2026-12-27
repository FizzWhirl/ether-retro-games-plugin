# ADR-0037: Use Ether v0.3.18's changes where they help, keeping v0.3.17 working

- **Status:** Accepted
- **Date:** 2026-11-22
- **Related:** [ADR-0033](0033-adopt-ether-v0.3.17.md) (the pin), [ADR-0036](0036-owner-model-in-maintenance.md),
  [upstream/contract.md](../upstream/contract.md) ("v0.3.18 candidate")

## Context

Ether's `main` at `140d36602` (2026-11-22) carries the v0.3.18 release notes and every change this plugin
asked for that was confirmed for it: #641, #667, #669, #682–#685, #688, #699, #702, #703, #704. It is not
tagged. It was built from source, run on the test instance (it migrates the database: `plugin_items.pinned`,
`plugin_sync_state.guard_json`, new tables; a snapshot is taken first), and read where the plugin relies on
it. The pin stays v0.3.17 until the tag exists; every change below is detected, so the plugin behaves as
before on v0.3.17.

## Decision

- **`http.fetchMany` (#703) for archive.org's `/metadata` reads.** `ArchiveOrgProvider.filesMany` reads the
  items a search answers six at a time (Ether's per-origin limit), signed with the account's headers, and
  sends an item the batch could not read as an ordinary success (a refusal, a busy answer, an error, a
  batch over the size cap) through the single read, which signs in again and retries. `verified`,
  `wrappers`, `candidates` and `sets` use it, and the resumable set-index build reads the next six unread
  sets together. Only where the host has `fetchMany` (`canBatch`): on v0.3.17 reads stay one at a time,
  with the deadline checked between them as before. Measured on the candidate: a preparation job's
  searches took 4.6 s in one call (about 30 reads one after another were 13.6 s, another title).
- **Restricted items are hashed by the host, signed** (`http.hash` headers, #660 in v0.3.17; kept across a
  strict-subdomain redirect from v0.3.18, #688). `withArchiveAccount` sends the hash straight to the
  storage node, so it works on v0.3.17 too; a host that drops the headers reads a 401, which is
  "unavailable", and the file is downloaded as before. Before, such a file was always downloaded.
- **`ai.complete` (#669):** the maintenance step of ADR-0036 now has a host to run on. On the test instance
  no model is configured, so it waits an hour and says why.
- **No change needed for:** #699 (the string leak is fixed; the binary reads and revision memos stay, they
  are cheaper either way), #641 (a failed first candidate now drops Ether's cached list, so ADR-0032's
  re-ask rule fires again), #683 (resolves keep a free instance), #685 (re-index no longer holds the
  writer), #688 (signed downloads already go to the storage node), #684 (no NZB sources here).
- **Not used:** #682 (`kinds.browse` is not called), #702 (a model on the search path; RomM clients send
  plain text and ADR-0036's aliases are built ahead of time), #704 (`cachedBy`), #667 (TorBox keeps
  large torrents only as a zip and `allow_zip=false` cannot change that; #709).

## Consequences

- Faster preparation jobs and set-index builds on v0.3.18; the same behaviour on v0.3.17.
- Restricted archive.org items are checked without downloading them, where the account works.
- To do when v0.3.18 is tagged: re-read the contract at the tag, re-vendor the manifest schema, move the
  pin (as ADR-0033 did).
