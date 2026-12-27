# ADR-0059: A disc's own archive from a trusted set is served whole, before the built ZIP

- **Status:** Accepted
- **Date:** 2026-11-29
- **Amends:** [ADR-0058](0058-one-file-a-game.md) decision 2 (a multi-file game's one file is no longer
  always the plugin's ZIP) and its completeness refusal (which now applies to the built ZIP only);
  [ADR-0049](0049-trust-r-roms-sets-by-name.md) (the trust rule extends from a file to a disc's archive)
- **Related:** `sources/whole-archive.ts`, `routes/kinds.ts` `wholeSource`, `romm/routes.ts`
  `servedWhole`, [ADR-0016](0016-multi-file-sets-as-stored-zip.md)

## Context

A multi-file game was served only as the ZIP the plugin lays out, every file of it downloaded and
proved by checksum first. On a disc of many tracks that is slow and often impossible:

- **Slow.** Where the source is a solid 7z, Ether's `archive.extract` decodes from the start for each
  member: 375 s and 258 s for two 98-byte cue sheets, so a 29-track disc is hours.
- **Incomplete.** The catalogue files a track shared by several releases under one of them, so about
  930 of 5,670 track-per-file discs lack tracks their own cue sheet names, and are refused (ADR-0058).
  One PlayStation game holds 1 of its 29 tracks.

**The owner's rule (2026-11-29): speed is important; a checksum is nice to have when it is quick.** A
copy from a set r-Roms names is already trusted by name (ADR-0049).

Measured on the test instance (2026-11-29): the sets r-Roms names for the disc platforms hold **one
ZIP per disc**, its sheet and every track (`example_playstation_part1`…`5`, 3,411 ZIPs in the two parts
whose listings were cached; `example_3do_set`, 424 of 429 single-disc 3DO games
found by name). `rr-example-playstation-u`, the 7z set the slow preparations read, is not one r-Roms names.

## Decision

1. **A single-disc game's download is its disc's own ZIP from a trusted set, when the index holds
   one.** The set is an optical platform's with several files, exactly one cue or GDI sheet, and no two
   files naming different discs (`wholeSheet`). The archive is a `.zip`, in a set r-Roms names for the
   platform, whose name is confidently the release (`confidentArchive`: title, region, revision, disc,
   special tags); the newest set's when several hold it (`wholeCandidate`).
2. **It is fetched once and served as it is.** The content route mints a source-scoped ticket
   (`source: "archive"`); the resolve answers pending until `prepare-item` has fetched the ZIP (six
   connections), then that blob alone. No file of it is extracted or checked by checksum. The one check
   is free: the archive's directory, read anyway, must hold a sheet, or it is discarded and not served.
   The job's line says how many of the catalogue's files are in it at the catalogued size.
3. **The listing does not change.** The game still lists `<fs_name>.zip` with `has_multiple_files`
   true, and both clients unpack a multi-file game's ZIP whatever its size. The listed size is the
   built ZIP's, so it differs from what is served.
4. **The built, checksum-proven ZIP is served when it is ready now**: every file proved and its sheet
   satisfied, asked only of a set of at most 8 files, where asking costs a read or two a file. That is
   the proof at no cost in time. It is also what is served when no trusted archive is known.
5. **A ZIP only.** Both clients require a ZIP for a multi-file game (Argosy `ResumableTransfer`
   `requireZip`, Grout `ExtractMultiFile`); a 7z would need the game listed as a single `.7z` file,
   decided at listing time, and no trusted set found so far needs it.
6. **A multi-disc game is still one built ZIP of every disc with a playlist, proved by checksum**, and
   its files now come from the per-disc ZIPs: for a file of a multi-file set the index takes a ZIP
   before a 7z of the same name (`best`, `zipFirst`), where it took the smaller. A ZIP is not solid, so
   each file is extracted at its own cost and the proof costs seconds. Measured: a two-disc PlayStation game, 149 s end to end. One download a disc was rejected (it breaks one file a game), as was
   a ZIP of the discs' ZIPs (neither client unpacks a nested archive). An incomplete multi-disc game is
   still refused; completing it from its discs' own ZIPs is the next design.

## The debrid's copy first

Minerva carries the same Redump ZIPs as torrents. When the debrid's record of a torrent
(`release_files`, kept six hours) says it holds the disc's ZIP and lists it, the resolve offers that
release **cached-only, beside the pending job** (`debridWhole`): Ether tries it, and starts the job
only when the debrid turns out not to hold it (`tryPendingFallback`, ether#853), so a stale record
costs the request nothing. A second ask for the same set within ten minutes of such an offer is read
as a failed open, and archive.org's copy is fetched.

Measured 2026-11-29: this covers almost nothing. TorBox's copy of the 11,170-file PlayStation torrent
lists one game's file and a `.parts` marker (`release-files:v5` keeps the names when there are three
or fewer); PS3, PSP, GameCube, Wii and Xbox list two names likewise. Letting the debrid fetch an
uncached file is a separate decision: it has no fallback if it stalls, and its rate is not measured.

## Consequences

- A disc the catalogue holds only part of is served whole when a trusted set has it; the completeness
  refusal remains for the built ZIP.
- **Not proved by checksum.** As ADR-0049: within the name rules it can be another dump of the same
  release, or a bad one the set's maintainers did not catch.
- **No playlist in the archive.** Argosy writes its own. Grout, finding none, launches the first file
  of the folder, which sorts a track before the sheet; not seen on a device.
- A source-scoped ticket has no failover: an archive that leaves the index between the route and the
  resolve answers `no_source` for that request, and the next request takes the built ZIP.
- The archive is remembered under `trusted:v1:set:<slug>:<set>`, kept from the plugin's deletions like
  any trusted copy, and forgotten when the cache has evicted it.
- A set the layout cannot describe (501) is not helped yet: its item carries no files for the resolve
  to match an archive by.

## Amendment, 2026-11-29: the sheet check reads the ZIP's own directory

Ether's `archive.list` refuses a whole ZIP when one member compresses beyond its ratio limit, which a disc with a near-silent track does (seen on a PlayStation game). The ZIP is served as a file and Ether never opens it, so the plugin reads the central directory from the cached bytes itself (`zipDirectory`). A directory it cannot read (ZIP64) is served without the check. A refusal or a failed fetch is remembered for six hours, and the set's built ZIP is served meanwhile.

## Amendment, 2026-12-02: a held archive comes before a refusal, everywhere

The listing (`servedWhole`, `romm/routes.ts`), a multi-disc game's disc plan (`discSize`,
`romm/discs.ts`) and the ticket's answer (`intake/whole.ts`) each checked held, refused and the index's
candidate in their own order. A held copy and a refusal from a failed fetch can stand together for the
six hours the refusal lasts; in that window the listing gave the built ZIP and the disc plan no size,
while the ticket served the held archive. All three now ask one function, `wholeState`
(`sources/whole-archive.ts`), in one order: **a copy held first**, since it serves at once and the
refusal was about a fetch it no longer needs; then a refusal still standing; then the archive the
index names. A refusal for a missing sheet never meets a held copy: that archive is discarded.

The ticket's scope (`archive`, `archive:<disc>`) is minted and read by `sources/ticket-scope.ts`, with
the listed copy's (`quicker`) and an extra's (`extra:<n>`); the strings are unchanged.

## Addendum, 2026-12-23: listed at the archive's size

A one-disc set served as its own archive was listed at the size of the ZIP the plugin would build. The
listing and the game's page now give the archive's size (`wholeSizes`, `intake/listed-copy.ts`), read from
the index the page already reads, with one key listing for refusals. The name and shape are unchanged. A
built ZIP that happens to be ready, or the debrid's copy, can still differ; neither client checks a
folder set's size.

## Amendment, 2026-12-25: a failed fetch is tried again sooner

An archive with no sheet, or gone from its address, is refused for six hours as before. A fetch that failed for a
reason that may pass is tried again at once, then after the growing wait of [ADR-0119](0119-a-failure-that-may-pass-waits-and-grows.md). A disc's
archive had no memory of a failed fetch at all, because it has no built ZIP behind it: its game's disc entries are now
forgotten once it is refused, so the next listing plans the game without it.
