<p align="center"><img src="icon.svg" alt="Retro Games icon: an adventurer holding a sword" width="96"></p>

# Retro Games for Ether

[![ci](https://github.com/FizzWhirl/ether-retro-games-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/FizzWhirl/ether-retro-games-plugin/actions/workflows/ci.yml) [![release](https://img.shields.io/github/v/release/FizzWhirl/ether-retro-games-plugin?include_prereleases&sort=semver&filter=v*)](https://github.com/FizzWhirl/ether-retro-games-plugin/releases) [![licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE) [![Ether](https://img.shields.io/badge/Ether-v0.4.2%2B-6e40c9)](https://github.com/braedonsaunders/ether)

**A catalogue of verified retro games for your handheld, with downloads from your chosen sources.**

This plugin gives [Ether](https://github.com/braedonsaunders/ether) a catalogue of more than 200,000 retro games for 82 consoles, handhelds and computers, from the Atari 2600 to the PlayStation 3. Browse or search it on your handheld and choose a game. The plugin then looks for that game in your chosen sources, checks the copy it finds and downloads it to your device.

The catalogue combines No-Intro, Redump, TOSEC and other published lists of verified games into one. It contains no game files.

## What it saves you doing

Filling a retro handheld usually means finding every game yourself, checking the file is a good one, naming it properly, adding box art and copying it across. Then you do it again for the next device, and move your saves over by hand.

[RomM](https://github.com/rommapp/romm) is a popular app that helps with part of this. You run it on a server, and it organises the games you own and shares them with your devices. But you still have to find the games and look after the collection.

With this plugin, you don't need a collection or a RomM server. The catalogue is ready made, and a game is only downloaded when you choose it. Ether speaks the same language as RomM, so you can use the apps made for it: [Argosy](https://github.com/rommapp/argosy-launcher) on Android and [Grout](https://github.com/rommapp/grout) on Linux handhelds.

## How it works

1. **Install the plugin in Ether and press Build.** The catalogue fills in by itself, one platform at a time.
2. **Connect your handheld.** Install Argosy or Grout, enter your Ether address and approve the device.
3. **Choose a game.** The plugin finds a copy, checks it and downloads it to your handheld. It fetches the BIOS files some consoles need too, when your device asks for them.

## What you get

### One complete catalogue

No single list covers everything, so the plugin merges the main ones into a single catalogue:

- **Games:** No-Intro, Redump, TOSEC, MAME's software lists, FinalBurn Neo, the Total DOS Collection, Hasheous and libretro.
- **Fan translations and hacks:** Romhacking.net, RetroAchievements and En-ROMs.
- **Different versions of the same game:** Retool's clone lists, which link a game's other names and regional releases so that one version per game can pick between them.
- **Descriptions, ratings and box art:** LaunchBox, OpenVGDB and libretro.

Where several lists have the same game, it appears once, under its best name. The plugin checks for a newer catalogue every 15 minutes, so there's nothing for you to update.

### Every copy is checked

The plugin compares what it finds with the catalogue's record of the verified game. If a copy is wrong or broken, it tries another. If there are several good ones, you get the quickest.

### Your saves on every device

Start a game on one handheld and carry on with another. Saves and save states sync through Ether, and Argosy keeps the last ten saves in each slot in case you need to go back. Everyone at home gets their own saves, ratings and play history.

### Fan translations, already patched

Play games that were never released in your language. If a translation only comes as a patch, the plugin applies it for you. Some need a free Internet Archive account. You can add ROM hacks too.

### Make it yours

- Hide platforms you never play, and show only one version of each game, chosen by your languages and region.
- Add achievements from RetroAchievements, and screenshots and trailers from IGDB, with free keys.
- If you have a language model set up in Ether, get themed collections in Argosy and search by asking a question.

## Requirements

| | |
| --- | --- |
| Ether | **v0.4.2 or later** ([releases](https://github.com/braedonsaunders/ether/releases)). An older one refuses the install |
| Clients | Argosy (Android) or Grout (Linux handhelds). Tested with Argosy v3.17.0-beta.2 and Grout v5.4.1.0 |
| Network | Any network that reaches Ether. Each device signs in with an Ether token, approved by a signed-in person |
| Storage | Durable storage for saves and states (Ether asks at install; 1 GiB by default) |
| Disk and time | About 6 GB, before any games, and one to two hours for the first build, in the background |

## Which one to install

| | Full version | Marketplace version |
| --- | --- | --- |
| **Choose it if** | You want everything in one plugin | You'd rather install from Ether's own list and have Ether update it |
| **Get it from** | The [latest release](https://github.com/FizzWhirl/ether-retro-games-plugin/releases/latest) here | The Marketplace in Ether |
| **What it finds** | Games from every source, patched translations and BIOS files | The same, once you add [Retro Games Sources](docs/source-plugin.md). Fewer games without it |

**Not sure? Get the full version.** Both have the same catalogue, saves and achievements. You only need one of them, and you can install the full version over the Marketplace one later and keep your saves and settings. It doesn't work the other way round.

The rest of this page is about the full version.

## Install

1. Download `retro-games-<version>.etherpkg` from the [latest release](https://github.com/FizzWhirl/ether-retro-games-plugin/releases/latest). You don't need any of the other releases.
2. In Ether, open **Plugins**, install the package, and review the [permissions](#permissions) it asks for.
3. Press **Run setup** when Ether offers it. You can skip any step and come back to it later:
   1. **Build your game catalogue.** Leave out platforms or add extra versions if you like, then press **Build the catalogue**. This lists games without downloading them, and carries on after you close the drawer.
   2. **Add more places to download from** (optional). Connect Usenet, torrent indexers or a debrid service in Ether. The Internet Archive already works without any setup.
   3. **Sign in to the Internet Archive** (optional). Some games are only available to its members. A free account is enough.
   4. **Connect a device.** Turn on RomM in **Apps**, add the server in Argosy or Grout ([details below](#connect-a-client)), then choose who the device is for and approve its code.
   5. **Download a game.** The first one can take a few minutes.
   6. **Add screenshots and achievements** (optional), with free keys from IGDB, RetroAchievements or both.
   7. **Add themed collections** (optional), if Ether has a language model.

The **Game catalogue** page then shows how the build is going, how many games are ready on each platform, and anything that needs your attention.

To check a download before installing it, run `sha256sum -c retro-games-<version>.etherpkg.sha256`, or `gh attestation verify retro-games-<version>.etherpkg -R FizzWhirl/ether-retro-games-plugin`.

To update, read the [changelog](CHANGELOG.md), take a backup in Ether, then install the newer package over the old one. Every update keeps your settings and saves.

## Connect a client

Turn on RomM under **Apps** in Ether first. The plugin's guided setup then shows your server's address when you press **Create one-time code**. It is the address you open Ether at, with `/romm` after it, so open Ether the way the device will reach it: at its network address, not `localhost`. If the address starts with `https://`, choose **HTTPS** in Grout. For example, if Ether is at `http://192.168.1.10:32400`:

| Client | What to enter |
| --- | --- |
| Argosy | `http://192.168.1.10:32400/romm` |
| Grout | Protocol **HTTP**, Hostname `192.168.1.10:32400/romm`, and **Port left empty**. The port goes in Hostname because Grout adds its Port field after `/romm`, which breaks the address |

For another device later, **Connect apps** shows the address too: choose the RomM app and press **Create connection**.

Then sign in one of two ways:

- **Approve the device** (the default in both). Start signing in on the device, then press **Approve** in Ether. During setup the request appears in the **Connect a device** step within ten seconds. Later, the owner finds it under that person on **Connect apps**, or the person approves it at `/ether/me`. Argosy also shows a 6-character code, which works in **Approve a TV code** on the person's page in Ether. Grout shows only a QR code, which opens `/ether/me`.
- **Pairing code.** Press **Create one-time code**, in setup or for the RomM app on **Connect apps**, and type its 8 characters into the client.

Each paired device is listed on **Connect apps**, where you can revoke it. Add more devices there too.

If Ether is behind a reverse proxy, pass `/romm` straight through without Ether's sign-in in front of it. A download is a redirect to a short-lived ticket under `/romm/.ether-media/`, so nothing else is needed ([operating.md](docs/operating.md#behind-a-reverse-proxy)).

In Grout, leave **Archived Downloads** on **Do Nothing**, its default. Disc games that come as a ZIP are unpacked either way, and arcade and DOS games must stay zipped to run. Argosy needs no setting.

## Configuration

The defaults work as they are. To change them, open the plugin's settings page in Ether. Box art, IGDB and RetroAchievements have their own cards under **Settings › Integrations › Metadata**.

| Setting | Default | What it does |
| --- | --- | --- |
| Platforms to leave out | none | Platforms not to list |
| Extra versions to list | fixes and fan translations | Other kinds of release to list beside the plain games, such as hacks and demos |
| Built-in sources | on | Where the plugin looks for a copy besides your own indexers. Each has its own switch |
| Indexers to leave out | none | The indexers in Ether not to search for a game; only releases holding the exact file are used |
| Download wait | 30 min | How long a device's download is held open while a large game is prepared. Behind a reverse proxy, keep it under the proxy's read timeout |
| Internet Archive account | none | Optional. Reaches items the Internet Archive keeps for signed-in members. The password is stored as an Ether secret and sent only to archive.org |
| One version per game (1G1R) | off | Shows the best version of each game, by the languages you read and your region order |
| Collections | ten shelves | The themed collections a language model in Ether fills for Argosy, and an optional Essential one for each platform |
| Language model requests a day | 50 | The most requests a day those collections may make. 0 stops them |

The full reference is in [docs/operating.md](docs/operating.md#settings).

## Permissions

Ether lists these at install. This is what each one is for:

| Permission | Why |
| --- | --- |
| Network: the built-in sources | Finding and downloading games. Ether lists every address when you install |
| Network: `raw.githubusercontent.com`, `github.com`, `release-assets.githubusercontent.com` | The built catalogue, checksum lists, which box art exists, and some of the files the plugin downloads |
| Network: `hasheous.org` | Platform dumps a catalogue is built from when the built catalogue lacks a platform |
| Network: `id.twitch.tv`, `api.igdb.com` | The optional IGDB card: an opened game's screenshots, artwork and trailer, with your own Twitch keys |
| Network: `retroachievements.org` | The optional RetroAchievements card: an opened game's achievement list and, with your username, the ones you have earned, with your own web API key |
| Catalogue: read | Publishes the game library into Ether |
| Sources: search and check | Searches your indexers and checks a release holds the file |
| AI: complete and search | Themed collections picked by Ether's language model, within the daily limit you set (50 requests by default), and searches that ask a question, which that limit does not count |
| Storage: durable | Saves and save states |
| Secret: `archiveOrgPassword` | The optional Internet Archive account |
| Secret: `igdbClientSecret` | The optional IGDB card's Twitch client secret |
| Secret: `raApiKey` | The optional RetroAchievements card's web API key |

Images are not in this list because the plugin doesn't download them: Ether or the device loads them from libretro's GitHub repositories, LaunchBox, IGDB and RetroAchievements.

The plugin also asks for 384 MiB of memory and a pool of four instances. Ether grants the smaller of that and the owner's own limit.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Grout cannot connect | Port is filled in: put it in Hostname, before `/romm`, and leave Port empty ([above](#connect-a-client)) |
| A game is listed but does not download | A large one may still be being prepared: try again in a few minutes. If no source has a good copy, **Recent problems** on the Game catalogue page says so; an Internet Archive account, a debrid service or an indexer may add one |
| No games at all | **Build the catalogue** has not been pressed |
| A platform has no games after hours | Its source is unreachable; the Game catalogue page names the platform and says why. Failures retry after an hour |
| Saves stop uploading | Ether's durable storage for the plugin is full, or the save is over Ether's upload limit; raise them under the plugin's Limits |
| A job started and nothing happens | Ether pauses background jobs while someone is watching or downloading something or the server is busy (over 85% CPU or GPU), and runs at most two of the plugin's at once |

More in [docs/operating.md](docs/operating.md#when-something-looks-wrong). To report a problem, open an [issue](https://github.com/FizzWhirl/ether-retro-games-plugin/issues/new/choose).

## Legal and content scope

This plugin ships **no** games, BIOS files, decryption keys or accounts. The catalogue is built from published checksum lists.

Users are responsible for everything they do with this plugin, including what they download and following the law where they live.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md). Changes: [CHANGELOG.md](CHANGELOG.md). How the plugin works: [docs/](docs/README.md).

## Licence and credits

The plugin is [MIT](LICENSE). The catalogue it downloads is separate: it is built partly from [libretro's database](https://github.com/libretro/libretro-database), so it is shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), with every source credited in [CATALOGUE-LICENCE.md](CATALOGUE-LICENCE.md).

The logos in [`logos/`](logos/README.md) aren't covered by either: they belong to the services they name.

Not affiliated with or endorsed by RomM, Grout, Argosy or Ether. Built on [Ether](https://github.com/braedonsaunders/ether); speaks [RomM](https://github.com/rommapp/romm)'s API; BIOS manifest from [retrobios](https://github.com/Abdess/retrobios); metadata from [LaunchBox](https://gamesdb.launchbox-app.com), [OpenVGDB](https://github.com/OpenVGDB/OpenVGDB) and [Hasheous](https://hasheous.org); versions of a game matched with [Retool's clone lists](https://github.com/unexpectedpanda/retool-clonelists-metadata) (BSD 3-Clause); box art from [libretro](https://thumbnails.libretro.com); screenshots and trailers from [IGDB.com](https://www.igdb.com).
