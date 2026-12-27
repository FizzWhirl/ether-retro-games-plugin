> Filed: [520](https://github.com/braedonsaunders/ether/issues/520) against v0.3.12.

---
labels: bug
---

**A plugin frontend adapter cannot mount with `auth: "none_lan"`, so no plugin can serve an API
that a client authenticates against itself.** The adapter is listed in Apps, can be switched on,
and then reports `frontendadapter: none_lan adapter needs a LAN viewer resolver` and 404s on its
declared `pathPrefix`.

## Why

`frontendadapter.Mount` requires a LAN viewer resolver for that auth mode
(`internal/plugins/frontendadapter/adapter.go`):

```go
if f.decl.Meta.Auth == AuthNoneLAN {
        if host.LANViewer == nil {
                return nil, errors.New("frontendadapter: none_lan adapter needs a LAN viewer resolver")
        }
}
```

`host.LANViewer` is assigned in one place in production code, and only for the built-in DLNA
frontend (`internal/app/frontend_runtime.go`):

```go
var lanViewer func(context.Context, *http.Request) (*core.Viewer, error)
if id == "dlna" {
        lanViewer = func(ctx context.Context, req *http.Request) (*core.Viewer, error) {
                return a.dlnaViewer(ctx, req, settings())
        }
}
```

It reaches the host as `LANViewer: lanViewer` (`frontend_runtime.go:367`). A plugin adapter's `id`
is never `"dlna"`, so `LANViewer` is always nil and `Mount` always fails.

## Why the other modes do not substitute

The declared modes are `ether_token`, `basic` and `none_lan`. The first two resolve the credential
through Ether's identity surface **before the plugin's handler runs**, so they gate every route —
including a route a client must reach *to obtain* its credential:

| Client step | `ether_token` / `basic` | `none_lan` |
| --- | --- | --- |
| `POST …/client-tokens/exchange` — asks for a token | rejected: no token yet | reaches the plugin |
| Later calls carrying the issued token | works | works |

A client that authenticates *through* the adapter therefore deadlocks. `none_lan` is the only mode
in which the adapter can run its own handshake, and it is the one mode a plugin cannot be given.

## Suggested fix

Either is sufficient:

1. **Supply `LANViewer` to any adapter declaring `none_lan`.** The request has already been
   classified as LAN by the time the adapter sees it, so the same resolver applies. Practically: in
   `frontend_runtime.go`, base the assignment on the declared auth mode (or on whether the
   frontend is an adapter) rather than on `id == "dlna"`.
2. **Add a distinct mode that trusts an already-classified LAN request** without a viewer
   selection, if DLNA's viewer-selection step is intentionally DLNA-specific.

## Notes

- Not the same as "no remote credential issuance": that is why LAN-only is the v1 strategy, and
  this is the other half — LAN-only is also unavailable to a plugin.
- The handler side works: once mounted, an adapter answers correctly. Verified by driving its
  routes directly, which is how the mount failure was isolated.
