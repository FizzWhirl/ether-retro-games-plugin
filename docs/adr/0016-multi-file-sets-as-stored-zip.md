# ADR-0016: Serve a multi-file set as a stored ZIP that Ether streams

- **Status:** Accepted
- **Date:** 2026-11-19
- **Amends:** [ADR-0015](0015-adopt-ether-v0.3.15.md) (a whole set asked for by `fs_name` is now served,
  not refused)
- **Related:** [romm-api.md](../romm-api.md#downloads), [architecture.md](../architecture.md#the-play-path)

## Context

ADR-0015 made multi-file games playable one file at a time, and left the set as a whole refused to RomM
clients, because Ether streams a multi-part item as its parts joined end to end and a client expects a
ZIP. Before building one, three questions were checked in source.

**Is a ZIP actually required?** Yes, by the client and by the server it imitates.

- **Grout** (v5.4.1.0, still the latest release, and `main`): a game with `has_multiple_files` is
  downloaded from `/api/roms/{id}/content/{fs_name}` (`download/plan.go`, `romItem`) and passed to
  `archive.Unzip` (`download/extract.go`, `ExtractMultiFile`). There is no per-file path for such a game;
  it launches the set through `<fs_name>.m3u` when the archive has one (`multiFileGamePath`).
- **RomM** (5.4.1, `backend/endpoints/roms/__init__.py`, `get_rom_content`): a multi-file ROM is served
  as a ZIP — streamed by nginx `mod_zip` in production, built in memory in development — with
  `<fs_name>.m3u` added when the set has no playlist (`backend/utils/m3u.py`, `playlist_files`).

**Can Ether produce it?** Not as an archive: Ether has no ZIP writer for media (v0.3.15). But it streams a
multi-part item's parts in order as one byte-rangeable stream (`kindstream.NewSequence`), taking each
part's size from the item's hints (`resolvePartSizeAndMIME`), and serves a `blobRef` from the plugin's own
cache.

**Is there an option that needs no ZIP?** Not one that works: marking a set single-file makes Grout fetch
only the first file, and a playlist alone is not the discs.

## Decision

**Publish a set's parts as its stored ZIP, and let Ether stream it.** A stored (uncompressed) ZIP is a
local header, the file, the next header, the next file, …, then the central directory. Every header byte
comes from the DAT — name, size, CRC-32 — so:

- `sources/zip-layout.ts` lays the ZIP out deterministically (fixed timestamp, UTF-8 names, ZIP64 only
  when a size, offset or count needs it), with the playlist RomM adds.
- The publisher (`gameHints`) writes `hints.parts` as that layout: `{rom, sha1, crc32, size}` for each
  file, and `{size, zip}` for each run of ZIP bytes between them, plus `zipName`, the set's name.
- The resolve route answers a `{size, zip}` part itself: it recomputes the bytes from the files and
  returns them as a small blob it writes. A file part resolves exactly as before.
- The RomM content route recomputes the same layout: `fs_name` mints the whole item, which Ether streams
  as the ZIP; a named file mints its own part.

The game's bytes never enter the plugin; it writes a few hundred bytes of headers per set, and the
download keeps Range support. Checked with Python's `zipfile` and Go's `archive/zip` (the library Grout
unpacks with), including a 4.3 GB ZIP64 entry; the tests assemble a set from resolved parts and compare
it with the layout byte for byte.

A set falls back to its files alone — each served by name, the whole set refused with 501 — when a file
has no CRC-32 or size, or when its parts would not fit Ether's 16 KiB hints (about 70 files).

## Consequences

- **Grout can download multi-disc games**, unpacked with a playlist as RomM's own server would give it.
- **Ether's console downloads the same ZIP** for a set, rather than files joined end to end.
- **The first download of a set whose discs are not yet prepared can stop part-way**: Ether resolves
  each part as the stream reaches it, and a disc that needs a prepare job answers *preparing*. The job
  goes on, and a later download — or a resumed one, with Range — completes.
- Every published set's hints changed, so `ITEM_SHAPE` gained `zip` and existing installs republish.
- `fs_name_no_ext` no longer cuts a set's name at its last dot ("Dr. Mario (USA)" stayed "Dr").

## Addendum, 2026-11-19

The third consequence no longer holds. Part 0 — the first ZIP header, which Ether opens before it
writes a response — now answers *pending* until every disc of the set has a verified blob, and the
`prepare-item` job it names prepares every unproved disc. The client gets Ether's 503
*preparing* with `Retry-After` before a byte is sent, and the retry streams end to end. A set is
marked prepared when its job finishes, whatever the outcome, and counts as ready for six hours, so a
disc no source holds cannot keep the download preparing for ever (`setReady`, `routes/kinds.ts`).

## Addendum, 2026-11-20

The job prepares **one file per call**, not the whole set in one: a call holds one of the plugin's two
instances for as long as it runs, and a six-disc set held it for minutes
([ADR-0017](0017-one-long-job-call-at-a-time.md)). Ether sends every job call the original resolve
request with the reply's `continuation` beside it (`action_jobs.go`), so the next file to look at rides
in `continuation.next`. The set is marked prepared after its last file. A set whose files alone do not
fit the hints now has two more tiers before it is refused; see ADR-0017.

## Addendum, 2026-11-28: the first disc no source holds ends the preparation

The job went on through every file of a set whatever happened to the earlier ones, a call each. A
set is served whole or not at all, so once one file has no verified copy and the debrid does not
hold it, the rest cannot help: the job stops there and writes the mark naming every file still
unproved (`routes/kinds.ts`). Measured live: an 81-file set failed on its first file and held the
download lease for the other eighty while two games waited. A partial set is not sent: it would
be a broken game that looks complete.

## Addendum, 2026-12-25: a disc missed for a passing failure

The six-hour mark was written whatever stopped the preparation. The evidence against that: with one disc's server
answering a single 503, or a single 429, and healthy from then on, a two-disc set was refused for six hours, and
the refusal said no source had a verified copy. The mark now says until when it stands: six hours when no
source holds the file, and the growing wait of [ADR-0119](0119-a-failure-that-may-pass-waits-and-grows.md), none after the first failure, when the job
met one that may pass. The refusal names the time.
