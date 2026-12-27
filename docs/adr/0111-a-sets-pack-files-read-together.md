# ADR-0111: A set's files in one pack are read together

- **Status:** Accepted
- **Date:** 2026-12-23
- **Amends:** [ADR-0100](0100-a-packs-loose-members-by-crc32.md) (a pack member is read by range, alone)
- **Related:** `hosted/src/intake/pack-set.ts`, `rangedMembersTogether` in `hosted/src/sources/ranged-zip.ts`

## Context

A game of several files is prepared one file per job call, so a call does not hold one of the plugin's two
instances for long. On ZX Spectrum sets of two to four small tapes that measured 7 to 154 s a file with
three downloads running, and 29 to 61 s a set (2026-12-23), so a set could outlast the client's wait.

Each file cost two reads of the pack's directory: the plugin reads it to learn the member's stored name
(2.8 MB and 19,182 entries on the TOSEC tape pack), then Ether reads it again to take the member out.
The member itself is usually under 100 KB.

## Decision

- Before the file-by-file loop, the job finds every file of the set that a pack holds by CRC-32 and size.
  For each pack holding at least two, it reads the directory once and the members in one
  `http.fetchMany`, by range.
- Each member is written to a one-entry ZIP and checked against the catalogue's digests like any other
  archive. Nothing is accepted on its CRC-32 alone.
- A file is included up to 8 MiB, and a set up to 32 MiB. Larger ones, a member not found, a failed read
  and a failed check are left to the loop, which behaves as before.

## Consequences

- A set whose files are all in one pack is prepared in one job call.
- The members' bytes pass through guest memory, which the limits above bound.
- A single-file game is unchanged.
