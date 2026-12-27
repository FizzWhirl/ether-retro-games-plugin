# ADR-0026: Serve Argosy as a second client: file ids, device pairing and save bytes

- **Status:** Accepted
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0025; renumber this one if it lands second.
- **Related:** [romm-api.md](../romm-api.md#argosy), `hosted/src/romm/payload.ts` (`romFileId`),
  `hosted/src/romm/routes.ts` (`deviceInit`, `deviceToken`, `fileContent`), `hosted/src/romm/saves.ts`,
  [ADR-0001](0001-adapter-authentication-strategy.md)

## Context

[Argosy](https://github.com/rommapp/argosy-launcher) v3.0.0-beta.10 (tag commit `92f9f32`,
2026-11-20) is RomM's Android launcher. It had never been run against this adapter. Reading its
source showed four faults that stop it outright, not edge cases:

1. **Its models are Moshi codegen with no lenient adapter** (`RomMApiFactory`: `Moshi.Builder().build()`),
   so a missing non-null key throws and fails the whole response. `RomMRomFile` declares `id`, `rom_id`,
   `file_name`, `file_path`, `file_size_bytes` and `full_path` non-null; the payload had three of them.
   Every `/api/roms` page failed to decode, so a library sync imported nothing.
2. **File ids were per-game indexes** (0, 1, 2…). Argosy keys its `game_files` rows by `rommFileId`
   and reuses a row found by that id, so every game's file 0 was one row moving between games. It also
   downloads each disc of a folder set by file id, through `GET /api/roms/{fileId}/files/content/{name}`,
   which did not exist.
3. **Device pairing answered a fixed `device_id` that named no device.** RomM 5.4.1 makes device pairing
   Argosy's default sign-in. Argosy stores the token's `device_id` as its registration and does not
   register again while its version is unchanged (`finalizeDeviceAuth`, `registerDeviceIfNeeded`), so
   every save negotiation was a 404 "unknown device".
4. **Saves came back in shapes no client reads.** `GET /api/saves` answered `{items, total}`, while
   RomM returns a bare list (`get_saves -> list[SaveSchema]`). Grout's `decodeSaveList` refuses anything
   but a top-level array, and Argosy decodes `List<RomMSave>`. `GET /api/saves/{id}/content` answered a
   JSON document with base64 data, while RomM answers a `FileResponse`. Both clients write that body
   to disk as the save file.

## Decision

- **A file's id is `romFileId(gameId, index)`, the game id plus the index, kept in the positive 31-bit
  range.** It has to be unique across the library for Argosy, lead back to its game for the per-file
  route, and stay below 2^31 because Grout decodes it into a Go `int`, which is 32 bits on its `386` build.
  A single-file game's file has the game's own id, which `assignIds` already makes unique. The per-file
  route finds a set by subtracting each index up to 255 (`fileOwnerCandidates`), and accepts the
  match only if the file there has the requested name.
- **Device pairing registers the device at `init`** from the name, platform, client and version
  Argosy sends, and carries its id in the device code (`ether-device:<id>`). The token answers that
  id. A code naming a device that no longer exists answers RFC 8628's `expired_token`, which Argosy
  handles by starting the flow again. Approval is still immediate, as [ADR-0001](0001-adapter-authentication-strategy.md)
  requires under `none_lan`, so registering at `init` happens at the same moment as approval. A body with
  no name gets the old fixed code, so existing callers are unchanged.
- **The save list is a bare array**, filtered by `rom_id`, `rom_ids`, `emulator` and now
  `platform_id`. It is not paged unless `limit` is sent, as in RomM.
- **Save content is the bytes, served as a cached blob.** The route stores the save in the plugin's
  blob cache (`BlobStore.put`, content-addressed, so a repeat stores nothing new) and answers
  `blob: {libraryKey, ref}`. Ether streams the blob with Range support
  ([contract](../upstream/contract.md#frontend-adapter)). A host without a cache gets the old JSON
  document, because that is all it can carry.

## Consequences

- **File ids can collide, rarely.** A set's file at index *i* has id `gameId + i`, which can equal
  another game's id. That happens about once per ten thousand extra files. The per-file route still
  serves the right file, because the name must match. In Argosy the two files then share one
  `game_files` row, which can drop a disc row from one game; that disc then falls back to a
  `getRom` download. Removing the collision entirely would need ids allocated and stored per file, a
  KV record per set that nothing else needs.
- Grout's file ids change from 0, 1, 2… to the new ids. This adapter ignored `file_ids` before, so
  nothing Grout sent depended on the old values. It now honours a `file_ids` naming exactly one file.
- Changing the save list to a bare array reverses an earlier decision. That decision rested on a
  belief about RomM that RomM's own source contradicts. Clients that read the envelope never existed.
- A save download is now a cache write. Saves are at most 4 MiB, so it does not go through the
  large-write guard (`intake/keep.ts`).
- `download_path` stays root-relative (`/api/saves/{id}/content`), as RomM's is. Grout joins it to its
  base URL, which works under `/romm`. Argosy resolves it with Retrofit's `@Url`, against the host
  root, which drops `/romm`. Argosy's main save download uses the device endpoint instead
  (`downloadSaveContentWithDevice`, relative to the base), so only its save-slot cache and channel
  downloads are affected, and they fail the same way against a real RomM behind a path prefix.
