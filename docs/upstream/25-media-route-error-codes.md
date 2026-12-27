---
labels: enhancement
---

**Filed as [#550](https://github.com/braedonsaunders/ether/issues/550).**

**`/ether/v1/kind-media/{ticket}` answers `404 not found` for every failure mode, so an operator
cannot tell "this item has no source" from "the ticket was never minted" — and the plugin cannot
either.**

## Measured

Driving a real install, a minted ticket can answer 404 because of any of:

- the ticket is unknown, expired (2 min) or out of scope — `Tickets.Redeem`
- the granted viewer no longer loads — `deps.Viewer`
- the item has no playable source, or the source cannot be opened — `deps.Open`

`internal/plugins/frontendadapter/media.go` collapses all of them:

```go
grant, err := h.deps.Tickets.Redeem(token)
if err != nil { http.Error(w, "not found", http.StatusNotFound); return }
viewer, err := h.deps.Viewer(r.Context(), grant.ViewerID)
if err != nil || viewer == nil { http.Error(w, "not found", http.StatusNotFound); return }
media, err := h.deps.Open(r.Context(), viewer, grant.ItemID, accept)
if err != nil || media == nil { http.Error(w, "not found", http.StatusNotFound); return }
```

On our test install every download 404'd and nothing in the host log said why. The answer was only
reachable by reading the plugin's own log for the resolve call it had just made, and seeing
`no provider publishes a digest matching … and none holds a file of that name`. Without that, "the
redirect works" and "the redirect is broken" look identical, and the plugin author cannot tell whether
to fix the item, the ticket, or the ref.

## Why it is not fixable from the plugin

The plugin mints the URL and then has no visibility. Everything after the redirect is host-side, and
the response body is a fixed ten-byte string with no header or code to key off. A plugin cannot even
log "the client came back and was refused", which is the one signal that would have short-circuited
this investigation.

## Suggested fix

Distinguish the cases in the response, in the shape the rest of the API already uses
(`{error: {code, message}}` rather than bare text), keeping 404 for the ticket itself so a stale
ticket still looks like a stale ticket:

| Condition | Status | Code |
|---|---|---|
| unknown / expired / out-of-scope ticket | 404 | `ticket_invalid` |
| viewer gone | 403 | `viewer_invalid` |
| item has no source, or the source will not open | 409 or 503 | `no_source`, with `Open`'s error text |
| nothing acceptable per `Accept` | 406 | `not_acceptable` |

Even a one-line `X-Ether-Media-Error: no_source` header would have saved the investigation without
changing any status codes.

## Fallback

Nothing plugin-side; we work around it by keeping a debug log of every resolve and correlating
timestamps by hand. That is exactly the cost this asks to remove.

## Impact

- Every plugin that mints a kind-media URL debugs downloads blind.
- The failure is silent: no log line, no distinguishable body, and the same ten bytes for four
  different causes.
