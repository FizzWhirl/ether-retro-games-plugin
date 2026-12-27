# ADR-0036: Search aliases, and the owner's language model in maintenance

- **Status:** Accepted; its model tasks (covers, aliases) removed 2026-11-30, see the amendment
- **Date:** 2026-11-22
- **Related:** [ai-opportunities.md](../ai-opportunities.md) (the measurements),
  [ADR-0035](0035-cover-maps-built-by-maintenance.md) (cover maps),
  [upstream/contract.md](../upstream/contract.md) (`ai.complete`, ether#669)

## Context

- A RomM client searches by plain text, and the catalogue names each game once. Live: `Mega Man` found
  none of the 80 Japanese `Rockman` releases, and the reverse.
- LaunchBox publishes other names per game (`<GameAlternateName>`, about 11.5 MiB of its 520 MiB
  document, after the games), and the plugin stopped reading at them.
- After the stripped-tags tier, 905 of 24,196 sampled games (3.7%) had a near name in the artwork
  listing that code could not safely decide: romanizations it should accept, sequel numbers it must not.
- Ether's `ai.complete` (ether#669) reaches the owner's model, **in `preview/0317`, expected in
  v0.3.18, absent on the pinned v0.3.17**, and is refused on every viewer and adapter path.

## Decision

- **Aliases, without a model.** The LaunchBox pass records where the alternate names begin and, once
  the games are written, reads that region from the cached extract into one table (`lb-alt:v1`,
  `databaseId\tname`). It also keeps each platform's LaunchBox ids in its index. Maintenance joins
  them to each platform's games through the same title lookup descriptions use, from the search lines
  (no game decoded), into a per-platform alias blob (`aliases:v1:<slug>`) that `IndexStore.matches`
  scans after the titles. A title that is one of LaunchBox's *alternate* names (the catalogue's
  Japanese titles usually are) is matched through that platform's names, where a name names one entry,
  and gains LaunchBox's main name: `Mega Man` went from 4 to 108 games found by another name. A pass that finished before this build is followed by one more, run the way
  a restore is (a 110 MB download, a slice a call); an empty table is still written, so it runs once.
- **The model, only in maintenance and only where the host offers it** (`host.ai.complete`). *Superseded
  2026-11-30 (amendment below): the cover and alias tasks are deleted; only the themed collections
  call the model routinely.* As first decided:
  - at most one call a slice, with a 15 s timeout (10 s timed out live), started only with that much of the slice left;
  - **covers:** for a game the cover map leaves without a box, up to five listing names are shortlisted
    by character-bigram similarity of their tag-stripped forms; the model picks an index or none; an
    answer outside the shortlist is discarded; every game considered is remembered (as CRC-32s) and
    not asked again; choices fill only what the matcher left empty, when the map is rebuilt;
  - **aliases:** Japanese-region titles with no other name get up to three names the model is
    confident of, checked for shape (2–80 characters, not the title); every game asked is recorded,
    an empty answer included;
  - a loose schema, one retry without it on `invalid_output`; after `not_configured` or `forbidden`,
    an hour's wait.
- The manifest declares `permissions.ai: "complete"`; v0.3.17 ignores it.

## Consequences

- On v0.3.17: aliases from LaunchBox after one more LaunchBox pass; the model step is inert.
- On v0.3.18 with a model configured and the permission granted: covers and aliases filled in from the
  model, until the amendment below removed both tasks.

## Amendment, 2026-11-30: the model tasks removed, and a daily limit

Measured live: every slice that made a call reported work, so the job ran the next slice at once, and
routine work called the model back to back, up to Ether's 20 a minute, for as long as its queue lasted.
That queue was the whole catalogue: every game in the ~190,000-game sets the matcher left without a box
(83,000 considered, 53,000 on Amiga alone) and every Japanese title LaunchBox gives no other name. It
used up the provider's quota; after that every call failed `402 Insufficient Balance`, which Ether
reports as `unavailable`, with no back-off, so it was asked again every slice: 126 failed requests in a
morning.

What the two tasks had found on the test instance before they were removed: the model chose a box for
3,509 of the 83,139 games it was asked about (2,306 on Amiga), and gave other names to 2,019 of the
10,095 Japanese titles it was asked about (2,530 names, about 1,260 calls).

A cap only slows a cost that scales with the catalogue rather than with anyone's use, so **both tasks
were deleted** with the code that read their records (`ai-cover:v1`, `ai-alias:v1`, the asked lists,
cursors and batch state). The plugin is unreleased, so no code sweeps them: they were deleted from the
test instance's KV by hand (329 keys, 1.2 MB). Aliases are LaunchBox's alone (`ALIASES_VERSION` 3 rebuilds them). A missing box is
cosmetic, and a search that reads like a question still reaches the model when someone types it
([ADR-0038](0038-requests-answered-by-the-model.md)).

What remains routine is the themed collections (at most twenty, each monthly), behind the owner's
`aiCallsPerDay` (24 by default, one an hour at most; 0 off), counted on every attempt (`countedHost`),
and started only with 16 s of the 20 s slice left; the call is given what the slice has left, up to 18 s, keeping a second. With 1G1R
on, a collection is tailored to the owner's choice as 1G1R ranks it, language before region
(`suitsSelection`).
A call no longer chains slices. A failure waits a quarter hour, doubling to six hours; an answer resets
it. A viewer's search is not counted.

## Amendment, 2026-12-27: a new shelf is filled at once

One call an hour gave a new install its last shelf a day and a half after its games: 34 lists (ten
collections and 24 main platforms) at 24 a day. A list is now asked for at once, one a slice and slice after
slice, when it has none or its list was made for another 1G1R choice or an older way of matching; the job runs
on until the last is filled, and up to two slices more for one a slow slice had no time for. It starts when every platform is imported and listed, since a list is matched
against the library once a month, and does not wait for the set indexes. Asking a month-old list again still
waits for them, is spread over the day and runs no further slice. `aiCallsPerDay` still caps both, 50 by default
so the first day's limit covers a new install. The cost stays bounded by the number of shelves, not of games.
