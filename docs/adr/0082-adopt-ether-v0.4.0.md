# ADR-0082: Adopt Ether v0.4.0

- **Status:** Accepted
- **Date:** 2026-12-12
- **Supersedes:** [ADR-0078](0078-adopt-ether-v0.3.35.md) as the pin
- **Related:** [ADR-0045](0045-follow-ether-head.md), [ADR-0001](0001-adapter-authentication-strategy.md),
  `docs/upstream/contract.md` ("In the pin since `54a8106a7`"), issues #21 (the spec) and #22,
  ether#1331, ether#1358, ether#1371

## Context

The pin was v0.3.35 (`54a8106a7`). Ether v0.4.0 (`0065701b6`, released 2026-12-12, 1,581 commits
later) ships the three things this plugin asked for: accepted-digest lists on a playable source
(ether#1331), device pairing on a token adapter (ether#1371) and a guided setup that can hold a
whole first run (ether#1358). Until the pin moves the plugin can use none of them. v0.4.0 also
migrates the database one way on first start.

Everything under `internal/plugins` and `internal/kindstream`, the adapter pairing in
`internal/identity` and `internal/admin`, and the console's setup wizard was read at v0.4.0. Nothing
the plugin does today breaks: the scalar digests, `label`/`hint` setup steps and the `none_lan`
adapter are all still accepted. The new shapes, and their limits, are in the contract's "In the pin
since `54a8106a7`". Three of those limits shape the work that follows:

- **A pairing route can make one host call and nothing else.** No KV, no log; so the device record
  Argosy's save negotiation needs is made on the client's first authenticated request, not at pairing.
- **Each accepted-digest kind is checked on its own, and `size` is one value.** A source lists a
  digest kind only when every dump it accepts has one, and declares no `size` when they differ.
- **A setup step's `body` is one paragraph of at most 300 characters**, and an `appToken` step fails
  while the adapter is off under Apps, so the RomM app step comes before pairing.

## Decision

1. **Pin to v0.4.0** (`0065701b6`), built from source. `minEther` is `0.4.0`, so an older Ether
   refuses the install; `.github/ether-release`, and so CI's and the release's `ether plugin check`,
   is `v0.4.0`. The manifest schema is re-vendored (`pairingPaths`, the `source` integration role,
   `metadata` providers).
2. **No other code changes in this step.** No code existed only for v0.3.35: the `none_lan` adapter,
   the plugin's own device code and the single-digest sources are what the pairing and digest tickets
   of #21 replace, and they still work on v0.4.0 until then.

## Consequences

- The test instance runs v0.4.0 (`~/.ether-test/builds/0065701b6/ether`); its data folder from before
  the swap, which v0.4.0 migrated, is kept at `~/.ether-test/romm/backups/before-ether-0.4.0`.
- The plugin installs only on Ether 0.4.0 or later.
- ether#1331, ether#1358 and ether#1371 are released; the upstream record lists them under v0.4.0.
