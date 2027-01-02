# Retro Games Sources

A source plugin for [Ether](https://github.com/braedonsaunders/ether). It finds more downloads for the **Retro Games** plugin that
Ether's Marketplace lists. It needs Ether 0.4.3 or newer.

It isn't part of the Marketplace: you install it from this page, and the Marketplace's reviewers haven't checked it.

**Only install it if you have Retro Games from the Marketplace.** The full version from this repository has the same sources
built in ([compared below](#what-each-one-has)).

## Install

1. Install **Retro Games** from the Marketplace in Ether, and build the catalogue.
2. Open **Plugins** in Ether's main menu, press the **Add** (+) button at the top right, choose **From a link** and paste this address:

   ```
   https://github.com/FizzWhirl/ether-retro-games-plugin/releases/download/sources/sources.etherpkg
   ```
3. Let it get the download lists. This starts by itself once the plugin is installed and runs in the background: the main
   cartridge consoles take about half an hour, and the rest a few hours. Each platform works as soon as its list is read.
   Smaller copies, updates and DLC follow once it has compared the list with the catalogue.

If you had Retro Games before this, Ether asks once whether it may copy files offered by other source plugins. Select
**Allow** in the plugin's menu: until then it gets neither the lists nor the files prepared for it.

Then download games on your device as usual. There is nothing to choose: Retro Games asks every source plugin you have.

## What each one has

| | Marketplace version | With Retro Games Sources | Full version |
| --- | --- | --- | --- |
| Catalogue, saves, achievements, collections | Yes | Yes | Yes |
| TIC-80 games | Yes | Yes | Yes |
| Games your own indexers have | Yes | Yes | Yes |
| Cartridge and disc games | Many | Yes | Yes |
| Fan translations and hacks that need patching | | Yes | Yes |
| PlayStation Store games | | Yes | Yes |
| BIOS files | | Yes | Yes |
| Smaller copies of disc games (CHD) | Some | Yes | Yes |
| Updates and DLC | | Yes | Yes |
| Updates | By Ether | By you: **Check for updates** in the plugin's menu | The same, if installed from its GitHub link |

Many disc games are only available to members of the Internet Archive, so sign in to it in the Retro Games setup. One sign-in
serves both plugins: Retro Games Sources never sees it, and has Retro Games download what needs it.

To move from the Marketplace version to the full version, install its package over it. Your saves and settings stay.

## For authors of other source plugins

Retro Games asks any installed plugin that declares this:

```json
"contributes": { "source": { "class": "indexer", "search": { "categories": [1000], "lookups": ["rom", "bios"] } } }
```

`GET /ether/search` then carries these fields, each at most 250 bytes:

| Field | Holds |
| --- | --- |
| `lookup.platform` | The platform's RomM code, such as `snes` |
| `lookup.title` | The game's title in the catalogue |
| `lookup.file` | The file's name |
| `lookup.check` | `<size>:<crc32>:<sha1>[,<sha1>…]`; any part may be empty, and each SHA-1 is an accepted copy |
| `lookup.kind` | `hack` or `translation` for a patched game, otherwise absent |
| `lookup.with0` to `lookup.with3` | For a file of a game of several: the names of all its files, as what they all begin with, then the rest of each, between bars (`Game (Track \|1).bin\|2).bin`) |

Answer with lazy releases, whose `/ether/files/{id}` lists one file: the game itself, or `Archive.zip/Member.sfc` for one inside
an archive, or `Archive.zip/*` for the only file in it. For a torrent, make `releaseName` the file's path in the torrent with `›`
for each slash. Give each release a different name, since Ether drops a second one of the same name.

With `lookup.with0` the file is copied into Retro Games and joined to the others, so list the file itself, not an archive of it.

If you have to download or patch a file first, answer its `/ether/files/{id}` with `{"pending": true, "retryInMs": 1500, "job": "/ether/job/<yours>"}`.
Ether runs that job with the release's id, and Retro Games asks again until the files are listed. An empty list means you don't have it.

A `bios` lookup with `lookup.list` asks for one release listing every BIOS file you have, each path as
`<platform>|<file name>|<crc32>|<md5>|<sha1>`. With `lookup.file`, a SHA-1, it asks for that one file.

A `stock` lookup, whose `lookup.platforms0` to `lookup.platforms5` name the platforms Retro Games lists, asks what you hold of
them as a whole. It is optional, and is how Retro Games lists smaller copies, updates and DLC, and chooses between a game's
versions by what can be downloaded. The format is in [`stock.ts`](../hosted/src/editions/stock.ts) and may still change.

A file that the Internet Archive keeps needs no listing: name the release's `id` `at.<how>.<item>/<path>` and give its `size`, and
Retro Games gets it from there itself, with the owner's account. `<how>` is `f` for the file as it is, `m` for a member of a ZIP (`Pack.zip/Game.sfc`) with the
file's checksum, or `a` for an archive of the game. Add a `-` after the letter for an item that only members may download from.
For `f`, when the file has another of the SHA-1s in `lookup.check` than the first, put that one's place in the list after
the letter, counting from 0 (`at.f1.<item>/<path>`). `lookup.account` is `yes` in a `stock` lookup when the owner has an account.

You may begin a listed file's path with where the copy came from and a `¦` (`Internet Archive¦Game.zip/*`), which History then shows.

Every copy is checked against the catalogue's checksums, so a wrong file is refused and the next copy is tried. The exception
is a copy you mark as matched by its name alone, with `≈` before the bar (`Internet Archive≈¦Game.zip/*`): nothing is checked, and
History says so. Leave the mark out wherever you know a checksum.
