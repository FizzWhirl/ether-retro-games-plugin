# ADR-0084: Adopt Ether v0.4.1-beta.1, a beta pin

- **Status:** Accepted; superseded as the pin by [ADR-0088](0088-adopt-ether-v0.4.1-beta.4.md)
- **Date:** 2026-12-13
- **Supersedes:** [ADR-0082](0082-adopt-ether-v0.4.0.md) as the pin
- **Related:** [ADR-0045](0045-follow-ether-head.md), [ADR-0083](0083-pair-through-ether.md),
  `docs/upstream/contract.md` ("In the pin since `0065701b6`"), issues #21, #24 and #25, ether#1387,
  ether#1413

## Context

The pin was v0.4.0 (`0065701b6`). Pairing Grout and Argosy through Ether ([ADR-0083](0083-pair-through-ether.md))
was built on it and parked: both clients ask `GET /api/heartbeat` with no token before they pair (Grout
at every launch too), which v0.4.0 answers 401 before the plugin, and Argosy's code field takes 8
characters where Ether's one-time codes were 10 (ether#1387, draft
[74](../upstream/74-adapter-public-heartbeat.md)).

Ether v0.4.1-beta.1 (`696c0ba7d`, a pre-release, 2026-12-12) fixes both: an adapter may list
`publicPaths`, exact subpaths an uncredentialed GET reaches with no viewer and no host calls, and
`pairingCodeLength` (6 to 10) for the codes Connect apps makes. Everything under `internal/plugins`,
the adapter pairing in `internal/identity` and `internal/admin`, and the setup wizard was read at the
tag; the shapes are in the contract.

The plugin has followed Ether's releases since ADR-0082, and ADR-0045 before it followed Ether's
head. A beta is between the two: tagged and built by Ether's release workflow (assets, checksums,
`ether plugin check` in CI works as for a release), but offered only on Ether's beta channel. Until v1
no install of this plugin has to keep working through an upgrade (AGENTS.md), and the owner's own
Ether can run the beta, so waiting for v0.4.1 would only hold back the RomM app's sign-in. The Stash
plugin pins betas for the same reason, and its `ether-watch` follows pre-releases.

## Decision

1. **Pin to v0.4.1-beta.1** (`696c0ba7d`), built from source. `minEther` is `0.4.1-beta.1`;
   `CheckMinEther` compares by semver precedence (`internal/updater/version.go:94`), so a beta of
   0.4.1 or later and v0.4.1 itself install, and v0.4.0 refuses. `.github/ether-release`, and so CI's and
   the release's `ether plugin check`, is `v0.4.1-beta.1`. The manifest schema is re-vendored from the tag.
2. **`ether-watch` follows pre-releases** (superseded by [ADR-0087](0087-follow-finished-ether-releases.md): finished releases only; this pin is its one exception until v0.4.1 ships): it checks the newest release, a beta included, so a beta that
   breaks the plugin shows before the release it becomes. The pin moves to a beta only when it holds
   something the plugin needs, as this one does; otherwise it moves with releases.
3. **The RomM adapter declares `publicPaths: ["/api/heartbeat"]` and `pairingCodeLength: 8`.** The
   heartbeat is answered from constants (Ether refuses every host call on a public path), and is not
   noted for setup. ADR-0083's pairing lands with it.
4. **The guided setup's "Connect a device" step links to Viewers**, where the owner approves the code
   the device shows or makes a one-time code for it. It is not an app sign-in: that hands the owner a
   Server address and a token to paste, and neither Grout nor Argosy has a field for a token. It stays
   after "Turn on the RomM app", and passes on the device's first signed-in request.

## Consequences

- The plugin installs only on Ether 0.4.1-beta.1 or later; an owner on v0.4.0 updates Ether first.
- Grout and Argosy as released start, pair and download against the token adapter. Measured on the test
  instance by `curl`, Grout's own client code and the owner API, not yet on a device.
- A beta can carry a regression a release would not; the gate and a live check on the test instance
  are the guard, as with ADR-0045's head pin. When v0.4.1 ships, the pin moves to it.
- Not in the beta, and recorded as not available: an adapter's media tickets are still served at
  `/ether/v1/kind-media/` (ether#1413), so a reverse proxy has to pass that path through without the
  owner's sign-in (operating.md).
- The test instance runs v0.4.1-beta.1 (`~/.ether-test/builds/696c0ba7d/ether`); its data folder from
  before the swap is `~/.ether-test/romm/backups/before-ether-0.4.1-beta.1`.
