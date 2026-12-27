# ADR-0051: Adopt Ether v0.3.23: saves and states in durable storage, and the owner's debrid policy

- **Status:** Accepted; superseded as the pin, and in decision 3, by [ADR-0052](0052-follow-integration-0324.md)
- **Date:** 2026-11-27
- **Supersedes:** [ADR-0048](0048-follow-integration-0323.md) as the pin (v0.3.23 is the release of `integration/0323`)
- **Amends:** [ADR-0047](0047-every-indexer-on-every-platform.md) (torrents offered cached-only), the
  save and state storage in `docs/romm-api.md`
- **Related:** [ether#856](https://github.com/braedonsaunders/ether/issues/856),
  [ether#853](https://github.com/braedonsaunders/ether/issues/853), `docs/upstream/contract.md`
  ("In the pin since v0.3.23")

## Context

v0.3.23 (`3ec8d0e88`, 2026-11-27) is `integration/0323` plus 14 commits. Two of them answer what this
plugin asked:

- **#856.** An adapter request body was capped at 1 MiB, so a save or state larger than that could not
  be uploaded, and the plugin kept saves and states in KV, 50 MiB shared with the catalogue's index, so
  saves were held to 32 MiB and states to 12 MiB. v0.3.23 stages a declared upload route's body on disk
  (`uploadPaths`, up to 64 MiB) and adds a durable blob namespace (`permissions.storage: "durable"`,
  1 GiB, never evicted).
- **#853.** A resolver could not see the owner's "Cached torrents only" setting, so ADR-0047 offered an
  indexer's torrent only when the debrid already held it, and a `pending` reply dropped its sources.
  v0.3.23 answers the policy (`sources.resolve({kind: "debrid"})`) and tries `sources` sent beside
  `pending` first.

## Decision

1. **Pin to v0.3.23** at `3ec8d0e88`; the contract is re-read for what changed and the manifest
   schema re-vendored.
2. **Saves and states are durable blobs; KV keeps only their records** (`intake/durable.ts`,
   `intake/saves.ts`, `intake/states.ts`). The manifest declares `/api/saves`, `/api/saves/*`,
   `/api/states` and `/api/states/*` as upload routes of 13 MiB. A staged upload is read into the
   request as the same multipart parts the routes already parse, each file keeping its staged ref, and
   the store promotes that ref rather than writing the bytes again. A download is served from a copy in
   the library cache under the same SHA-256, made only when it is missing, because an adapter reply
   cannot serve a durable ref. A durable ref is deleted only when no save, state or thumbnail names it,
   since identical bytes share one. Records move to `save:v2` and `state:v2`; the v1 records are not
   read (no backward compatibility, `AGENTS.md`).
3. **The limit is the hash.** The plugin still reads each upload to compute RomM's MD5 `content_hash`,
   which sync negotiation compares, inside the adapter's 30 s. QuickJS hashes slowly, so `md5.ts` is
   unrolled and reads words through an `Int32Array`. **Measured live**: a staged save took 3.5 s a MiB
   before, 1.4 s after (1.8 s at 1 MiB, 5.6 s at 4 MiB, 11.2 s at 8 MiB). So a save, or a state with its
   thumbnail, is at most **12 MiB** (about 17 s). Saves may take 384 MiB of the namespace and states
   512 MiB, at most 1,000 states.
4. **Uncached torrents when the owner allows them** (`providers/indexers.ts`). With the debrid on and
   "Cached torrents only" off, a torrent the debrid does not hold, but whose `.torrent` lists the
   catalogue's exact file and which someone seeds, is offered with `cachedOnly: false`, after every
   ready copy, so Ether has the debrid fetch it only when nothing ready played. Anything but a clear
   policy answer is taken as cached-only.
5. **`pending` beside the sources only when every source is a torrent** (`routes/kinds.ts`). Ether
   starts the pending job only when every source failed as a torrent the debrid may not fetch; any
   other failure, a Usenet one among them, would end the play with archive.org's copy unprepared. So a
   reply that holds a Usenet copy stays sources alone, as ADR-0047 had it.

## Consequences

- **Measured live, 2026-11-27, on the test instance:** the three saves on it were exported, the plugin
  updated (the owner confirmed the new storage permission) and the saves re-uploaded through the new
  route, keeping their ids, hashes and device marks. A 3 MiB state with a thumbnail was stored in 4.9 s
  and both came back byte-identical; the bulk delete, a JSON body staged on an upload route, removed it
  and its two blobs; a 14 MiB save got Ether's 413 at the door.
- A GameCube or PS2 save state is often over 12 MiB and stays on the device. A host-side hash of a
  staged blob would lift that; asked in [ether#870](https://github.com/braedonsaunders/ether/issues/870).
- The first download of a large save or state copies it into the library cache (3.5 s for 4 MiB,
  measured); later downloads are instant until the cache evicts the copy.
- The v1 save and state records stay in KV, unread, until deleted.
- Not seen live: an uncached torrent fetched by the debrid, and a mixed `sources`/`pending` reply. Both
  are covered by tests (`test/indexers.test.ts`, `test/pending-resolve.test.ts`).
