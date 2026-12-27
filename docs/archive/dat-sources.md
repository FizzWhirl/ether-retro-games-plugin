# Keeping DATs current

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

BIOS files have a good answer: [retrobios](bios.md) is one pack, versioned, with a
manifest that says exactly which files are expected. The obvious question is
whether DATs have the same thing.

**Partly. There is no single universal upstream, and two of the biggest sources
cannot be automated at all.** But enough is publishable and tagged that 67 of the
97 systems Grout can request can be kept current unattended — and the other 30 can
be named rather than left mysterious.

## The honest position

**Current coverage: 86 of 97 automatic, 1 operator-supplied, 10 with nothing to
verify.** Hasheous supplies 17 platforms, having taken over almost all of the 15
that previously needed an operator pack — the exception being `vic20`, which reuses
the `vic-20` dump byte for byte. `dat-sources.json` records it as a source with its
own format, and only `videopac-g7400` still needs a hand-supplied DAT (only a G7000
dump
exists).

| Source | Free? | Versioned? | Checksums? | Covers |
|---|---|---|---|---|
| **MAME `hash/*.xml`** | yes | tags, `mame0289` | yes | 65 systems, arcade included |
| **libretro `dat/`** | yes | tags, `v1.22.1` | **only some** | 2 systems used here |
| **libretro `metadat/`** | yes | tags | **none at all** | 668 systems, metadata only |
| **No-Intro** | **yes** — T&C click-through, no account | — | yes | most cartridges |
| **Redump** | no — free forum account | — | yes | optical |
| **Hasheous** | yes | re-built per platform | yes | TOSEC, MAME, MESS, Redump, No-Intro |

No-Intro previously appeared here as needing an account. It does not: DAT-o-MATIC
serves a build after accepting Terms & Conditions in-session, which is a
click-through and a queued request rather than a credential — a different
obstacle, not a smaller one, since it cannot be automated for an operator either.
Redump genuinely requires a free forum registration.

Neither publishes a documented API for DATs. What does is **Hasheous**, which
distributes 633 per-platform dumps containing `Crc`, `Md5`, `Sha1` and `Sha256`
per ROM, with no account at all — see [authenticity.md](authenticity.md), which
is the fuller answer and which moves the automatic-coverage figure from 67 to 86
of Grout's 97 systems.
| **TOSEC** | no — pack download | — | yes | many computers |

The two that matter most for the popular half of Grout's list — No-Intro and
Redump — cannot be fetched unattended: Redump needs a free forum account and
No-Intro needs a terms click-through on a queued build. NEITHER offers a
documented DAT API, and this plugin will not scrape them. So their DATs are
**operator-supplied**: the operator downloads a pack once and points the plugin at
it, exactly as they would supply a provider credential.

That number is now much smaller than first written. Hasheous redistributes the
same authorities' hashes in 633 per-platform dumps with no account, covering 17
platforms — all but one of those that were listed as needing an operator. See
[authenticity.md](authenticity.md); the manifest here records the git-taggable
sources, which stay primary because they are reproducible.

## The MAME finding, and why it is the good news

`mamedev/mame` commits one software list per system under `hash/`, and tags each
release. Two things follow:

- **It is genuinely universal for a large slice.** NES, SNES, Mega Drive, Game
  Boy, GBA, N64, DS, Saturn, Dreamcast, PlayStation, 3DO, PC Engine, MSX, Amiga,
  C64, arcade sets — free, tagged, no account.
- **It is versioned by construction.** Pinning `mame0289` means the bytes behind
  a verification decision are reproducible, which is the same property retrobios
  gives BIOS files.

Two costs, both real:

- **MAME lists the software *as the machine sees it*.** A cartridge is often
  several chip-level roms (`u1`, `ic2`, `prg1`) inside one `dataarea`, where
  No-Intro publishes one file per game. So a MAME record and a No-Intro record of
  the same game are **different identities**, and mixing them in one index would
  be wrong. One authority per platform, not one per file.
- **Coverage of cartridge systems is thinner than No-Intro's.** MAME's NES list
  is what MAME needs, not a complete No-Intro set. It is enough to identify what
  it lists and not enough to promise a complete library.

## libretro `metadat` is not a DAT

The `metadat/` tree has 668 files and looks like the answer until you measure it:
**zero occurrences of `crc`, `md5` or `sha1`** across the samples checked. Entries
carry descriptions, genres, developers, publishers and serials — everything for
enrichment and nothing for identity.

`metadat/Sony - PlayStation.dat` is 6.7 MB and ingests to zero records, which is
*correct*. Ingesting it as a verification DAT would produce a healthy-looking
empty catalogue, so the manifest marks metadata sources as not usable for
verification and the refresh reports them as unavailable rather than fetching
them.

That tree is still valuable — it is the free universal source for the enrichment
layer in [catalogue.md](catalogue.md), which is a separate job from identity.

## The community set catalogue is not a DAT

`hosted/src/sources/community.ts` is also a shipped, generated table, so it is worth
stating plainly what it is *not*. It records **which sets exist** on archive.org and
minerva-archive.org for a platform — a curated list of collections. It records nothing
about the files inside them: no CRCs, no sizes, no authority. A set named there can
still hold a bad dump, and the copy a set offers is still only served after the digest
in the platform's DAT matches.

The two answer different questions and are not interchangeable:

| | DAT (this document) | Community catalogue |
|---|---|---|
| says | these bytes are the right bytes | this collection is the one people use |
| authority | No-Intro / Redump / MAME / libretro / Hasheous | a third-party community list |
| decides | whether an item is playable | whether a set is indexed at all |

So a platform listed in the community catalogue with no DAT is *findable* and not
*verifiable* — the honest answer is that the set exists and none of its files can be
confirmed. See [sources.md](sources.md#the-community-set-catalogue--generated-and-why-it-exists)
for the counts and the measured coverage.

## What the manifest does

`dat-sources.json` at the repository root records, for every platform:

- which source key it uses, and the name inside that source
- or `operator`, with the authority it needs (No-Intro, Redump)
- or `none`, for systems where nothing published hashes at all

It is **generated from `providers/platforms.py`**, so a platform cannot be added
to the table without getting an entry here — a test asserts the two sets are
equal.

Sources are **pinned to tags, never branches**. A test enforces that, because
`master` would silently follow upstream and make a verification decision
unreproducible.

### Refreshing

```
python3 scripts/fetch_dats.py --coverage      # what can and cannot be tracked
python3 scripts/fetch_dats.py                 # fetch and ingest everything
python3 scripts/fetch_dats.py --platform psx snes
python3 scripts/fetch_dats.py --dry-run       # list the URLs, fetch nothing
```

Freshness is decided by the DAT's own hash: if the bytes at the pinned ref hash
to a revision already ingested, the platform is `up-to-date` and nothing is
re-ingested. Anything else is fetched and ingested again, which is cheap because
ingest replaces only its own rows.

Three outcomes are deliberately kept apart, because they need different responses:

| Action | Meaning | What an operator does |
|---|---|---|
| `ingested` | the pinned source moved and we followed it | nothing |
| `up-to-date` | the source has not moved | nothing |
| `unavailable` | no fetchable source; needs an operator DAT | supply one |
| `skipped` | nothing to verify against | nothing |

`unavailable` is never silently folded into `up-to-date`. "We are current" and
"we cannot track this" are different statements and the report keeps them apart.

## The 25 that need a human

**15 operator-supplied** — a No-Intro or Redump pack the operator downloads once:
`3ds`, `arduboy`, `galaksija`, `ngc`, `odyssey`, `ps2`, `ps3`, `psp`,
`supervision`, `vic-20`, `vic20`, `videopac-g7400`, `wii`, `wiiu`, `x1`.

**10 with nothing to verify** — `dos`, `scummvm`, `openbor`, `tic-80`, `pico-8`,
`pico`, `j2me`, `ports`, `windows`, `cave-story`. These are not cartridge dumps,
so no authority publishes hashes and no amount of source-hunting will change it.
They are listed so a request for one is answered with a reason.

## Open questions

- **Does libretro `dat/` gain systems over time?** Two of them are usable today
  and the tree is built from Redump/No-Intro/TOSEC, so a future revision may cover
  more. Worth re-measuring rather than assuming either way.
- **Should a platform follow another authority when both exist?** MAME and
  No-Intro describe the same NES game differently. One authority per platform is
  the current rule; whether to prefer No-Intro where an operator supplies it is
  undecided.
- **Is `mame0289` the right pin, or a date?** A tag ties us to MAME's release
  cadence. Pinning the DAT's own hash and checking upstream for movement would
  decouple them, at the cost of a listing call per run.

## Related

- [dat.md](dat.md) — the dialects, and what the parsers accept.
- [platforms.md](platforms.md) — the three identities and the mapping policy.
- [bios.md](bios.md) — the retrobios pack, which is the model for this.
- [catalogue.md](catalogue.md) — where libretro `metadat` belongs instead.
