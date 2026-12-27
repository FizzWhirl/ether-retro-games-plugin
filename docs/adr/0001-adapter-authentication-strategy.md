# ADR-0001: Adapter authentication strategy

- **Status:** Superseded by [ADR-0083](0083-pair-through-ether.md) (2026-12-12)
- **Date:** 2026-11-13
- **Supersedes:** the unresolved "bootstrap/credential bridge" blocker in earlier planning drafts

## Context

Ether mounts a plugin's `frontend_adapter` on its own listener and authenticates every inbound request **before** the plugin runs. Grout `v5.4.1.0` does not send a credential for its first operative call: `POST /api/client-tokens/exchange` carries only a pairing code, and every later call carries the RomM token that exchange returned.

Three facts, checked against Ether `v0.3.9` (`f1f6a6c`) and Grout `v5.4.1.0` (`1484116`), decide the options:

1. **Ether has exactly three adapter auth modes** (`internal/plugins/frontendadapter/auth.go`): `ether_token`, `basic`, and `none_lan`.
   `authenticateLAN` resolves the viewer from a trusted-LAN classification plus the owner's chosen viewer and **never reads a credential**. Under `none_lan` an unauthenticated Grout request reaches the plugin, and the RomM token Grout stores afterwards is simply not consulted by the host.
2. **Ether grants are surface-scoped.** `grants.Resolve(ctx, surface, credential)` fails for the wrong surface, and Ether's own tests assert that a credential minted for one surface is rejected by another. A plugin adapter's surface id is `plugin:<pluginID>:<adapterKey>`.
3. **No console path mints a credential for that surface.** `internal/admin/connect_apps.go` gates minting on a hard-coded allowlist:

   ```go
   var connectableSurfaces = []string{"jellyfin", "emby", "silo", "stremio", "webdav", "m3u", "xtream"}
   ```

   A `plugin:…` surface is not in it, so under `ether_token` or `basic` the operator has no way to obtain a credential for the adapter.

Consequence: the earlier plan's framing ("Grout's exchange is rejected before the plugin can handle it") is only true under the two credential modes, and it hides the real remote blocker, which is credential *issuance*, not credential *checking*.

## Decision

**v1 authenticates the adapter with `auth: "none_lan"` and targets LAN deployment only.**

- The manifest declares `frontendAdapters[].auth = "none_lan"`; the owner enables the adapter for a chosen viewer.
- The plugin answers `POST /api/client-tokens/exchange` with a placeholder token and a fixed expiry, and ignores the `Authorization` header on later requests. It authenticates nothing, because the host has already resolved the viewer and passes it in `X-Ether-Viewer`.
- The adapter is never exposed to a network Ether classifies as untrusted. `none_lan` mounting fails when the host has no LAN classified, which is a fail-closed behaviour we rely on.
- **Remote deployment is explicitly out of scope for v1** and must not be claimed in the README, docs, or issue tracker until one of the follow-ups below lands.

## Consequences

Accepted:

- Grout's pairing-code flow, and the device-pairing flow on RomM 5.0+ clients, both work unchanged against the adapter.
- Provenance is weaker than a per-request check: the plugin trusts `X-Ether-Viewer`, and every LAN viewer the owner enables shares one adapter. This is acceptable for a single-household deployment and must be documented in the setup wizard.
- Grout's stored token is inert. If a future Grout version validates its token by calling an endpoint the plugin does not implement, that call must be answered, not assumed away.

Rejected for v1:

- `ether_token` / `basic` — no issuance path exists for a plugin surface.
- `none_lan` presented as a remote solution — it is not one.

## Follow-ups

1. **Upstream Ether request:** allow a plugin adapter surface to be minted through Connect apps (add adapter surfaces to the allowlist, or add a generic mint endpoint), or add an auth mode that accepts a plugin-minted token. File this with the reproducing evidence above.
2. **Grout-side option:** confirm whether Grout can be configured with a pre-issued token instead of running the pairing exchange. If it can, `basic` becomes viable without an upstream change.
3. **Realistic risk:** re-check whether `none_lan` classification can ever be satisfied by a forwarded public client. Ether's `lanOnly` refuses forwarded public hops, so the residual risk is a misconfigured proxy, not an internet-exposed adapter.

## Update (2026-12-11, Ether v0.3.35)

Issuance landed in v0.3.15 (#579): an `ether_token` or `basic` adapter gets a per-viewer token in
Connect apps. It does not help these clients. Ether never forwards the client's credential to the
plugin (`forwardedRequestHeaders`), and a token adapter refuses the first, uncredentialed pairing
request before the plugin runs. Neither Grout nor Argosy 3.6.0-beta.1 can be given a token except by
pairing; Grout's `config.json` holds one, but writing it by hand is not a setup to offer. Filed as
[#1371](https://github.com/braedonsaunders/ether/issues/1371) ([73](../upstream/73-adapter-device-pairing.md)):
Quick Connect for plugin adapter surfaces. Until then the decision above stands.

## References

- `internal/plugins/frontendadapter/auth.go` — the three modes and `authenticateLAN`.
- `internal/plugins/frontendadapter/auth.go` (`visible`) and `internal/app/frontend_identity.go` — surface-scoped resolution.
- `internal/admin/connect_apps.go` — the `connectableSurfaces` allowlist.
- `internal/app/lanonly.go` — forwarded-public-hop refusal.
- [Architecture](../architecture.md) — the adapter boundary and transport limits.
- [RomM API surface](../archive/romm-api-surface.md) — the P0 endpoints this strategy must satisfy.
