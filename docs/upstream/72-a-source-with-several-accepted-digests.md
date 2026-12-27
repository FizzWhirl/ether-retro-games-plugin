# kinds: let a playable source accept any of several digests

*Filed 2026-12-10 as [#1331](https://github.com/braedonsaunders/ether/issues/1331). Checked at `d4e67b45d`, v0.3.33 and `54a8106a7`. Released in v0.4.0 (`0065701b6`), adopted in ADR-0082.*

## What happens

A playable source declares at most one digest of each kind: `core.PlayableSource` has scalar
`SHA256`, `SHA1` and `CRC32` (`internal/core/kinditem.go:988-994` at `d4e67b45d`, `:1014-1020` at
v0.3.33), and `digestsOf` reads each once (`internal/kindstream/digest.go:54-76`). Ether checks the
bytes it serves against that one value.

## Why it matters

The same game is often dumped more than once, and each dump is correct: No-Intro and TOSEC list a
cartridge's headered and headerless forms, a revision, or a re-dump; Redump lists a disc that TOSEC
also lists. A catalogue built from several checksum lists knows every good dump of a game, and any of
them is the right file. Measured over a sample of platforms (NES: 8,329 good dumps for 3,591 titles;
C64: 74,953 for 18,892), most titles have more than one.

When a plugin offers a copy it could not hash first (an indexer release, a debrid file chosen by its
name), it has to guess which single digest to declare. A wrong guess fails a correct file.

## What would help

`sha1` (and `crc32`) accepting a list: the bytes pass when they match any entry. A plugin that knows
the copy's digest still declares that one.

## Meanwhile

The plugin declares the digest it already knows matched (archive.org's published SHA-1, a set's DAT,
its own download), and otherwise the dump whose naming convention the file name follows; a failed open
moves on to the next candidate.
