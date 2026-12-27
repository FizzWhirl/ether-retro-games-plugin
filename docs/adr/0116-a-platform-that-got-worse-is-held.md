# ADR-0116: A platform that got worse is held, and no name depends on a dump's order

- **Status:** Accepted
- **Date:** 2026-12-24
- **Related:** [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (the built catalogue), [ADR-0112](0112-what-an-upgrade-keeps-from-v1.md) (former ids)

## Context

The daily build reads sources nobody here controls. On 2026-12-22 Hasheous began listing each No-Intro file
several times: with its full name, with a date alone (`Example (1994-12-21)`), and with no tags at all. It
also listed each Redump file twice, one listing without its country. No file was missing, but the build came
out worse:

- The import kept whichever listing came first, so games lost their region or their `(Beta 1)`.
- A name whose first tag is a date was read as TOSEC's, which drops the date. Betas of different bytes then
  shared one name and were joined as copies of one file. 32X went from 214 games to 196.
- The guard refused the whole build over four platforms. On the other 78 it saw nothing, since their
  counts hardly moved. Published by hand around those four, that build dropped regions and joined files there.
- The GitHub workflow, which is to build daily once the repository is public, ran no guard at all.

## Decision

**1. The import does not depend on order.** Of several names for the same bytes it keeps the one with a
region, then the most tags, then the first by spelling, and the country of whichever listing has one, else
the one a Redump or No-Intro file name gives (`dedupe`, `sources/hasheous.ts`). A full date with no
publisher against it is not TOSEC's (`isTosecName`). A dated build with no `(Beta)` ranks as one in 1G1R.

**2. The guard follows files, not only counts.** For each platform it counts the last build's files still
listed (a corrected checksum under the same file name counts), and those still under a name with a region. Either falling by more than 1% fails the platform.

**3. A platform that fails is held at its last build and the others are published.** It is compared again at
every build and let go once it passes. Accepting the drop lets it go at once. A platform the plugin itself
stopped building is let go without asking. If another platform's new build took an id the held one had,
that platform is held with it.

**4. The workflow runs the same guard** and keeps one issue open while any platform is held.

**5. Then the former ids are published** (ADR-0112), so a save follows a game whose name did change.

## Consequences

- A bad day at one source costs that platform's news, not everyone's catalogue.
- A held platform goes stale until someone looks; the issue is what makes that seen.
- A build of a new import format has nothing to hold a platform at, so a failure there still stops it.
- Dated builds that were hidden as copies of one another are now listed, each as a game of its own: 32X has 304.

## Not chosen

- **Keep every file's last name for good.** It would also keep the names a source has since corrected.
- **A copy of each source's dump, to go back to.** Large, and the last build already is one.
- **Accept small drops by hand each time.** Nobody is there when a daily build runs.
