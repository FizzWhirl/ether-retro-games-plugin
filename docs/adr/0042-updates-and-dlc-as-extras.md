# ADR-0042: Updates and DLC as extras of their game

- **Status:** Accepted (plan; built in phases, each phase noted below as it lands)
- **Date:** 2026-11-24
- **Related:** [ADR-0026](0026-argosy-compatibility.md) (file ids), [ADR-0039](0039-cartridge-catalogues-from-no-intro.md),
  `hosted/src/sources/zip-layout.ts` (stored ZIP sets), `hosted/src/routes/kinds.ts` (`setState`, `prepare-item`),
  `hosted/src/providers/minerva.ts`

## Context

The owner asked for updates and DLC to be part of the library "properly": attached to the game they
belong to, included in the game's download, and dropped when they cannot be found. Every system was
surveyed, and the emulators the clients launch were read at source, before anything was built.

### What the clients do (read at source)

- **RomM's model:** a game's files each carry a `category` (`update`, `dlc`, `manual`, …) from the
  folder they sit in. Extras are files of the game, never games.
- **Argosy** (v3.0.0-beta.10): `RomMGameFileSync` files each `files[]` entry under its `category`;
  `BaseRomFileResolver` calls an update or DLC "unbootable alone" and redirects to the base game.
  **Any game with more than one file is a folder set** (`needsServerBuiltZipExtraction` is
  `files.size > 1`): with the default download settings (updates and DLC on) it downloads the whole
  game as one server-built ZIP and unpacks it. With a category turned off it sends `file_ids`, and a
  selection of more than one file is also expected as a ZIP (`DownloadManager`, `effectiveMultiFile`).
  An extra downloaded alone goes through `GET /api/roms/{fileId}/files/content/{name}` into a folder
  named for its category.
- **Grout** (v5.4.1.0): `notPlayable` lists `update` and `dlc`; extras ride along, never launch.

### What the emulators can do with an extra

| System | Emulator (Argosy, Android) | Extras | Verdict |
|---|---|---|---|
| PS3 | ARMSX3, aPS3e (RPCS3 forks) | `.pkg` updates and DLC, `.rap`/`.edat` licences | **Yes.** ARMSX3's library lists a `.pkg` in its games folder as a tile that installs in one tap (`QuickInstall`), and has an external install API for libraries (issue #188). aPS3e installs from its menu; a 2025 guide says not into ISO games, unverified at source. |
| Wii | Dolphin | DLC WADs | **Yes**, installed from Dolphin's menu. |
| PSP | PPSSPP | updates (`EBOOT.PBP` folders), DLC (`EDAT`/`CONTENT.DAT`) | **Updates yes**: PPSSPP installs a ZIP holding a game folder (`ZipFileContents::PSP_GAME_DIR`, `Core/Util/GameManager.cpp`). DLC is copied into `PSP/GAME/<id>` by hand. |
| 3DS | Azahar | decrypted CIA updates and DLC | **Yes, by its Install CIA menu.** Azahar boots no CIA (`GetFileLoader` has no CIA case) and refuses encrypted content since 2025. |
| Wii U | Cemu (SSimco's Android port) | CDN folders | **No.** Cemu installs a title folder through its `meta/meta.xml` (`checkIfTitleExists`), i.e. decrypted; the sets are encrypted CDN. |
| everything else | — | none | No-Intro and Redump publish no updates or DLC for older systems. |

### Where the extras are (Minerva, the No-Intro mirror, 2026-11-24)

| Set | Entries | Notes |
|---|---|---|
| `No-Intro/Sony - PlayStation 3 (PSN) (Updates)` | 15,383 | `(Disc)` marks an update for the disc release, which is what Redump's bases are |
| `No-Intro/Sony - PlayStation 3 (PSN) (DLC)` | 23,433 | Uncharted 3 alone has 1,729 |
| `No-Intro/Unofficial - Nintendo - Wii (Digital) (Split DLC) (Deprecated) (WAD)` | 4,839 | Rock Band 2 has 2,534 |
| `No-Intro/Sony - PlayStation Portable (PSN) (Decrypted)` | 4,250 | 2,185 DLC, 111 updates, the rest games and themes |
| `No-Intro/Unofficial - Nintendo - Nintendo 3DS (Digital) (Updates and DLC) (Decrypted)` | 13 | the only 3DS extras Azahar takes |

Each entry is a `.zip` in one torrent per set. A set's listing gives names and **rounded** sizes; a
file's own page (`/rom?id=`) gives CRC-32, MD5, SHA-1 and SHA-256; the set's `.torrent` gives every
file's exact length. Names follow No-Intro: `<Base title> - <extra> (<Region>) (…) (DLC|Update).zip`.

### What is inside each extra, and where that is described

Each Minerva extra is a `.zip`; the emulators install what is inside it (`.pkg`, `.wad`, `.cia`, a
folder). **Minerva's hashes are of the zip**, not its content (checked on one Game Boy zip:
its listed CRC-32 is not that of the cartridge inside). Argosy unpacks a ZIP it downloads alone on
PS3, PSP, 3DS and Wii (`ALWAYS_EXTRACT_ZIP_PLATFORMS`), but **not a ZIP inside the game's own ZIP**:
after the set is unpacked an extra would stay zipped. So the set should hold the inner file where
its exact name, size and CRC-32 are known:

| System | Inner file described by | Pairing with the Minerva zip |
|---|---|---|
| PS3 | **Hasheous's PS3 dump**: 76,730 `.pkg` and 46,062 `.rap` records from No-Intro's PSN DATs, with sizes and hashes. An update is filed under its game (`007 - Quantum of Solace` holds `EP0002-BLES00406_00-QOSPATCHING00001-A0120-V0100-PE.pkg`); its content id names the disc's title id (`BLES00406`, the Redump serial Hasheous also records), region (`EP`) and version (`A0120`). | Same title id and region; the zip is the package deflated, so its exact length (from the set's torrent) is the package's plus 5 bytes a 16 KiB block plus its headers: `17,240,224` → `17,245,690`. |
| 3DS | Hasheous's 3DS dump (the 13 CIAs), filed under their game | by name |
| PSP | Hasheous's PSP dump, but a DLC is a **folder of many files** (`NPUG80293\…\*.EDAT`) | not worth carrying file by file: the zip itself is carried |
| Wii | not described anywhere (the WADs are in Minerva's unofficial set only) | the zip itself is carried |

Where only the zip can be carried, a user who downloads the extra alone gets it unpacked by Argosy;
inside the whole game's download it stays a zip.

**Pairing measured** (2026-11-24, Hasheous's PS3 dump against Minerva's two PS3 torrents): of 9,162
disc updates, matching the zip's game to its discs' serials, then the package's title id, region
prefix (`EP`/`UP`/`JP`/`HP`/`KP`), version (`A0120` = `v1.20`) and the deflated length paired **6,497
uniquely**; most of the 1,147 with two candidates are a standard and a Collector's Edition disc,
which the edition's own serial separates. **DLC does not pair**: 1,566 of 23,433 uniquely, because a
DLC package's name says nothing of the pack and many are a few kilobytes of unlock key. DLC is
therefore carried as its zip (a `.pkg` and its `.rap`) on every system.

### What the plugin can carry

- A game's files are its `parts`; a multi-file game is published as a **stored ZIP**, whose headers
  need each file's exact size and CRC-32 (`zip-layout.ts`).
- An item's parts must fit Ether's 16 KiB hints, about fifty files.
- File ids are the game id plus the file's index, at most 255 (`romFileId`).
- A set is streamed only after `prepare-item` proves every file, because a part that fails mid-stream
  truncates the ZIP Ether has already started sending.

## Decision

1. **Extras come from the Minerva sets above**, for `ps3`, `wii`, `psp` and `3ds`, in an index of their
   own per platform (`extras:v1:<slug>`), built by maintenance like the Minerva warm-up: the set's
   torrent for every file's exact length, the listing for each file's page, and file pages for the
   zip's CRC-32 and SHA-1 of the extras that matched a game (needed only where the zip itself is
   carried). Where Hasheous describes the inner file (PS3, 3DS) it is carried instead, as a member of
   the Minerva zip, which Ether streams from the torrent. Kept apart from the Minerva play index so a
   play never reads 38,000 PS3 entries.
2. **Matching:** an extra belongs to the catalogue game whose title is the longest `" - "` prefix of the
   extra's base, folded as titles are (`groupingKey`), in a region the extra names (or World). A PS3
   or PSP update needs `(Disc)`, since the bases are disc releases and a PSN update is for another
   title id. Unmatched extras are kept out.
3. **Published as RomM does:** each extra is a file of its game with `category` `update` or `dlc`, its
   `file_path` the game's folder plus the category, its id the next index after the game's own files.
   A game with extras is a set (`has_multiple_files`), and its ZIP holds the game first, then updates
   oldest first, as ARMSX3's installer orders them; DLC is downloaded on its own (addendum).
4. **A cap** keeps an item inside Ether's hints: every update, then DLC in name order, until the
   budget; the rest are left out and the count is said in the game's description of what it holds.
5. **Dropping what cannot be found:** before a game with extras streams, `prepare-item` asks the debrid
   whether it holds each extra (the Minerva torrent's member, by exact size). An extra not held is
   recorded as unavailable and the game is republished without it; the base game is not made to
   wait for a full download, as a single file is not today. An unavailable extra is asked again after
   a day.
6. **Selections:** a `file_ids` selection of several files is answered with the whole set, which holds
   every file selected; Argosy maps the files it asked for and ignores the rest.
7. **3DS `.cia` games are left out** of the catalogue (Azahar cannot launch one); 3DS updates and DLC
   arrive through (1) instead. A scoped import format (`formatWanted`) re-imports 3DS alone.
8. **Wii U is not included**: nothing a client launches can install its encrypted CDN extras.

## Addendum 2026-11-24: DLC downloads on its own; 3DS from a members-only item

- **DLC is not in the game's ZIP.** Only Argosy can unpack a carried zip for the user, and only when
  the zip is downloaded by itself, so the owner chose that over asking the user to unpack one. Every
  DLC is listed on its game (category `dlc`) and served alone through
  `GET /api/roms/{fileId}/files/content/{name}`; Argosy unpacks it into the game's `dlc` folder
  (`ALWAYS_EXTRACT_ZIP_PLATFORMS`). The whole game's download carries the game and its updates;
  Argosy maps the files it finds and leaves DLC to be fetched from the game's page.
- **Updates are in the game's ZIP** where they are carried as the installable file: PS3 packages
  (paired as measured above) and 3DS CIAs. A PSP update is carried as its zip, which PPSSPP installs
  as it is. An update that can only be carried as a zip Argosy would have to unpack is treated like
  DLC.
- **3DS:** archive.org's `example-3ds-set` holds `Nintendo 3DS Updates.zip`
  (1.31 GB) and `Nintendo 3DS DLC.zip` (1.49 GB), decrypted. The item is members-only (`loggedin`, every
  file `private`), the same marks as `example-3do-chd-redump` (639 private files), which the owner's
  account already opens (ADR-0031). It is read as a pack (ADR-0041) with the owner's sign-in; the
  members are not visible without one, so what they hold is measured when the plugin first lists
  them.
- **Decrypting is not done.** The 2,150 encrypted 3DS extras on Minerva, and Wii U's CDN sets, would
  need Nintendo's console keys applied by the plugin: the circumvention Azahar removed for legal
  reasons, and the plugin never handles the bytes Ether streams.

## Phases

1. `.cia` games out of 3DS; the extras index and matching, as pure functions with tests.
2. Maintenance builds the index (listing, torrent, file pages), resumable per platform.
3. Publishing: categories, ids, the set layout, the cap.
4. Play: holding checks, dropping, republishing; the single-file and selection routes.
5. Live: PS3, Wii, PSP and 3DS each checked through the API, then in Argosy.

## Consequences

- A game with extras downloads as a ZIP, so Argosy unpacks it: a copy on the device the single file
  did not need. The owner chose extras in the download over that cost.
- Extras are installed by the user in the emulator (ARMSX3 one tap; Dolphin, PPSSPP, Azahar from a
  menu). No client installs them itself.
- An extra is streamed from the Minerva torrent through the debrid only: one source, no archive.org.

## Addendum: built and checked live (2026-11-25)

Built as individual downloads: each extra is a file of its game in its category, after the game's
own, and downloading it by its file id mints a ticket scoped to `source: "extra:N"`, which resolves
to that one file of its set's torrent. The game's own download is unchanged.

Checked on the test instance (Ether v0.3.20, TorBox):

- **The pipeline works.** One PS3 game lists its v1.01 update; fetched by file id it
  arrived in 6 s at its exact size (108,868,150 bytes), a zip holding the PS3 `.pkg`.
- **The debrid holds almost nothing.** Matched files held, per set: PS3 updates 1 of 8,475 (TorBox's
  "cached" copy is a placeholder and that one update); PS3 DLC 0 of 19,436; PSP 0 of 1,533; Wii 0 of
  3,586; 3DS 0 of 13. So one game lists an extra. Each extra is listed only when the debrid's copy of
  its set lists that file (`releaseListsNames`): a set reported cached is not enough.
- **Two bugs found on the way**, both fixed: `cachedHashes` read `sources.resolve`'s answer as a
  list, though Ether answers `{candidates: [...]}`, so every check read "none held"; and the step's
  cost (whole listing pages, a byte-level torrent parse) ran past the slice.

Which source serves the rest is open: the debrid holds what someone has fetched, and a set's torrent
(15,000–23,000 files) is too large to have it fetch whole.

## Addendum, 2026-12-23: the debrid is asked before the match

Matching every file and then asking the debrid held one 20 s maintenance slice for 190 s on PS3 (38,816
files, about 4 ms each in the guest) to keep a single update, and was repeated hourly while the debrid
could not be asked. The debrid is now asked first, and only the files its copy lists are matched, in
pieces that stop with the slice. When it cannot be asked, the files it listed of the same torrent last
time are kept rather than dropped.

Seen live the same day on 0.60.200, PS3 still ran past the slice: 12 s to hash 15,383 names against the
two files the debrid listed, and fetching and parsing one set in a single step (20 s). A list of at most
50 files is now compared by name, a title's regions are read only when an extra names it, and a set's
fetch, its parse, the debrid's question and the match are each a place a step can stop.

## Amendment, 2026-12-23: not shown to Argosy

Argosy 3.8.0 asks for a game with more than one file as a ZIP built by the server, and checks that it got one
only after the last byte (`ResumableTransfer.kt`). The plugin redirects to the game's own file, so a game
with an update listed could not be downloaded at all: the picker's request was a 404, and the others
would fail after the whole transfer. Argosy is therefore shown the game's own file alone, in listings
and on its page, since it drops any file the page leaves out. Grout is unchanged. Building the ZIP this
decision planned would bring them back; one listed game has an extra today.
