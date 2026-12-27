# ADR-0038: A search that reads like a request, answered with the owner's model

- **Status:** Accepted
- **Date:** 2026-11-22
- **Related:** [ADR-0036](0036-owner-model-in-maintenance.md),
  [ai-opportunities.md](../ai-opportunities.md) (the measurements), ether#702

## Context

- RomM clients send one text box, `search_term`. A request ("most popular games of the 80s", "games
  like Zelda") holds no title for the index to match, so it found nothing.
- Ether v0.3.18 lets a plugin call `ai.complete` from a declared search route
  (`permissions.ai: "complete+search"`, `frontendAdapters[].searchPaths`): at most 20 s a call, cached
  10 minutes per query, 10 uncached calls a minute per viewer.

## Decision

- `/api/roms` with a `search_term` that reads like a request (five or more words, or two or more with
  a word naming a decade, a genre, a judgement or "like") asks the model for up to 20 games as
  `{title, platform}`, with the client's platform filter as the only platforms it may name.
- Each title is looked up through the ordinary catalogue search, so the owner's Rules, the published
  set and the aliases apply, and a game the model invents matches nothing. With 1G1R on, the search
  already holds only each game's chosen release, and the best match among what is left is the same
  bare title, then the owner's 1G1R rank (region order and languages read, dump status, revision,
  release over prototype: the rank publish chooses by). With 1G1R off: a release over a prototype,
  demo or hack, then USA or World, then Europe. The 1G1R setting is part of the answer's memo key.
- The model's games come first, in its order, then the ordinary search's results.
- Anything that fails (no model, a timeout, an unreadable or empty reply) is the ordinary search.
- The call gets the full 20 s; 30 games did not fit in 15 s with `deepseek-flash`.

## Consequences

- The manifest asks for more access, so updating an installed plugin needs the owner's confirmation.
- A first request takes 13–21 s with `deepseek-flash` (measured); a repeat takes 0.1 s. A client with
  a shorter request timeout than that will show nothing on the first try. Not measured: Grout's and
  Argosy's timeouts.
- A title that looks like a request ("Top Gear") still finds itself, after the model's games.

## Addendum, 2026-11-23: themed collections

The same path answers themed shelves for RomM's smart collections, which Argosy shows as ready-made
collections (`intake/ai-collections.ts`, served first on `GET /api/collections/smart`). Ten library-wide
themes ("Couch co-op classics", "Great RPGs", "Hidden gems", …) and an "Essential <platform>" list for each
of the twelve largest platforms of 150 games or more. Maintenance asks one theme a slice, after the
cover and alias work has nothing to ask, with 18 s and 15 games a call and no `searchQuery` (a job is not
a search route), and without the search's ten-minute memo. Each named game is looked up in the published
catalogue with the owner's 1G1R choice, so an invented or missing game is absent; a list with fewer than
four matches is kept empty. A list is asked again after 30 days, or when the 1G1R choice changes.

The owner edits the list in the settings ("Collections" › "Collections", `aiCollections`: rows of a
shelf name and a request such as "games like Zelda", at most 30, names of 60 and requests of 120
characters), seeded with the ready-made themes; a row with no request asks for its name. The "Essential …"
lists are added unless "Essentials for each platform" (`aiCollectionsEssentials`) is off (2026-12-13:
the comma-separated `aiCollectionThemes` and the `aiCollectionsBuiltIn` switch were replaced). A
request removed from the list stops being served at once (the route serves only configured themes).

