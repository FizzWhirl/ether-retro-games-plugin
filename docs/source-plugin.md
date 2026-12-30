# Retro Games Sources

A source plugin for [Ether](https://github.com/braedonsaunders/ether). It finds downloads for the **Retro Games** plugin that
Ether's Marketplace lists.

It isn't part of the Marketplace: you install it from this page, and the Marketplace's reviewers haven't checked it.

**You don't need it with the full Retro Games plugin** from this repository, which has the same sources built in and downloads
more ([compared below](#which-one-to-install)).

## Install

1. Install **Retro Games** from the Marketplace in Ether, and build the catalogue.
2. Open **Plugins** in Ether's main menu, press the **Add** (+) button at the top right, choose **From a link** and paste this address. Retro Games gives it in its setup too.

   ```
   https://github.com/FizzWhirl/ether-retro-games-plugin/releases/download/sources/sources.etherpkg
   ```
3. Run its setup:
   1. **Sign in to the Internet Archive** (optional). Some games are only available to its members.
   2. **Get the download lists.** This starts by itself once the plugin is installed and runs in the background: the main
      cartridge consoles take about half an hour, and the rest a few hours. Each platform works as soon as its list is read.

Then download games on your device as usual. There is nothing to choose: Retro Games asks every source plugin you have.

## Which one to install

| | Marketplace version | With Retro Games Sources | Full plugin |
| --- | --- | --- | --- |
| Catalogue, saves, achievements, collections | Yes | Yes | Yes |
| TIC-80 games | Yes | Yes | Yes |
| Games your own indexers have | Yes | Yes | Yes |
| Cartridge games | | Most, up to 128 MB | Yes |
| Disc games | | A few, with a debrid service | Yes |
| Fan translations and hacks that need patching | | Later | Yes |
| PlayStation Store games | | Later | Yes |
| BIOS files | | Later | Yes |
| Updates | By Ether | By you: **Check for updates** in the plugin's menu | The same, if installed from its GitHub link |

"Later" waits for a change to Ether.

To move from the Marketplace version to the full plugin, install the full package over it. Your saves and settings stay.

## For authors of other source plugins

Retro Games asks any installed plugin that declares this:

```json
"contributes": { "source": { "class": "indexer", "search": { "categories": [1000], "lookups": ["rom"] } } }
```

`GET /ether/search` then carries these fields, each at most 250 bytes:

| Field | Holds |
| --- | --- |
| `lookup.platform` | The platform's RomM code, such as `snes` |
| `lookup.title` | The game's title in the catalogue |
| `lookup.file` | The file's name |
| `lookup.check` | `<size>:<crc32>:<sha1>[,<sha1>…]`; any part may be empty, and each SHA-1 is an accepted copy |
| `lookup.kind` | `hack` or `translation` for a patched game, otherwise absent |

Answer with lazy releases, whose `/ether/files/{id}` lists one file: the game itself, or `Archive.zip/Member.sfc` for one inside
an archive, or `Archive.zip/*` for the only file in it. For a torrent, make `releaseName` the file's path in the torrent with `›`
for each slash. Give each release a different name, since Ether drops a second one of the same name.

Ether checks every copy against the catalogue's checksums, so a wrong file is refused and the next copy is tried.
