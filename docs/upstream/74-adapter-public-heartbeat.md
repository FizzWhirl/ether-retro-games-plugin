---
labels: enhancement
---

> **Released in v0.4.1-beta.1** (`696c0ba7d`, closed 2026-12-12) as `publicPaths` and
> `pairingCodeLength`; adopted by [ADR-0084](../adr/0084-adopt-ether-v0.4.1-beta.1.md). Text below as filed.
>
> Filed 2026-12-12 as [#1387](https://github.com/braedonsaunders/ether/issues/1387). Drafted 2026-12-12 against v0.4.0 (`0065701b6`):
> `internal/plugins/frontendadapter/proxy.go` (`proxyHandler`, `relayPairing`) and
> `internal/identity/adapter_pairing.go` (`CreateAdapterCode`, `ExchangeAdapterCode`). Measured on a
> test install the same day. Follows ether#1371.

# frontend adapters: a pairing client's first GET is refused, and an adapter's one-time code has a fixed length

## What happens

Since v0.4.0 a token adapter can list `pairingPaths`, and an uncredentialed **POST** to one reaches
the plugin (`proxyHandler`, `proxy.go:76-80`). Every other uncredentialed request is answered 401
before the plugin runs.

Two RomM clients pair through these paths, and both send an uncredentialed **GET** first:

- **Grout** (v5.4.1.0) asks `GET /api/heartbeat` with no `Authorization` header at every launch
  (`app/setup.go`, `client.ValidateConnection()`) and on its login screen (`auth/auth.go`,
  `Connect`), and stops with a connection error when it is not a 2xx (`romm/auth.go`,
  `ValidateConnection`). The heartbeat's version is also how it decides to offer device pairing.
- **Argosy** (v3.6.0-beta.1) asks `GET /api/heartbeat` with no token before it starts device pairing
  or exchanges a code (`RomMConnectionManager.beginDeviceAuth`, `exchangePairingCode`) and gives up
  on that address when it is not a 2xx ("Server returned 401").

So on a token adapter neither client gets as far as the pairing path, and Grout cannot start even
after it holds a token. RomM answers the heartbeat without a credential; it carries only the server's
version.

Separately, a one-time code made on Connect apps is 10 characters (`CreateAdapterCode`,
`adapter_pairing.go:84`) and `ExchangeAdapterCode` accepts only 10 (`:114`). Argosy's code field
takes exactly 8 characters, RomM's length (`PairingCodeInput.kt`, `PAIRING_CODE_LENGTH = 8`), so an
Ether code cannot be typed into Argosy. Grout's field is free text and takes it.

Measured 2026-12-12 on v0.4.0 with the adapter declared `ether_token` and three `pairingPaths`:
`GET /romm/api/heartbeat` with no header answered 401; the device flow and a code exchange through
the pairing paths, approved by the owner, answered Ether tokens; with the token the heartbeat
answered 200 and a 16 MiB game downloaded.

## What would help

1. **Uncredentialed GETs to declared paths.** A list beside `pairingPaths`, say `publicPaths`, of
   exact subpaths that an uncredentialed `GET` may reach, relayed as pairing requests are (no viewer,
   one bucket, and no host calls at all, since a public answer needs none). The plugin would list
   `/api/heartbeat`. Alternatively, let `pairingPaths` accept a method per path.
2. **A code length the adapter chooses.** For example `pairingCodeLength` (6 to 10) on the adapter,
   used by `CreateAdapterCode` and checked by `ExchangeAdapterCode`; this plugin would ask for 8.

## Meanwhile

Nothing on the plugin's side reaches these requests. The plugin's pairing routes work for a client
that skips the heartbeat; Grout and Argosy as released cannot sign in on their own, and Grout cannot
launch against the adapter. A client already holding an Ether token for the adapter (from Connect
apps) works for every signed-in request, but neither client has a field to paste one into.
