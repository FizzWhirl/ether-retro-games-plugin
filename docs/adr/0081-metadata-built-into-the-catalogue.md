# ADR-0081: Metadata is built into the catalogue, and a card exists only for what an install contacts

- **Status:** Accepted
- **Date:** 2026-12-12
- **Related:** amends [ADR-0011](0011-bulk-metadata-sources.md) (no credentials),
  [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (what the build holds) and
  [ADR-0079](0079-metadata-services-as-integrations.md) (which cards exist); spec #11,
  `hosted/src/sources/catalogue-metadata.ts`, `hosted/scripts/catalogue-build.ts`

## Context

The catalogue's game lists are built once in CI and downloaded (ADR-0076), but each install still
gathers the metadata itself: LaunchBox's 520 MB XML read in the guest, OpenVGDB downloaded and indexed,
the libretro franchise lists and box-art list fetched per platform. None of it depends on the install.
Clients also miss fields RomM gives them: Argosy and Grout read a game's `ra_id`, clients link out by
IGDB id, and Grout's platform filters read IGDB's platform taxonomy. The Hasheous dumps the build
already reads name each game's ids at IGDB, RetroAchievements, LaunchBox, TheGamesDB and others,
matched by checksum. IGDB itself has the rest, but needs a Twitch app's client id and secret, which
ADR-0011 ruled out for every source.

ADR-0079 gave each metadata service a card with a switch. Once a service's data ships inside the
catalogue, the install no longer contacts it, and a switch for it claims to control something it does
not.

## Decision

1. **The build writes each platform's metadata as a file of its own**, `<slug>.metadata.json`, beside
   the platform's index and meta. `catalogue.json` records its SHA-256, size and game count; an install
   downloads it with the index and checks it the same way, and a wrong file sends the install back to
   its own import. Its blob is named by the platform's meta, kept and probed with the index, and lost
   with it: losing either adopts both again.
2. **The file is one layout every source adds to** (`catalogue-metadata.ts`): a header line holding the
   platform's own fields and the byte span of each shard, then shards of games keyed by game id. Each
   source adds a key to a game's record or to the platform's; none reshapes the file. A page of games
   reads only the shards its games are in.
3. **The first source is Hasheous's ids.** Each game keeps the ids its dump members' `Metadata[]`
   entries matched (status `Mapped`, however the match was made), by Hasheous's name for the source.
   The RomM API answers `ra_id` and `igdb_id` from them, null where there are none.
4. **A platform the install imports itself has no metadata file**, and every field the file would
   carry answers empty, as RomM answers an unmatched game.
5. **The format moves with the file**: `INGEST_FORMAT` 25 and `PREBUILT_VERSION` 2, so the release tag
   moves and there is no reader for the old shape (no backward compatibility before v1).
6. **Data the build fetches needs no owner credential, and an install calls a keyed service only with
   the owner's own keys.** ADR-0011's rule, "no source that needs credentials", is replaced by two:
   - The build may use the project's keys, kept in the repository's Actions secrets, and must still
     succeed without them. What it writes into the catalogue reaches every install with no credential
     asked of the owner.
   - An install may call a keyed service only with keys the owner entered on that service's card,
     only while the card is on, and only on demand (a game a client opens), never as a pass over the
     catalogue. The keys are the owner's: never bundled, never defaulted, never shipped by the project
     (ADR-0011's rejection of a distribution point for a credential stands). Without keys the install
     makes no request to the service, and nothing else depends on it.
7. **An integration card exists only for a service an install itself contacts.** Data that ships in
   the catalogue is always on and is not part of the switch check that decides when items are
   republished (ADR-0079's decoration). Which cards remain is settled as each source moves into the
   build (spec #11).

## Consequences

- `ra_id` and `igdb_id` reach Argosy and Grout for every game Hasheous matched, on platforms built from
  a Hasheous dump; a platform built from a MAME list or a libretro DAT has none until another source
  supplies them.
- The platform listing answers the platform's IGDB id from the platform table and its RetroAchievements
  console id from a table beside it.
- Every install re-adopts its catalogue once, from the new release.
- Later sources (LaunchBox, OpenVGDB, franchises, box art, IGDB) extend the file rather than adding
  per-install passes; each removes the install-side code it replaces.
- **Box art (2026-12-12, ticket #15).** The build asks GitHub's API for each platform's libretro
  listing (ADR-0029's call, with the workflow's token, since 75 platforms exceed the unauthenticated 60
  an hour), matches each game, and writes the file name as the game's `art`. An install turns it into
  the raw URL and makes no listing call; ADR-0035's cover maps and the listing's KV keys are gone. A
  platform whose listing the build could not get is built without covers, and so is one an install
  builds itself. The Libretro card's switch still hides covers and stays part of the decoration
  fingerprint, since images are what the install's clients fetch from libretro.
- **LaunchBox's text (2026-12-12, ticket #13).** The build reads LaunchBox's `Metadata.zip` once and
  writes each matched game's description, companies, genres, players, rating, ESRB rating, release date
  and chosen images as its `launchbox` record, and the platform's search aliases from LaunchBox's other
  names as a section after the shards. An install no longer downloads or reads the archive: the
  metadata pass, its restore and their KV keys are gone. LaunchBox's text is always served, since no
  install contacts LaunchBox for it; **the LaunchBox card switches its images only**, which clients
  fetch from LaunchBox's image host by the URLs the plugin hands out. Smart collections read ratings
  from the file. A platform the install builds itself has no LaunchBox text.
- **OpenVGDB and franchises (2026-12-12, ticket #14).** The build reads OpenVGDB's release once and
  writes each game's year and genre, matched by its first part's CRC-32, as the game's `openvgdb`
  record; published items carry them as before, and the RomM API still answers LaunchBox's genres and
  dates and nothing from OpenVGDB. It reads each platform's libretro franchise list and writes the
  platform's series (`{series: game ids}`) as a section after the shards, named by the header like the
  aliases, so the series route reads one span per platform rather than every shard. An install no
  longer contacts OpenVGDB, so **its card is removed**: the cards are now Libretro (images) and
  LaunchBox (images), and the decoration fingerprint holds the Libretro switch only. The `build-metadata`
  job, maintenance's series phase and their KV keys are gone. A platform the install builds itself has
  no year, genre or series.
- **The IGDB card (2026-12-12, ticket #18; approved by the owner for spec #11).** The first service an
  install calls with the owner's own keys, under rule 6: an `igdb` card with the owner's Twitch client
  id and secret (an Ether secret) and a Test connection. While it is on and has keys, opening a game (the
  RomM rom detail) asks IGDB for its screenshots, artwork and videos by the IGDB id Hasheous matched;
  a game without one is never looked up. Every opened game's answer is kept, an empty one included,
  so a game opened again makes no call; requests take turns across the install within IGDB's rate
  limit, and a failure answers the detail without IGDB. IGDB's extras are RomM-detail only: published
  items and the decoration fingerprint are unchanged. The build does not fetch these extras (its IGDB
  stage, ticket #17, fetches game fields only).
- **IGDB's terms (2026-12-12, ticket #16).** The owner read IGDB's API terms
  (<https://api-docs.igdb.com/>) and the Twitch Developer Services Agreement
  (<https://legal.twitch.com/legal/developer-agreement/>) and judged that the build may fetch IGDB's
  game fields with the project's keys and ship them in the catalogue. The project's Twitch app keys
  are the repository's Actions secrets `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET`, entered by the
  owner; no agent handles them. Ticket #17 shows IGDB's attribution wherever the terms ask for it.
- **IGDB's game fields (2026-12-12, ticket #17).** With the two secrets, given to the catalogue
  workflow's build step only, the build takes a Twitch client-credentials token and asks IGDB's games
  endpoint for every game Hasheous linked to an IGDB id, 500 a request and at most 4 a second
  (`scripts/catalogue-igdb.ts`). It writes each game's modes, themes, age ratings (the rating
  category's text, as RomM lists them), other names and slug as the game's `igdb` record, and IGDB's
  franchises join libretro's in the platform's series section, a series both name merged by its name;
  each game in a series carries the series' names as `franchises`. The RomM API answers
  `metadatum.game_modes` and `age_ratings` from LaunchBox where it has them and from IGDB otherwise,
  `metadatum.franchises` from the series, and `alternative_names`, `slug` and `igdb_metadata` from
  IGDB; the first four answer an empty list where nothing is known, as RomM answers an unmatched game.
  Without the secrets (a fork's pull request, a local build) the stage is skipped and logged and the
  build succeeds; an IGDB or Twitch refusal builds that platform without IGDB. The fields are added keys
  of the open records, so the file's layout and version are unchanged.
  **Attribution.** IGDB's API documentation (<https://api-docs.igdb.com/>, read 2026-12-12, "Account
  Creation") says the API is free for non-commercial use under the Twitch Developer Services Agreement
  and states no attribution, logo or link requirement anywhere on the page; the agreement's page
  (<https://legal.twitch.com/legal/developer-agreement/>) renders only by script and could not be read
  here, and the owner's reading of it (ticket #16) found nothing that stops the build. IGDB is credited
  anyway, as a courtesy, with the other metadata sources in the README's credits and in the changelog
  entry; nothing is shown in the clients, which no term asks for.
- **Every source on the item (2026-12-14, owner: connect everything).** Items carry the release date
  and rating on the envelope, and developer, publisher, players, series, modes, themes and
  `contentRating` as declared indexed fields, each from the first of OpenVGDB, LaunchBox and IGDB that
  has it (`items.ts`, `itemMetadata`). ESRB is mapped to the US film label Ether's parental controls
  read (`docs/upstream/contract.md`). The build's IGDB request adds `first_release_date`, genres,
  summary, `total_rating`, involved companies and player perspectives; the RomM API answers them under
  LaunchBox's and OpenVGDB's values, and in `igdb_metadata`. IGDB's series reach Argosy as
  `metadatum.collections` and its perspectives are an item field; the trailer Argosy plays
  (`youtube_video_id`) comes from the owner's IGDB card, else IGDB's first video found by the build,
  else LaunchBox's YouTube link. The nineteen platforms built from MAME or libretro also read
  Hasheous's dump of the same system for ids alone (`scripts/hasheous-ids.ts`), so their games get
  `ra_id`, `igdb_id` and IGDB's fields. **Left out on purpose:** IGDB's similar games, remakes,
  DLCs, keywords and websites, LaunchBox's Wikipedia link, and the LaunchBox, TheGamesDB and
  Hasheous ids. No client reads them (Argosy and Grout, read 2026-12-14: Argosy parses
  `launchbox_id`, `tgdb_id` and `hasheous_id` and never uses them) and Ether has no place for them.

  **Amended 2026-12-14 (later the same day):** the build also keeps each game's first six IGDB
  screenshots and three artworks, as image ids, and its times to beat from IGDB's
  `game_time_to_beats`. The RomM API answers the images where the owner's IGDB card's go
  (`media.ts`: Grout's `screenshot_url` and `fanart_url` after LaunchBox's, Argosy's
  `launchbox_metadata` gallery), the card's winning for an opened game, and the times as RomM's
  `hltb_metadata` (`main_story`, `main_plus_extra`, `completionist`, seconds), which Argosy shows
  beside the time played (`RomMGameMetadata.kt`, 3.6.0-beta.1). A refused times request leaves the
  times out and keeps the rest. **Not in the catalogue: RetroAchievements' achievement lists.**
  Argosy shows a RomM game's achievements only from `merged_ra_metadata.achievements`, but
  RetroAchievements has no bulk listing, needs an account's key, and the lists would multiply the
  metadata files. They come from a fourth card instead, **RetroAchievements**: with the owner's web
  API key, an opened game's list is fetched from `API_GetGameExtended` by the `ra_id` the build
  shipped, cached per game for 30 days (`sources/retroachievements.ts`), and answered as
  `merged_ra_metadata.achievements`, which Argosy asks for when a game's page opens. Everything else
  stays in the catalogue: both clients read metadata from the library listing they sync
  (Argosy `RomMLibrarySyncService.kt`, Grout's game details from its list), not from a game opened,
  so nothing else can wait for an open. A viewer's earned achievements need nothing from the
  adapter: an Argosy signed in to RetroAchievements in its own settings reads the unlocks from
  RetroAchievements itself and merges them into the list (`RetroAchievementsRepository.kt`
  `syncAchievementsForGame`), and skips RomM's `ra_progression` (`RomMRepository.kt`, 3.6.0-beta.1).

  **Amended, 2026-12-14: each game's achievement count is in the catalogue.** One
  `API_GetGameList` request per RetroAchievements console (`f=1`, games with achievements) gives
  every game's count; the build keeps it by the `ra_id` Hasheous matched
  (`scripts/catalogue-retroachievements.ts`), and the publish puts it on the item as the indexed
  `achievements` field, so an Ether Rule or sort can find games with achievements. A few bytes a
  game, against a list per game that stays on the card. The key is the Actions secret `RA_API_KEY`
  (or `~/.ether-test/keys/retroachievements.env` locally); without it the counts are left out.

  **Amended again, 2026-12-14: the build keeps no IGDB value LaunchBox shadows** (`items.ts`
  `unshadowedIgdb`): IGDB's summary, genres, developers, publishers, rating and full release date
  are dropped wherever LaunchBox's record has its own, because every reader takes IGDB's only where
  LaunchBox has none. The first local build with every IGDB field was 313 MB of metadata against
  201 MB before; IGDB's summaries alone were 71 MB, most behind LaunchBox's text. Nothing a client
  or an item shows changes; `igdb_metadata`, which neither client reads, carries less.

  **Amended 2026-12-28: a game takes ids from the Hasheous members that hold its largest file**
  (`scripts/hasheous-match.ts`), not from any that holds one of its files. Discs share whole tracks: 358
  of the Dreamcast's 2,230 games hold the same second one, and Argosy joins games by IGDB id, so it
  showed them as variants of one game. A member titled as the game is comes first, and one Hasheous
  joined many titles in gives ids only to the game it names. Measured on `catalogue-45`: the most titles
  sharing one IGDB id fell from 243 to 4 on Dreamcast, 87 to 15 on PlayStation and 81 to 5 on Saturn,
  and on cartridges and PlayStation 2 no more than 2 games lost an id. A few wrong ids are Hasheous's own.
