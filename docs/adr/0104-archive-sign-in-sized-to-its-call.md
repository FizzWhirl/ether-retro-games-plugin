# ADR-0104: The Internet Archive sign-in is sized to its call and retried in seconds

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** [ADR-0031](0031-sign-sources-ether-streams.md) (signed sources),
  [ADR-0032](0032-stream-what-a-published-digest-proves.md) (playback never signs in),
  `hosted/src/sources/archive-account.ts`, `hosted/src/sources/restricted.ts`

## Context

The plugin exchanges the saved email and password for keys and cookies with one POST to
`archive.org/services/xauthn/?op=login`. That POST had a 4 s timeout on every call, chosen when a
resolve had 5 s and might sign in. A failed sign-in was then remembered for ten minutes, during which
every request went without the account.

Seen on the test instance (2026-12-19, a three-disc PlayStation game for Grout): the login timed out twice
against the 4 s limit from a job that had hours left. For the next ten minutes each `prepare-item`
job fetched the restricted CHDs anonymously, got 401, and failed; about 10 of the download's 11 min
36 s were those failures. The 401 also reached `noteRefusal`, which marks an item restricted, for
what was a sign-in failure.

Ether bounds an `http.fetch` at 30 s by default and 60 s at most (`docs/upstream/contract.md`, "Data
services"); a resolve now has 12 s, and playback never signs in (ADR-0032).

## Decision

- **The login's timeout follows the call** (`signInTimeoutMs`; `dispatch` binds each call's deadline
  and kind to its host, `bindCall`): up to 30 s from a job or other non-viewer call, and up to 6 s, and
  never more than half what is left, from a viewer call; always 2 s short of the deadline, and no
  login at all with under 1 s to spare. A host with no call bound (tests, scripts) gets the job's.
- **A login that did not complete is tried again after seconds**: 5, 15, 30, 60, then every 120 s
  while failures continue in a row, reset by a success. **A refused login** (wrong password, unknown
  email) is still remembered for ten minutes: it will not fix itself, and repeating a wrong password is
  how an account gets locked.
- **A request that needs the account signs in for it.** With no session, `withArchiveAccount` asks
  without the account first (a public file needs none); on a 401 or 403 it signs in on the spot, even
  inside the wait above, and from a job tries again after 2 s and 5 s while the deadline leaves room.
  A viewer call tries once and never waits. `sessionForSources(…, { insist: true })` does the same
  for a job's restricted stream and the "can the account reach it" check.
- **A refusal while the sign-in fails is not the item's refusal.** When that still finds no session,
  `withArchiveAccount` throws `ArchiveSignInError`, whose message never matches `refusalInError`, so
  `noteRefusal` does not mark the item restricted, a disc plan is not dropped, and the job fails and is
  asked again.

## Consequences

- A slow sign-in costs a job seconds, not ten minutes of failed jobs.
- With a wrong password saved, a restricted item now fails each job with the sign-in's reason instead
  of being marked restricted; the setup step's Test is where that is reported.
- A job may spend up to about 7 s of waiting plus three login timeouts on an item whose account cannot
  sign in; bounded by its deadline.
- The memory host can simulate a slow server (`FakeAnswer.takesMs`), failing a fetch whose timeout is
  shorter as Ether does.
