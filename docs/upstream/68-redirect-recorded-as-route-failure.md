# plugins: a frontend adapter's redirect is recorded as a route failure

*Filed 2026-11-29 as [#947](https://github.com/braedonsaunders/ether/issues/947). Fixed in v0.3.28, seen fixed 2026-12-01 ([ADR-0064](../adr/0064-adopt-ether-v0.3.28.md)). Checked at `integration/0326` (`40492b79c`), 2026-11-29.*

## What happens

Every reply that is not 2xx is diagnosed as a route failure (`internal/plugins/route_failure.go`,
`DiagnoseRouteResponse`: `resp.Status >= 200 && resp.Status < 300` is the only success). A frontend
adapter answers a download with a 302 to the stream link `frontend.streamURL` minted, so each
download is stored as a failure with code `rejected` and shown to the owner as one.

Seen 2026-11-29 in `plugins_calls.failure_json` after one successful download:

```json
{"code":"rejected","body":"\"\"","route":"/ether/v1/frontend/romm/api/roms/<id>/content/Example Game (USA).gba","status":302}
```

## What would help

Treat 3xx as success in `DiagnoseRouteResponse` (or at least a redirect Ether itself validates,
`frontendadapter/headers.go` `copyRedirect`), and likewise 304.
