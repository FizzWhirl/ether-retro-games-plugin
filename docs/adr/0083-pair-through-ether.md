# ADR-0083: Pair through Ether on a token adapter

- **Status:** Accepted
- **Date:** 2026-12-12
- **Supersedes:** [ADR-0001](0001-adapter-authentication-strategy.md)
- **Related:** [ADR-0082](0082-adopt-ether-v0.4.0.md), [ADR-0026](0026-argosy-compatibility.md),
  `docs/upstream/contract.md` ("Device pairing on a token adapter"), issues #21 and #24, ether#1371,
  draft [74](../upstream/74-adapter-public-heartbeat.md)

*Saves, states, sync marks and collections followed devices to their viewer in
[ADR-0085](0085-saves-are-each-viewers-own.md).*

## Context

ADR-0001 mounted the RomM adapter as `none_lan`, because Ether refused a client's uncredentialed first
request on a token adapter before the plugin saw it. So anyone on the LAN could read and write saves,
and no device worked away from home. Ether v0.4.0 relays an uncredentialed POST to a path the adapter
lists in `pairingPaths`, and gives the plugin Quick Connect and one-time code exchange. A pairing
request may make exactly one host call, a pairing call: no KV, no log.

## Decision

1. The adapter is **`ether_token`**, with three pairing paths: RomM's device-flow init and poll, and
   the code exchange (`romm/pairing.ts`). The device flow opens and polls a Quick Connect request; the
   exchange trades a code made on Connect apps. A signed-in person approves; the client holds Ether's
   token for that viewer. The plugin's own device code and auto-approval are deleted, with no LAN
   fallback.
2. **The device travels with the codes.** The device code is Ether's secret plus the device's
   description; the `device_id` answered with the token is that description under `paired-`. The record
   Argosy's save negotiation needs is written on the first signed-in request that names the id, with
   the request's viewer (`intake/pairing.ts`). The id is deterministic, so pairing the same device again
   names the same record. **Amended 2026-12-13** (#24's review): an id from the description alone was
   shared by two identical devices and could be named first by any viewer, who then owned the record.
   The id now ends in a tag from Ether's Quick Connect secret (128 bits of its SHA-1), so it is this
   pairing's and known only to the device it was answered to; pairing again gives a new id and record.
3. **A device is its viewer's** (amended 2026-12-13, spec #21 story 11). The owner is the `X-Ether-Viewer`
   of the request that registered it, never a field of the body, and a request with no viewer registers
   nothing. Every device route, save and state upload by device, sync negotiation and session, and
   activity heartbeat sees only the viewer's own devices: another viewer's device answers RomM's 404
   `Device with ID … not found`, which RomM answers for another user's device too, and which Argosy reads
   as "register again". Saves themselves stay single-user (`SAVE_USER_ID`). The record's key moved to
   `device:v2:`, since a v1 record's owner came from the body.
   **Amended 2026-12-13** (security review): a new device's id is random (`dev-` and 32 hex), not the
   next of one `dev-N` numbering shared by every viewer, which told a viewer how many devices the
   others held. And each viewer's ids are their own namespace (`device:v3:<viewer>:<id>`): an id a
   client asks for, by registration, `PUT` or a paired id it names, is honoured whether or not another
   viewer holds it, where it was refused or swapped for another, which said that someone did.

## Consequences

- Each device holds a revocable Ether token and works on any network that reaches Ether.
- On v0.4.0 Grout and Argosy as released could not sign in: both ask `GET /api/heartbeat` with no
  token before pairing, Grout at every launch too, and Ether answered it 401 before the plugin; Argosy's
  code field takes 8 characters where Ether's were 10 (measured 2026-12-12; ether#1387). **Amended
  2026-12-13** by [ADR-0084](0084-adopt-ether-v0.4.1-beta.1.md): on v0.4.1-beta.1 the heartbeat is a
  `publicPaths` entry and the code is 8 characters, so this decision landed with that pin.
- The local servers (`scripts/serve-fixture.ts`, `src/dev-server.ts`) stand in for Ether's proxy and
  approve at once (`src/testing/ether-proxy.ts`), relaying an uncredentialed heartbeat as Ether's public
  path; the compat checks and `tools/grout-validation` ask it with no token first, as the clients do.
- A device id is long (the description in base64url, then the tag). It is not a credential, since every
  request needs the token too, but it is not guessable either.
- **A token for the adapter reaches only RomM's routes** (security review, 2026-12-13). Ether's proxy
  relays every path under `/romm` to the plugin (contract, "Frontend adapter"), so a viewer's token
  reached `/romm/ether/configure`, the setup tests and the jobs. `dispatch` now answers a request that
  came through the adapter from RomM's routes only, RomM's 404 otherwise, whatever path it names.
