# ADR-0107: A pack's member is served at once on its directory's evidence

- **Status:** Accepted (owner decision, 2026-12-20)
- **Date:** 2026-12-20
- **Amends:** [ADR-0100](0100-a-packs-loose-members-by-crc32.md) (decision 3: a play of a pack's loose
  member answered pending for a job)
- **Related:** [ADR-0049](0049-trust-r-roms-sets-by-name.md) (trusted sets, not required here), [ADR-0032](0032-stream-what-a-published-digest-proves.md)
  (part C, an archive member as a `container` stream), [ADR-0070](0070-the-listing-names-the-quicker-copy.md)
  (the listed copy), [ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md) (executable names refused),
  `hosted/src/intake/early-pack.ts`, `hosted/src/intake/resolve.ts` (`fromPackedMember`),
  `docs/upstream/contract.md` ("A `container` member's declared digests are checked before a byte is served")

## Context

A pack's loose member is indexed by the CRC-32 and size its ZIP's central directory gives it (ADR-0100).
A play of one answered pending; Ether started `prepare-item`, the job read the member out of the pack by
range and hashed it, and Ether's retry (at most 5 s later) served the verified blob. The owner asked for
such a file to be served on the first play as trusted archives are, provided a wrong
file can never be served. Two things already judged a pack member by its whole `<zip>/<folders>/<member>`
path, so no pack member was ever chosen by name: a play's trust check (`isTrusted`, `lookupIndex`) and the
listed copy (`decide`, `intake/listed-copy.ts`).

Ether at the pin checks a `container` source's declared `size` before reading the member and, for a
member up to its download limit, reads it whole into its cache and checks every declared digest before
serving a byte (`docs/upstream/contract.md`, cited there by file and line). A mismatch fails the open.

## Decision

1. **Evidence before names.** A play serves a pack member at once only when the index's packed entry
   (the pack ZIP's directory) gives exactly the catalogue file's CRC-32 and size, and the catalogue gives a
   SHA-1, a CRC-32 and a size. No CRC-32 or size, no early serve. At most 8 MiB, what Ether checks whole
   inside one candidate's open (`EARLY_PACK_MAX_BYTES`, as ADR-0032's `STREAM_MEMBER_BYTES`).
2. **And the name.** The member's own name (`memberBase`, never its folders) must pass `confidentMatch`
   against the catalogue's title and file: title, region, revision, disc, special tags, kind and format.
3. **No trust in the pack is needed.** Ether's whole-member check against the declared SHA-1, CRC-32
   and size before serving (decision 5) is the guarantee, so the pack need not be a set r-Roms names
   (owner's decision, 2026-12-20, amending this ADR's first version, which required it). The pack is a
   ZIP (a 7z or RAR is not read by range).
4. **Executable names stay refused**: the catalogue's file or the member named `.exe` and the rest
   (`sources/executable.ts`) is never served early.
5. **What is served**: a `container` source over the pack ZIP, naming the member by its exact path (so
   Ether takes that directory entry, not another folder's file of the same base name), declaring the
   catalogue record's own SHA-1, CRC-32 and size (the directory's CRC-32 and size are that dump's, so no
   other dump's SHA-1 is declared), with no `maxBytes`. Ether refuses anything else before serving it.
6. **The job stays behind it.** The source is offered through `offerStream`, so a play asked again moments
   later is read as a failed open, streams for the file are held back, and the next play is pending for
   the job, which reads the member by range and hashes it. A member whose bytes the job compared and found
   not to be the file (a CRC-32 collision, a stale index) is remembered in `packbad:v1:<sha1>` and never
   offered again, at once or by the job; the job goes on to the next indexed member and then the name
   lookup, so nothing else is dropped. A read that failed proves nothing and is not remembered.
7. **An evicted index is not believed.** The packed bucket is read one byte before its entries are: a
   bucket parsed earlier is held in memory, which an eviction does not reach.
8. **A set is never served early in a play.** A game of several files is published as a ZIP the plugin
   assembles from files each verified by the job (`zipRun`), and a part's request carries only its
   siblings' names. The rule is that every part must hold (`choosePackSet`); a play refuses a part of
   several.
9. **A pack member is never chosen or listed on its name alone.** `isTrusted` and the listed copy keep
   judging a pack member's whole path, so a pack member whose bytes have no evidence (a per-game
   ZIP inside a pack, whose directory CRC-32 is the inner ZIP's) is served only by checksum, after the job.
10. **Speed over hashes holds**: the early source sits where the play used to answer pending, after the
    verified copy and the digest stream, and before the name lookup; no source is removed.

## Measured (2026-12-20)

- **What qualifies on the test instance** (read-only: its packed buckets from its cache, against
  `catalogue-44`'s games, through `choosePackMember`). Only two platforms have packed buckets:
  - **Videopac**: 38 games, 36 of one file; 15 have a packed entry of their CRC-32 and size (all in
    `nongoodvpac-finale`), and **5 are served at once**. 7 are refused as another title by name and 3 as naming
    no region, and stay with the job.
  - **Amiga**: 53,733 one-file games, none with a packed entry: one Amiga set's 3,161 loose members match
    no catalogue file's CRC-32 and size.
  With decision 3 as first written (r-Roms trust required) none qualified: r-Roms names neither set. The
  one r-Roms-named pack the plugin opens, `example-ds-no-intro-zipped`, holds per-game ZIPs whose
  directory CRC-32 is each inner ZIP's, never the game's, so decision 9 applies there either way.
- **The reads an early serve costs**, replayed from this Mac against archive.org as Ether's open makes
  them (probe, directory by range, local header, member, inflate, SHA-1) for an 8,192-byte
  Videopac cart in `NonGoodVPac.zip`: 5.5, 3.9 and 4.0 s cold, its SHA-1 the catalogue's
  (a Node script replaying the reads, not kept). The job does the same reads before its retry, so the first
  play gains the pending round trip: Ether's retry (250 ms to 5 s) and the job's start.

## Consequences

- The set index keeps one packed entry per CRC-32 and size, from the newest set that has it. A pack's
  member is served early only when it is the entry kept; `lookupPackedAll` and the chooser take several,
  so keeping more is an index change alone.
- Any pack added later (the TOSEC and MAME software-list packs among them) is served early on the same
  rules, with no list to keep: the evidence, the name and Ether's check decide.
- The name rule is what holds most members back: on Videopac, two of three games with the evidence. A
  member named only by a MAME short name or without a region is still verified by the job first.
