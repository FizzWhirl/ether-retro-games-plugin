# frontend adapters: let a client sign in to a token adapter by pairing (Quick Connect for plugin surfaces)

*Filed 2026-12-11 as [#1371](https://github.com/braedonsaunders/ether/issues/1371). Checked at v0.3.35 (`54a8106a7`). Released in v0.4.0 (`0065701b6`), adopted in ADR-0082.*

## What happens

A plugin frontend adapter with `auth: "ether_token"` (or `basic`) works for a client that is given
a token: Connect apps shows the adapter with a per-viewer token and QR code (#579), and
`authenticateToken` (`internal/plugins/frontendadapter/auth.go:94`) resolves it on every request.

Some client protocols do not take a token. They sign in by pairing instead, and only then hold one:

- **A device-code flow** (RFC 8628 style): `POST <init>` with the device's name returns a short user
  code and a device code; the client shows the user code and polls `POST <token>` with the device code
  until someone approves it, then stores the access token it is given.
- **A one-time code exchange**: the user types a short code made on the server; `POST <exchange>`
  with that code returns the token.

Both first requests carry no credential, by design. On a token adapter they are refused with 401
before the plugin runs (`proxy.go:74`). The only adapter mode that forwards an uncredentialed request
to the plugin is `query_credentials` (`relayUnauthenticated`, `proxy.go:76-77, 212`), and even there
the plugin can only answer with an error or a public document: it never sees a credential
(`headers.go:33`, `forwardedRequestHeaders`) and has no way to obtain one for a viewer.

So for these clients a plugin has two choices today: `none_lan`, which works only on the LAN and
checks nothing, or a token adapter that the client's own sign-in screens cannot reach. The client
apps in question have no field to paste a token into, so there is no third way from the client side.

Ether already has the mechanism for its own surfaces: Quick Connect (`internal/identity/quickconnect.go`;
`surfaceIdentity.QuickConnectInitiate`, `QuickConnectPoll`, `QuickConnectPollDevice`,
`QuickConnectApprove` in `internal/app/frontend_identity.go:415-500`) issues a short code and a
secret per surface and device, lets a signed-in viewer approve the code, and hands the client a
surface-scoped grant. It is not reachable from a plugin adapter.

## Repro

1. Declare a frontend adapter with `auth: "ether_token"` and a pairing route, e.g. `POST /api/auth/device/init`.
2. `curl -X POST http://<ether>/<prefix>/api/auth/device/init -d '{"name":"handheld"}'`
3. 401 from Ether; the plugin is never called.

## What would help (any one)

1. **Quick Connect for plugin adapter surfaces.** Host calls for a token adapter, callable on an
   uncredentialed request:
   - `frontend.quickConnect.initiate({deviceId, deviceName, client, version})` → `{code, secret, expiresAt}`;
   - `frontend.quickConnect.poll(secret)` → `{status: "pending" | "approved" | "expired", token?}`, the
     token being the same surface-scoped grant Connect apps issues for this adapter.

   The viewer approves the code where they approve Quick Connect today (and Connect apps could list
   the adapter's pending requests). The plugin maps the protocol's own init/poll replies onto these, so
   the client's pairing screen works unchanged, and every later request is checked by Ether.
2. **Declared pairing paths.** `frontendAdapters[].pairingPaths` (or `publicPaths`): requests to these
   paths are relayed without a viewer, as `relayUnauthenticated` does for `query_credentials`, rate
   limited the same way. With option 1 this is what lets the init and poll requests reach the plugin;
   on its own it is not enough, since the plugin still cannot obtain a credential.
3. **A one-time code exchange.** A viewer makes a short-lived code for the adapter in Connect apps
   (beside its token and QR code), and `frontend.exchangeCode(code)` on an uncredentialed request
   returns the adapter's token for that viewer. This serves clients whose fallback is "enter a code
   from your server".

With 1 and 2 (or 2 and 3), a token adapter becomes usable off the LAN by clients that can only pair,
and the `none_lan` adapter is no longer the only way for them to sign in.
