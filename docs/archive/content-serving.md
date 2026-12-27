# Serving content

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

`GET /api/roms/{id}/content/{filename}` is the endpoint that decides whether this project keeps its promise. Everything before it is browsing; this is where a wrong byte could reach a player.

## Verify before serve, and what it costs

Hashing needs every byte. A viewer wants the first byte now. The two pull in opposite directions, and there are three ways to resolve that:

| Approach | Cost | Why not |
|---|---|---|
| **Download, verify, then serve** | First play waits for the download | **Chosen** |
| Stream and verify as it goes | Starts fast | Corrupt or wrong bytes reach the player before the mismatch is known. Failing *after* serving is not failing. |
| Trust the provider's published checksum | Instant | That is a *declared* match. It decides what to fetch; it may never decide what to keep. |

So the fetch is a download into a content-addressed cache keyed by the DAT SHA-1, and the cache is what gets served. A verified file is fetched once; later requests are local reads with range support.

The honest downsides:

- **First-play latency** is a full download. For a 2 MB NES ROM that is nothing; for a 700 MB disc image it is not.
- **Disk budget.** The cache is a directory the operator can see, prune and back up. There is no eviction policy yet — a ceiling of 1 GiB per file is enforced, not a total.
- **Disc-based systems** will not be pleasant until some form of streaming-with-late-verification exists. That is a deliberate debt, recorded below.

## The round trip

```
Grout GET /api/roms/{id}/content/{filename}
  -> record from the DAT index                 (what the bytes must be)
  -> cache hit on sha1?                        -> serve
  -> providers.search(title, platform)         (cheap, no content)
  -> describe candidate -> match_file          (declared evidence only)
  -> no direct file? match_member              (an archive + the member in it)
  -> download to staging
  -> hash once, compare to the DAT record
  -> verified: move into cache by sha1, serve
  -> not verified: delete staging, answer 503
```

A `container` resolution inserts two steps between the download and the hash:

```
  -> download the archive to staging
  -> list its members, choose one        (extract.select_member, never a guess)
  -> extract it to a second staging file
  -> hash that file, compare to the DAT record
  -> delete the archive staging whatever happened
```

The archive never reaches the client and its checksum is never compared with the
record: the member is the content, and the member is what gets verified, cached and
served.

`providers/resolution.py` owns the selection rules, `providers/content.py` owns fetch-verify-cache, and `providers/identity.py` owns the decision — the same decision used for local files, so the two paths cannot drift.

## Selection rules

A provider file is chosen by, strongest first:

1. A published SHA-1, MD5 or CRC32 that **agrees** with the DAT record.
2. Size agreement **plus** name resemblance.
3. Being the only ROM the candidate offers.

Two things it refuses:

- **A disagreeing published checksum rejects the file outright.** A provider attesting a different SHA-1 is describing a different file, and a size that happens to match must not rescue it.
- **A tie on size and name is not broken.** Guessing which of two equally plausible files is the right one is how the second track of the wrong disc gets served.

Archives are excluded here: a wrapper's checksum is the wrapper's, and member selection is a separate decision that must not be smuggled in.

## Extraction is the fallback, not a shortcut

`match_file` runs first and returns nothing for a wrapper-only candidate. `match_member`
then answers a different question — *which archive on this candidate, and which member
inside it* — and applies the same refusal to guess:

| Decision | Rule |
|---|---|
| Which archive | The one whose stem matches the DAT rom name. A tie is refused |
| Which member | Exact name, then a tag-insensitive stem, then the only member. Two candidates is a refusal |
| Whether it is right | The extracted bytes hash to the DAT record. Nothing else counts |

30 sampled game lookups split 19 directly servable, 9 wrapper-only, 2 absent. The 9
exist on the item in no other form, so no query change reaches them; extraction
does. The cost is the archive download, which is why the archive is chosen by name
*before* anything is fetched.

Measured on 13 real genesis DAT records whose archive is in a wrapper-only set:
**12 verified byte-for-byte, 1 refused by the hash** because the set held only a
different regional revision. Extraction changes how the bytes arrive; it changes
nothing about what is accepted.

ZIP needs nothing. 7z, RAR, tar and gzip need `bsdtar` or `7z` on `PATH`, and
`providers.extract.capabilities()` says which are available rather than failing
silently. A missing backend leaves the candidate unresolved with a stated reason —
it is never a reason to accept the archive's own checksum.

## Items, not records

The index is one row per ROM; a client browses games, and a game may be several
discs. `providers/catalogue.py` is that join, and it fixes three things that
were wrong at the record level:

- **Grouping.** A three-disc set is one game with three parts, not three games a
  viewer has to guess between.
- **Stable ids.** RomM addresses a game by integer, and a SQLite row id changes on
  every re-ingest — which orphans anything a client remembered across a DAT
  refresh. The id is derived from the platform and the normalised game name, so
  two DAT revisions that agree about a game agree about its id.
- **`fs_name`.** Grout unpacks a set into a directory named after it, so the value
  has to be stable between the listing and the download.

Items are derived, never stored. The index stays the single source of truth, and
a group is only ever as current as the DAT behind it.

## Failure behaviour

| Situation | Answer | Why not something else |
|---|---|---|
| No DAT ingested | `404` | Nothing is known to exist ([ADR-0004](../adr/0004-catalogue-universe-and-availability.md)) |
| Unknown rom id | `404` | The id does not exist |
| No provider file matches, nothing cached | `503` | The item exists and is identified; it cannot be supplied. A `404` would say the game does not exist |
| Bytes do not match the DAT | `503` | Same: known item, unsupplied. Also never cached |
| The member inside an archive does not match the DAT | `503` | The archive was intact; its contents were not this game |
| No reader for the archive's format | `503` | A missing backend is a reason the file is unverified, not a reason to accept it |
| A split container with several volumes | `503` | Joining split archives is not implemented, and half a file is not a file |
| File above the 1 GiB ceiling | `413` | Refused before a download starts |
| Malformed id | `400` | A client bug |

These follow [errors.md](errors.md): never `409`, never `429` on a data path, and never a status the client interprets as something other than failure.

## The adapter body ceiling

Binary bodies **are** supported — Ether's Python dispatch passes whatever the
adapter returns straight through, and the tunnel base64-encodes it. But a
frontend-adapter response larger than **10 MiB** is refused with
`502` and the message *"Frontend adapter response is larger than 10 MiB; serve
media through Ether stream URLs"* (`maxFrontendBody` in
`internal/plugins/adapters/kindresolver.go`, and the same check in the TypeScript
SDK's `dispatchKinds`).

So this endpoint sits at 8 MiB — under the cap, with headroom for the headers and
for the base64 inflation a tunnel frame adds — and above it answers `503` naming
the stream path rather than letting Ether produce a gateway error.

Two consequences worth knowing:

- **The limit is on the bytes returned, not the file size.** A `Range` request
  for a slice of a large file still works; a whole-file request for one does not.
- **Large-ROM platforms need the stream path.** NES, SNES and Game Boy files fit.
  DS, PSP, GameCube and every disc system do not, which is the strongest argument
  for wiring the kind resolver sooner rather than later.

## What is not done

- **The Ether-native path.** Inside Ether, a frontend adapter should embed an Ether stream ticket (`StreamURL`) and let Ether relay bytes, with resolution happening in the kind resolver's `resolve`. That is the architecture of record; serving bytes directly from the adapter is what makes a Grout run work *today*. They converge when the kind resolver is wired.
- **Streaming with late verification**, for files big enough that download-then-serve is unacceptable.
- **Cache eviction**, and any accounting of total bytes held.
- **Multi-file sets.** A merged or split archive needs member selection and the ZIP assembly in [multi-file.md](multi-file.md); this endpoint serves one file.
- **Split containers.** An archive published as several volumes is refused rather than joined.
- **Extraction for a whole set.** One member is read per request. Extracting every member of a 2,000-file archive to answer one game would trade a few hundred kilobytes for gigabytes.
- **Multi-file sets exercised end to end against real data.** Grouping, the
  `has_multiple_files` flag, the assembled ZIP and its root playlist all work and
  are tested, but no real DAT ingested so far contains a multi-part game, so the
  path has only run on synthetic parts.

## Related

- [providers.md](providers.md) — the contract the round trip walks.
- [dat.md](dat.md) — the record every byte is compared to.
- [errors.md](errors.md) — why these status codes and not the obvious ones.
- [multi-file.md](multi-file.md) — what single-file serving defers.
