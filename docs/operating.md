# Operating the plugin

*Reference. Describes `main`; the Ether it runs on is the pin in
[upstream/contract.md](upstream/contract.md). Update it in the same commit as a change to settings,
jobs, the schedule or the manifest's grant.*

## Requirements

- **Ether v0.4.2 or later** (`.github/ether-release`), which lets Grout and Argosy ask the heartbeat before signing in and serves downloads under `/romm`; an older Ether refuses the install (`minEther`)
  ([upstream/contract.md](upstream/contract.md)). The plugin keeps no
  path for an older Ether (`AGENTS.md`, "What an upgrade keeps"): it calls `http.fetchMany`,
  `cache.delete`, `archive.read` and `archive.extract`, downloads on six connections, reads uploads
  Ether stages on its declared upload routes, keeps saves and states in durable storage, reads the
  owner's debrid policy, and relies on Ether checking the digests a streamed file declares, without
  testing for any of them.
- **Network access** to the hosts in `manifest.json` `permissions.network`: archive.org,
  raw.githubusercontent.com (DATs, the r-Roms pages, clone lists), github.com release assets (the built catalogue;
  BIOS files come one at a time from raw.githubusercontent.com), hasheous.org, nopaystation.com,
  Sony's download hosts (`*.dl.playstation.net`, PS3 PSN packages), minerva-archive.org, tic80.com, and,
  only with your own keys, id.twitch.tv and api.igdb.com (IGDB) and retroachievements.org. Clients fetch
  LaunchBox's images themselves.
- **The owner approves the runtime grant** at install ([Limits](#limits)), and durable storage for
  saves and states (`permissions.storage: "durable"`, "Stores up to 1 GiB of data until deleted"),
  which an update that first asks for it waits on.
- A RomM client that can reach Ether, on any network. The adapter is mounted at `/romm` and needs an
  Ether token ([Pairing a device](#pairing-a-device)). It is off after install: turn on the RomM app
  under Apps first. Behind a reverse proxy, passing `/romm` through is enough
  ([Behind a reverse proxy](#behind-a-reverse-proxy)).

## Settings

All on the plugin's settings page (`settings.schema.json`), one flat key each:

| Group | Setting | Default | Effect |
| --- | --- | --- | --- |
| Catalogue | Platforms to leave out (`platformsLeftOut`, a pick of the platforms the catalogue can build, offered by `/ether/options/platformsLeftOut`) | none | Every other platform is imported, including one a later version adds (ADR-0097). A platform left out is not imported, its games leave Ether's library at the next maintenance run, and the RomM API stops listing it at once; its index is kept, so putting it back publishes it again without importing. For an import choice, not for hiding: a Rule in Ether hides a platform per person but leaves it imported and kept up to date |
| | Extra versions to list (`listedKinds`, a pick of bad dumps, overdumps, hacks, pirate copies, cracks, trainers, modified copies, demos, fixes and fan translations) | fixes and fan translations | Which kinds of release are in the catalogue beside plain games (`hosted/src/sources/release-kinds.ts`); BIOS files and programs never are. Every kind is in the index, each game marked with its kind; the choice acts when the catalogue is published, so a change republishes and imports nothing (ADR-0076) |
| | One version per game (1G1R) (`oneGameOneRomEnabled`) | off | One release per game in the library; hidden ones stay resolvable. The five settings below act only while it is on (`selectionFrom`), and are hidden while it is off (`visibleWhen`) |
| | Region order (`oneGameOneRomRegionOrder`, a list) | every region: USA, Europe, World, UK, Australia, Canada, Japan, then the rest | A game shows its release from the highest region listed; regions left out are appended in the default order. A region whose release is not in a preferred language is passed over (ranking revision 18) |
| | Preferred languages (`oneGameOneRomLanguages`, a pick of DAT codes) | En | A release in a preferred language beats one higher in the region order that is not; within a region, one tagged in a preferred language wins. It is also what "Hide games in other languages" and fan translations are judged by; emptied, the top region's language stands in |
| | Hide games in other languages (`oneGameOneRomReadableOnly`) | off | Leaves out a game with no release, or fan translation, in a preferred language; a game whose language nothing states stays |
| | Prefer official over fan translations (`oneGameOneRomPreferOfficial`) | on | Between an official release and a fan translation or undub both in a preferred language, keeps the official one; off keeps the fan work. A release in a preferred language beats one that is not either way, and a translation of more discs than the release kept stands beside it. A change republishes and imports nothing (ranking revision 20) |
| | Prefer complete editions (`oneGameOneRomPreferComplete`) | off | Lists an edition that has all of a game and more in place of the game, and of every other game it holds, whatever its region. Not when the game is in a better language for the owner or a sounder release, when the set index says no source holds the edition, or when it knows a copy of the game and none of the edition (ADR-0012, ranking revision 30) |
| Sources | Internet Archive (`sourceArchiveOrg`) | on | Internet Archive search, set index and downloads, checked against the catalogue |
| | The r-Roms megathread (`sourceRRoms`) | on | The community set index; feeds Internet Archive discovery and gives Minerva its sets |
| | NoPayStation (`sourceNoPayStation`) | on | PS3 PSN games: the package and its `.rap` licence, installed by hand in RPCS3 or aPS3e (ADR-0090). Off, and not shown on the Game catalogue page, while PlayStation 3 is left out |
| | TIC-80 website (`sourceTic80`) | on | TIC-80 carts from tic80.com, found by the catalogue's CRC-32 in the DAT it was built from (ADR-0093). Off, and not shown, while TIC-80 is left out |
| | Minerva (`sourceMinerva`) | on | Torrent sets via the debrid set up in Ether; a file the set's DAT proves is checked by Ether against its digest, else a confident name match is served as trusted ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)) |
| | Indexers to leave out (`indexerSkip`, a pick of Ether's indexer ids, offered by `/ether/options/indexerSkip`) | none | Every other indexer in Ether, including ones added later, is searched when a game is played; a release is used only when it is complete on the Usenet provider or already held by the debrid ([ADR-0047](adr/0047-every-indexer-on-every-platform.md)). Picking every indexer turns the search off |
| | Download wait (`downloadWaitMinutes`, 0 to 30) | 30 | How long Ether holds a device's download open while the game is prepared ([ADR-0054](adr/0054-downloads-wait-for-the-file.md)). Nothing is sent meanwhile: behind a reverse proxy, keep it under the proxy's read timeout or raise that. 0 answers *preparing* after 18 s |
| Internet Archive | Email address, password (`archiveOrgUsername`, `archiveOrgPassword`) | empty | Signs in for the downloads this plugin makes; see below. The password is a secret, sent only to archive.org |
| | IGDB Client ID and Client Secret (`igdbClientId`, `igdbClientSecret`) | empty | Set on the IGDB card under Integrations, not in this tab. Screenshots, artwork and trailers; the secret is sent only to Twitch |
| | RetroAchievements web API key (`raApiKey`) | empty | Set on the RetroAchievements card under Integrations. An opened game's achievement list in Argosy; the key is sent only to RetroAchievements |
| | RetroAchievements username (`raUsername`) | empty | On the same card. Marks the achievements you have earned in Argosy. For a server one person uses |
| Achievements | People (`raPlayers`, rows of a person picked from Ether's list and a username) | none | On the plugin's settings page. Each person sees their own earned achievements; anyone not listed sees none, and the card's username is not used ([ADR-0114](adr/0114-limits-follow-the-owners-storage.md)) |
| Collections | Language model requests a day (`aiCallsPerDay`, 0 to 500) | 50 | The most calls the plugin makes to Ether's language model for collections; 0 stops them, and shelves already filled stay. New shelves are filled one after another once every game is listed; the monthly refresh is spread over the day. A search that asks a question is not counted |
| | Collections (`aiCollections`, rows of a name and a request) | ten ready-made ones | Each row is a shelf in Argosy the model fills; an empty request asks for the name ([ADR-0038](adr/0038-requests-answered-by-the-model.md)) |
| | Platform essentials (`aiCollectionsEssentials`) | `none` | `none` skips per-platform lists; `main` adds the home and handheld consoles that sold more than about five million (`BEST_SELLING_PLATFORMS`), and arcade, where your library has them; `custom` builds only the platforms picked in `aiCollectionsEssentialPlatforms` |

**The metadata services are not on this page.** LaunchBox's images and the libretro box art are under
Ether's Settings › Integrations › Metadata, as cards beside TMDB, each with an on/off switch (on by
default) and a status badge ([ADR-0079](adr/0079-metadata-services-as-integrations.md)). A service
turned off is not downloaded or refreshed, and what it supplied leaves the library: published games
lose it at the next maintenance pass, and the RomM API stops answering it at once. LaunchBox off
hides its images only: its descriptions, ratings and other names come with the built catalogue and
stay, and no install downloads its database; box art off
asks GitHub for no listings. What was downloaded stays in the cache until Ether evicts it, so turning a
service back on shows it again without a new download. Each switch can also be set by an environment variable, which locks it in the console: Ether's
name for the setting `integration.<key>.enabled` of this plugin, upper-cased with `.` as `_DOT_` and
`-` as `_DASH_` (for LaunchBox,
`ETHER_PLUGIN_COMMUNITY_DOT_FIZZWHIRL_DOT_RETRO_DASH_GAMES_INTEGRATION_DOT_LAUNCHBOX_DOT_ENABLED=false`).

`/ether/configure` checks each value's type, that the email looks like one, that an email is not
saved with an explicitly empty password, and that every region and language code in the two lists is
one the title parser recognises (`REGION_TOKENS`, `LANGUAGE_TOKENS` in `hosted/src/sources/titles.ts`).

**The Internet Archive account** (`hosted/src/sources/archive-account.ts`). The email and password are
exchanged for IA-S3 keys and login cookies with one `POST` to archive.org's `xauthn` login, per pool
instance, kept in memory only. Every request the plugin makes to archive.org or a subdomain carries
`Authorization: LOW <access>:<secret>` and the two `logged-in-*` cookies; nothing is sent to any other
host. A 401 or 403 while signed in signs in again once (when the session is over ten minutes old) and
then retries without the account, noting why in the log. A refused password is said on the Test button and
the Game catalogue page, by the instance that saw it. What it reaches: files the plugin
downloads to check (sets, single files) from items limited to signed-in users, and, since
[ADR-0031](adr/0031-sign-sources-ether-streams.md), a `range` source or container volume on archive.org
that Ether streams itself, which carries the same two headers in its `headers` and an `expiresAt` five
minutes out. What it does not: `http.hash`, which takes no plugin headers, so the resolver does not ask
it about an item it knows is restricted (`metadata.access-restricted-item`, or the `loggedin`
collection, remembered from the `/metadata` reads in `archive:restricted:v1`) and downloads that file
through the plugin instead. With no account saved, a restricted item is answered with a reason that
says it needs one, never a 401.

**What sits where, in plain text.** The password is an Ether secret. The keys and cookies a login
returns live in the plugin's instance memory, and, once a streamed source carries them, in Ether's
cached answers: the kind resolver's in-memory candidate cache (dropped after the source's `expiresAt`,
five minutes, at most 15) and the `plugin_resolutions` row for the item part, which Ether stops using
at `expiresAt` but deletes only when a later resolution replaces it, the item is invalidated or the
item is removed. Whether changing the password ends keys already issued is not documented by the
Internet Archive and has not been measured. The operator accepted this trade-off; ADR-0031 records it.
The
*Sign in to the Internet Archive* setup step signs in and says which of these happened: signed in as the
email, wrong password, no account for that email, another refusal reason, or could not reach archive.org.

## The first run

One thing has to be pressed: nothing is imported until the owner presses **Build the catalogue** in
the guided setup's first step (`buildStarted`, `hosted/src/intake/maintain.ts`); after that the build
and its daily checks run by themselves (clean install, 2026-12-19). On install:

1. Ether offers the **guided setup** (`contributes.setup.steps`, `hosted/src/intake/guided-setup.ts`),
   whose step tests only read small records, never the network, except the account and IGDB tests.
   None is required, because a required step that is not yet `ok` hides the library from playback.
   The steps come in the order that gets a game onto a device soonest, and what is only extra comes last.
   The copy's limits are in the contract's "In the pin since `0065701b6`":

   | Step | The drawer shows | Passes when |
   | --- | --- | --- |
   | Build your game catalogue | what to list, **Save my choices**, **Build the catalogue** (the Build job, its progress shown), then checks every 4 s | a build is running or games are in |
   | Add more places to download from (optional) | **Open Sources**, then checks every 4 s | Ether lists an enabled indexer or its debrid service is on (`sources.resolve` kinds `indexers`, `debrid`) |
   | Sign in to the Internet Archive (optional) | the email and password, **Check the account** | the account signs in, naming it and what signing in reaches |
   | Connect a device | a link to turn RomM on in Apps, and how to enter the address in Argosy (as shown) and in Grout (HTTP or HTTPS in Protocol, the rest in Hostname, Port empty). The text holds no address, since the plugin cannot know it (the contract's "Guided setup"): Ether shows the real one, with a QR code, beside the one-time code. Ether's own pairing panel for the RomM adapter follows (`pairing: {adapter}`, ether#1446): choose the person, approve the device's code or make an 8-character one-time code | Ether holds the device's pairing; the plugin answers nothing |
   | Download a game | checks every 4 s | Ether's resolve of a game a device asked to download answered at least one source, or a device reported a play. The download's 302 alone does not count: it is answered before any source is looked for, and a game with none then gets 409 from Ether |
   | Add screenshots and achievements (optional) | the IGDB and RetroAchievements keys, **Check the keys** | each service whose keys were entered accepts them |
   | Add themed collections (optional) | the collections and the daily limit on requests | nothing to check |

   There is no app sign-in step (`appToken`): it hands the owner a Server address and a token to
   paste, and neither Grout nor Argosy has a field for a token; both pair instead
   ([ADR-0084](adr/0084-adopt-ether-v0.4.1-beta.1.md)).
2. The **schedule** starts the `maintain` job every 15 minutes (the first shortly after install),
   unless the last one is still running. The job runs slices of about 20 seconds one after another
   — publish what is imported, import what is not, take a newer built catalogue, re-check sources once a day, advance one set index,
   fetch one clone list — and ends at the first slice that finds nothing to do. A Hasheous dump is read
   a slice of members at a time. The progress line says how many platforms are ready and whether any had a problem; the plugin log says what each slice did.
3. **Games appear platform by platform** as they are imported and published. A platform's set index is
   built once it is published. A play before then reads the platform's sets only until one holds the
   game, so it waits for a few `/metadata` reads rather than the whole index
   ([ADR-0023](adr/0023-set-index-built-by-build-and-resumable.md)).

**Build the catalogue** on the plugin's *Game catalogue* page does the same import, publish and set index for every
platform, as one job you start and watch. When it finishes, every
platform it imported can be played without building an index first. The page follows it by itself (every 15 seconds), and once
everything is in, the button becomes **Check for updates**, which runs the same job. The page says what is
left to set up, how many games are ready to download on each platform, and what went wrong lately. A game that
only an Internet Archive account or a debrid service would add is counted apart. A platform is counted again
when its catalogue or a source's lists change, or when you add or remove an account, a debrid service or a source. BIOS files need no action: each is fetched when a client asks for it (ADR-0061).

## Pairing a device

Grout and Argosy sign in with RomM's own screens, and Ether carries them (ether#1371, ether#1387;
`hosted/src/romm/pairing.ts`). The server address is `http://<Ether>/romm`; in Grout, `<Ether>/romm` with any port goes in Hostname and Port
stays empty. Each client first asks
`/api/heartbeat` with no token, at every launch too; the adapter declares it a public path, so Ether
relays it and the plugin answers RomM's version without touching anything.

- **Device pairing** (each client's default): the client asks, and someone approves it on Ether: the
  owner in the setup's *Connect a device* step or under the viewer on Connect apps, or a signed-in
  person at `/ether/me` (the client's link climbs out of `/romm` to it). Argosy also shows the
  six-character code, which the owner can type into *Approve a TV code* on the viewer's page; Grout
  shows only the QR code of the link (`ui/device_pairing.go`). The client then holds an Ether token
  for that viewer. Both ways seen on the test instance (Ether 0.4.2, 2026-12-28), with requests like
  Argosy's: the step's data listed each one, and each approval signed the device in.
- **Pairing code**: on Connect apps, *Create one-time code* for the RomM app (eight characters, the
  length Argosy's field takes; five minutes, good once); type it into the client.

The token is an app sign-in like any other: listed on Connect apps for the viewer and revoked there;
it lasts 30 days and is extended on use. The device the plugin records for save sync is written on
the device's first signed-in request, with its viewer. Nothing pairs without a person's approval, and
an uncredentialed request is refused by Ether before the plugin, apart from a POST to the three
pairing routes and a GET of the heartbeat.

### Behind a reverse proxy

A device that reaches Ether through a reverse proxy needs one path passed straight through, without
the owner's sign-in in front of it: the adapter's `/romm`. A download is answered with a 302 to a
short-lived ticket at `/romm/.ether-media/<ticket>` (`hosted/src/romm/routes.ts`, the content route;
Ether mints the path, [ADR-0088](adr/0088-adopt-ether-v0.4.1-beta.4.md), v0.4.1), and the ticket is the
client's whole credential there. Before v0.4.1-beta.2 the ticket was at `/ether/v1/kind-media/`, which
Ether's hosting guide puts behind the owner's sign-in
([#1413](https://github.com/braedonsaunders/ether/issues/1413)); a rule passing that path through is no
longer needed. A download relies on Ether holding the request open while the game is prepared
([ADR-0054](adr/0054-downloads-wait-for-the-file.md)). Keep the proxy's read timeout above *Download
wait* ([Settings](#settings)).

To check pairing on the test instance without a device, use the owner API, as the owner is the
instance's own account: `POST /romm/api/auth/device/init`, then
`POST /ether/api/viewers/1/apps/plugin:community.fizzwhirl.retro-games:romm?pairing=approve`
`{"code": "<user_code>"}` with the owner token and `X-Ether-Request: 1`, then poll
`/romm/api/auth/device/token`; `?pairing=code` on the same path makes a one-time code.
`tools/grout-validation` does the same with Grout's own client code; its README says how to run it
against Ether.

## Jobs

| Job | Started by | Notes |
| --- | --- | --- |
| `maintain` | The schedule, every 15 min | Slices until one does nothing; a budget fault ends it with `deferred`, never a plugin failure |
| `build-catalogue` | **Build the catalogue**, **Check for updates** | One platform per call, best-selling consoles first, then every platform's set index in the same order, in 20-second slices ("3 of 82 platforms done. Finding copies for Game Boy."; the sets read are in the log); resumes where it stopped. Does not finish while maintenance is still indexing a platform it imported. Its first call asks the debrid about the updates and DLC maintenance got no answer for ([ADR-0115](adr/0115-minervas-lists-in-a-jobs-own-time.md)) |
| `index-collections` | The `index` action, which has no button | Rebuilds every platform's set index, a 20-second slice per call: one search, then a `/metadata` read per set, biggest set first, resumed from `collections:build:v1:<slug>`. A failed search builds nothing and says so |
| `prepare-item` | A pending playback request | With no complete set index, reads sets until one holds the game and publishes a partial index ("found in set 2 of 57"), or continues in 20-second slices; then downloads and verifies the file |

**Ether runs at most two owner and scheduled jobs per plugin at once** — `maintain` counts — and,
separately, up to four `prepare-item` jobs. A game played during a long build still gets prepared. If
four plays are already being prepared, the next is told `jobs_busy` with a time to retry.

**Up to two long job calls run at once, and a play never waits behind them.** The plugin asks Ether
for four instances, and Ether keeps at least one free for viewers (v0.3.16), leaving three for jobs.
Each job call first takes one of three seats (`intake/lease.ts`): owner and maintenance work may fill
two, and a play's `prepare-item` may take any free one. A job that finds no seat answers at once with
the progress line "Waiting for another task to finish." and is called again shortly. When seats are short, a
play goes first, then an owner's job (Build, Index), then maintenance. A set is prepared one file
per call. Seats left by a job cancelled mid-call (by an upgrade, say) are cleared when Ether starts the
plugin's next runtime ([ADR-0017](adr/0017-one-long-job-call-at-a-time.md),
[ADR-0022](adr/0022-parallel-build-with-maintenance.md)).

**A Build shares its platforms with maintenance.** While a Build runs, each maintenance slice also
imports the Build's next platform that no job holds, so two platforms import at once. Maintenance
counts them in the plugin log ("Imported 2 platforms for the Build."), and a Build whose remaining platforms are
being imported by maintenance says so while it waits. Maintenance joins at its next scheduled run, at
most 15 minutes after a Build starts. It stops helping within five minutes of a Build being cancelled.

**Reading a job's state:** `GET /api/plugins/{id}/jobs` in Ether. `state: running` with `attempts: 1` and
empty progress means the first call is still in flight, not that the job is stuck — a completed call is
recorded in Ether's `plugins_calls` table, an in-flight one is not. Ether parks background jobs while
system-wide CPU is above 85%, so a job that does nothing on a busy machine may simply be waiting.

## Limits

The grant `manifest.json` declares (`runtime.limits`), sized from measurement (`hosted/src/limits.ts`):

| Limit | Value | Why |
| --- | --- | --- |
| Memory | 384 MiB | The largest dump's parse; the read size per call is a quarter of this (96 MiB) |
| Deadline | not asked: the owner's, 12 h by default | Every `/ether/job/*` call gets it, and it is what bounds one game's download; a maintenance or build slice stops at 20 s so one instance stays free ([ADR-0065](adr/0065-the-download-limit-is-the-owners.md)) |
| Unit budget | 4×10⁹ | Never binding outside a viewer path |
| Fetch | not asked: the owner's "Download", 8 GiB by default | The largest game a job downloads; raise it under the plugin's Limits for PlayStation 3 and Wii U ([ADR-0065](adr/0065-the-download-limit-is-the-owners.md)) |
| Archive member / expanded / members | the owner's (8 GiB / 32 GiB by default) / 1,000,000 | A zipped DVD image is one member; the largest dumps and sets measured are far smaller |

Per call, Ether also sets a deadline by route: 12 s for a playback resolve, 20 s for a setup step, 2 s
for the page, 30 s for a RomM request. A job's progress line may be at most 1,024 bytes; the plugin
cuts every one to fit, because Ether fails a job whose line is longer.

Storage: **50 MiB and 10,000 keys of KV**, shared by the catalogue index and saves; bytes live in the
blob cache ([architecture.md](architecture.md#state)). A save checks the store's real headroom
(`kv.usage()`) before it writes, and is refused with Ether's own figures when there is none.

The **blob cache** is Ether's media cache, which this plugin's library shares with Ether's playback
segments and every other plugin library ([ADR-0063](adr/0063-follow-integration-0326.md)). Its size is
yours: the media cache budget under **Cache** in Ether's console, and a limit for this library alone
under **Cache → Libraries**, which is kept across restarts. The plugin declares no size of its own. A
job downloads a game up to your download limit, however small it is: "Download" under the plugin's
**Limits**, 8 GiB until you raise it ([ADR-0065](adr/0065-the-download-limit-is-the-owners.md),
[ADR-0067](adr/0067-the-fastest-first-download.md)); a larger one plays only from the debrid
or a range stream. When the cache is full Ether deletes what was **least recently
opened** blobs, and a plugin cannot delete or pin one. A disc archive fetched to check one file 500–800 MB. Before each such write the plugin reads its verified game files again (the most
recently verified 1 GiB of them), so the oldest temporaries are deleted first and played games stay
ready. That refresh runs only in job calls, never in a playback request, and at most once per
`KEEP_EVERY_BYTES` written (1 GiB, [ADR-0068](adr/0068-a-play-does-not-wait-for-the-keep-warm.md)), so a
game's download seldom waits for it. A game whose file was evicted anyway is found and verified again the next time it is played.

| Store | Budget | Measured, full catalogue (73 platforms) |
| --- | --- | --- |
| Index in KV (metadata, ids, the index record) | **8 MiB** (`INDEX_KV_BUDGET_BYTES`); an import that would cross it fails before it writes, and says so | 1.08 MiB in 75 keys (it was 125.6 MiB in 2,648) |
| Index in the blob cache (one blob per platform) | Ether's media cache budget, or your limit for this library, shared with downloads | 123 MiB in 73 blobs |
| Saves and save states (Ether's durable namespace: 1 GiB and 10,000 blobs until the owner raises them under the plugin's Limits, shared) | Saves take whatever is free; states stop at three quarters of it (768 MiB, 1,000 states at the default) and screenshots at an eighth (128 MiB, 500), leaving saves an eighth ([ADR-0114](adr/0114-limits-follow-the-owners-storage.md)). One file is at most 511 MiB here, and in practice Ether's upload limit for the plugin: 64 MiB until the owner raises it ([ADR-0056](adr/0056-one-pool-for-saves-and-states.md)) | 3 saves, 320 KiB |

The index lives in the blob cache ([ADR-0024](adr/0024-index-in-the-blob-cache.md)), which can evict an index blob; maintenance
reads one byte of every platform's blob each tick, which keeps them recently used, and re-imports a
platform whose blob is gone (a Hasheous dump from its kept read, without downloading it).

## Updating

Ether replaces an installed plugin only when the manifest **`version` is higher**; re-fetching the
same version keeps the old bundle. Bump `version` in `manifest.json` for every change you want a running
install to pick up. A change to how games are imported bumps `INGEST_FORMAT` (`sources/ingest.ts`) and
existing platforms are re-imported one per slice; a change to the published fields changes `ITEM_SHAPE`
and they are republished.

Take a backup in Ether before upgrading the plugin. An upgrade keeps settings, saves and the rest of what
viewers stored ([ADR-0112](adr/0112-what-an-upgrade-keeps-from-v1.md)). Going back to an older version is not supported, as it may not read what the newer one wrote: restore the backup instead.

## When something looks wrong

| Symptom | Likely cause |
| --- | --- |
| A game shows but will not play | *Preparing* or *jobs busy*: the first play of a large file or an unindexed platform is still being prepared; try again shortly. *No source*: no enabled source holds a verified copy |
| A multi-disc download says *preparing* | Its discs are being downloaded and verified first, as one job, so the archive streams end to end. The download is held open for the wait above; past it, or with the wait at 0, download it again shortly. A set with a file that has no checksum is not served as a ZIP at all ([romm-api.md](romm-api.md#downloads)) |
| A platform has no games after hours | Its source is unreachable or failed — the Game catalogue page and the Test button name it; failures retry after an hour |
| Saves stop uploading | Ether's durable storage full (1 GiB or 10,000 files, shared with states, until you raise it under the plugin's Limits), a save over Ether's upload limit for the plugin (64 MiB until raised), or the durable permission revoked — the refusal names which |
| The setup shows `127.0.0.1` or `[::1]` as the server address | Ether is open at `localhost`. Open it at its network address and make a new code |
| Grout cannot connect | Its Port field is filled in. Grout puts Port after the path (`settings/host.go`, `Host.URL`), so type it in Hostname, `192.168.1.10:32400/romm`, and leave Port empty |
| On Grout, an arcade or DOS game is unpacked and will not start | Grout's *Archived Downloads* is on *Uncompress*. Set *Do Nothing*, its default, and download the game again. A disc game's ZIP is listed as a folder set, which Grout unpacks either way ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)) |
| A job started and nothing happens | Ether parks scheduled jobs while someone is playing something, or while system CPU or GPU is above 85% (`internal/app/plugins.go`); or two owner or scheduled jobs are already running |
| The catalogue does not build | Nothing is imported until you press **Build the catalogue**. If you have, its progress is in the plugin's Jobs list |

## Finding out what a device asked for

Each download and BIOS request leaves one line in the plugin log: `[download] rom|file|bios <id> "<name>" -> <status> (<client>)`. Read them with `hosted/scripts/db.sh logs '[download]'`. Ether's calls log keeps 200 rows and the maintenance job fills it within minutes, so it rarely still holds a request by the time it is wanted. Argosy can write its own log to a file on the device: Settings, About, **File Logging**, "Enable File Logging" (read in its strings at 2.31.0; not yet tried). Its tags `DownloadManager`, `GameLauncher` and `ZipExtractor` say which branch a download or a launch took.

## The test instance

The plugin's test Ether answers at `http://localhost:32620`. **Everything it needs is under
`~/.ether-test`, and nothing of it may be kept under `/tmp` or `/private/tmp`**: macOS deletes files
there that have not been read for three days. In November 2026 that took the instance's
`.credentials-key` (Ether then refuses to start), an owner token file and Ether's source checkout.

| What | Where |
| --- | --- |
| Start, stop, status, swap the binary, back up | `~/.ether-test/bin/romm-ether start\|stop\|restart\|status\|use <binary> <commit>\|backup <label>\|paths` |
| Owner token | `~/.ether-test/32620.token` (plain text, mode 600). `install-test.sh` reads it by default; `romm-ether token` prints it |
| An owner call, a download as a client makes it, the jobs | `romm-ether api <METHOD> <path> [json]`, `romm-ether download <romId> [bytes]` (follows the redirect; prints status, bytes and time), `romm-ether jobs` |
| A RomM client's token | `romm-ether pair` mints a one-time code for the owner viewer on Connect apps and exchanges it at the plugin's pairing path, as Argosy and Grout do, keeping the token in `~/.ether-test/32620.romm.token` (mode 600); `download` pairs by itself when it has none or it stops working. The adapter refuses the owner token |
| The plugin log without the noise | `hosted/scripts/db.sh logs [text] --not '[indexers]' --not '[debrid]' --since "2026-12-01 11:25"` |
| Data folder, database | `~/.ether-test/romm/data`, `ether.db` in it. `db.sh` reads it by default |
| Media cache (the plugin's library cache is in it) | `~/.ether-test/romm/cache` |
| Ether's own log | `~/.ether-test/romm/stdout.log`. `db.sh ether` reads it by default |
| Copy of the credential key | `~/.ether-test/keys/romm-test.credentials-key`; `romm-ether start` puts it back if the data folder has lost it |
| Backups from before each Ether swap | `~/.ether-test/romm/backups/` |
| Ether's source, and builds | `~/.ether-test/src/ether` (worktrees `wt-<commit>`), `~/.ether-test/builds/<commit>/ether` |

If the token file is missing or answers 401, do not look for another session's copy: mint a new
owner session as the `ether-plugins` skill describes (operations.md, "Owner credentials") and save
it to that path. The plugin's own credentials (the Internet Archive account, the debrid key) are in
Ether's settings store inside the data folder and are sealed with the credential key, so a backup
is only a backup with both.

