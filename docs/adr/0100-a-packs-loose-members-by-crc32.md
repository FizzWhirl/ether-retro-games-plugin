# ADR-0100: A pack's loose members are copies by their CRC-32 and size

- **Status:** Accepted
- **Date:** 2026-12-19
- **Amends:** [ADR-0041](0041-games-inside-tosec-packs.md) (a pack's members were indexed only when they
  were archives), [ADR-0098](0098-zip-member-crcs-not-indexed.md) (a pack's directory, already read, was
  said to give nothing usable)
- **Amended by:** [ADR-0107](0107-a-packs-member-served-at-once.md) (a pack's member is served at once on this evidence, Ether checking its SHA-1)
- **Related:** [ADR-0092](0092-one-file-of-a-large-zip-by-range.md) (one file of a ZIP by range),
  [ADR-0032](0032-stream-what-a-published-digest-proves.md) (loose files by published SHA-1),
  `hosted/src/providers/packs.ts`, `hosted/src/providers/set-index-build.ts`, `hosted/src/sources/ranged-zip.ts`,
  `hosted/src/intake/resolve.ts` (`fromPackedMember`)

## Context

A pack (ADR-0041) was read member by member, but only its archives were indexed, by name. A ZIP of loose
files gave nothing: `nongoodvpac-finale` is one 2 MB ZIP (`NonGoodVPac.zip`) of 1,123 loose Videopac carts
in folders named however their uploader named them (`Air battle (br_58)/Air battle (br_58).bin` is MAME's
`br_58.bin`, Barão Vermelho!). Of the 38 carts MAME's Videopac list alone holds, the index had a source
for 2 (both loose files with a published SHA-1, asked for by identifier). The pack's ZIP directory holds
16 of the 38 on MAME's CRC-32 and size (measured 2026-12-19, every member's CRC-32 read by range).

archive.org's listing of a ZIP gives each member's name and size but no checksum; the ZIP's own directory
gives each member's CRC-32 and size in one ranged read (ADR-0098's measurements: one request, a few
hundred milliseconds), and `rangedMemberArchive` already reads a member by its CRC-32 and size (ADR-0092).

## Decision

1. **A pack's loose member is indexed by its CRC-32 and size**, not by name: a ZIP pack's member that is
   neither an archive nor a text, picture or page (`looseMember`), with the CRC-32 its pack's directory
   gives it. Stored in the set's part (`packed`) and published as packed buckets by the CRC-32's first hex
   digit (`collections-<slug>-p<i>.json`, refs in the lookup record's `packed`). Holdings answer
   `packed(crc32, size)`, so 1G1R counts such a game as sourced.
2. **A pack whose listing names loose files is listed from its ZIP's directory**, read by range, since
   only that has the CRC-32s. A pack of per-game archives, every pack measured before this one, is not
   read again. A 7z or RAR pack's loose members are not indexed: they cannot be read by range.
3. **A play reads the member out of the pack ZIP by range** (`fromPackedMember`, after the digest tier and
   before the name lookup): `rangedMemberArchive` takes the member with the catalogue's CRC-32 and size into
   a one-entry ZIP, which is verified by its SHA-1 like any archive's member and remembered. It is a job's
   work; a playback call answers pending. A member that fails its check falls through to the name lookup.
4. **A set named in `PACK_SETS` is opened on any platform**, not only a pack platform, so one pack can
   serve one platform without the TOSEC search a pack platform asks for. `nongoodvpac-finale` is named
   there and asked for by identifier on Videopac (set search revision 12).

## Measured (2026-12-19, live archive.org, the plugin's own build and lookup)

- Videopac (catalogue-39, MAME 0.289's list, 38 games): sourced **2 → 15**. The 16 CRC-32 hits are
  two games already held, 13 more, and half of a two-chip module, whose
  Z80 chip no set holds.
- A play of an 8,192-byte cart from a build of the real index: four ranged reads of
  `NonGoodVPac.zip` (the directory twice, once by the build and once by the play, then the member's local
  header and its compressed bytes),
  nothing downloaded whole; the member inflated to the catalogue's SHA-1.

## Consequences

- Any ZIP pack's loose files now count, on every pack platform, from its index's next rebuild (no other
  platform's search revision was raised). Which other packs hold loose files was not measured.
- A packed bucket entry is about 100 bytes; a pack of 44,000 loose files would add about 4 MB of buckets.
