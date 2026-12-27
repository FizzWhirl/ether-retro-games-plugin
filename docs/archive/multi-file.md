# Multi-file and playlist handling

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Checked against Grout `v5.4.1.0` source. Its multi-file path is stricter than the single-file path, and one of those constraints decides how the adapter must behave.

## How Grout models a game

A ROM carries three mutually exclusive shape flags and a file list:

| Field | Meaning |
|---|---|
| `has_simple_single_file` | One playable file, nothing else |
| `has_nested_single_file` | The "file" is really a folder containing one game |
| `has_multiple_files` | Several files that belong together, e.g. discs |
| `files[]` | `{id, file_name, category}` — the versions or parts |

`PlayableFiles()` filters by `category`: a file categorised `manual` or similar is not a version a player launches, and if nothing looks playable it falls back to all files rather than offering nothing.

## How Grout fetches

The two paths are not interchangeable:

**Single file** (including one of several versions):

```
GET /api/roms/{id}/content/{file_name}?file_ids={file.id}
```

Grout picks the selected file, or `PlayableFiles()[0]`, or falls back to the first file if the requested id is unknown. The response is written straight into the ROM directory, and if it arrives as `.zip` or `.7z` Grout unpacks it and deletes the archive.

**Multiple files:**

```
GET /api/roms/{id}/content/{fs_name}
```

The whole set arrives as **one archive**, is staged in a temp directory as `grout_multirom_{id}.zip`, then unpacked into `romDir/{fs_name_no_ext}`.

## The three constraints that matter

**1. A multi-file response must be a ZIP.** `ExtractMultiFile` calls `Unzip`, not `Un7zip`. The single-file path handles both formats, but the multi-file path does not. Serving a multi-file set as `.7z` produces a download Grout cannot open.

**2. A playlist is what makes the game playable.** After unpacking, Grout looks for `{base_name}.m3u` in the ROM directory first, then any `.m3u` inside the extracted folder, and only then the first file. `IsDownloaded` for a multi-disc game requires the playlist to exist — the discs alone do not count as present.

So a ZIP without an `.m3u` is a set of files the launcher cannot start.

**2b. A multi-disc game is published as one record per disc.** Redump and
No-Intro name them `Final Fantasy VII (USA) (Disc 1)`, `(Disc 2)`, `(Disc 3)` —
not one record carrying three roms. Grouping on the published name therefore
turns one game into three entries a viewer has to guess between, and a playlist
built in DAT order can start on the wrong disc. So items are grouped on the
disc-free name, with parts ordered by disc number, and `fs_name` drops the
qualifier too. The region qualifier is *not* stripped: `(USA)` and `(Japan)` are
different games to browse, never parts of one set.

**3. `fs_name` is a directory name.** `fs_name_no_ext` becomes the unpack directory, so it must survive the filesystem: no path separators, no characters the firmware rejects, and stable across requests (a change orphans the previous unpack).

## What the adapter must do

### Single-file items

Straightforward: serve the file. Honour `file_ids` exactly — if the id names a file, serve that file and not a neighbour. An unknown id should fall back the way Grout expects rather than erroring, since Grout already has that fallback tested.

### Multi-file items

The adapter has to *assemble*:

1. Verify every required part against the DAT. **Any unverified part fails the whole set** — a ZIP of mostly-verified files is not a playable game.
2. Build a ZIP containing the parts, plus `{fs_name_no_ext}.m3u` listing them in disc order.
3. Serve that ZIP for `content/{fs_name}`.

Two consequences worth stating plainly:

- **The ZIP must be materialised before it can be served**, because the kind-media route supports ranges and a stream cannot be seeked. Assemble to temporary storage, then serve with range support, then clean up.
- **Byte ranges for a sidecar-served file are relayed by Ether over the tunnel in chunks**, so the sidecar does the serving and Ether authorises it. The 10 MiB adapter response cap is not the constraint here; the ticket is.

### Choosing the shape

A set of regional variants is not a multi-file game. Two distinct cases:

| Case | Correct shape |
|---|---|
| Several versions of one game (USA, Europe, Japan) | `has_multiple_files = false`; list them as `files[]` and let Grout pick one via `file_ids` |
| Several parts of one game (Disc 1, Disc 2) | `has_multiple_files = true`; assemble one ZIP with a playlist |
| One cartridge stored as several chips (`prg.u1` + `chr.u2`) | `has_multiple_files = true`; assemble one ZIP, **no playlist** |

Confusing them is common and produces either a game that cannot be selected or a ZIP nobody asked for.

The third case is the one that bites. Measured on a real 92-platform catalogue,
11,733 of 126,629 items have more than one part, and **7,926 of those are chip
records, not discs**. `10-Yard Fight (USA)` is `nes-ty-0 prg.u1` plus
`nes-ty-0 chr.u2`: the two ROMs inside one cartridge. Neither name carries a disc
number, so ordering by name gave

```
nes-ty-0 chr.u2
nes-ty-0 prg.u1
```

— character ROM first. A launcher booting that `.m3u` would try to run a graphics
ROM as a cartridge. So a playlist is written only when every part is *numbered*
media: `Disc 1`, `(disk 2 of 3)`, `(face 1a)`, `(Side B)`. Anything else is
archived with no playlist, which leaves Grout to pick the first file — the right
answer for a cartridge that never had an order.

## Playlist content

- One filename per line, relative to the playlist's own directory, no absolute paths.
- Disc order from the parsed disc number, **never** from filename sort — `Disc 10` sorts before `Disc 2`, and firmware launchers show that order.
- End with a newline; keep it plain text. Comment lines starting `#` are skipped by firmware that rewrites playlists, so do not rely on them.
- Do not include non-disc files (manuals, artwork) in the playlist.

## Failure behaviour

| Situation | Result |
|---|---|
| One part unverified | Whole set unresolved; `503`. Never ship a ZIP with a missing or wrong part |
| A part unreachable at assembly time | Same. The set is not served partially |
| Playlist cannot be ordered (no disc numbers) | Order by original file order, and record that the order was inferred |
| Item is multi-file but the only sources are 7z | Unresolved. Grout cannot open it |

Grout's own behaviour on a failed unpack is to keep the archive and skip the metadata entry, so the batch continues. That tolerance is not a reason to send something that cannot unpack cleanly.

## Catalogue implications

- The item needs `has_multiple_files` and a stable `fs_name` from the first listing, not decided at download time.
- Part order is catalogue data. It comes from [titles.md](titles.md) parsing and must be stored, not recomputed differently in two places.
- "Partly available" is a real state: some parts verified, some not. Report it as unavailable rather than offering a download that will fail at unpack.

## Open questions

- Should the adapter assemble multi-disc ZIPs at all in v1, or expose single-file-only items until the assembly path is exercised? Assembly is the larger piece of work and the least tested.
- What are the size limits for assembly? A multi-disc PSX or GameCube set is several gigabytes, and the temp-to-serve lifecycle needs a disk budget.
- Does any firmware reject a ZIP containing a playlist at the top level, versus one directory down? Grout handles both, but "handles" and "the launcher starts it" are different claims.
- For `has_nested_single_file`, is the folder-derived `fs_name` ever needed, or is treating it as a simple single file always safe?

## Further reading

- [Request flow](request-flow.md) — where content resolution sits.
- [Titles and sets](titles.md) — disc numbering and set semantics.
- [Errors](errors.md) — why `503` and not `409`.
