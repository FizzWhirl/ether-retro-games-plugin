# Where the owner's language model could help

Investigated 2026-11-22 for Ether v0.3.18's `ether.ai.complete` (ether#669). **Not available on the
pinned v0.3.17**, so nothing here is built; see `docs/upstream/contract.md`, "Open upstream".

## What the host will offer (as the maintainer described it on #669)

- `ether.ai.complete({messages, schema?, maxTokens?, temperature?, timeoutMs?})` → `{text, json?}`,
  behind `permissions.ai: "complete"`, on the model the owner configured; no keys reach the plugin.
- A `schema` makes the reply JSON validated against it (`invalid_output` otherwise).
- **Refused on viewer request paths** (resolve, stream, catalogue, open): only actions, jobs,
  flow actions, events, setup, tests, feeds and background syncs may call it.
- 20 calls a minute per plugin, 1–20 messages, 32 KiB of input, 30 s, a 64 KiB reply.

So a model can only prepare data ahead of time; a client never waits on it. Every use below is a
maintenance job that writes what the routes then read.

## Measured: covers

24,196 games sampled (up to 500 per platform, all 73 platforms) from the test library:

| | Games | Share of the sample |
| --- | --- | --- |
| No cover | 12,312 | 50.9% |
| … platform has no libretro art at all | 2,381 | 9.8% |
| … found by the stripped-tags tier (no AI; `match:v3`) | 2,295 | 9.5% |
| … a near name (similarity ≥ 0.8) still in the listing | 905 | 3.7% |
| … nothing close in the listing | 6,731 | 27.8% |

The near-name tail is where a model helps, and where plain similarity does not: it mixes real
matches that need judgement (romanizations: `Game no Kanzume` / `Kandume`, `Hurry Fox` /
`HarryFox`; `Gambler` / `Gyuwambler`) with traps a score accepts (`Amaranth II` → `III`,
`Euro Demo 05` → `56`, `Amiga-Bomber` → `Mad Bomber`). The 6,731 with nothing close mostly have no
box upstream; no model can supply one.

**Design, if adopted:** per platform, for each game the map leaves without a cover, shortlist the five
closest listing names deterministically, and ask the model in batches of 12 games to pick one of
the shortlist or none, answering `[{id, choice}]` with `choice` a shortlist index or null. **Keep
the schema loose** (an array of objects, no enums or bounds) and check each answer here: measured
by another plugin on 2026-11-22, a strict schema made 28% of one provider's replies fail validation
(`invalid_output`), at 1.5–2.6 s a reply. On `invalid_output`, retry once without a schema and parse
the text. A choice outside the shortlist is discarded. Store the answers as overrides in the cover map (`sources/cover-map.ts`). Scaled to the
whole library (~186,000 games) that is about 7,000 games, about 580 calls of 12; at one call a
maintenance slice that is hours, once; afterwards only new games.

## Measured: search across languages

RomM clients search by plain text. Live on the test library: `Mega Man` finds 199 games and **none**
of the Japanese `Rockman` releases; `Rockman` finds 136, 80 of them Japanese. A player who searches
the English name misses the Japanese releases (and the reverse).

**Deterministic first:** LaunchBox publishes `<GameAlternateName>` per game, region-tagged, and the
plugin's parser stops at that section today (`sources/launchbox.ts`, `reachedAlternateNames`).
Indexing those into the search text needs no model. A model would only fill what LaunchBox lacks,
written into the same search text by a job. Not yet measured: how many games LaunchBox gives an
alternate name.

## Considered and not recommended

- **Choosing a file to play by name** (the resolver's last, unverified tier). A wrong pick plays the
  wrong game; on v0.3.17 the digest checks already catch what a name gets wrong, and the measured
  name failure (a software-list name against a No-Intro member) was fixed without a model
  (`oneGameArchive`).
- **Writing descriptions or genres** for games LaunchBox lacks: invented text presented as metadata.

## Status (2026-11-22)

All three are built ([ADR-0036](adr/0036-owner-model-in-maintenance.md)):

1. **LaunchBox alternate names in search: live.** 71,992 names read; a title that is LaunchBox's main
   name or one of its alternate names gains the others. Measured on the test library: `Mega Man`
   205 → 307 results (108 found by another name), `Castlevania` 29 more, `Contra` 65 more
   (`Probotector`, `Operation C`). Search is a substring test, so an alias can also widen a search
   past what was meant (`Contra` finds an alias containing "contract").
2. **The cover tie-breaker** and 3. **model-written aliases**: built, then **deleted 2026-11-30** (ADR-0036 amendment): run over the whole catalogue they spent the owner's provider balance. Kept here for the measurements.
   With DeepSeek `deepseek-flash`, every cover call at 1,536 tokens came back as empty text after
   11–13 s (the thinking spent the budget). Calls now ask for 4,096, and an empty reply records
   nothing and waits 15 minutes. Covers with the larger budget are not yet measured.
4. **A search that reads like a request** ([ADR-0038](adr/0038-requests-answered-by-the-model.md)),
   built once ether#702 shipped. Measured on the test library with `deepseek-flash`:

   | Search | Model | Named | In the library | End to end |
   |---|---|---|---|---|
   | most popular games of the 80s | 11.6 s | 20 | 14 | 15.3 s |
   | best snes rpgs | 11.3 s | 20 | 16 | 13.1 s |
   | best rpgs on the snes | 17.6 s | 20 | 17 | 21.2 s |
   | games like zelda | 15.8 s | 20 | 16 | 19.0 s |

   A repeat is answered from cache in 0.13 s; a plain title (`mega man`, 1.4 s) never asks the model.
