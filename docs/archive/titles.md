# Titles and sets

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Matching a request to a file depends on reading a name correctly. DAT titles, provider filenames, and client requests all use different conventions, and guessing between them is how wrong files get served.

Two rules govern everything here:

1. **The raw string is always preserved.** Normalization produces a lookup key beside it, never instead of it. Diagnostics need the original.
2. **A parsed field never outranks a checksum.** Region and revision break ties between equally-identified candidates; they never accept one.

## No-Intro and Redump naming

The convention is a base title followed by parenthesised qualifiers, most specific last:

```
Super Mario World (USA)
Sonic the Hedgehog (Japan, USA) (En,Ja)
Tetris (World) (Rev 1)
Pokémon Red Version (USA, Europe) (Rev 1) (SGB Enhanced)
Final Fantasy VII (USA) (Disc 1)
Some Game (Europe) (Beta 2)
```

Qualifier kinds, in practice:

| Kind | Examples | Treatment |
|---|---|---|
| Region | `(USA)`, `(Europe)`, `(Japan)`, `(World)`, `(Japan, USA)`, `(Brazil)` | Mapped to region codes; multiple values become a set |
| Language | `(En,Fr,De)`, `(Ja)`, `(En,Ja)` | Stored, used as a weak preference only |
| Revision | `(Rev 1)`, `(Rev A)`, `(v1.1)` | Normalized to an ordinal for ordering |
| Status | `(Beta)`, `(Proto)`, `(Demo)`, `(Sample)`, `(Unl)`, `(Alt)`, `(Kiosk)` | Recorded; a non-retail status is a ranking penalty and never auto-preferred |
| Disc | `(Disc 1)`, `(Disk 2)`, `(Side A)` | Part index; see multi-disc below |
| Other | `(SGB Enhanced)`, `(1.0)`, `(Rus)` | Kept verbatim in a residual list |

**Never silently drop a qualifier you do not recognise.** Put it in the residual list. A dropped qualifier is how "Beta" becomes a served release.

## Parsing

1. Strip trailing parenthesised groups from the right, one at a time.
2. Classify each group by pattern, not by position — `(USA)` can be first or last across sets.
3. What remains is the base title. Normalize it for the lookup key: case-fold, collapse whitespace, unify punctuation (`&`/`and`), strip a leading article, and expand obvious roman numerals. Keep the display title unmodified.
4. Store the qualifiers as structured fields, and the unrecognised ones as text.

GoodTools-era names (`Game (U) [!]`) are a different dialect and are **not** parsed as No-Intro. Treated as unknown rather than guessed at.

## Parent and clone

No-Intro DATs mark clones with a parent reference:

```xml
<game name="Tetris (Japan)">
  <rom .../>
</game>
<game name="Tetris (World)" cloneof="Tetris (Japan)">
  <rom .../>
</game>
```

Consequences:

- Store `parent_ref` so a clone can be recognised as the same title in another region.
- **1G1R** (one game, one ROM) means picking one file per parent group. That is a *selection* policy applied at listing time, not a deletion: the other files remain resolvable if a client asks for them specifically.
- A 1G1R choice order belongs in operator settings, not hard-coded. A sensible default is: catalogue parent first, then the operator's region preference, then retail over non-retail, then lowest revision.
- Never merge a clone's metadata into its parent's identity. Same title, different bytes.

## Multi-file and multi-disc

A DAT `<game>` may carry several `<rom>` elements, and a disc-based title is a set of parts:

- A catalogue item is **playable** only when every required part is verified. "Partly downloaded" is a real state and must be reported as such, not as ready.
- Part order comes from the disc or part number, never from directory order or filename sort.
- Grout already models this: multi-disc titles need a playlist file present, and multi-file selections pass file identifiers. Whether the adapter emits a playlist is a Phase 4 decision; the catalogue has to expose part order either way.

## Merged and trimmed sets

A set can store several regional variants in one file, or trim padding. Both produce bytes that no single No-Intro record describes.

- A merged or trimmed file **will not match a parent record**, and must stay unverified rather than being matched by name.
- If merged dumps are to be supported at all, they need their own identity source. This is unresolved (see [dat.md](dat.md)).

## What the provider sees

Provider results arrive as release-style names, not DAT names: `Tetris.USA.GB.7z`, `tetris-u`, `Tetris (USA).zip`. The same parser applies, with two differences:

- The **platform** often appears in the filename and should be cross-checked against the requested platform, not trusted as an identifier.
- Extension and archive markers are stripped before qualifier parsing, not after.

A provider whose names resist parsing is not a reason to relax matching; it is a reason to leave that candidate unresolved.

## Where this feeds the rubric

From [matching.md](matching.md): region, revision, and edition together are worth 10 of 100, and automatic acceptance requires a passing checksum regardless of score. That ordering matters — the parsing in this document exists to break ties between candidates that already passed identity, and to populate catalogue metadata. It must never be load-bearing on its own.

## Open questions

- Should non-retail statuses (Beta, Proto, Demo) be excluded from listings by default, or shown with a badge?
- How should a client-supplied title with no qualifiers be interpreted when several regions exist? Today that is a manual-review case.
- Is region preference per-platform (a Japanese-only console) or global? Probably per-platform, but that is unverified.

## Further reading

- [matching.md](matching.md) — the rubric these fields feed.
- [dat.md](dat.md) — where the authoritative names come from.
- [interfaces.md](interfaces.md) — the fields themselves.
