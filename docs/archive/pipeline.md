# The pipeline, end to end

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

> **Status (2026-11-19): partly historical.** The serving decision this page attributes to
> `identity` and the release-name judging it attributes to `release` were never wired into the hosted
> build and were deleted in step 9 of the
> [architecture review](../audits/2026-11-18-architecture-review.md). What decides serving today is
> `sources/verify.ts` and the resolver's tiers (`intake/resolve.ts`): a file is served as verified
> only when its DAT digest matches, and unverified answers come last, labelled (ADR-0010).

Written because the flow is easy to half-understand: four things happen in this
project and only two of them are about proving anything.

```
1. CATALOGUE     a list of games that should exist, with metadata
2. SEARCH        find candidate files for one of those games
3. IDENTIFY      what is this file, according to someone who publishes hashes?
4. SERVE         hand the bytes over
```

Step 3 is where the confusion lives, so it is split into two different claims that
happen to use the same word.

## The four steps

### 1. Catalogue — "these games should exist"

One row per game, with metadata, in Ether's library. Where it comes from decides
nothing about trust; it is a *list*, not evidence.

Sources, in the order this project prefers them:

| Source | Gives | Free? |
|---|---|---|
| A DAT we ingested (MAME softlist, libretro) | title, region, size, hashes | yes, git-tagged |
| A Hasheous platform dump | title, hashes, `SignatureSource` | yes, no account |
| IGDB / libretro `metadat` | cover, summary, genre, year | yes / key |

A DAT or a Hasheous dump populates the catalogue *and* supplies the expected
hashes, which is why they come first. IGDB and `metadat` add metadata only — they
can never affect serving.

### 2. Search — "is there a file for this?"

Providers are asked one title at a time, cheapest query first: by title, then by
whatever else the provider supports. Each returns candidates with file names and,
when it publishes them, sizes and checksums.

Picking the best candidate uses the *declared* values — what the provider says
about the file. That is a guess about which file to fetch, and a good one. It is
never a decision to serve it.

### 3. Identify — two different claims

This is the part worth reading twice.

```
CLAIM A — "this file is the bytes of the record we meant to serve"
          needs: hash the file, compare to that record's hash
          proves: the bytes
          who can do it: nobody but us; it is arithmetic

CLAIM B — "the people who catalogue dumps say this file is this game"
          needs: ask Hasheous, which cites NoIntros/Redump/TOSEC
          proves: the game
          who can do it: any authority that publishes hashes
```

Hasheous describes itself as matching hashes to *metadata providers*, with names
corrected by community votes — so B is a crowd-verified label on a hash, which is
why it cannot substitute for A.

**They are not the same, and B does not imply A.** A real failure:

```
The file is a legitimate No-Intro dump of Game X.
Our catalogue record for Game X came from Redump, or a different region.
Hasheous answers "yes, that is Game X".   <- claim B, true
That record's hash is different.          <- claim A fails
```

If B were allowed to stand in for A, we would serve a file that does not match the
record the catalogue intended. That is the substitution this project refuses.

### 4. Serve — and the policy that decides

So the plugin carries an explicit policy rather than an assumption:

| Policy | Serves when | Cost |
|---|---|---|
| `exact` (default) | Claim A holds | Refuses titles we hold no record for |
| `authority` | Claim A **or** claim B holds, from a trusted attestor | Cannot tell a Revision 0 from a Revision 1, and accepts whatever region the authority merged |

Under `authority` the file is served, and the decision records
`basis="authority"`, `attested_by="NoIntros"` — so a later reader can tell an
exact match from a game-level one.

Three things `authority` still refuses, because "take it for its word" without
these is not a policy but a hole:

- **An unknown hash.** No identification is not a match.
- **A non-authority attestor.** `ScreenScraper`, `RetroAchievements` and
  `HackHash` identify *something*, but not the canonical dump. A ROM hack has its
  own hash and its own name; accepting it would serve a modified game as the game.
  The attestor is read from `signature.rom.signatureSource` — the game object does
  not carry it, and reading it there silently yields "unnamed source".
- **A name or platform disagreement.** If the authority says *Dr. Mario* and the
  catalogue item is *Tetris*, that is a rejection, not a match. Names are compared
  with region and revision qualifiers removed, so *Tetris (World)* and *Tetris* do
  agree while *Tetris 2* does not.

## Where the pieces live

| Concern | Module |
|---|---|
| Which platforms, formats, authorities | `providers/platforms.py` |
| What a platform's DAT comes from | `dat-sources.json` + `providers/datsources.py` |
| Parsing a DAT | `providers/dat.py` |
| Hasheous dumps and lookups | `providers/hasheous.py` |
| **The serving decision** | `providers/identity.py` |
| **Judging a release before download** | `providers/release.py` |
| Reading a ROM out of an archive | `providers/extract.py` |
| Which provider file to fetch | `providers/resolution.py` |
| Fetch, hash, cache, serve | `providers/content.py` |
| Multi-disc assembly | `providers/assembly.py` |

`release.py` and `identity.py` are deliberately separate. `identity` answers *may
this be served* and needs digests, so it runs after a download. `release` answers
*is this worth downloading* and has only a name and a size, so its verdict can
never be a promise — its strongest outcome is a ranking, and the DAT still decides
what is served once the bytes exist.

## What is implemented today

- Catalogue, search, parse, identify (both claims), the `exact` decision, and
  serving — all tested, some proved against real DATs and dumps.
- Hasheous dumps feed the catalogue (17 platforms; the operator-supplied set is
  down to `videopac-g7400`).
- `identify_by_authority` and the `authority` policy exist and are tested, but the
  adapter still runs `exact`. Switching is a one-line policy change once the dump
  reuse question is answered.

## Related

- [authenticity.md](authenticity.md) — what Hasheous is, measured.
- [dat.md](dat.md) — the dialects and the lookup-strength rules.
- [content-serving.md](content-serving.md) — what happens after a decision.
- [ADR-0004](../adr/0004-catalogue-universe-and-availability.md) — the gate.
