# Error contract

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

What this adapter returns when something fails, checked against how Grout `v5.4.1.0` actually classifies responses. Status codes are not interchangeable here: two of them have meanings Grout will misread.

## How Grout reads a status

From `romm/errors.go`, a non-2xx response becomes an `APIError` that unwraps to a sentinel by status:

| Status | Grout sentinel | User-facing meaning |
|---|---|---|
| 401 | `ErrUnauthorized` | "Authentication failed — your login may need re-pairing" |
| 403 | `ErrForbidden` | "Access forbidden — check credentials, try http/https" |
| 404 | `ErrNotFound` | Not found |
| 409 | `ErrConflict` | A save conflict, with the body parsed as `ConflictError` |
| 429 | `ErrRateLimited` | Rate limited |
| ≥ 500 | `ErrServerError` | "RomM server error — check the server logs" |
| anything else (400, 418…) | no sentinel | Generic failure |

Those sentinels feed `auth.Classify`, which picks the message the user reads. So a status choice here is a *message* choice on a handheld screen.

## Two traps

**409 is not "unresolved".** Grout parses a 409 body as a save conflict — `{error, message, save_id, current_save_time, device_sync_time}` — and runs save reconciliation logic on it. Returning 409 for a ROM that cannot be resolved would put a save-conflict code path in front of a download error. Never use it outside the saves API.

**429 on the exchange endpoint means "invalid code".** Grout maps a 404 or 429 from `POST /api/client-tokens/exchange` to `ErrInvalidCode`, and the user is told the pairing code is wrong or expired. Returning 429 there to signal "slow down" produces exactly the wrong message, with no retry.

A third, milder trap: **401 and 403 both read as credential problems.** Since the adapter runs under `none_lan` and never reads a credential, neither status should ever come from it. If one does, the user will be told to check credentials that do not exist.

## What this adapter should return

| Situation | Status | Why |
|---|---|---|
| Unknown ROM id, or an item the viewer cannot see | `404` | `ErrNotFound`. Never `403`: a hidden library must not leak its existence, and Grout's 403 message would be misleading. |
| Item exists, nothing resolves (no source, no DAT, failed verification) | `503` | `ErrServerError`, which reads as "server error, check the logs" — honest for "the resolver could not serve this". |
| Provider outage, temporary | `503` | Same. Grout has no per-endpoint retry logic, so the retry decision is the user's or the adapter's, not the client's. |
| Malformed request of our own making | `400` | No sentinel, generic failure. Reserve it for genuine client errors, not for "we could not find it". |
| Unimplemented endpoint | `501` | Not 404. A `404` says "no such route", which is what a version mismatch looks like; `501` says "the route exists and this build does not implement it". |
| Pairing exchange | `200` | Under `none_lan` this always succeeds and returns a placeholder token. Any error status here is interpreted as a code problem. |

`503` is the workhorse. It is the only status that both carries "not right now" and produces a message that points at the server rather than at the user's credentials.

## Never do these

- **`200` with an empty list when the real state is "broken".** An empty library is a legitimate state and Grout renders it as one. A resolver error sent as an empty page is the failure that costs an afternoon.
- **`200` with unverified bytes.** An error is the correct outcome; a wrong file installed on a handheld is not.
- **`403` for authorization.** Use `404`. This is also Ether's own convention for a hidden library.
- **`409` anywhere except the saves API.**
- **`429` on the exchange endpoint.**

## Device pairing (Phase 1 and later)

If `/api/auth/device/*` is implemented, the contract is Grout's, not ours. `PollDeviceToken` expects **`400` with a `detail` string** for flow states, and treats them as states rather than errors:

| `detail` | Grout state |
|---|---|
| `authorization_pending` | keep polling |
| `slow_down` | increase the interval |
| `access_denied` | user denied |
| `expired_token` | expiry |

Any other failure — including a 500 or a malformed body — is a hard error, and three consecutive network errors end the attempt. That means the polling endpoint must be cheap, honest, and never return `200` with a body Grout cannot parse.

## Body shape

Grout keeps the status and the body on `APIError` for diagnostics, and only parses a body structurally for 409 conflicts and device-auth polls. FastAPI-style `{"detail": "..."}` is the convention RomM uses, so use it: a human reading logs, or a future Grout version that surfaces `detail`, benefits, and nothing breaks if it is ignored.

Do not put hash evidence, provider names, or internal identifiers in error bodies. They end up in support bundles.

## Verifying this

- Grout's classification is unit-tested upstream (`errors_status_test.go`, `auth/auth_test.go`), including that an unmapped status matches no sentinel. Our adapter's choices can be checked against those tests without running Grout.
- End-to-end, the check is: force each condition and confirm the handheld's message names the right problem. That has not been done; see [phases.md](phases.md).

## Open questions

- Does Grout retry a content download at all, and does it treat `503` as retryable? If it retries, a temporary failure needs a bounded budget in the adapter rather than one attempt.
- After pairing, Grout tolerates a `403` on the platform listing for a few attempts (RomM returns one briefly while token scopes apply). Should the adapter reproduce that delay, or is returning `200` immediately always correct here?

## Further reading

- [Request flow](request-flow.md) — where each status arises.
- [Fixtures](fixtures.md) — rows 12–16 exercise this contract.
- [RomM API surface](romm-api-surface.md) — the endpoints these statuses belong to.
