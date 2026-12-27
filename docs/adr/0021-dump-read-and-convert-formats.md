# ADR-0021: A dump read is kept, and versioned apart from its conversion

- **Status:** Accepted
- **Date:** 2026-11-20
- **Related:** `hosted/src/sources/ingest.ts` (`readDump`), `hosted/src/sources/dump-pile.ts`,
  `hosted/src/sources/hasheous.ts` (`signaturesInMember`), `hosted/src/sources/blob.ts` (`putText`)

## Context

A Hasheous dump is a ZIP of one indented JSON document per game: 34 dumps, 133,008 members. Reading
them is the largest part of a full catalogue Build. Measured live on Ether v0.3.16, one 3DO slice:

```
3do: 240 members in 11021 ms (read 406, parse 10615 [decode 1862 json 2594 walk 686])
```

About 44 ms a member, or roughly 1¾ hours for all 34 dumps. Two things made it worse than it needed
to be.

**Every `INGEST_FORMAT` bump read every dump again.** `INGEST_FORMAT` is what an import *produces*,
and bumping it re-imports every platform. Formats 2, 3 and 4 changed how signatures become games,
not what a member yields. The read already wrote the signatures it extracted to a pile of blob-cache
pieces (the dump cursor's `chunks`), but the pile was dropped once the platform was written, so a
re-import downloaded and parsed all 133,008 members to rebuild a pile identical to the one it had
thrown away.

**Half a slice was unaccounted for, and most of the rest was spent on bytes nothing reads.** In the
QuickJS harness (`quickjs-emscripten`, about 34 times faster than Ether's guest on this workload; the
ratios are what carry over) the same slice was decode 81, JSON 76, walk 33 and 118 ms outside every
timer. The missing time was the pile write: each piece was stringified twice, then encoded to UTF-8
and to base64 by guest loops over every byte (`base64Encode`), and the timers stopped before it.
Of what *was* timed, a member is ~40 KiB of which its ROM lists are ~22%; the rest is metadata, a
platform description repeated in every member, tags and an AI-written blurb, all decoded, parsed and
walked.

## Decision

**Two formats.** `DUMP_READ_FORMAT` (`dump-pile.ts`) is what a read *extracts* from a member: its
usable ROM signatures, without md5 and sha256. `INGEST_FORMAT` stays what an import *produces*. Only
a read-format change forces the members to be read again.

**A finished read is kept.** Once a dump's platform is written, the ingest records a *kept read* in KV
(`ingest:v1:read:<slug>`): the read format, the dump's cache ref, its size and member count, the
counts the read found, how long the pile took to convert, and the ref of one cache blob listing the
pile's pieces. The pile itself stays in the blob cache, where it already was. A fresh import still
downloads the dump (`fetchToCache` always does), and the download's ref is `blob:<sha256>` of its
bytes, so it is the content hash: when it, the size, the member count and the read format all match
the kept read, the import writes a finished-read cursor from it and converts the pile without reading
a member. Everything after that (the conversion estimate, a deferral to a longer call, a retry after
a failed write) is the path a read that just finished takes.

**The cache may evict, so a kept read is an optimisation and never a dependency.** A missing piece
list reads the dump again in the same call. A missing piece found while assembling discards the
cursor and the kept read and answers `partial`, so the next call reads from member 0 instead of the
platform being marked `failed`. A ref that is not `blob:` plus 64 hex digits proves nothing about the
bytes and is never reused.

**A member is read from its bytes, and only its name and ROM lists are decoded and parsed**
(`signaturesInMember`). Hasheous indents by two spaces with one key per line, and JSON never puts a
raw newline inside a string, so a line starting with N spaces and a quote is a key at depth N/2. A
member has ~25 `[` bytes; native `Uint8Array.indexOf` finds each, and a few byte comparisons tell
whether it opens the top-level `Attributes` list or an attribute's `Value` list. Each `Value` list is
decoded and parsed on its own; the name is read from the text after the attribute list (or before it),
last occurrence winning as in `JSON.parse`. A member not laid out that way, or truncated, takes the old
path: decode and parse it whole. Locating the lists with `indexOf` on decoded text was tried first and
was no faster than the full parse, because the attribute list holding them is most of the member.

**The pile is handed to the cache as text** (`BlobStore.putText`). `cache.put` stores a string
argument as its UTF-8 (`internal/plugins/hosted.go`, recorded in the contract), so the guest encodes
nothing, and each signature is stringified once (`pileTexts`). The slice log now times the store.

**The conversion estimate no longer comes from the read.** It was read cost per member times members,
which held only while reading and converting cost about the same per member. It is now the last
measured conversion of the same pile (×1.5) when there is one, and otherwise the larger of the old
figure and 5 ms a signature (3DO's 5,259 signatures took ~26 s live).

## Measurements

QuickJS harness, the real dumps downloaded 2026-11-20, 240 members a slice; the live column multiplies
by the measured 3DO ratio and is an estimate.

| What | Before | After |
| --- | --- | --- |
| 3DO slice (240 members): parse / store / whole slice | 308 / (unattributed) / 319 ms | 81 / 20 / **109 ms** |
| Read, 3DO (574 members) | 718 ms, 1.25 ms a member | 215 ms, 0.37 ms a member |
| Read, 3DS (5,760 members) | 6,326 ms, 1.10 ms a member | 1,800 ms, 0.31 ms a member |
| Read, PlayStation (7,109 members) | 9,463 ms, 1.33 ms a member | 2,806 ms, 0.39 ms a member |
| Whole import, 3DS / PlayStation | 12,669 / 16,845 ms | 8,250 / 10,213 ms |
| Re-import after an `INGEST_FORMAT` bump, 3DS / PlayStation | 12,676 / 17,034 ms (every member read) | 6,098 / 7,255 ms (**no member read**; the rest is conversion and writing) |
| Live estimate, reading all 34 dumps | ~44 ms a member, ~1¾ h | ~13 ms a member, ~30 min |

Correctness. Over all 133,008 members of the 34 pinned dumps, `signaturesInMember` returned exactly
what decoding, `JSON.parse` and `signaturesIn` return, and its shortcut answered every member (none
fell back). On 3DO, 3DS and PlayStation the stored index was identical, key for key with timestamps
masked, to the one the previous code wrote; and a re-import from the kept read was identical to the
import that read the members.

## Consequences

- A member malformed *outside* its name and ROM lists is now read rather than counted unreadable. A
  member that repeats `Value` inside one attribute would contribute both lists, where `JSON.parse`
  keeps the last. Neither occurs in any pinned dump.
- KV grows by one small record per dump platform (34, a few hundred bytes each). The piles stay in the
  blob cache after import, where the cache may evict them: measured over all 34 dumps, 1,492,450
  signatures in 324 MiB of the 2 GiB per library, the largest Wii U's 381,886 in 74.5 MiB.
- An install built before this keeps no piles, so its first re-import still reads every dump; the
  ones after do not.
- The read is now about a third of what it was, and conversion is the larger share of a re-import.
  Bump `DUMP_READ_FORMAT` whenever `signaturesInMember` or the pile's shape changes, or a re-import
  will convert a pile that no longer matches what a read would extract.
