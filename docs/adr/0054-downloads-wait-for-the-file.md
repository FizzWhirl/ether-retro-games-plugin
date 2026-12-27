# ADR-0054: Downloads wait for the file, on Ether `integration/0324` at `7b3f6b64b`

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** [ADR-0052](0052-follow-integration-0324.md) as the pin
- **Amends:** [ADR-0053](0053-wait-out-a-slow-download.md) (its decision 2 is now in effect)
- **Related:** [ether#887](https://github.com/braedonsaunders/ether/issues/887) (draft
  [63](../upstream/63-adapter-download-wait.md)), `docs/upstream/contract.md` ("Pending resolve", "In
  the pin since `cca6a01d0`")

## Context

ADR-0053 asked Ether to hold an adapter download open while the file is prepared, because Grout
fails on the first 503 and the plugin cannot wait in Ether's place. The fix landed on
`integration/0324` (`de9c35575`) the same day: `frontend.streamURL` takes `wait: {maxSeconds}`, capped
at 1800 s, with at most four held requests per plugin and 32 per server. Nothing is sent while the
request is held, so an error still arrives as a status.

Ether's note for adapters: keep the wait below the client's and any reverse proxy's response-header
timeout. Read from source, Grout waits up to its Download Timeout (60 minutes by default) and Argosy
900 s per attempt, after which it retries. The owner runs no reverse proxy now but may.

## Decision

1. **Pin to `integration/0324` at `7b3f6b64b`.** The manifest schema is unchanged. What else the
   plugin host changed since `cca6a01d0` is listed in the contract; the plugin relies on none of it
   but the resolve deadline, which it reads from the request.
2. **Every download ticket carries the wait**: a whole game, one file of a set, an update or DLC
   (`romm/routes.ts` `downloadWait`).
3. **The wait is the owner's setting**, `downloadWaitMinutes`, 0 to 30, **default 30**. Thirty is the
   most Ether allows and what ADR-0053 chose. On Argosy a hold longer than 900 s ends as a timeout it
   retries, into a new hold, so the larger figure costs it nothing and lets Grout ride out the
   longest preparations. An owner behind a reverse proxy sets it under the proxy's read timeout, or
   raises that. 0 sends no wait: Ether's ordinary 18 s.
4. **A resolve's 12 s** (was 5 s) is mirrored in `routeDeadlineMs`; nothing else is changed to use it.
5. **Not adopted here:** serving saves and states from a durable ref (#882) and the fixes for #855,
   #884 and #885, which are in the pin. Each is its own change.

## Consequences

- Grout's three downloads at once fit inside the four held requests. A fifth concurrent download
  gets the 18 s answer.
- Behind a proxy left at 60 s with the default wait, the proxy answers 504 at 60 s: Grout fails as
  before, and Argosy retries.
- **Measured on the test instance, 2026-11-28** (Ether `7b3f6b64b`, plugin 0.56.0): a 121 MB 3DO set
  was held 116 s and a 635 MB PSP ISO 67 s, each in one request with no retry, then answered 200 with
  bytes matching the catalogue's SHA-1. The second went through Go's HTTP client configured as
  Grout's is. Not run: a real handheld, Argosy itself, a wait that runs out, a wait of 0, and a fifth
  download at once.
