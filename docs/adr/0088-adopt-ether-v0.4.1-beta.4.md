# ADR-0088: Adopt Ether v0.4.1-beta.4, still a beta pin

- **Status:** Accepted; superseded as the pin by [ADR-0089](0089-adopt-ether-v0.4.1.md)
- **Date:** 2026-12-15
- **Supersedes:** [ADR-0084](0084-adopt-ether-v0.4.1-beta.1.md) as the pin
- **Amends:** [ADR-0087](0087-follow-finished-ether-releases.md), decision 2 (the beta exception)
- **Related:** `docs/upstream/contract.md` ("In the pin since `696c0ba7d`"), ether#1413

## Context

ADR-0087 keeps the pin at v0.4.1-beta.1 until v0.4.1 ships. Three betas followed. v0.4.1-beta.2 fixes
ether#1413: an adapter's download tickets are served under the adapter's own mount
(`/romm/.ether-media/<ticket>`), so a reverse proxy that forwards only `/romm` now carries downloads
too. beta.3 and beta.4 add fixes a plugin benefits from without asking: a successful call clears the
recent-failure count that auto-disables a plugin, permissions survive a reinstall, a seek during a
long play keeps its ticket. The owner decided on 2026-12-15 to move to the beta now, because it
brings fixes, rather than wait for v0.4.1.

## Decision

1. **Pin to v0.4.1-beta.4** (`460655c6b`), built from source. `minEther` is `0.4.1-beta.4`, and
   `.github/ether-release`, so CI's and the release's `ether plugin check`, is `v0.4.1-beta.4`. The
   manifest schema at the tag is unchanged from beta.1.
2. **ADR-0087's exception now names beta.4**: the pin moves to v0.4.1 when it ships, and from then
   on only to finished releases.
3. **Downloads are redirected under `/romm`.** Nothing in the plugin builds the path: Ether's
   `frontend.streamURL` returns it. The test host mints the same shape, so the content route's tests
   check what a real install answers.

## Consequences

- An owner behind a reverse proxy needs only `/romm` passed through; the `/ether/v1/kind-media/` rule
  (operating.md, before this) can go. Ether still serves the same tickets at that server-wide path.
- The plugin installs only on Ether 0.4.1-beta.4 or later; an owner on beta.1 to beta.3 updates first.
- Measured on the test instance (beta.4 since 2026-12-14; backup `~/.ether-test/romm/backups/pre-beta4`):
  a download's 302 is `/romm/.ether-media/<ticket>`, and that URL answers a 1 MiB range with 206, with
  and without the client's token. Grout's own client code passes every check against it except the
  device flow, which waits for a person to approve.
