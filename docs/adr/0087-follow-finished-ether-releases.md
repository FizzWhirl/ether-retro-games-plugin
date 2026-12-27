# ADR-0087: Follow finished Ether releases; betas only for testing

- **Status:** Accepted
- **Date:** 2026-12-13
- **Related:** [ADR-0045](0045-follow-ether-head.md), [ADR-0084](0084-adopt-ether-v0.4.1-beta.1.md) (its
  decision 2 is superseded), [ADR-0086](0086-releases-adopted-by-pull-request.md),
  `.github/workflows/ether-watch.yml`

## Context

ADR-0084 pinned the beta v0.4.1-beta.1, because it ships the public heartbeat and the 8-character
pairing code Grout and Argosy need ([ether#1387](https://github.com/braedonsaunders/ether/issues/1387)),
and set `ether-watch` to follow pre-releases. Ether publishes a beta most days; owners run its
finished releases. The owner decided on 2026-12-13 that the plugin follows finished releases, with
betas only for testing.

## Decision

1. **The pin and `minEther` move only to finished Ether releases.** A beta runs on the test
   instance, to try a fix before it ships, but the plugin does not require one.
2. **One exception, until v0.4.1 ships:** the pin stays at v0.4.1-beta.1 (beta.4 since 2026-12-15,
   [ADR-0088](0088-adopt-ether-v0.4.1-beta.4.md)). Ended 2026-12-15: the pin is v0.4.1
   ([ADR-0089](0089-adopt-ether-v0.4.1.md)). On v0.4.0, Grout's and
   Argosy's first uncredentialed request is refused before the plugin sees it, so neither can sign
   in. When v0.4.1 is finished, the pin, `minEther` and `.github/ether-release` move to it, and this
   exception ends.
2a. **A second one-off exception, until v0.4.2 ships** (owner, 2026-12-20,
   [ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md)): the pin is v0.4.2-beta.8, for the fixes of
   ether#1618 and ether#1446. When v0.4.2 is finished, the pin, `minEther` and `.github/ether-release`
   move to it and this exception ends. Ended 2026-12-27: the pin is v0.4.2
   ([ADR-0122](0122-adopt-ether-v0.4.2.md)).
3. **`ether-watch` checks finished releases only**: its tracking issue and adoption pull request
   (ADR-0086) open for a release, not a beta. A beta can still be checked by hand (Actions →
   ether-watch → Run workflow, with its tag).
4. **Only Ether.** Argosy's betas are still followed: Argosy's users run them first, and it has no
   finished 3.6.

## Consequences

- An owner on Ether v0.4.0 updates to the v0.4.1 release once it ships, not to each beta.
- A beta that breaks the plugin is seen when it is tried on the test instance, or when it becomes a
  release, not the day it is tagged.
