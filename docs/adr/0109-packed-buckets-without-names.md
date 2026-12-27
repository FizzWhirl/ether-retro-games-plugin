# ADR-0109: Packed buckets keep a member's CRC-32 and size apart from its name, and C64 reads every TOSEC DAT

- **Status:** Accepted
- **Date:** 2026-12-20
- **Amends:** [ADR-0100](0100-a-packs-loose-members-by-crc32.md) (the packed buckets' entry),
  [ADR-0108](0108-multi-system-dat-zips-read-as-packs.md) (C64 read its Games DATs alone)
- **Related:** `hosted/src/providers/collections.ts` (`PackedBucket`, `packedName`, `lookupPackedAll`,
  `holdings`), `hosted/src/providers/packs.ts` (`DAT_PACKS`)

## Context

A packed bucket held one object per loose pack member: `identifier`, `published`, the member's whole path
(`<DAT ZIP>/<game folder>/<file>`), its size and CRC-32. That came to about 250 bytes a member. C64's
Games DATs alone gave 242,070 members and 63.0 MB of packed buckets. Every TOSEC C64 DAT gave 558,645
members and 139.3 MB, read in 662 ms in Node. So ADR-0108 left the other DATs out.

Most of those bytes are names that `holdings` never reads. 1G1R's sourced pass and the health census
read every packed bucket only to learn which CRC-32 and size pairs are held. A play needs the name of the
one member it serves. TOSEC also names each member twice, once as the game's folder and once as its file
(`Game (1986)(Pub)/Game (1986)(Pub).tzx`). Measured on the C64 index of every DAT:

| Shape | Read by `holdings` | Read by a play |
|---|---:|---:|
| One object a member (before) | 139.3 MB | one bucket, about 8.7 MB |
| ZIPs once, rows `[zip, member, size, crc32]` | 66.4 MB | one bucket, about 4.2 MB |
| ZIPs once, rows `[zip, size, crc32]`; names a blob of their own, folders collapsed (this) | 13.4 MB | a bucket and its names, about 0.8 + 1.9 MB |

What the 15,544 games every DAT adds are, by the DAT that holds them: Demos 11,783, Educational 2,058,
Cracktros 924, Applications 232, Music 167, Compilations - Games 133, and fewer than 60 each from the rest.
By kind: demo 12,476, crack 1,546, overdump 264, hack 124, bad 54, fix 6, trainer 6, pirate 1, and 1,067
plain games. 1,073 of them are listed under the default kinds (fix and translation): the 1,067 plain games
and the 6 fixes. These counts are catalogue-44's games with a source, built with the Games DATs (75,634)
and with every DAT (91,178) against archive.org, `tosec-main` read with the owner's account. No game lost
its source.

## Decision

1. **A packed bucket stores its ZIPs once and a row per member:** `{zips: [[identifier, published, zip]],
   rows: [[zip, size, crc32]]}` (`PackedBucket`). The members' names, each its path inside its ZIP, are a
   second blob per bucket in the rows' order (`collections-<slug>-n<i>.json`, the lookup record's
   `packedNames`). `holdings` reads the buckets only. `lookupPackedAll` reads the bucket, and then the
   names only when a row matches, and checks that both blobs are still held before a play serves on them.
2. **A member in a folder named as its file without the extension is stored as `/` plus the file's name**
   (`packedName`, `unpackedName`), and only when that round-trips exactly.
3. **C64 reads every TOSEC C64 DAT** (`Commodore C64 - `) in both TOSEC items. ZX Spectrum keeps its Games
   DATs alone. Its every-DAT set is not measured here.
4. Every platform whose index may hold packed buckets rebuilds once (`SET_QUERY_REVISIONS` 15). The
   reader takes only the new shape. A bucket in the old shape reads as no holdings until the rebuild.

## Consequences

- C64 with every DAT stores 43.1 MB of packed blobs (13.4 MB buckets and 29.7 MB names), against
  63.0 MB for the Games DATs before. `holdings` reads a tenth of what it did. A play reads two smaller
  blobs where it read one large one. These figures come from the plugin's own build against archive.org
  (743 s): C64's `holdings` read cold in Node in 412 ms, against 662 ms for every DAT in the old shape and
  310 ms for the Games DATs alone. Most of the 412 ms is the name and digest buckets. Of 5,760 old entries
  sampled, every one was found again with the same ZIP, path and item. ZX Spectrum's packed buckets went
  from 17.0 MB to 1.5 MB, plus 3.8 MB of names.
- C64 has 15,544 more games with a source, 1,073 of them listed by default. The rest are demos, cracks
  and other kinds an owner lists by choice.
- C64's first build reads about 815 ZIP directories where it read about 400.
- If the cache evicts a name blob, 1G1R and the census still count its members' CRC-32s as held, but a play
  finds no member in that bucket until the index is rebuilt. The keep pass opens the name blobs with the
  rest of the lookup record, since it opens every ref the record names.
