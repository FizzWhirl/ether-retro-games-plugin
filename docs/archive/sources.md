# Content sources

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Two different things are called a "source", and keeping them apart is what stops the plugin from becoming a catalogue of the web:

- **Ether's built-in sources** — indexers, debrid accounts, Usenet providers, and folder grants. The host already runs these; a plugin reaches them through host services rather than by talking to anyone directly.
- **Plugin providers** — units the plugin loads itself, one of which ships here (a general archive). See [providers.md](providers.md).

**v1 scope:** plugin providers plus Ether's built-in indexer/debrid surface. Local files are documented below but **deferred**, for a reason found in the source rather than by preference.

## What Ether's built-in surface offers — verified

Checked against Ether `v0.3.9` source and rechecked at `v0.3.10` (`16053c6`), not just the docs:

| Built-in | How a content kind reaches it | Notes |
|---|---|---|
| **Indexers** | `permissions.sources: "search"` → `ResolveSources(kind: "indexer_search")` | Requires the `kind_resolver` capability. The query must be non-empty. |
| **Debrid check** | `ResolveSources(kind: "debrid_check")` with info hashes | Returns `cached` per hash. |
| **Debrid acquire** | `ResolveSources(kind: "debrid_acquire")` | Requires the `sources` grant level `acquire`, not `search`. |
| **Folder grant** | `permissions.folders: "read"` → `FoldersList` / `FoldersStat` | **Hosted plugins only.** See below. |

`sources` has three levels — `none`, `search`, `acquire` — and `debrid_acquire` needs the highest. Our manifest currently declares neither, so **every one of these paths is closed until `permissions.sources: "search"` is added**.

### `indexer_search` is title-only

This is the finding that matters most for ROMs. The host builds its search as:

```go
r.indexer.Search(ctx, core.SearchRequest{Title: strings.TrimSpace(q.Query)})
```

Only `Title` is passed — no year, no categories, no media type. So a plugin asking Ether's indexers for a ROM is issuing a **plain title search across the operator's configured indexers** and getting back whatever matches: `{infoHash, magnet, nzbUrl, fileIndex, title, size, seeders, cached}`.

Two consequences:

- There is **no media-type filter** blocking a content kind. The path is open, gated only by capability and permission.
- Release naming is whatever the operator's indexers produce. Parsing it for platform/region/revision is the plugin's problem, and title-only search makes it noisier than the media path, which passes season/episode/year.

### Debrid cache policy is the owner's setting

`Debrid.CachedOnly` is an Ether setting, and its value is part of the resolver's cache key — toggling it invalidates cached search results. That makes it the single source of truth for whether an uncached torrent may be acquired.

The plugin's obligation is therefore narrower than an earlier draft of this design assumed: **report observed cache status honestly, and never present `unknown` as `cached`.** Do not implement a second gate that can drift from the owner's choice.

## Local files — deferred, and why

The strongest source in principle is the one involving no provider at all: an operator points the plugin at a collection they already own.

### The runtime constraint

`FoldersList` and `FoldersStat` are **hosted-runtime only** — the remote host client refuses them outright:

```
folders.list is for hosted plugins; sidecar plugins read their local fileRoot directly
```

Going hosted is not the answer *today*, and this is the finding that defers local files: **the folder API never returns file contents.** It returns entries with name, size and mtime, and nothing more. A plugin that cannot read bytes **cannot hash**, so it cannot run a DAT check — which makes a hosted local-file scanner an unverifiable library.

Be precise about what is missing, though: **serving** a local file already works. A stream response may carry `ether.file` naming a path inside a grant, and Ether serves those bytes itself after `validateLocalFile` re-resolves both root and target and `openGrantedLocalFile` opens through the granted descriptor. The gaps are narrower — no host service returns a digest, `ether.file` is `hosted`-only, and a kind resolver has no `file` playable-source pattern. See [ADR-0003](../adr/0003-runtime-remote-sidecar.md) and the [upstream requests](../upstream/README.md).

Both gaps **shipped in Ether v0.3.10**, and neither changes this design: the digest service needs `folders: read` and an owner-picked root, and the `file` pattern is checked and opened by `openGrantedLocalFile`, which refuses any non-hosted runtime. A sidecar cannot use either — the SDK answers "requires the hosted runtime" for every folder-hash call. Their verified shapes are in [the upstream contract](upstream-contract-history.md#01--foldershash); the 256 MiB synchronous ceiling stands, and uncapped background jobs exist, so the only open question is whether a hosted rewrite is worth losing this runtime.

Since this plugin is a remote Python sidecar, the only route that can verify is a **path the operator mounts into the sidecar**, hashed directly. That costs the owner's folder picker and host-side path confinement: the container mount becomes the boundary.

A size-only tier is deliberately *not* offered as verification: `FoldersStat` gives exact byte size and a DAT gives exact byte size, which is a real signal, but it is a weaker claim than a hash and this project does not blur those two tiers.

That also means `permissions.folders: "read"` was inert while local files were absent — it granted a capability this runtime cannot exercise — so it has been removed from the manifest.

### Verified limits, for when it is built

- **`FolderEntry` carries `name`, `path`, `dir`, `size`, `mtime`.** So a scan *can* skip re-hashing unchanged files by comparing size and mtime — the open question about this is answered.
- **`FoldersList` reads at most 1,000 entries** (`ReadDir(1000)` then stops) and **silently truncates** beyond that. The `local-folders` example throws when it sees exactly 1,000 because it cannot distinguish a full directory from a truncated one. Any scan must do the same or it will miss files.
- **Scan depth is the plugin's choice**, not a host cap: the example stops at ten levels by its own logic.
- **Path confinement is host-enforced** when the grant API is used: paths are cleaned and prefix-checked, the root is opened with `os.OpenRoot`, and symlinks are followed only when their target stays inside the grant.

### Verification on ingest

A local file is not trusted because it is local. The scan hashes each file and compares it to a trusted DAT before marking an item playable. Name-only matches stay **unverified**.

## The community set catalogue — generated, and why it exists

Searching archive.org for a *set* is not the same as finding one. `ArchiveOrgProvider.setUrl`
runs an advancedsearch for the platform label and takes **ten rows**, chosen by archive.org's
own ranking. Two consequences, both measured:

- a known-good set that does not rank in the top ten is invisible;
- a platform where a curated list names more than ten sets cannot be fully covered by the
  search at all — 3DS names six archive.org items, Xbox thirty-four, PlayStation 3 seventy.

So the shipped list of known-good sets is **generated and committed**, the same way the DAT
source table (`sources/pinned.ts`) and the BIOS manifest (`sources/bios_manifest.ts`) are:
`scripts/emit_community.py` reads the r-Roms megathread, maps each set onto a slug from
`sources/platforms.ts`, and writes `sources/community.ts` with the source commit in its
header. `hosted/test/community.test.ts` regenerates it and fails if it is stale.

**What was taken, and what was not.** The megathread is GPL-3.0 software; only public URLs
and the set names that label them are reproduced. That is a list of facts, and the emitted
header says so explicitly, with the repository and commit, so the provenance needs no
archaeology later.

**What it holds**, at the commit this was generated from: 310 sets across 41 platforms —
233 archive.org items and 77 minerva-archive.org collections. A further 192 links name
something this build cannot address, and they are **counted rather than dropped**:
69 Xbox 360 sets and 10 PS Vita sets (no slug in the platform table), 16 minerva mirrors of
individual archive.org uploads (not a browseable collection), 94 franchise-page links that
name a game rather than a set, and 3 BIOS packs.

**How it is used.** The archive.org index build reads the community's identifiers for a
platform first — `discoverSets` in `providers/collections.ts` — and keeps the label search
for platforms the list does not name, and for platforms so thin that the search still has
something to add (fewer than its own ten rows). A build that runs out of budget reports the
sets it deferred and leaves the platform unfinished, so the next call retries rather than
silently recording a half-indexed console. The minerva provider defaults to the catalogue's
collections; an operator descriptor still wins outright, including an empty one.

**Measured coverage** (`node scripts/coverage_probe.ts --community --all`), over the whole
catalogue rather than a sample:

| | archive.org | minerva |
|---|---|---|
| sets reachable | 225 / 233 | 73 / 77 |
| files listed | 201,816 | 177,694 rows |
| files the index would keep | 92,385 (46%) | — |
| unreadable by format | 158 (`7z` and `rar` are readable since Ether v0.3.12, #502) | — |
| access-restricted | 120 of 225 | — |
| no magnet | — | 0 |

The 46% was measured while `archive.open` read ZIP and nothing else, so a set that ships `.7z`
members contributed to the file count and to nothing else — the encrypted 3DS sets being the
clearest case, at 0 of 1,353 files readable. **Ether v0.3.12 added 7z and RAR (#502)**, so that
figure is now stale and should be re-measured over the full catalogue rather than the 40-set
sample, where unreadable dropped from 4,037 to 158.

Twelve sets are unreachable, in three kinds, and all twelve are reported rather than pruned:

- **8 archive.org items are dark** — HTTP 200 with `is_dark` set and no files
  (`rvz-gc-{usa,europe,asia}-example`, `PS3_EXAMPLE_PART_7`, `PS3_NOINTRO_EXAMPLE_8`, `PSP-DLC-example`,
  `chd_segacd_example`, `ExampleCubeSet`). archive.org has taken them down; the list still names them.
- **3 minerva collections answer 404** — `No-Intro/Atari - 2600`, `- 5200`, `- 7800`.
- **1 is a typo in the source** — `Redump/Sony - PlayStation PorTable`, where the real
  collection (`… Portable`) is already in the catalogue for `psp`.

A 404 is a fact about the host today, not a decision this repository should make silently,
so they stay in the list until someone confirms what replaced them.

## Precedence

For v1:

1. **Verified provider results** — the bundled archive and any operator-added provider, once the checksum matches the DAT.
2. **Ether's built-in candidates** — indexer/debrid results, subject to the owner's cache setting and the same verification.

Two optional providers answer *after* both, because neither can be verified: `minerva` (a set listing answered as a torrent member selector) and then `magnet_list` (a bare magnet). Minerva goes first of the two because it names the member inside its torrent where a magnet-list release names none. Both stream through the operator's own debrid, so a failure looks the same as an unconfigured debrid account rather than as a bug — see [providers.md](providers.md#minerva-a-set-listing-whose-torrent-is-the-delivery-mechanism).

When local files arrive they belong **first**: offline, already owned, no rate limit, no provider relationship. Precedence is about cost and risk, and it is applied before scoring rather than as a score bonus.

## Permissions this implies

| Permission | Needed for | Status |
|---|---|---|
| `network` | Plugin providers that make HTTP calls | declared (bundled archive) |
| `catalog: "read"` | Matching against catalogue titles | declared |
| `sources: "search"` | `ResolveSources` — indexers, debrid check | **not declared** |
| `sources: "acquire"` | Opening debrid content | not needed for v1 |
| `folders: "read"` | Local scanning | **removed** — the granted-folder API cannot read bytes, so a hosted scanner cannot verify, and a sidecar cannot use it at all ([ADR-0003](../adr/0003-runtime-remote-sidecar.md)) |

## Open questions

- What release naming do game-carrying indexers actually use, and can it be parsed without inventing a scheme of our own? Title-only search makes this the main source of noise. The taxonomy is a second problem: it has no retro console category at all — see [debrid-usenet.md](debrid-usenet.md).
- Does `debrid_check` accept bare info hashes for candidates that came from anywhere, or only those the indexer returned? It reads like bare hashes, but this was not exercised.
- Is a mounted path acceptable to operators as the local-library story, given it trades the folder picker and host confinement for the ability to verify? Both services that would restore the picker shipped in v0.3.10 and are hosted-only ([upstream contract](upstream-contract-history.md)), so this is now about whether a hosted rewrite is worth losing this runtime, not about waiting.

## Further reading

- [providers.md](providers.md) — the provider contract and the bundled general provider.
- [debrid-usenet.md](debrid-usenet.md) — what the `ResolveSources` surface can and cannot tell us, and why the plugin never calls a debrid vendor directly.
- [ADR-0003](../adr/0003-runtime-remote-sidecar.md) — why the plugin is a remote sidecar.
- [dat.md](dat.md) — the identity store every source is verified against.
- [provider-landscape.md](provider-landscape.md) — how comparable tools handle sources.
- [matching.md](matching.md) — scoring and verification.

## Measured: a minerva set really does hand a magnet to debrid

The r-Roms minerva sets are the community catalogue's torrent-backed half. The promise is that a
game from one reaches the viewer as an Ether **debrid** request (`pattern: "release"`), not as a
download this plugin performs — so the payload shape is the product, and a magnet assembled from
the wrong field is still a plausible-looking string.

`hosted/scripts/minerva_probe.ts` checks it against the live site, using the same generated
catalogue the plugin ships:

```
$ node scripts/minerva_probe.ts gb "<Game Boy game> (World)"
gb: 1 set(s)
  No-Intro/Nintendo - Game Boy/
release sources: 1
  reason: 1 minerva release source(s); these are streamed from a torrent by Ether's debrid and
          are NOT verified against the catalogue
  release  file:<Game Boy game> (World) (Rev 1).zip
           magnet:magnet:?xt=urn:btih:<infohash>…

$ node scripts/minerva_probe.ts genesis "<Genesis game> (USA)"
  release  file:<Genesis game> (USA, Europe).zip
           magnet:magnet:?xt=urn:btih:<infohash>…
PASS: all source(s) are `pattern: "release"` with a btih magnet and a member file.
```

Three things that makes checkable, and all three hold:

- `pattern` is `release`, which is the marker Ether routes to `debrid.Acquire`. Anything else would
  be served by this plugin instead.
- `release.magnet` is a `urn:btih` magnet for the **set**, and `release.file` selects the member
  inside it. Ether puts both on the resolution, so it knows what to add and what to hand back.
- The reason sentence says the bytes are **not verified against the catalogue**. A torrent cannot
  be verified before it is fetched, and claiming otherwise would be the more comfortable lie.

Reachability of the set is measured separately by `coverage_probe.ts --community`: 76 of 76
minerva paths answer, 0 without a magnet ([known-issues](known-issues.md)).
