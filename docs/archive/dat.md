# DAT ingestion

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Everything this plugin serves is verified against a DAT — a manifest of known-good files with sizes and checksums. Without one, every candidate is unverified and nothing is served, which is why this gates Phase 2.

A DAT is **metadata only**. It contains no content: names, sizes, CRC32/MD5/SHA-1, and sometimes region or status flags.

## Input formats

Three dialects are supported, because three are in circulation:

- **Logiqx XML** — `<datafile>` / `<game>` / `<rom>`, streamed with `iterparse`.
- **clrmamepro** — `clrmamepro (...)` / `game (...)` / `rom (...)` with values
  either quoted or bare. Tokenised from the file as a whole: the dialect has no
  element nesting worth clearing, so constant memory would buy a chunk-spanning
  string scanner for nothing at DAT sizes.

The format is detected without the operator having to know which one they
downloaded: an archive is refused by magic bytes, XML is identified by its
document element (so a licence comment of any length does not confuse it), and
anything else is read as clrmamepro. Detection is by content, not by filename,
because the same dump is published as `.dat`, `.xml` and with no extension.

### What is not a DAT

Two failure modes were found by feeding real downloads through the reader, and
both are refused by name rather than parsed into something plausible:

- **A ZIP or gzip container.** A Hasheous PS2 dump arrives as a ZIP of per-game
  JSON. The bytes are not text, so the clrmamepro tokeniser split them on
  parentheses and recursed until the interpreter's stack gave out. The reader
  now refuses archives by magic bytes, bounds clrmamepro nesting at 32 levels
  (real sets use two or three), and says which container it found.
- **An HTML error page.** A 404 body starting with `<` used to reach the Logiqx
  reader, find no `<game>`, and report a healthy zero-record set. A document
  element of `html` is now a refusal.

Both matter for the same reason: a zero-record parse is indistinguishable from a
platform that genuinely has no records, and the operator would conclude the
plugin was empty rather than misconfigured.

### What real DATs look like

Checked against a real No-Intro-derived set rather than assumed, and two
assumptions did not survive:

- **clrmamepro is common.** The first real DAT this project ingested was
  clrmamepro, not XML. A Logiqx-only parser would have read it as zero records
  and looked like an empty set.
- **A size is optional.** Many records publish a CRC and no size at all. Requiring
  a size discarded the entire set; a record with a checksum and no size is still
  usable identity, and the missing size is stored as unknown rather than guessed.

Logiqx's parts that matter:

```xml
<datafile>
  <header>
    <name>Nintendo - Game Boy</name>
    <version>20260101</version>
    <date>2026-01-01</date>
  </header>
  <game name="Tetris (World)">
    <description>Tetris (World)</description>
    <rom name="Tetris (World).gb" size="32768"
         crc="d1e0f5c1" md5="..." sha1="..."/>
  </game>
</datafile>
```

One `<game>` may carry several `<rom>` elements (multi-file sets, or revisions). Identity is per **rom**, not per game: that is the unit a file is compared against.

## Ingest

Parsing must stream. A full system DAT is tens of thousands of entries and some are far larger, so the reader is incremental rather than a full document load; peak memory is one game element at a time.

Each ingest produces:

| Field | Why |
|---|---|
| `dat_key` | Stable identity for the DAT (name plus version) |
| `platform_slug` | Which catalogue platform the records belong to |
| `source` | Where the DAT came from, as recorded by the operator |
| `version`, `date` | From the header, for provenance |
| `dat_hash` | SHA-1 of the DAT file itself, so the exact input is reproducible |
| `ingested_at` | When this revision was accepted |

Provenance is not decoration. A verification decision is only reviewable if you can say which DAT revision produced it, and a silent DAT change would otherwise retroactively rewrite history.

## Records

Normalized per ROM:

- `title` — the game name as published, preserved verbatim for diagnostics
- `rom_name` — the filename inside the DAT
- `size` — exact byte length, or unknown when the DAT omits it (never guessed)
- `crc32`, `md5`, `sha1` — whichever the DAT supplies, normalized to lower case
- `platform_slug`, `region`, `revision` — parsed conservatively from the title; unknown stays empty
- `status` — verified as published (for example `verified`, `baddump`). A dump flagged as bad is recorded but never auto-accepted.

Parsing region and revision out of titles is a known source of wrong answers. The rule is: parse what the DAT states explicitly, leave the rest empty, and never let a guessed field outrank a checksum.

## Lookup

Two paths, in strict order of strength:

1. **By hash** — compute SHA-1, then MD5, then CRC32, and look each up. A hash hit is an exact identity. This is the only path that can produce a verified item.
2. **By title and size** — used to *propose* a candidate when no hash matches, for manual review. A title+size match is evidence, never acceptance.

Two refinements that only a real set teaches:

- **A CRC32 hit is a weaker tier.** It is 32 bits, so a size agreement is required
  when the DAT publishes one. When the DAT publishes no size there is nothing to
  cross-check against, and the decision is flagged `weak` rather than silently
  ranked alongside a SHA-1 match. It still counts, because CRC32 is the published
  identity of CRC-only sets; a stricter policy can refuse it, but only if it knows
  the difference exists.
- **Every checksum both sides carry must agree.** A SHA-1 match with a CRC32
  mismatch is a corrupt record, a collision or a meddled database, and each
  deserves to fail rather than resolve into a served game.

Indexes are therefore on `sha1`, `md5`, `crc32`, and `(platform_slug, normalized_title, size)`.

## Storage

The plugin runs as a **remote sidecar**, so the host's KV and blob-cache services are available but not ideal for a million-row index. Two workable shapes:

- **Sidecar-local SQLite** (preferred while the runtime is remote). A real index, real queries, and a DAT-sized file the operator can back up. It sits beside the plugin's own state, not in Ether.
- **Host KV plus blob cache**, if the runtime ever becomes hosted: the raw DAT as a content-addressed blob, records keyed by hash, lists by prefix. Workable, but KV is tuned for small values and would need chunking.

Either way the rule is the same: **the DAT is replaceable, the derived index is disposable, and nothing is fetched at query time.**

## Hashing cost

Hashing is the expensive part of a scan, and hashing a 4 GB disc image on every pass is not viable.

- Hash each file **once**, and cache the result keyed by `(path, size, mtime)` (`providers/hashcache.py`). A stat is enough to reuse it. This is why mtime matters in [sources.md](sources.md). A file whose stat changes *during* hashing is not cached, since the digests describe something no longer on disk.
- Hash in one streaming pass, computing CRC32, MD5, and SHA-1 together. Three separate reads of the same file triples the cost for no benefit.
- Never accept a partial or ranged hash as identity. A prefix hash is not a DAT match, no matter how fast it is.

## Update and re-verification

- An ingest is **atomic**: build the new index, then swap. A failed ingest leaves the previous DAT in force.
- A new DAT revision **invalidates cached decisions**: a previously verified item is re-checked against the new revision at next use, not assumed to still match.
- Two DATs that disagree about the same file are both stored. Resolution order across DATs is operator policy, and a conflict surfaces for review rather than being silently resolved by whichever was loaded last.

## Verified against real data

One real set ingested end to end (`libretro-database`, SNES, a Virtual Console
subset — small and CRC-only, which is exactly why it was useful):

| Check | Result |
|---|---|
| Header and provenance | name, version `2023.1.22`, DAT SHA-1 recorded |
| Dialect | clrmamepro, detected automatically |
| Records | 25 ingested, 0 flagged bad |
| Checksums | CRC32 on 25/25, no MD5, no SHA-1 |
| Sizes | published on 0/25 |
| Region parsing | `USA` on 25/25 |
| CRC32 lookup | hit, round-trips to the right title |
| Paging and by-id | ordered and stable |

That set cannot verify anything by SHA-1, and it publishes no sizes: it is only
servable as `weak` CRC32 identity.

A second real set, a full NES catalogue (1,041 records), did exercise SHA-1:
every record carried CRC32, MD5, SHA-1 and a size, 200 of 200 identity round
trips resolved on SHA-1, and a deliberately corrupted CRC was rejected with both
values named.

### Multi-disc, against real data

A MAME PlayStation software list (3.9 MB, 2,915 games) settled the multi-part
path with real content rather than synthetic parts: 3,154 disk records, a SHA-1
on every one, no sizes, and **172 games that group into sets** — `Thousand Arms
(USA)` coming out as one item with `disc 1` and `disc 2` in that order. Real
multi-disc games are published two ways, and both are covered: one record per
disc (Redump, No-Intro) and one record with several disks (MAME).

### A DAT without checksums verifies nothing

A third real set made the opposite point. A PlayStation 3 catalogue (2.2 MB,
21,532 games) contains **21,532 serials and zero occurrences of crc, md5, sha1
or size** — it is a name-and-serial list, not a verification manifest. Ingesting
it yields zero records and the tool says so:

```
records    : 0 (0 flagged bad)
warning    : no records ingested. The DAT may omit both size and checksums,
             which leaves nothing to identify a file by.
```

That is the right answer, and it is worth knowing that whole DATs of this shape
exist: an operator downloading one would otherwise conclude the plugin was
broken. A record needs *something* to compare — a checksum, or at least a size.

## Failure behaviour

| Situation | Result |
|---|---|
| No DAT for a platform | Every candidate is **unverified**; nothing is served; the absence is reported |
| Hash not found | Candidate stays unresolved; no fallback to a title match for serving |
| Hash matches | Verified, and the record's metadata may be used |
| Title and size match only | Proposed for manual review, never auto-served |
| DAT unreadable or malformed | Ingest fails, previous DAT stays in force, the operator is told |
| Download is an archive, gzip, or an HTML error page | Refused by name before parsing; previous DAT stays in force |
| ROM flagged as a bad dump | Stored, never auto-accepted |

## Worked example

A candidate file arrives from a provider, 32,768 bytes, claimed to be `Tetris (World).gb`.

1. Stream the bytes once, computing CRC32, MD5, and SHA-1.
2. Look up SHA-1. Found: a record with matching size and CRC32, `status: verified`.
3. Mark the item verified, and copy the record's title, region, and revision onto the catalogue item.
4. If SHA-1 had missed, look up MD5, then CRC32, then title+size.
5. If only title+size matched, record the candidate and leave the item unverified. It appears in review, not in the library's playable set.

## Open questions

- **Which DATs may be redistributed?** Operators can fetch their own; bundling is a separate licensing question and is not assumed.
- **Split versus merged sets.** No-Intro publishes parent/clone split sets; a trimmed or merged ROM will not match a parent record. Policy for merged dumps is undecided.
- **Compressed formats.** A CHD, `.7z`, or `.zip` has its own identity, and the identity of the file inside differs. DATs describe the uncompressed dump, so member verification (see [providers.md](providers.md)) is mandatory rather than optional.
- **Redump versus No-Intro overlap** for disc systems, and which wins when both describe the same title.

## Further reading

- [sources.md](sources.md) — where candidates come from.
- [matching.md](matching.md) — scoring, which this store feeds.
- [providers.md](providers.md) — the two-stage identity rule this store completes.
- [bios.md](bios.md) — the separate BIOS manifest and permanent cache.
