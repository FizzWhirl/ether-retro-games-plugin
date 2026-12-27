# How authenticity actually gets checked

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The question was whether anything unifies this. Mostly no — but one project
unified the *lookup* half, and that changes what this plugin can do.

Verified against live services on 2026-11-13, not inferred.

## Three patterns in the wild

| Pattern | Who does it | What the user must supply |
|---|---|---|
| **Bring your own DAT** | igir (967★, the leading ROM manager), RomM's scan-to-identify | Download DAT packs yourself, point the tool at them |
| **Delegate to a lookup service** | RomM, Gaseous, most "identify my ROMs" features | Nothing — they call Hasheous |
| **No verification at all** | most CFW front-ends, scrapers | Nothing, and they trust filenames |

**igir is the honest signal.** It does parent/clone parsing, 1G1R, MAME
rebuilds, trimmed-ROM restoration — serious verification work — and it still
makes you pass `--dat "*.dat"`. A tool with that much DAT expertise never
automated DAT *acquisition*. That is the strongest evidence that no unified
distribution channel exists.

## What actually got unified: Hasheous

[Hasheous](https://hasheous.org) (Gaseous project) does for identification what
retrobios does for BIOS: one service, one manifest, no accounts.

Measured, not assumed:

| Property | Finding |
|---|---|
| Cost | free, no account, no key |
| Sources | TOSEC, MAME, MESS, Redump, **No-Intro** |
| Dumps | **633 per-platform zips**, e.g. `Sony PlayStation 2.zip`, `Nintendo WiiU.zip` |
| Dump contents | per-ROM **`Crc`, `Md5`, `Sha1`, `Sha256`, `Size`, `RomType`, `SignatureSource`** |
| Live API | `POST /api/v1/Lookup/ByHash`, and `GET .../ByHash/{crc,md5,sha1,sha256}/{value}` |
| Platform list | `GET /api/v1/Dumps/platforms` |
| Auth on both | **none** — verified with an unauthenticated request |

A real round trip, using a hash taken from the Atari 2600 dump:

```
GET  /api/v1/Dumps/platforms/Atari%202600.zip   -> 200, 9.6 MB, 2148 games
     entry: Super Breakout, TOSEC, crc 79ec7688, sha1 3a9e2969...
POST /api/v1/Lookup/ByHash {sha1, crc}          -> 200
     name "Super Breakout", platform "Atari 2600",
     links to IGDB, TheGamesDB, RetroAchievements, GiantBomb, Wikipedia,
     SteamGridDb, ScreenScraper, LaunchBox, MobyGames
```

`SignatureSource` names which DAT a record came from, so a hit says *which*
authority vouched for it. The labels are **`NoIntros`, `TOSEC`, `Redump`,
`MAMERedump`** — plus `ScreenScraper`, `RetroAchievements` and `HackHash`, which
are *not* dump authorities and are excluded.

Measured on two dumps:

```
Nintendo Game Boy   TOSEC 6347  NoIntros 2660  ScreenScraper 1933
                    RetroAchievements 970  HackHash 16
Atari 2600          TOSEC 3403  ScreenScraper 3320  NoIntros 3113
                    RetroAchievements 275  Redump 2  MAMERedump 1
```

Only the four authority labels go into the verification index. `HackHash` in
particular is the trap: accepting it would file *a hack of a game* and *the game*
as one identity.

### RomM already does this

Our target server is not hypothetical about it — `rommapp/romm` references
Hasheous in 153 places, including:

- `backend/handler/metadata/hasheous_handler.py` — a metadata handler posting to
  `/Lookup/ByHash`
- `backend/alembic/versions/0044_hasheous_id.py` — a `hasheous_id` column on roms

So "identify a ROM by hash" in RomM **is** Hasheous. A plugin that answers RomM's
API while ignoring Hasheous would behave differently from RomM on the same files.

## What Hasheous says it is

Its own description is precise, and it is worth quoting because it settles the
question:

> Hasheous is a free service that matches MD5 or SHA1 hashes of ROMs and digital
> games with **metadata providers** for those games.
>
> [...] If a match is incorrect, or missing, then the user of the ROM manager
> manually corrects the data in their local ROM manager, then the fix will be sent
> to Hasheous as a 'vote'. Once a match has enough votes, the value of the match
> will change to match the **community consensus**.

Three things follow, and each is visible in the response:

1. **The stated purpose is metadata mapping.** Hash in, game links out. That is a
   different job from "is this the canonical dump?", which is why it cannot replace
   a record comparison.
2. **Two separate payloads come back.** The `signature` object is the dump match —
   which authority recognised the hash. The `metadata` array is the hash-to-IGDB
   mapping, corrected by votes. Only the first is evidence about bytes.
3. **The name is consensus, not gospel.** A game name can be community-corrected,
   so "Hasheous says this is Game X" is a crowd-verified label attached to a hash,
   not a claim about which revision or region the bytes are.

### Where the attestor actually lives

`signature.rom.signatureSource` — **not** on the game object, which carries no such
field. Verified against a live lookup:

```
sha1 80094c52…  ->  signature.game  {name: "Pop Up", score: 41}   (no attestor)
                    signature.rom   {name: "Pop Up (1991)(Infogrames)(EU).gb",
                                     score: 33, signatureSource: "TOSEC"}
```

Reading it from the game object yields an empty string, which a trust policy would
then refuse as "identified by an unnamed source". That bug existed here and is now
covered by a test.

## What Hasheous can and cannot confirm

It is tempting to read this as "we check the hash against Hasheous and it confirms
the file is what we expect". **It does not, and the difference is the whole design.**

Hasheous answers *"what is this file?"*. Verification asks *"is this file the bytes
the catalogue meant to serve?"* A concrete failure:

```
The file is a legitimate No-Intro dump of Game X.
Our catalogue record for Game X came from Redump, or a different region.
Hasheous says "yes, that is Game X".          <- true, and irrelevant
Their hashes differ.                          <- so the record is not satisfied
```

Confirmed-by-name is exactly the substitution this project exists to refuse. So:

| Where Hasheous is used | What it answers | May it mark an item playable? |
|---|---|---|
| **Dumps ingested as a DAT** | "what *should* this game hash to?" | **Yes** — they become ordinary DAT records, compared hash-to-hash |
| **`ByHash` on an unknown file** | "what is this file?" | **No** — unless the operator opts into the `authority` policy, and then only via a trusted attestor |

The first use is where the value is: it turns Hasheous into a *source of expected
hashes*, so verification stays a comparison between a file and a record. The second
is identification for an operator, and `providers/hasheous.lookup` returns a type
with no `outcome` and no `servable` field at all — there is nothing to mistakenly
treat as a pass.

Two limits that follow:

- **Reverse, not forward.** `ByHash` cannot tell you what game X should hash to.
  The dumps can, which is why ingesting them is the useful half.
- **Not independent.** The dumps are derived from the same authorities, so a hit
  never corroborates a record that came from one of them.

## The catch, and it matters

**Hasheous is derived from the same authorities we already use.** TOSEC, MAME,
MESS, Redump, No-Intro. It solves *access and distribution*, not *independence*.
A hash confirmed by Hasheous is not independently corroborated — it is No-Intro
data reached without an account.

That is still worth a lot: it is the only free path to Redump and No-Intro
coverage, and it is a maintained, community-corrected index. But it cannot be
used as a second opinion on a record that already came from No-Intro.

Two further limits:

- **Reverse, not forward.** `ByHash` answers "what is this file?", not "what
  should game X hash to?". The dumps *can* be inverted into a forward index, but
  that is our job, not a service call.
- **Licensing of bulk dump reuse is unstated.** The code is AGPL and the
  service says it will never serve binaries; nothing found states terms for
  ingesting its dumps into another product. **Ask before shipping this** — not
  an assumption to make because the endpoint is open.

## No-Intro and Redump: the precise answer

Corrected from what [dat-sources.md](dat-sources.md) previously claimed:

| Authority | Account? | How you get the DATs | API? |
|---|---|---|---|
| **No-Intro** | **No** | DAT-o-MATIC: accept Terms & Conditions in-session, request a build, download the zip | none documented |
| **Redump** | **Yes** | `redump.info/downloads` redirects to the forum's OIDC login | none documented |

Previous text said both needed accounts. No-Intro does not — it needs a
click-through and a queued request, which is a different obstacle: not a
credential we could ask an operator for, but an interactive flow with terms
attached. Redump genuinely needs a free forum registration.

Neither publishes a documented public API for DATs.

## What this changes here

The [DAT sources](dat-sources.md) work concluded 67 of 92 platforms could be kept
current automatically and 15 needed an operator-supplied pack — the table held 92
platforms then and holds 97 today. Checking those 15 against Hasheous's live dump
list:

| Platform | Hasheous dump |
|---|---|
| `ps2` `ps3` `psp` `ngc` `wii` `wiiu` `3ds` | yes |
| `vic-20` `vic20` `odyssey` `supervision` `galaksija` `arduboy` `x1` | yes |
| `videopac-g7400` | only `Videopac G7000.zip`; G7400 unconfirmed |

**14 of the 15 are covered** — 13 directly and `vic20` through the `vic-20` dump it
reuses byte for byte — which moved automatic coverage from **67 to 81 of the 92**
systems then served, and **86 of the 97** served today. The remaining 11 are the 10
digital-only systems plus the unconfirmed G7400.

That is a material change to the earlier conclusion, so it is recorded rather
than quietly patched.

## Proposed three tiers

Nothing about the verification rules changes — a hash hit is identity, title+size
is evidence, and a record can only ever downgrade. What changes is where the
expected hashes come from.

1. **Local DAT, from a public git tag** — MAME softlists and libretro `dat/`.
   Primary, because it is free, pinnable and reproducible.
2. **Hasheous platform dumps** — invert into the same index to fill the Redump
   and No-Intro gaps without accounts. Same shape as a DAT ingest, so the lookup
   path does not care which tier a record came from; only provenance differs and
   `dat_key` still records it.
3. **Hasheous `ByHash`, on demand** — for a file no local index knows. Answers
   "is this a known dump of something?", which is useful for identification and
   is **not** sufficient to serve, because it does not check the file against the
   record the catalogue intended to serve.

Tier 3 is the one to be careful with. It can make an unverified file look found.

## Status

Tiers 1 and 2 are implemented: `providers/hasheous.py` turns a platform dump into
ordinary clrmamepro text and ingests it, so a dump record is indistinguishable from
a downloaded DAT to the lookup path while `dat_key` still records `Hasheous -
NoIntros`. Proven on real dumps: 2,660 No-Intro Game Boy records ingested and an
identity lookup resolving on `sha1` with that provenance.

Tier 3 exists as `lookup()` and is deliberately not wired into serving.

## Open questions

- **Is bulk reuse of the dumps permitted?** Unresolved and load-bearing. Tier 2
  works, but shipping it depends on the answer.
- **Does invert-a-dump match a DAT's forward index exactly?** MAME lists
  chip-level roms; Hasheous records come from many sources, so a platform may
  have several signatures for one game. Which wins, and does mixing sources in
  one platform repeat the No-Intro-vs-MAME identity problem?
- **Rate limits.** Hasheous publishes profile-driven limits; a plugin doing bulk
  lookups needs to stay inside them or stop using tier 3.
- **Should RomM parity include its Hasheous behaviour?** If RomM attaches a
  `hasheous_id` on scan, a client may expect the field.

## Related

- [dat-sources.md](dat-sources.md) — where DATs come from and which are fetchable.
- [ADR-0004](../adr/0004-catalogue-universe-and-availability.md) — amended for this finding.
- [dat.md](dat.md) — the dialects and the lookup-strength rules this does not change.
- [bios.md](bios.md) — the retrobios precedent that prompted the question.
