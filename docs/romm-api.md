# The RomM API

*Reference. Describes the code on `main` as of 2026-12-25 (`hosted/src/routes/romm.ts`,
`hosted/src/romm/`). Update it in the same commit as a change to a route or payload.*

The plugin speaks enough of [RomM](https://github.com/rommapp/romm)'s API for a RomM client to use it
as a server. Ether mounts it as a frontend adapter at **`/romm`** with `auth: "ether_token"`: every
request carries an Ether token, except a POST to one of the three pairing routes, which Ether relays
uncredentialed so a client can complete RomM's own pairing (ether#1371; `romm/pairing.ts`), and a GET
of `/api/heartbeat`, a public path Ether relays with no viewer and no host calls, which Grout and
Argosy ask before signing in (ether#1387, v0.4.1-beta.1). A client works on any network that reaches
Ether.

**Verified client:** [Grout](https://github.com/rommapp/grout) v5.4.1.0, driven with its own client
code by `tools/grout-validation`. The adapter reports RomM **5.5.2** (5.4.1 until 2026-12-18), which is
what turns on Grout's device pairing.

**Second client:** [Argosy](https://github.com/rommapp/argosy-launcher), read from source at
v3.0.0-beta.10 and run against the adapter live since then (downloads, play, saves, play sessions, ratings) ([Argosy](#argosy), [ADR-0026](adr/0026-argosy-compatibility.md)).

## Routes

| Route | Answers |
| --- | --- |
| `GET /api/heartbeat` | Version `5.5.2`, and an empty `ROM_PATCHER.SUPPORTED_EXTENSIONS`; no `SAVE_SYNC` ([Argosy](#argosy)) |
| `GET /api/config` | `PLATFORMS_BINDING` and the other config fields clients read |
| `POST /api/client-tokens/exchange` | A pairing path: a one-time code from Connect apps, exchanged for an Ether token (`frontend.exchangeCode`) |
| `POST /api/auth/device/init`, `/token` | Pairing paths: an Ether Quick Connect request, approved by a signed-in person; the token is Ether's, and its `device_id` is registered on the device's first signed-in request |
| `GET /api/users/me`, `/api/permissions/me` | The signed-in viewer: Ether's viewer id as `id`, its name as `username`, and every field clients declare non-null ([ADR-0085](adr/0085-saves-are-each-viewers-own.md)); the viewer's RetroAchievements progress when known |
| `POST /api/users/{id}/ra/refresh` | Brings the viewer's own [RetroAchievements progress](#retroachievements-progress) up to date |
| `GET /api/platforms`, `GET /api/platforms/{id}` | Platforms with games, with stable ids and counts |
| `GET /api/platforms/identifiers`, `/api/roms/identifiers` | Id lists, for clients that sync by id |
| `GET /api/roms` | Paged listing: `limit`, `offset`, `platform_id` / `platform_ids` / `platform_slug`, `search_term` / `q` (as typed; when no title holds that, every word of it, `searchWords`), `updated_after` (an ISO time: only the games of platforms imported or published after it, [ADR-0074](adr/0074-a-game-changes-when-its-platform-does.md); not a time answers 400); `total` is exact. `order_by` and `order_dir` are not read: platforms by slug, then index order |
| `GET /api/roms/{id}` | One game, including art, description and its files. Every rom payload carries `created_at` (its platform's last import) and `updated_at` (that or its last publish, whichever is later), the time `updated_after` filters on |
| `GET /api/roms/by-hash` | `sha1_hash`, `md5_hash`, or `crc_hash` with `size` |
| `GET|HEAD /api/roms/{id}/content/{file}` | A **302** to Ether's media URL for the item; Ether resolves and streams it. A multi-file game answers to its `fs_name` and to `<fs_name>.zip` |
| `GET|HEAD /api/roms/{fileId}/files/content/{file}` | The same, for a listed file named by its file id (`files[].id`): a game's one file, or an update or DLC |
| `GET|POST /api/saves`, `GET /api/saves/summary` | Saves as a bare list, by `rom_id`, `rom_ids`, `platform_id`, `device_id`, `emulator`; upload as `multipart/form-data` (a `saveFile` part, as Grout and Argosy send it), JSON (base64 `data`) or raw bytes with `file_name` in the query. **Multipart works on Ether v0.3.17 and later only**; on v0.3.16 it never reaches the plugin ([#645](https://github.com/braedonsaunders/ether/issues/645)), see below |
| `GET|PUT|DELETE /api/saves/{id}`, `GET /api/saves/{id}/content` (or `/download`), `POST /api/saves/{id}/downloaded`, `POST /api/saves/delete` | One save, replacing its bytes in place (`PUT`, multipart, v0.3.17+), its bytes, a device reporting it has it, and a bulk delete |
| `POST /api/screenshots?rom_id=`, `GET|DELETE /api/screenshots/{id}`, `GET /api/screenshots/{id}/content` | Gallery screenshots ([Screenshots](#screenshots)): upload a `screenshotFile` part (multipart), one screenshot's metadata (not a RomM route), delete it, and its image. A rom's detail lists them as `user_screenshots` and `all_user_screenshots` |
| `GET|POST /api/states`, `GET /api/states/identifiers`, `GET|PUT /api/states/{id}`, `GET /api/states/{id}/content`, `POST /api/states/delete` | Save states ([Save states](#save-states)): a game's states as a bare list, upload and replace (multipart `stateFile` and `screenshotFile`), the bytes, and a bulk delete. `GET /api/states/{id}/screenshot` (a state's thumbnail) is not a RomM route |
| `GET|POST /api/devices`, `GET|PUT|DELETE /api/devices/{id}` | Paired devices, each the signed-in viewer's who registered it: a viewer lists, reads, changes and syncs through only their own, and another's answers 404 `Device with ID … not found`, as in RomM. A registration is a device the viewer has when it sends that device's id, its MAC address, or its host name and platform, as in RomM; a name alone never matches, because Argosy sends its model |
| `POST /api/sync/negotiate`, `POST /api/sync/sessions/{id}/complete`, `GET /api/sync/sessions[/{id}]` | Save-sync negotiation: the device's saves in, the operations to perform out ([Save sync](#save-sync)) |
| `GET /api/firmware`, `/api/firmware/identifiers`, `GET|HEAD /api/firmware/{id}/content/{file}` | BIOS files a platform needs, whether each is present, and the file itself |
| `GET|POST /api/collections`, `GET /api/collections/identifiers`, `GET|PUT|DELETE /api/collections/{id}` | The viewer's collections and favourites ([Collections](#collections)). Writes are `multipart/form-data` as Argosy sends them (**Ether v0.3.17 and later**, as for save uploads) or JSON |
| `GET /api/collections/smart` | Top-rated lists built by maintenance ([Collections](#collections)) |

Anything else under `/api/` is a 404 in RomM's `{"detail": "…"}` shape; a non-numeric id is a 400,
so a client learns its URL is wrong rather than that a game is missing.

**While a platform's index is being rebuilt** (the cache evicted it; maintenance imports it again,
[ADR-0028](adr/0028-temporaries-namespace.md), [ADR-0073](adr/0073-a-lost-platform-is-unlisted-everywhere.md)):
`/api/platforms` and `/api/platforms/identifiers` leave the platform out, and `/api/platforms/{id}`
answers **503** for it; `/api/roms` leaves it out of both `total` and `items`, and answers **503**
when filtered to it; `/api/roms/{id}` and the content routes answer **503** for its games rather
than 404; and `/api/roms/identifiers` answers **503** while any platform is lost (or any platform's
ids cannot be stated), so no client is handed a delete list without them. The 503 body is `{"detail", "platforms", "retry_after_seconds"}`;
Ether does not relay a plugin's `Retry-After` header. **A platform imported and not yet published once answers the
same way**, so a first build never lists the copies the settings and 1G1R leave out.

## Ids

- **Platform id**: a CRC32 of the platform slug, so it never changes.
- **Game id**: a 31-bit hash of platform and title, unique across all platforms
  ([sources.md](sources.md#the-catalogue-dats-and-platforms)). Saves are keyed by it, so it must not
  move when a DAT is re-imported, and it does not.
- **File id**: the game id plus the file's index, wrapped to stay a positive 31-bit number
  (`romFileId`). A single-file game's file has the game's id. Argosy needs file ids to be unique
  across the library, and Grout needs them to fit a 32-bit `int`. A set's later file can still land
  on another game's id, roughly once per ten thousand extra files
  ([ADR-0026](adr/0026-argosy-compatibility.md)).

## Payload

`romm/payload.ts` builds RomM's game shape. The fields clients actually read are the contract:
`fs_size_bytes` (Grout hides a game whose size is 0), `fs_name` (what the client asks the content route
for), `has_multiple_files` and `files`, `url_cover`, `summary`, and `metadatum` (genres, companies,
release date). Each file carries `id`, `rom_id`, `file_name`, `file_path`, `full_path` and
`file_size_bytes`, which Argosy's model requires. A missing one fails the whole page.

Also on every game, each because a client reads it (found by the RomM parity check, `compat/`, 0.60.61):

- `platform_fs_slug` and `platform_display_name`: Grout keys a game's ROM folder, artwork, collection
  grouping and save-sync folder on the first, and shows the second.
- `crc_hash`, `md5_hash`, `sha1_hash`: a one-file game's file checksums, as RomM states them on the game.
  Argosy matches a game already on the device to the server's by them. A set, or a game served as a
  trusted archive, claims none.
- `languages`, by RomM's names, from the title's tags, else its first file's: `(En,Fr)`, TOSEC's `(en-fr)`, a
  translation's `[T-En …]`. Grout shows and filters by them. `revision` and `version` fall back to the file's name too.
- `is_identified: true`, `is_unidentified: false`, `has_simple_single_file` (not a folder set) and
  `has_nested_single_file: false`, RomM's flags for the shapes served.

What the plugin still answers differently from RomM, and why, is listed in
`compat/romm-parity-baseline.txt`. Art and text come from the metadata sources in [sources.md](sources.md#the-catalogue-dats-and-platforms).

**Images beyond the cover** (`romm/media.ts`, [ADR-0035 addendum](adr/0035-cover-maps-built-by-maintenance.md#addendum-2026-11-23-launchbox-images-in-listings)):
a game LaunchBox has images for carries them on the listing and the detail alike, every URL absolute
on `images.launchbox-app.com`. The two clients read the same images from different fields, and Grout
joins every `ss_metadata.*_path` and `merged_screenshots` entry onto the server's address, so:

| Image | `launchbox_metadata.images[]` type (Argosy) | `ss_metadata` |
| --- | --- | --- |
| Gameplay screenshot | `Screenshot - Gameplay` | `screenshot_url` (Grout) |
| Background | `Fanart - Background` | `fanart_url` (Grout) |
| Box back | `Box - Back` | `box2d_back_path` (Argosy's only source), `box2d_back_url` |
| Spine | `Box - Spine` | `box2d_side_path` (Argosy's only source; Grout has no such field), `box2d_side_url` |
| 3D box | `Box - 3D`, and `launchbox_metadata.box3d_path` | `box3d_url` (Grout) |
| Clear logo | `Clear Logo` | `logo_url` (Grout) |

Each image entry has `url`, `type` and, when LaunchBox names one, `region` (`usa`, `japan`, …): the
one in the game's own region is chosen, else one with no region. `merged_screenshots` is **not** sent:
Grout reads it before `ss_metadata.screenshot_url` and would join an absolute URL onto the host, and
Argosy has the screenshot from `launchbox_metadata`. Nor are `fanart_path`, `logo_path` or `box3d_path`,
for the same reason. **`box2d_back_path` is the one exception**: Argosy has no other source for a box
back, so it is sent, and Grout's optional *box back* download then asks this server for
`/assets/romm/resources/https:/images.launchbox-app.com/…`, gets a 404, and saves no box back (as before
this field was sent), where `box2d_back_url` alone would have given it the image.

## Downloads

The content route never carries bytes. It mints a short-lived, viewer-scoped Ether URL for the item
and answers 302; Ether calls the plugin's resolve route and streams whatever source it returns, with
Range support ([architecture.md](architecture.md#the-play-path)). Ether's media route answers its own
errors as `{"error": {"code", "message"}}` with `X-Ether-Media-Error`: `no_source` (409), `item_not_found`
(404), `archive_unstreamable` (422), `open_failed` (502), `source_unavailable` (503), and `preparing`
or `jobs_busy` (503, with `Retry-After`: try again).

**A file name is matched by its letters and digits** (`sameFileName`). RomM ignores the name in both content
routes; Argosy asks for the listed name with `\ : * ? " < > | /`, runs of spaces and a trailing dot taken out.
Every listed name is already one a device can save (`fileSafe`), without `%`, which Argosy sends unescaped and
Ether answers 400. The name still tells a game's file from its discs' and from one listed before.

**A download waits for its file.** Every ticket carries `wait: {maxSeconds}` from the owner's
`downloadWaitMinutes` (default 30), so Ether holds the request, sending nothing, until the file is
prepared, and then answers it; *preparing* comes only when the wait runs out
([ADR-0054](adr/0054-downloads-wait-for-the-file.md)). Grout never retries a 503, so without the wait
every download that needs preparing fails there.

**Games made of several files** — multi-disc sets and MAME multi-chip cartridges — are downloaded the
way RomM serves them: the set by its `fs_name` as a **stored ZIP** of its files, with `<fs_name>.m3u`
added when the set has no playlist, which is what Grout unpacks. The plugin publishes the set as that
ZIP's layout and Ether streams it, with Range support; only the headers come from the plugin
([ADR-0016](adr/0016-multi-file-sets-as-stored-zip.md)). A set whose discs are not yet verified answers
Ether's `preparing` (503, `Retry-After`) before any byte is sent, while one job prepares every disc. A set
whose preparation left a disc with no verified copy answers Ether's `no_source` (409) for six hours, before
any byte is sent, rather than a `200` that stops at the missing disc. So does a disc whose cue sheet
names a file the set does not hold: the sheet is fetched and read first, and the reason lists the
missing files ([ADR-0058](adr/0058-one-file-a-game.md)).

**A game lists one file** ([ADR-0058](adr/0058-one-file-a-game.md)). A multi-file game's is
`<fs_name>.zip`, sized as the archive and with no checksums; its discs, tracks or chips are not listed
and a request naming one answers 404. Argosy shows a file picker for any game listing two files, and
asks for the set by that name; Grout asks by `fs_name`. Both get the same ZIP. `file_ids` (Argosy's file picker) naming an update or DLC downloads that file.
A set whose files lack a CRC-32 or size, or that has too many files for one item (about 70), lists
its one file and answers **501** with the reason. An arcade set is listed as a one-file game named
by MAME's short name (`sengoku2.zip`, `has_multiple_files` false), because an emulator opens it as
the archive: its ZIP holds no playlist and no client unpacks it. Updates and DLC are listed after the one file and
fetched by their own ids ([ADR-0042](adr/0042-updates-and-dlc-as-extras.md)).

## Saves and devices

**Save uploads from Grout and Argosy work.** Both clients upload a save as `multipart/form-data`
(Grout's `UploadSaveWithQuery` and `UpdateSave`; Argosy's `uploadSave`, `uploadSaveWithDevice`,
`updateSave`, `updateSaveWithDevice`).

- **The body's bytes** ([#645](https://github.com/braedonsaunders/ether/issues/645); see
  [contract](upstream/contract.md#frontend-adapter)): Ether sends every adapter body's
  exact bytes with the client's content type, and the plugin parses the multipart body itself
  (`romm/saves.ts`, `parseMultipart`): the boundary from the content type, the `saveFile` part byte for
  byte, its name from `Content-Disposition` (Go's `\"` escapes and RFC 5987 `filename*` are read; a
  path is cut to its last component). An optional `screenshotFile` part is accepted and **ignored**:
  RomM files it as the save's thumbnail, the plugin keeps no thumbnails, and RomM's answer does not
  depend on one, and neither client sends one with a save. `rom_id`, `emulator`,
  `slot`, `device_id`, `content_hash` and `overwrite` are read from the query, where both clients put
  them. A body Ether cannot encode is a 415 from Ether, not a crash.
- **`overwrite`, as RomM 5.4.1 applies it** (`add_save`): an upload with a `device_id` and without
  `overwrite=true` is refused **409** when the server copy moved on since that device last synced it.
  With a `slot`, the slot's newest save (any file name) must carry this device's sync mark at its
  current `updated_at`; a slot with saves the device never synced is a conflict ("Slot has a newer save
  since your last sync"). Without a slot, only a same-name save this device has an older mark for is
  ("Save has been updated since your last sync"). Grout turns the 409 into a download or a conflict,
  Argosy into a conflict. An upload without a device is never refused this way.
- **A named `slot` keeps its earlier versions** ([ADR-0113](adr/0113-a-slot-keeps-its-earlier-saves.md)). Each
  upload is a save of its own, named as RomM names it (`game [2026-12-23_10-15-00-123].srm`; the plain name is
  `file_name_no_tags`), and Argosy's save screen lists them all to go back to. `autocleanup=true` with
  `autocleanup_limit` prunes to that many (Argosy's autosave slot asks for 10); a slot keeps ten whatever
  is asked. The newest version's bytes sent again change nothing, and an older version's make it the
  newest. Without a `slot`, a save of the same name is replaced.
- **`PUT /api/saves/{id}`** replaces the bytes in place, keeping the save's own name, slot and
  emulator whatever the part is called, as RomM's `update_save` does; it has no `overwrite` check, and
  a `slot` query (Argosy sends one) is ignored. With `device_id` it records that device's sync mark.
  A `PUT` without a `saveFile` part changes nothing but the mark.

Saves keep their bytes in Ether's **durable namespace** and their records in KV (`intake/saves.ts`,
`intake/durable.ts`, [ADR-0051](adr/0051-adopt-ether-v0.3.23.md), [ADR-0052](adr/0052-follow-integration-0324.md)): never evicted. A save has **no limit
of the plugin's own**: one file may be whatever Ether accepts (64 MiB by default, up to 512 MiB if the
owner raises the plugin's upload limit), and all saves and states together share Ether's 1 GiB
([ADR-0056](adr/0056-one-pool-for-saves-and-states.md)). `POST`/`PUT /api/saves` are declared upload
routes (512 MiB, `uploadPaths`): Ether stages the body on disk with its digests, and the plugin
records Ether's MD5 and promotes the staged file without reading it. A download names the save's
durable ref and Ether streams it from disk
([ADR-0055](adr/0055-adopt-what-the-pin-already-holds.md)), so neither direction passes a byte through
the plugin. A body over Ether's upload limit for the plugin is Ether's 413 before the plugin sees it.

`GET /api/saves` answers a **bare list**, as RomM does. Grout and Argosy both refuse anything else.
`GET /api/saves/{id}/content` answers **the file's bytes**: the reply names the save's durable ref and
Ether streams it, because a guest's body can only be JSON
([ADR-0026](adr/0026-argosy-compatibility.md)). `download_path` is root-relative
(`/api/saves/{id}/content`), as in RomM; Argosy is given a save's, a state's and its thumbnail's without
the leading slash, which its client would resolve past `/romm` (`withClientPaths`). `POST /api/saves/{id}/downloaded` fills `device_syncs`, which is what a client
compares before it syncs.

A save's `content_hash` is the **MD5** of the file, as in RomM and as Grout computes for its own copy. **A ZIP's
is of what it holds** (`intake/zip-hash.ts`): the MD5 of a line `name:md5` for each file, in name order, which is what
both clients work out for a save that is a folder, so the same folder zipped twice is the same save. Ether hashes
the files (`archive.extract`). A ZIP of more than 256 files or 256 MiB unpacked, or one Ether cannot read,
keeps its plain MD5, and so does one stored before 2026-12-25; those compare by time. An upload
takes `emulator` and `slot` from the query, as RomM and Grout do, or from a form field. An upload
with `device_id`, and `POST /api/saves/{id}/downloaded`, record that device's **sync mark**: the save
version it holds and, where known, the client and server hashes at that moment. Deleting a save
deletes its marks, and its id is not given to another save ([ADR-0118](adr/0118-a-record-is-one-key.md)).

`device_syncs` is RomM's (`_build_save_schema`): the asking device first, then the viewer's others that synced the
save. `is_current` says whether a device holds the version the server has now, whichever device asks. One that
never synced the save is listed as not current, with `is_untracked: false`.

`origin_device_id` is the device whose upload made the save, or null; replacing its bytes leaves it. Argosy shows
that device's name beside the save. Saves stored before 2026-12-25 have none.

A save for a game the catalogue does not hold is kept, where RomM answers 404: a game can leave the catalogue and
come back, and refusing would leave its progress on one device.

`GET /api/saves/summary` answers, a slot, how many saves it has and its `latest`, a whole save. Only Grout reads it.

## Screenshots

RomM 5 keeps a per-user gallery of screenshots (`backend/endpoints/screenshots.py`, 5.4.1), and
Argosy's **Upload Screenshots** sync setting sends each screenshot taken during play to it
(`ScreenshotUploader`), then shows the gallery on the game's page (`RomMGalleryService`).

- **`POST /api/screenshots?rom_id=`** takes a multipart body with a `screenshotFile` part, as OkHttp
  frames it, and answers RomM's `ScreenshotSchema`: every field, with `is_gallery: true`,
  `is_public: false` and the asking viewer's `user_id`. A re-upload of the same file name for the same rom replaces it
  and keeps its id, as RomM's does. The file must have one of RomM's image extensions (`.png`, `.jpg`,
  `.jpeg`, `.webp`, `.gif`, `.tiff`, `.tif`, `.bmp`, `.avif`), else **400**; an unknown rom is a
  **404**; a missing `rom_id` is a **422**. Argosy treats 400, 404, 413 and 415 as final and anything
  else as "try later".
- **`GET /api/screenshots/{id}/content`** answers the image's bytes, streamed by Ether from its
  durable storage as save content is. PNG, JPEG, WebP and GIF are `inline` with their own type; any other image
  is an `application/octet-stream` attachment, as in RomM (`build_asset_file_response`).
  `download_path` is RomM's: `/api/screenshots/{id}/content?timestamp=…&name=…`.
- **`DELETE /api/screenshots/{id}`** removes one. No client sends it, but it is the only way to free
  screenshot space. **`GET /api/screenshots/{id}`** (metadata) is not a RomM route. RomM's
  `PUT /api/screenshots/{id}` (`is_public`) is not served: no client sends it, so a screenshot stays
  private to the viewer who uploaded it. Another viewer's id is a 404 ([ADR-0085](adr/0085-saves-are-each-viewers-own.md)).
- **`GET /api/roms/{id}`** carries `user_screenshots` (RomM's `ScreenshotSchema`, newest first) and
  `all_user_screenshots` (`UserScreenshotSchema`: the same, with `username: "ether"`). Both list the
  asking viewer's own screenshots: another viewer's are private, none being made public. The listing endpoint `/api/roms` does
  not carry them, as in RomM.

**Storage and limits** (`intake/screenshots.ts`, ADR-0113). Screenshots are user data, so their bytes are in Ether's
**durable namespace** beside saves and states, and their records in KV. `POST /api/screenshots` is a
declared upload route: Ether stages the image on disk and no byte passes through the plugin.

| Limit | Value | Over it |
| --- | --- | --- |
| One screenshot | 32 MiB, less if the owner set a lower upload limit | **413** |
| All screenshots, every viewer's | An eighth of the plugin's durable quota (128 MiB at Ether's default), taken from what states may use, so saves keep theirs | **507** |
| Count, every viewer's | 500, growing with the quota to 1,000 at most (ADR-0114) | **507** |

A 507 leaves Argosy's upload queued for a later pass; deleting screenshots makes room.

## RetroAchievements progress

`GET /api/users/me` carries `ra_username` and `ra_progression` when the RetroAchievements card is on and
the settings name a player for the viewer (`sources/ra-progress.ts`, `ra-players.ts`): the card's one
username, or the settings page's table of people, by viewer id, which replaces it. Argosy (`RomMAchievementService.kt`) posts
**`/api/users/{id}/ra/refresh`** when it returns to the front, then reads the user again and marks each game's
earned achievements by badge. The refresh asks RetroAchievements for the player's games and the
unlocks since the last one, for at most about 10 seconds; a longer history continues at the next. Another
viewer's id, or no username, is a **404**; RetroAchievements not answering is a **503** and keeps what is held.

## Save sync

Grout v5.4.1 starts every save sync with `POST /api/sync/negotiate` and has no fallback
(`saves/flow.go`, `ResolveSaveSync`). The plan is RomM 5.4.1's (`backend/endpoints/sync/__init__.py`,
`handler/sync/comparison.py`), ported in `hosted/src/intake/sync.ts`:

- Saves pair on **`(rom_id, slot)`**, never on file name; only the newest server save per slot takes
  part. A client save with no slot is archival and is always an `upload`.
- **Equal MD5s are `no_op`**, and the agreement is recorded as the device's sync mark.
- With a sync mark, a side whose hash still equals the mark is unchanged, whatever its timestamp; the
  side that changed is uploaded or downloaded, and both changing is a `conflict`. Without one, the
  newer timestamp wins and a tie with different bytes is a `conflict`.
- A client that still holds an **earlier version** of the slot is offered a `download`, as in RomM 5.5.2
  (`compare_on_channel`), also when another device took the slot back to a version this one once synced.
- A server save the client did not list is a `download`, unless the device already synced that version
  (it deleted it on purpose) and `restore_unlisted` is not set. `rom_ids` and `emulators` narrow the
  plan as in RomM.
- Missing device id: 400; unknown device: 404, unless the id is one the plugin made
  (`dev-` and 32 hex digits): that device is put back, without its name or history, since Grout registers only while it has
  no id and would never sync again. Device with sync off: 400; a malformed save entry: 422
  naming it.

Each negotiation opens a **session**, closed by `POST /api/sync/sessions/{id}/complete` with the
client's counts (`COMPLETED`; completing twice is a 400). A viewer's last 100 sessions are kept, one KV key each. A store too full to record
the session answers 507 with Ether's figures (`kv.usage()`), before anything is written.

**Not implemented**, with RomM's behaviour in its absence: `delete` operations, which need a record
of removed save versions (RomM then plans an `upload`, as this does; Grout 5.4.1 and Argosy both do
nothing on a `delete`); marking a save untracked on a device; conflict notifications over a socket; and play-session
ingest on complete (Grout sends none).

## Play sessions and now playing

Argosy turns both on at 5.4.1 (`supportsPlaySessionIngest`); Grout calls neither. The shapes, status
codes and rules are RomM's (`endpoints/play_sessions.py`, `handler/play_session_handler.py`,
`endpoints/activity.py`), served by `romm/play-sessions.ts` over `intake/play-sessions.ts`.

- **`POST /api/play-sessions`** takes `{device_id, sessions: [{rom_id, save_slot, start_time, end_time,
  duration_ms}]}`, at most 100, and answers 201 with one result per session: `created` with its id,
  `duplicate` (RomM's key: device, game and start time, so a resend is recognised), or `error` for one
  ending more than five minutes ahead. An empty or oversized batch is a 400; a session that ends before
  it starts, a 422. A device that is not registered files the session under no device, and a game the
  catalogue does not hold is kept as no game, as RomM does.
- **`GET /api/play-sessions`** filters by `rom_id`, `device_id`, `start_after` and `end_before` (both on
  the start time), newest first, pages by `limit` (default 50) and `offset`, and ignores `limit` when a
  time filter is set. This is how Argosy totals play time across devices.
- **`POST /api/activity/heartbeat`** `{rom_id, device_id}` says the device is playing the game now, for
  90 seconds; `DELETE ?device_id=` clears it at once. An unregistered device is a 404 worded
  `Device … not found for this user`, the wording Argosy re-registers on. `GET /api/activity` and
  `/api/activity/rom/{id}` list who is playing what.

**Each viewer's own** ([ADR-0085](adr/0085-saves-are-each-viewers-own.md)): sessions are listed and
deleted only by the viewer who uploaded them, and a request with no viewer is a 401. "Now playing" is
listed for every viewer, as RomM lists every user's, each entry under its player's id and name; only
the player clears it. **Stored** one KV key per device of a viewer, the newest 5,000 sessions kept, and
one key per device playing now.
A session upload and a heartbeat move the device's `last_seen` (on every device answer), at most once in
ten minutes, as RomM debounces it. Each game's newest new play also moves its `rom_user` ([Ratings and
status](#ratings-and-status)). **Not done:** RetroAchievements progress (no RetroAchievements link
here); RomM's audit log, which only its own web interface reads; and the activity socket, which an
adapter cannot serve.

## Ratings and status

RomM's `rom_user`: the user's rating and difficulty (0 to 10), completion (0 to 100), status
(`incomplete`, `finished`, `completed_100`, `retired`, `never_playing`), the backlog, "now playing",
hidden and main-version flags, and `last_played`. Served by `romm/rom-user.ts` over
`intake/rom-user.ts`, one KV key per game per viewer who touched it ([ADR-0085](adr/0085-saves-are-each-viewers-own.md):
another viewer sees the game untouched); the rules are RomM's (`update_rom_user`,
`_apply_play_to_rom_user`, read at `f3ea3e498`).

- **Every game carries it**, in the list, the detail and a hash lookup; a game nobody touched answers
  RomM's empty row (ids of -1), as does a game only another viewer touched. Argosy applies it whole on each library sync and detail read, unless a
  change made on the device is still unsent, so it is what carries a rating or status between devices.
- **`PUT /api/roms/{id}/props`** changes only the fields sent (Argosy sends one at a time), a `null`
  status clears it, and `?update_last_played=true` / `?remove_last_played=true` set or clear the time
  (both is a 400). A value out of range is a 422 and an unknown game a 404. `pinned_media` (at most
  100 keys such as `file:12`, kept in order without repeats; `null` restores the default) is kept and
  answered back, though no client here reads it.
- **A finished play** that ended after the last one recorded sets `last_played` to its end, sets
  `now_playing`, and puts an unset or `finished` status back to `incomplete`. An older one, or a
  duplicate, changes nothing.
- **A state upload or replacement** sets `last_played` to now, and nothing else ([Save states](#save-states)).
- **`hidden` is kept and does not hide.** In RomM it takes the game out of the library list unless the
  `statuses` filter asks for hidden games. Argosy keeps a hide on the device and never sends one: it
  sends `hidden: false` only, to clear a flag an older Argosy set. No client here can set it, so
  leaving games out of the paged list for it would change nothing anyone sees.

## Save states

RomM's states (`endpoints/states.py`, `handler/asset_store.py`, read at `f3ea3e498`), served by
`romm/states.ts` over `intake/states.ts`. Argosy uploads a state when the emulator writes one, lists a
game's states before launching it, restores another device's from its `download_path`, and keeps its
own copy of each, so the server is what a second device restores from.

- **`POST /api/states?rom_id=&emulator=`** takes a multipart `stateFile` part and an optional
  `screenshotFile` part; `core` and `device_id` are query parameters too. A state is one per game and
  file name: an upload under a name the game has replaces those bytes and keeps the id. An unknown
  game or device is a 404 and a missing `stateFile` or `rom_id` a 422.
- **`PUT /api/states/{id}`** writes new bytes under the state's own name, whatever the part is called,
  or a new thumbnail alone. New bytes record the writing device as `origin_device_id`, or none when the
  request names none.
- **`GET /api/states`** is a bare list, by `rom_id`, `rom_ids` and `platform_id`; `GET /api/states/{id}`
  is one state, and a 404 there is what makes Argosy upload a lost state again.
- **`download_path`** is RomM's, `/api/states/{id}/content?timestamp=…&name=…`, and answers the bytes
  from the blob cache as a save's content does.
- **The thumbnail** RomM files as a screenshot beside the state is kept with the state: the state's
  `screenshot` (`is_gallery: false`) points at `/api/states/{id}/screenshot`, which is not a RomM route.
  It is not in the gallery, and goes when the state goes.
- **`POST /api/states/delete`** `{"states": [ids]}` answers the ids. An empty list is a 400, and an id
  that names no state fails the whole batch with a 404 before anything is removed, as in RomM.
- Every upload and replacement sets the game's `last_played` to now, as RomM does.
- Not served: `favorite`, `labels`, `visibility` and `file-name`. A state answers RomM's defaults for
  them (`is_favorite: false`, `labels: []`, `is_public: false`).

**Storage and limits** (`intake/states.ts`, [ADR-0051](adr/0051-adopt-ether-v0.3.23.md)). The bytes
and the thumbnail are durable blobs, never evicted, so a state nobody restored for months is still
there; each record is a KV key. `POST /api/states` and `PUT`/`POST /api/states/*` are declared
upload routes (512 MiB): Ether stages the body with its digests and the plugin promotes the staged
files, recording Ether's MD5.

| Limit | Value | Over it |
| --- | --- | --- |
| A state with its thumbnail | Ether's upload limit for the plugin: 64 MiB until the owner raises it, 512 MiB at most. Ether refuses a larger body before the plugin sees it | **413** |
| All states | Three quarters of the plugin's durable quota, which saves share: 768 MiB at Ether's default 1 GiB | **507** |
| How many | 1,000, growing with the quota to 2,000 at most (ADR-0114) | **507** |

What fits at Ether's default 64 MiB: states of 8- to 64-bit consoles, the Game Boy family, the
PlayStation, Dreamcast and PSP. A larger one (some GameCube and Wii states) stays on the device
until the owner raises the plugin's upload limit in Ether. A 507 leaves Argosy's upload queued.
**Measured live** (2026-11-27, Ether v0.3.23): a 3 MiB state with a 30 KB thumbnail stored in 4.9 s,
and both came back byte-identical. On `integration/0324` a 24 MiB state was stored in 0.2 s and
first downloaded in 21.6 s, when a download was still copied through the plugin; served from the
durable ref (ADR-0055) it has not been measured.

## Collections

A viewer's collections live in KV, one record each, filed under user 1 like saves
(`intake/user-collections.ts`). Every answer is RomM's `CollectionSchema` whole, because Argosy's
`RomMCollection` is decoded by Moshi codegen and a missing or `null` non-null field fails the list.

- **Favourites** are the collection with `is_favorite`. Argosy asks `GET ?is_favorite=true`, creates
  "Favorites" with `POST ?is_favorite=true` when there is none, and rewrites the whole rom list with
  `PUT` on every toggle; `updated_at` moves forward on every write, which is how it decides to merge
  again. A second favourites create answers the first, so there is never two.
- `is_favorite` on the list is a filter. RomM 5 ignores it and answers everything, which made Argosy
  import its favourites a second time as an ordinary collection; filtering is what the client asked for.
- `PUT` replaces the roms from `rom_ids` (a JSON array, required, as in RomM) and keeps the name and
  description unless sent. A name another collection has is a 409, as in RomM.
- Bounds: 100 collections, 5,000 rom ids each. A list over the cap is refused with a 422 naming it,
  never truncated. Rom ids are game ids, not checked against the catalogue: Argosy skips ids it
  does not hold.

**Smart collections** are not saved filters, which this adapter has none of, but lists it builds
(`intake/smart-collections.ts`): **Top rated**, the 50 published games across the library with the
highest LaunchBox community rating (drawn from each platform's top 25).
Published games only, so 1G1R holds; regional variants that are one LaunchBox game count once. A
maintenance step builds them in pieces of 500 titles, resumable, and redoes a platform only when its
catalogue build, publish record or LaunchBox data moves; the request reads one KV record and the
viewer's platform list. LaunchBox's stored rating has no vote count, so a little-known game with a few
5.0 votes ranks with a classic.

## Firmware

`GET /api/firmware` lists the BIOS files each platform needs, from RomM's own manifest
(`hosted/data/known_bios_files.json`, embedded at build), with whether each is present. Each file is
fetched from its own address in the retrobios repository when a client asks for it (ADR-0061); a
file that repository holds is reported present (`missing_from_fs: false`), and each platform's rows
are also sent in its `firmware`, with their number in `firmware_count` (Grout offers a platform's BIOS
download only when it is above 0);
`content` answers with the cached blob once its SHA-1 is the manifest's, and 503 with the reason
when it cannot be fetched or does not match. An operator's own BIOS folder is not read: the manifest declares no folder
permission, so the setting was taken off the settings page (`docs/upstream/contract.md`, Folders), and
Ether's folder service would only list and hash it, never hand over its contents.

## Argosy

[Argosy](https://github.com/rommapp/argosy-launcher) **v3.17.0-beta.2** (`3b6447e33`, 2027-01-01: the adoption run passed; the release's own notes say it adds no RomM API, DTO or endpoint and no emulator core (its one `data/remote` change is a Jellyfin sync service, and `RomMConfigForm.kt` only swaps an import); not re-read here; v3.16.2, `0b602e7a6`, read 2026-12-31: under `data/remote/romm/` only the app-update `PUT api/devices/{id}` changed, to send `platform`, `client`, `client_version` and `sync_mode` and no `name` (the plugin merges the body over the stored device, so the name stays), and art slots read the same fields as before; its state upload now skips states a snapshot carries, and snapshots stay off here; v3.16.0, `e6de65fdb`, read 2026-12-30: nothing there changed since v3.15.0, `f4f290205`, which changed nothing there since v3.13.0, `a6bd42b1c`, which changed nothing there since v3.12.0, `e0aa7771a`; what 3.12.0 changed is [below](#argosy-3120); before it the RomM client was unchanged since v3.8.0, `68d5883ed`, re-read 2026-12-18 against v3.6.0-beta.5: its
RomM interface is unchanged; its models add `is_metadata_only`, defaulted; snapshot sync now turns on
whenever the heartbeat has `SAVE_SYNC`; and its Steam pass drops `physical=true`, below. Re-read 2026-12-15 against v3.6.0-beta.1: `data/remote/romm/` is unchanged, and
the only RomM call added is a `GET api/snapshots/{id}` inside snapshot sync, which stays off; re-read
2026-12-11 against v3.0.0-beta.10, `92f9f32`: the RomM calls added since are Steam records for
physical games, music playlist writes and physical-game save channels; nothing it already called
changed shape), read from `app/src/main/kotlin/com/nendo/argosy/data/remote/romm/RomMApi.kt` and the
services that call it. It has not yet been run against the adapter. This section replaces the
2026-11-16 inventory in [archive/romm-api-surface.md](archive/romm-api-surface.md#second-client-argosy).

**How it reads responses.** Retrofit with Moshi codegen and no lenient adapter (`RomMApiFactory`).
A non-null field with no default that is missing, or `null`, throws, and the whole response fails.
Unknown keys are ignored. OkHttp follows the content route's 302 to Ether's media URL on the same
host and keeps `Range`, `If-Range` and `Authorization` on the follow-up request.

**What it gates on.** `SYSTEM.VERSION` from the heartbeat (`RomMCapabilities`). At 5.5.2, as at 5.4.1
(3.12.0 gates nothing above 5.4.0), it turns on negotiate-based save sync, device sync mode, device
pairing, play-session ingest, music, streaming and device installs. Snapshots stay off: 3.12.0 turns
them on whenever the heartbeat has a `SAVE_SYNC` key at all, whatever it holds
(`RomMHeartbeatResponse.snapshotsEnabled`), and then syncs through `api/channels` and `api/snapshots`.
RomM 5.5 sends one; the adapter does not, so saves sync through `sync/negotiate`, whose rules with no
channel are 5.4.1's (`handler/sync/comparison.py` at 5.5.2 adds only channel-aware cases). Cover search stays off, because it needs
`METADATA_SOURCES.STEAMGRIDDB_API_ENABLED`.

<a id="argosy-3120"></a>**What 3.12.0 changed for a server** (`e0aa7771a` against v3.11.0, read 2026-12-27). `RomMApi.kt`,
`PlatformDefinitions.kt`, `RomMSyncFilter.kt` and `ZipExtractor.kt` are the same, so no route, slug or filter moved.

- The library sync asks for 50 games a page, with 5 s before each, while a game runs, and 100 otherwise
  (`LibrarySyncPace`), so its offsets are not multiples of 100.
- A state is read (`GET api/states/{id}`) before it is updated: a later `updated_at` than the last upload's answer
  means another device changed it, and 3.12.0 uploads a new state instead. A 404 also uploads a new one.
- Saves and states are kept for each file of a game. Without snapshots only the main file's are sent
  (`olderEndpointsCarry`); another file's stay on the device. A game here lists one file, so its saves sync as before.
- `CD 1`, `Disk 1 of 2` and `Disc A` count as disc numbers too (`DiscNames`), read from the files a game lists. A set
  here lists its ZIP alone, so none becomes a folder of discs.

**Signing in.** The server address is the adapter's base, `http://<Ether host>:<Ether port>/romm`
(Retrofit resolves `api/…` against it). At 5.5.2 Argosy starts device pairing by itself: it shows
Ether's six-character code, polls every five seconds, and is handed an Ether token once a signed-in
person approves the code at `/ether/me` or on Connect apps. The fallback, "use a pairing code", takes
exactly 8 characters, the length the adapter asks Ether's one-time codes to have
(`pairingCodeLength`). Before either, and at every connect, Argosy asks the heartbeat with no token,
which Ether relays as a public path. Argosy has no username and password sign-in.

### Routes

Blocking means that without the route, Argosy cannot connect, sync the library, download or sync
saves. Degrades means Argosy logs the failure and carries on.

| Route | What Argosy does with it | Here | Effect if not served |
| --- | --- | --- | --- |
| `GET api/heartbeat` | Liveness, version gate, feature flags; asked with no token first | Served, also uncredentialed (a public path) | Blocking |
| `POST api/auth/device/init`, `/token` | Default sign-in at 5.0+; stores the token's `device_id` as its registration | Served as pairing paths; the device is registered on its first signed-in request ([ADR-0026](adr/0026-argosy-compatibility.md)) | Blocking |
| `POST api/client-tokens/exchange` | Pairing-code sign-in; reads `raw_token`, `id` | Served as a pairing path; Ether's codes for the adapter are 8 characters, Argosy's length | Fallback sign-in |
| `GET api/users/me` | Verifies the token on every connect; `id`, `username`, `enabled`, `role` required | Served | Blocking ("Sign in again") |
| `GET api/permissions/me` | Hidden sets; without them it never deletes a title | Served | Degrades (no deletions) |
| `GET api/platforms` | First step of every sync | Served | Blocking |
| `GET api/platforms/{id}` | Syncing one platform; importing a game whose platform is new | Served | Degrades (those two fail) |
| `GET api/platforms/identifiers` | Platform count | Served | Degrades |
| `GET api/roms` | Paged by `platform_ids`, `limit` 100, `offset`, `with_files=true`; the delta pass adds `updated_after`. **Library sync takes every image from here**, not from the detail: screenshots (`launchbox_metadata.images` of a `Screenshot` type, else `merged_screenshots`), backgrounds (`Fanart - Background`), logos, 3D boxes (`ss_metadata.box3d_path`, `launchbox_metadata.box3d_path`), and with **Cache 3D Box Art** the box back and spine (`ss_metadata.box2d_back_path`, `box2d_side_path`) | Served; `updated_after` lists the platforms imported or published after it ([ADR-0074](adr/0074-a-game-changes-when-its-platform-does.md)); `order_by` is not read, the order is stable. Images come from LaunchBox, through the platform's media map ([Payload](#payload)) | Blocking |
| `GET api/roms/identifiers` | The delete list | Served | Degrades (no deletions) |
| `GET api/roms/{id}` | Download planning, single-game refresh | Served | Blocking for downloads |
| `GET api/roms/{id}/content/{name}` | Download a game: its one file, or a set by `fs_name` or `<fs_name>.zip` | Served (302); `file_ids` naming an update or DLC picks it | Blocking |
| `GET api/roms/{fileId}/files/content/{name}` | A listed file by its id: a set's ZIP, and single extra files | Served (302) | Blocking for sets |
| `GET api/firmware/{id}/content/{name}` | BIOS download, for files listed in a platform's `firmware` | Fetched from the retrobios repository when asked for, served when its SHA-1 matches (ADR-0061) | Degrades (no BIOS from the server) |
| `POST api/devices`, `PUT api/devices/{id}` | Registers or updates its device on connect | Served | Degrades (no save sync) |
| `POST api/sync/negotiate`, `POST api/sync/sessions/{id}/complete` | Save sync on launch and exit; complete reads `{session: {…}}` | Served | Blocking for save sync |
| `GET api/saves` (`rom_id`, `platform_id`, `device_id`) | Server saves for a game or platform; a bare list | Served | Blocking for save sync |
| `GET api/saves/{id}`, `POST api/saves` (multipart, `device_id`, `slot`), `GET api/saves/{id}/content`, `POST api/saves/{id}/downloaded` | Read, upload, download and confirm one save | Served; content is the bytes. The upload is multipart ([#645](https://github.com/braedonsaunders/ether/issues/645)) | Blocking for save sync |
| `POST api/saves/delete` | Clearing a slot | Served | Degrades |
| `PUT api/saves/{id}` | Declared, never called | Served (multipart) | None |
| `GET api/states?rom_id=`, `GET api/states/{id}`, `POST api/states` (multipart), `PUT api/states/{id}`, `POST api/states/delete`; a state's `download_path` and its screenshot's | Save-state sync | Served ([Save states](#save-states)); a state is as large as Ether's upload limit for the plugin allows, and all states stop at 768 MiB of the 1 GiB saves share ([ADR-0056](adr/0056-one-pool-for-saves-and-states.md)) | Degrades (a refused state stays on the device) |
| `GET|POST api/collections` (`is_favorite`), `PUT|DELETE api/collections/{id}` | Favourites both ways, and user collections | Served; writes are multipart | Degrades |
| `GET api/collections/smart` | Smart shelves (`RomMAutoCollection`: name, description, rom ids) | Served: top rated per platform and overall, `[]` until maintenance has built them | Degrades |
| `GET api/collections/virtual?type=collection` | Series shelves | Served: each platform's franchise series | Works |
| `PUT api/roms/{id}/props` | Rating, difficulty, completion, status, unhiding | Served ([Ratings and status](#ratings-and-status)) | Degrades (kept on the device) |
| `POST|GET api/play-sessions`, `DELETE api/play-sessions/{id}`, `POST|DELETE api/activity/heartbeat`, `GET api/activity` | Play time and "now playing" | Served | Degrades |
| `POST api/devices/{id}/installs/claim` | Remote installs pushed from the server | Served: always `[]`, nothing is ever queued | Works (nothing to claim) |
| `PUT api/devices/{id}/installs/{id}` | Reporting a remote install's progress | Not served | Never reached: no install is ever claimed |
| `GET ws/socket.io/` (socket.io, `/devices` namespace, WebSocket transport only) | Nudges that a remote install was queued (`RomMDeviceSocket`) | Cannot be served: an Ether adapter cannot accept a WebSocket; answers 404 | Degrades (retries about once a minute; see Known gaps) |
| `GET api/roms/{id}/files/{fileId}/progress` | Reading progress for documents | Not served | Degrades |
| `POST api/screenshots?rom_id=` (multipart `screenshotFile`), `GET api/screenshots/{id}/content`; `user_screenshots`, `all_user_screenshots` on `GET api/roms/{id}` | Upload Screenshots (5.0+) and the game page's gallery, which keeps `is_gallery` shots | Served ([Screenshots](#screenshots)); at most 32 MiB each and 128 MiB in all | Degrades (uploads stay queued) |
| `GET api/roms?metadata_providers=steam` (3.6.0-beta.5 also sent `physical=true`) | Steam pass, every library sync: keeps the items without a file, then those with a Steam id | Served as an empty page: no game here has a Steam id, and none lacks files | Degrades (without the filter it paged the whole library, 1,073 requests at 107,243 games) |
| `GET api/roms/by-metadata-provider?steam_id=`, `POST api/roms/physical`, `PUT api/roms/{id}` (`steam_id`) | Binds a Steam game on the device to a physical record (3.6), only on a server with a `win` platform | Lookup answers 404; the rest not served | Not called: no `win` platform |
| `api/music/*`, `api/streaming/*` | Music, cloud streaming | Not served | Degrades |
| `POST api/users/{id}/ra/refresh` | RetroAchievements progress | Served ([RetroAchievements progress](#retroachievements-progress)) | Degrades |
| `api/snapshots`, `api/channels`, `GET api/search/cover` | Snapshot sync and cover search | Not served | Not called: both are off |

### Known gaps

- **The device socket retries for as long as Argosy runs.** At RomM 5.4.0 or later
  (`supportsDeviceInstall`) and with **Settings → Storage → Allow Remote Installs** on (the default),
  `PushInstallCoordinator` opens a socket.io connection, WebSocket transport only, to
  `<base>/ws/socket.io/?EIO=4&transport=websocket` on the `/devices` namespace, authenticated with the
  token. It carries only `install:queued` nudges; installs are read from `installs/claim`, which Argosy
  also drains on start and on every return to the foreground. Ether's adapter cannot answer a
  WebSocket upgrade ([contract](upstream/contract.md#frontend-adapter)), so each attempt gets this
  plugin's 404, OkHttp reports a failed handshake, and Argosy logs `RomMDeviceSocket: connect error,
  retrying: … websocket error`. socket.io-client 2.1.1 retries with no attempt limit, at 1, 2, 4, 8,
  16 and 32 s (±50 %), then every 60 s, while the app process lives (foreground or background);
  it stops only on a `CONNECT_ERROR` of `unauthorized` or `disabled`, which needs an open socket.
  **Nothing real is lost**: the plugin queues no remote installs, so there is nothing to nudge, and
  save sync, library sync and downloads do not use the socket. The cost is one small request a
  minute and a log line. Reporting a version below 5.4.0 would stop it, but Grout's Match RomM
  update channel picks the Grout release keyed by the exact reported version (`update/updater.go`),
  so it would offer a different Grout, and the version would no longer be the one the surface is
  verified against; it stays at RomM's release. Turning off Allow
  Remote Installs on the device closes the socket. A fix needs Ether: draft
  [47](upstream/47-adapter-websocket.md).
- **Grout's update check finds no release for RomM 5.5.2.** Its default channel, Match RomM, looks up
  the reported version in `grout.romm.app/versions.json` (`update/updater.go`), which on 2026-12-18
  lists Grout releases up to RomM 5.4.1, so the check reports "no Grout release found matching RomM
  version 5.5.2", as it does against RomM 5.5.2 itself. Nothing else in Grout v5.4.1.0 reads the
  version beyond device pairing (major 5 or later). It clears when Grout publishes a 5.5 release.
- **The changes pass sees a platform's changes, not a game's** ([ADR-0074](adr/0074-a-game-changes-when-its-platform-does.md)).
  `updated_after` lists every game of a platform imported or published after it. A rating or status
  set on another device, art or descriptions found later, and a Rule that shows a game again do not
  move the time; Argosy picks them up at its next full pass, at most 14 days later.
- **Argosy never shows a game's updates or DLC** ([ADR-0042](adr/0042-updates-and-dlc-as-extras.md), amended
  2026-12-23). It asks for a game with more than one file as a ZIP the server builds, which the plugin
  does not. Grout lists them.
- **`platform.firmware` carries each platform's BIOS rows** (0.59.7). Argosy learns a platform's BIOS
  files only from that field (`syncPlatformMetadata`) and drops every row marked `missing_from_fs`
  (`BiosRepository.reconcilePlatformFirmware`), so a file is offered when the retrobios
  repository holds it (ADR-0061), with nothing to download first. The owner's device fetched some
  on 2026-11-29, before the pack was replaced; not yet seen since.
