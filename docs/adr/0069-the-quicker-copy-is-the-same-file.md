# ADR-0069: The quicker copy must be the file the listing describes

- **Status:** Superseded by [ADR-0070](0070-the-listing-names-the-quicker-copy.md) (the owner kept
  the quicker copy and changed the listing to name it)
- **Date:** 2026-12-01
- **Numbering:** written beside other ADRs on `main`; renumber this one if it lands second.
- **Amends:** [ADR-0050](0050-quickest-load-first.md), decision 2 (`quickerTrusted`)
- **Related:** [ADR-0049](0049-trust-r-roms-sets-by-name.md) (unchanged), issue #4,
  `intake/resolve.ts` (`quickerTrusted`, the trusted branch of the index lookup),
  `CODING_STANDARDS.md` ("A size told to a client is the size of the bytes served")

## Context

A one-file game is listed by the catalogue's file: `fs_name` is its name and `fs_size_bytes` its
size, both fixed when a client syncs (`romm/payload.ts`). ADR-0050 let a trusted set's archive on
archive.org take the place of a checksum-proven file when it was at most 0.8 of its size. The plugin
cannot see inside the archive before downloading it, and when it held no member with the
catalogue's checksum, ADR-0049 served it as a trusted copy: for another format, the **whole archive**.

Seen on the test instance, 2026-12-01 (#4): a GameCube game is listed as its 1,459,978,240-byte ISO. A 198,714,354-byte zip holding an `.rvz` was
served instead, so Ether's stream was 189.5 MiB under the ISO's name, and a range at 1,000 MiB got 416.
What each client does with that, from `docs/client-landscape.md`:

- **Argosy** downloads `/api/roms/{id}/content/<fs_name>` and refuses a disc smaller than the size
  it was told (`ZipExtractor.validateArchive`; only a multi-file game is exempt). The game does not
  install.
- **Grout** saves a one-file game under its `fs_name` and unpacks only a `.zip`-named one, so the zip
  lands as `….iso` and Dolphin cannot read it. Read in the table, not seen on a device.

Two fixes were weighed:

- **(b) List the copy that will be served.** Not workable: the listing is built at sync, before any
  job has looked; what is served depends on what the archive turns out to hold (the checksum, the
  same format, or another), and on the owner's sources at the time of the play. A name that changed
  after a sync would also break Argosy, which names a game's folder after its entry's file.
- **(a) Choose the quicker copy only among copies of the same file.** The listing stays true for
  every game a checksum-proven copy exists for.

## Decision

(a). **A trusted copy of another file never takes the place of a checksum-proven one.**

1. The quicker archive is still read first (`quickerTrusted`): it may hold the catalogue's file
   itself, compressed, and is then served verified at the listed size, the quickest load.
2. When it holds no member with the checksum, the job serves the proven file instead, in the same
   run, and the archive is noted absent (`noteAbsent`), so `quickerTrusted` passes it by for the
   next seven days (`ABSENT_HOLD_MS`) rather than reading it again.
3. ADR-0049 is unchanged where no proven copy exists: a trusted copy by name is still the only way
   such a game plays.

## Consequences

- A game whose quicker archive holds another format costs one extra download of that archive, once
  a week, before the proven file.
- **Still open:** where no proven copy exists, a trusted copy of another format is still served under
  the catalogue's name and size (every GameCube game ADR-0049 made playable), which Argosy, by the
  list above, refuses too. Fixing that needs the listing to know the served copy, which (b) says it
  cannot at sync. `sameTier` (`routes/kinds.ts`) has the same fault and is not changed here: it
  races a trusted Minerva archive with the checksum copies in one tier, so Ether may serve either.
- A trusted copy remembered before this change (`trusted:v1:<sha1>`) is still answered first by the
  next play. On the test instance that game's record is cleared by hand (no backward compatibility
  until v1).
- Covered by `test/trusted.test.ts`, "the size a client was told", through the job and resolve
  routes. Not yet measured on the test instance.
