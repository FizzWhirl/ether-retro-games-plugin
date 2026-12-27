# ADR-0010: Stream an unverified file only when every verified path is exhausted

- **Status:** Superseded for archive.org by [ADR-0121](0121-no-archive-org-file-on-its-name-alone.md); the addenda on Minerva's
  files stand
- **Date:** 2026-11-16
- **Amends:** the last tier of resolution, and supersedes the "streaming without a
  digest remains rejected" paragraph of
  [ADR-0006](0006-verify-with-published-digest.md)
- **Related:** [ADR-0006](0006-verify-with-published-digest.md),
  [authenticity.md](../archive/authenticity.md), [content-serving.md](../archive/content-serving.md)

## Context

ADR-0006 kept the rule "no byte reaches a client without a digest check against the
catalogue" and widened what counts as a check, so a disk image can play on first
request when its provider publishes a matching `sha1`/`crc32`. It then measured the
consequence honestly:

| Sample | Verified by a published digest |
| --- | --- |
| 16 titles (gb, snes) | 12.5% |
| 20 titles (nes, gba) | 5.0% |
| 14 well-known titles | 2 of 14 |

For the other ~90% of optical items, the only path to playback was the **prefetch**
pass: download in the background, verify, cache. That works, and it has two costs
that turned out to matter more than the coverage number:

1. **It is a button.** It is a decision the operator has to know to make, on a page
   they may never open. The product's promise is that a game plays; a game that
   plays after an undocumented background step does not keep that promise.
2. **It cannot be finished.** Every `archive.open` re-lists its whole archive, so a
   large set is slow in a way no budget or schedule fixes (measured: 0.86 s per
   member). Prefetching a library is therefore an operation measured in days, and a
   library that needs it before anything is playable is a library that does not work
   on the first evening.

The remaining options were:

- **Refuse.** Honest, and it makes ~90% of disk-based titles permanently unplayable.
  The rule protects a user who cannot play anything.
- **Stream unverified, always.** What every other ROM manager does. It removes the
  verification the catalogue exists to provide.
- **Stream unverified, last.** Try every verified path; stream only what nothing
  can verify.

## Decision

**Unverified streaming is the final tier of resolution, and only the final tier.**

The order is now, and stays, cheapest-and-strongest first:

1. A blob already verified and cached for this digest.
2. A candidate whose **published** digest matches → `range` source, no download.
3. A direct file under the inline limit → download, verify, serve.
4. A file inside a provider archive → download, CRC32+size match the member, serve.
5. **New — a name-matched candidate that nothing above could verify** → `range`
   source, marked unverified in its label, with the reasons saying what was tried.

Tiers 1–4 are unchanged and still refuse a mismatch. A candidate that publishes a
digest we have already failed to match is still **skipped**, not streamed: it is
known to be the wrong file, and "we could not verify it" and "we verified that it is
not it" are different statements. Only a file whose correctness is *unknown* can
reach tier 5.

Choices inside the decision, each made for a reason:

- **The label carries the warning.** `unverified: …` in the source label, so a
  client that surfaces labels shows it and a log line says it. A silent downgrade
  would be indistinguishable from a verified play.
- **The reasons list everything that was tried.** An operator reading a resolve
  outcome must be able to see whether this was tier 2 or tier 5, and why. The tier
  is the single most important thing in that answer.
- **A wrapper is opened, never served as itself.** A per-game set is a `.7z` holding the
  ROM, so streaming "the candidate" would hand a client an archive rather than a game. The
  last tier downloads the archive, picks the member that carries the **same extension as the
  catalogued file**, closest name wins, and serves that member as a `container` source. If no
  member qualifies the answer is a refusal — "unverified" must still mean "playable".
  Without this, a wrapper-only library had no unverified path at all: every candidate went
  down the verified-container tier, so a Game Boy game returned **zero** sources
  on live archive.org despite the item holding the game.
- **The name must clear a measured floor.** A name match alone is weak evidence, so tier 5
  scores the candidate's name against the title and refuses anything below 0.9. The first
  value tried was 0.75, and measurement killed it: `Final Fantasy` against `Final Fantasy
  Adventure` scores 0.80 there, so a sequel would have been served as the game that was
  asked for. The floor has to be high because qualifiers are stripped before scoring, so a
  genuine variant — another region, revision or language — scores exactly 1.0, and anything
  meaningfully lower is a different game.
- **Size does not gate tier 5.** The client fetches the bytes, not us, so a 4 GB
  image is as cheap here as a 40 KB cartridge. This is the one place the 30 s viewer
  budget stops mattering.
- **Prefetch stays, demoted.** It is no longer the only path for unmatched discs, so
  it is pre-warming: a verified copy in the cache means tier 1 answers instead of
  tier 5. Nothing depends on it.

## Consequences

**Good.** A game plays on the first request, always. The two things that made
optical platforms effectively unusable — a second button and a days-long background
pass — stop being prerequisites. The verification rule keeps its strongest form for
anything that *can* be verified, which is the majority of cartridge content.

**Bad, and stated rather than hoped.** A file served from tier 5 has not been
checked against the catalogue. A ROM set that is the wrong revision, a hack, a
truncated upload or a malicious archive is served as if it were the catalogued game.
Nothing downstream detects it: Grout decides "already downloaded" by file existence,
so a bad file is not re-fetched. The exposure is real and it is the price of the
playability promise.

**Bounded by design.** Tier 5 is reachable only after tiers 1–4 have all failed for
the same request, and the reasons record that they did. It is not a fast path, it is
not a default for a provider with digests, and it cannot be reached by a file whose
digest we matched and rejected.

## What was not done

- **No setting to disable it.** A toggle would put the decision in front of the
  operator again, which is the problem this ADR exists to remove. If a "verified
  only" mode is ever wanted it is a filter over the answers, not a resolution change.
- **No per-request override.** A client that wants a guarantee has the `reasons` and
  the label; adding a knob would mean a second resolution path to keep correct.
- **No change to what the catalogue claims.** This governs whether bytes can be
  served, not whether an item is listed. Availability is still decided by the
  declared-candidate rules.

## Evidence to revisit this

If tier-2 coverage rises materially — a provider that publishes digests reliably, or
a host service that hashes a URL server-side — then tier 5 becomes rare and this
decision matters less. If it stays near the measured 5–12%, tier 5 is carrying most
optical playback and the label should be louder, not quieter.

## Addendum, 2026-11-21: a Minerva file is checked against its set's DAT first

Minerva's sets are No-Intro's and Redump's own, and each file is the torrentzip of the DAT game it is
named after. So the set's DAT (libretro-database `metadat/`, at the tag the catalogue's libretro DATs
are pinned to) says which dump each file is before a byte is read. The job that builds Minerva's index
reads it, and a play compares each file's DAT roms with the catalogue's SHA-1 (or CRC32 and size):

- **A file whose DAT entry has the catalogue's digest is offered first**, found by the digest whatever
  its title, with the DAT's member name, which is the exact spelling Ether needs. The bytes are still
  not hashed: Ether gives a plugin no way to check a release
  ([ether#642](https://github.com/braedonsaunders/ether/issues/642)), so this trusts Minerva's files to
  be what their names say.
- **A file the DAT says is another dump is never offered.** Measured live: the catalogue's copy of
  one Virtual Boy game is TOSEC's JP-US prototype, and the answer was No-Intro's `(World) (Proto 2)`, a
  different prototype, as if it were that file.
- **A file the DAT does not list stays the last resort this ADR describes**, labelled unverified.
  libretro's DATs leave some entries out (Virtual Boy has two of No-Intro's three prototypes
  of one game missing), and a set whose DAT is absent at the tag or could not be read is in the same
  position.

**Which DAT, and which roms of it.** 21 of Minerva's 76 sets have a libretro DAT of the same name;
18 more are mapped by hand (`DAT_NAMES` in `providers/minerva.ts`). libretro merges a dump's
variants into one game (N64 `.z64` and `.v64`, NES headered and headerless, FDS `.fds` and `.qd`,
Atari 7800 `.a78` and `.bin`), while Minerva keeps one variant per set, so a mapped variant set
keeps only its own extension's roms; otherwise a byte-swapped file would match the big-endian
digest. A No-Intro game that still has variant roms is unknown, never matched. Sets libretro carries
in another variant only (Nintendo DS encrypted against decrypted, GameCube and Wii as RVZ) get no
DAT. **The member**: a Redump zip holds a disc's files, so the DAT's exact track name is sent; a
No-Intro zip holds one ROM, so the first member is, since libretro's extension is not always
No-Intro's (`.a26`, and its own `.unh` for a headerless NES file).

A playback call never fetches a DAT. If the listing is stored and the DAT is not, it answers
*pending*, as it does for a missing listing, so a set is never indexed unchecked just because a viewer
asked first.

## Addendum, 2026-11-21: declare the catalogue's digests for a host that checks them

Ether v0.3.17 (unreleased; preview `ebb3a14a`, [ether#642](https://github.com/braedonsaunders/ether/issues/642))
checks a source's declared `sha1`, `crc32` and `size` against the bytes it serves, a release's
container member included, and treats a mismatch as an ordinary open failure. v0.3.16 ignores the two
digest fields. The facts, with files, are in `docs/upstream/contract.md` ("v0.3.17 preview").

**Decision.** Every source whose bytes this plugin does not hash declares the catalogue part's
digests (`hosted/src/sources/declared.ts`): Minerva's release sources, the unverified `range` tier,
both unverified `container` tiers, and the provider-digest `range` tier. The values are the
catalogue's — the file the client asked for — not the DAT rom's or the listing's; a malformed one is
left out rather than sent, because Ether would read it as a mismatch and refuse the right file.
`size` is declared only where a source has none of its own (a release, a remote container): on a
`range` source v0.3.16 uses `size` as the remote file's length, and an unverified container already
carries its member's real size.

**No `maxBytes`.** Its default is the library cache quota (2 GiB unless changed), and at or under it
the member is cached and checked before a byte is served, which covers every cartridge and CD image.
A smaller value would not make a disc stream sooner: every Minerva file is a deflated torrentzip, and
a compressed member larger than `maxBytes` is refused outright. Above the quota (a DVD image), a
stored member is hashed while it streams and the final read fails on a mismatch; a compressed one
could not be served on either version anyway.

**Ordering and filtering do not change yet.** On v0.3.17 an unknown Minerva file (no DAT entry)
declaring the catalogue's digest is safe — a wrong dump is refused before it is served — so it could
be offered after a matched file instead of only when none matched. On v0.3.16 the same answer
streams it unchecked whenever the matched file fails to open, and a plugin cannot tell the hosts
apart (no host version reaches it; the manifest has no minimum-host field). So the v0.3.16 rules
stand: a DAT-matched file alone when there is one, unknown files only as the last resort, a file the
DAT calls another dump never. The matched file stays first on v0.3.17 too, since a fallback that
opens after a digest mismatch is not saved as the resolution and would be re-tried on every play.
When v0.3.17 is pinned, revisit: offer unknown files after matched ones, and stop calling a source
"unverified" in its label when the host will check it.

**What the reasons say.** Each answer names both hosts: the digests are declared, v0.3.17 and later
checks them, v0.3.16 ignores them so the bytes are not checked there. A source with no catalogue
digest says no version checks it.

## Note, 2026-11-22: v0.3.17 released and pinned

The digest checking the second addendum relies on (#642) is in the v0.3.17 release (tag
`15b186afa`), re-read at the tag ([contract](../upstream/contract.md), "Release and container
digests"); the pin moved with [ADR-0033](0033-adopt-ether-v0.3.17.md). On v0.3.17 every candidate's
open is bounded at 30 s, and a declared release file within the library quota is read whole through
the check inside that open, so a large Minerva file that cannot arrive in time fails its open and the
next source is tried.
