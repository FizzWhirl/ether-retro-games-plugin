# 0062. Argosy is shown a multi-disc game as one entry a disc

Date: 2026-11-29. Status: accepted. Amends [0058](0058-one-file-a-game.md).

## Context

ADR-0058 lists a multi-disc game as one ZIP holding every disc. On the owner's device (Argosy 2.31,
built-in emulator) two two-disc PlayStation games downloaded and
unpacked, ran for a few seconds, and Argosy then reported "Couldn't back up this save".

Read in Argosy's source (`RomMLibrarySyncService.kt`, `DownloadManager.kt`, `ZipExtractor.kt`,
`GameLauncher.kt`), it has two models of a multi-disc game, and one ZIP is neither:

| What the server lists | What Argosy does |
|---|---|
| One game, a file per disc in its folder | Registers the discs, then downloads one file per disc and never unpacks it. A cue-and-track disc arrives as its cue alone (the owner's earlier "tiny file for disc 1"). |
| One entry per disc, linked as siblings | Each disc is its own download; a ZIP of several files is unpacked; the discs are joined into one game with a playlist, which the launcher hands to the core. |
| One ZIP of every disc (ADR-0058) | Unpacks it, writes a playlist and renames the folder `<title>.m3u`, but does not know the game is multi-disc, so its built-in core is handed disc 1's cue from inside that folder. Argosy's own comment says a core that looks for `.m3u` in the path takes that cue for a playlist and fails to open it. |

Grout unpacks a multi-file game and leaves a one-file `.zip` packed, so it needs the opposite.

## Decision

A request from Argosy (`User-Agent` naming OkHttp or Argosy; Ether forwards that header to an
adapter, `frontendadapter/headers.go`) is answered with the sibling model. Everything else keeps
the one ZIP.

- **The game's own id is disc 1.** Its entry is a one-file `<disc 1 name>.zip`, tagged `Disc 1`, with
  `has_multiple_files` false, and lists the other discs in `siblings` and `sibling_roms`.
- **A later disc's id is `disc * 2^32 + gameId`**, answered by the detail route only. Argosy fetches a
  sibling by id when it joins the discs (`consolidateMultiDiscGroup`), so the list need not carry
  it and paging is unchanged. Saves, ratings and play sessions stay on the game's id.
- **A disc's download is that disc's own ZIP from a trusted set** (ADR-0059), by a ticket scoped
  `archive:<disc>`. Its declared size is the archive's, because Argosy refuses a disc download
  smaller than the size it was told (`validateArchive`; a multi-file game's download is exempt, which
  is why ADR-0059's single-disc game may list the built ZIP's larger size). The debrid's copy is not
  offered for a disc entry: nothing says it is the same size.
- **A disc's fetch that fails is tried again; a disc's archive that is refused** (no sheet inside)
  is remembered and the game's disc entries forgotten, so it is listed as one ZIP again. A disc has
  no built ZIP to fall back on.
- **A game is split only when every numbered disc has such a ZIP.** Ether cannot stream a ZIP of
  some of an item's parts and the plugin cannot build one in the cache, so a game with a disc no
  trusted set holds keeps the one-ZIP listing. The answer is remembered six hours
  (`discs:v2:<slug>:<gameId>`; v1 before a disc could be a CHD, ADR-0070), so it does not change between a sync and the download after it.
- **What is not a numbered disc is left out of the entries**: a bonus disc filed with the game
  (a sampler disc) and a second pressing of a disc (`(Rev 1)`). The one-ZIP download still holds them.

## Consequences

- Measured on the test instance as Argosy would ask (0.59.23, by `curl` with OkHttp's agent):
  a two-disc game lists as disc 1 with disc 2 its sibling; both discs downloaded at the declared size
  (182,324,039 and 78,834,037 bytes; 32 s and 58 s) and hold their cue and image. Of the first 300
  PlayStation games, every multi-disc game with numbered discs was split. A page of 100 took 2 to 6 s
  the first time.
- Not yet seen on the device. A device that synced these games before must forget them first
  (purge the platform), since Argosy keeps what it recorded.
- A multi-disc game with a disc outside the trusted sets still fails in Argosy's built-in emulator.
- Telling the clients apart by `User-Agent` is a guess about OkHttp: another Android client on
  OkHttp gets the sibling model too.

## Amendment, 2026-12-28: discs that are CHDs are the files of one game

On the owner's device (Argosy 3.13.0) every disc of a three-disc game listed as sibling CHDs failed as it finished
downloading, and Play then said all three were missing. Argosy saves a bare disc in the platform's folder, then makes the
game's folder there, named after the game's own entry, whose `fs_name` is disc 1's file name, and moves the disc in
(`DownloadManager.kt`, `organizeDiscFile`; `GameFolders.kt`). A file already has that name, so the folder is never made. A ZIP
escapes it, being moved aside before it is unpacked (`ZipExtractor.kt`, `extractFolderRom`).

RomM's own multi-disc game is a folder holding a file per disc, the first row of the table above. It was turned down because
Argosy does not unpack those files, which a CHD does not need. So **a game whose every disc is a CHD is listed that way**
(`asDiscFolder`): `fs_name` the game's title, `has_multiple_files` true, a file per disc of category `game`. Argosy registers the
discs (`promoteFolderDiscsToDiscModel`), downloads each into the game's folder by `/api/roms/{fileId}/files/content/<name>`, and
writes the playlist. As with any RomM game of several files, it shows its file picker first, every disc chosen.

- A disc's file id is the id its entry had, so disc 1's is the game's. A later disc's id is still answered as an entry, for a
  device that joined them as siblings. Such a device takes the new shape at a sync once the game is not downloaded.
- Discs that are ZIPs stay sibling entries.
