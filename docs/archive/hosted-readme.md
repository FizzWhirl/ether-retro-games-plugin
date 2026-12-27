# The hosted build

> **Archived 2026-11-19.** This was `hosted/README.md`; kept for its measurements (digest coverage,
> set-index yield, archive formats per platform, inline-size distribution). Its route table, test count
> and version pin are out of date. The current reference is [docs/README.md](../README.md).

A TypeScript implementation of the RomM adapter, for Ether's hosted runtime. It is
no longer a skeleton: it ingests from the pinned sources, converts Hasheous dumps,
verifies what it downloads, publishes items into Ether's store, refreshes itself on a
schedule, and resolves playback to bytes it has proved.

Everything here is designed against the **v0.3.11** contract, released 2026-11-15
at tag `cd93361`. It will not run on the released v0.3.10, by choice: the data
services it depends on
are what made the design possible at all, and keeping a second path for the old
runtime is how two implementations of "get the bytes" start to drift. The plan it
implements is [docs/hosted-plan.md](hosted-plan.md); the verified shapes
are
in [docs/upstream/contract.md](../upstream/contract.md#v0311-at-the-tag-re-read-after-release).

## Running it

```sh
node --test 'test/**/*.test.ts'   # 313 tests, no dependencies, no network
node src/dev-server.ts --port 8787
curl -s localhost:8787/api/platforms
```

Node 22.6+ runs the TypeScript directly by stripping types, so there is no build
step and no runtime dependency. `npm install` is only for the typechecker:

```sh
npm ci && npm run typecheck
```

`src/dev-server.ts` exists so `tools/grout-validation` can drive the hosted build
over a socket the same way it drives `scripts/serve_adapter.py`. It is not the
runtime: under Ether the module's `handle()` is called directly and no server
exists — and Ether compiles and bundles the entry itself
(`internal/plugins/wasm/compile.go`: esbuild, `Bundle`, `FormatIIFE`, `Target
ES2020`), which is why `manifest.json` names `src/plugin.ts` and why `tsconfig.json`
targets ES2020 rather than the ES2022 Node allows. The host downlevels syntax; it
polyfills no runtime APIs.

## The RomM surface

| Route | Behaviour |
|---|---|
| `GET /api/heartbeat` | Reports `5.4.1`, which is what turns device auth on in Grout |
| `GET /api/config` | `PLATFORMS_BINDING` |
| `POST /api/client-tokens/exchange` | A placeholder token and the scopes it claims |
| `POST /api/auth/device/init`, `/token` | Immediate approval; scopes echo what the client asked for |
| `GET /api/users/me` | A fixed viewer |
| `GET /api/platforms` | Stable ids, curated names, per-platform counts |
| `GET /api/roms` | Paged, filtered by platform, honest `total` |
| `GET /api/roms/{id}` | One item, including the multi-file shape |
| `GET /api/roms/by-hash` | SHA-1 identity, CRC32 corroborated by size |
| `GET /api/roms/{id}/content/{file}` | A redirect to Ether's media URL |
| `GET /api/saves`, `POST /api/saves` | Save files over KV, with a budget and a documented size limit |
| `GET /api/saves/summary` | Slots per game, which a client asks before it syncs |
| `GET /api/saves/{id}`, `/{id}/content`, `/{id}/download` | Metadata and bytes |
| `DELETE /api/saves/{id}` | Remove a save |
| `POST /api/saves/{id}/downloaded` | A device reports it has this save, which fills `device_syncs` |
| `GET/POST /api/devices` | Paired devices, idempotent on `(name, platform)` |
| `GET/DELETE /api/devices/{id}` | One device |

Not implemented, deliberately: firmware. It needs the BIOS manifest verified the same
way a ROM is, which is a catalogue job rather than an adapter one.

**Two storage limits worth knowing before touching saves.** Everything lives in one
50 MiB KV quota, and saves claim 32 MiB of it: that is ~2,600 SNES saves or ~195 PS1
saves, leaving the packed index roughly 18 MiB. And a save's bytes travel base64, so a
save costs 4/3 its file size on the wire — which is why the limit is 4 MiB and why an
8 MB PS2 memory card is refused. Refusing is recoverable; accepting then failing to
return it is not, because the client has deleted its local copy by then.

## The plugin surface

Everything here is a route Ether calls, not one we invented.

| Route | Who calls it | What it does |
|---|---|---|
| `POST /ether/job/build-catalogue` | Owner action, as a continuation job | One platform per call: ingest, publish, carry the done list |
| `POST /ether/job/index-collections` | Owner action, as a continuation job | One platform per call: read the trusted sets' file lists, no downloads |
| `POST /ether/job/prefetch` | Owner action, as a continuation job | One item per call: download, verify, remember by digest |
| `POST /ether/sync` | `ether.schedule`, every 24 h | One HEAD per source; re-ingest and re-publish only what moved |
| `POST /ether/v1/kinds/platform/resolve` | Ether, on playback | Cached blob → the provider's published digest → inline verification under 32 MiB → a member inside the provider's ZIP → a refusal that says why |
| `GET /ether/v1/setup/catalogue/test` | The setup step in the manifest | Reports whether anything is ingested; does not build |
| `GET /ether/health` | Ether | Liveness |

The split between the two kinds of background route is not stylistic. `runOnce` posts
a scheduled route **directly**, so a scheduled call cannot be a continuation job and
has neither progress nor cancellation. `/ether/sync` therefore does bounded work per
tick; the two `/ether/job/*` routes are what an owner drives and watches.

## What the host provides, and what we ask for

| Service | Used for |
|---|---|
| `kv` | the packed index, ingest progress, publish records, prefetch fingerprints |
| `http.fetchToCache` | downloading a source or a candidate, with `crc32`/`md5`/`sha1` from one host-side pass |
| `cache.read` | 1 MiB ranged reads of a cached blob |
| `archive.list` / `archive.open` | a Hasheous dump's members, read without holding the archive |
| `kinds.upsert` / `kinds.delete` | the items the console browses |
| `frontend.streamURL` | the media redirect |

`runtime.limits` is declared, not inherited: **the heap stays 32 MiB unless a
manifest asks for more**, whatever the owner's ceiling says. We ask for 384 MiB, two
hours, and archive ceilings below the owner defaults — a request the owner reviews at
install, not a demand.

`manifest.json` is **generated** by `scripts/emit_manifest.py` from the repository's
own manifest, so the library, fields, adapter and setup step cannot differ between
runtimes. Only the runtime block, the schedule and the network allowlist differ, and
a test fails if the generated file is stale.

## Two costs worth knowing before changing anything

**`archive.open` re-validates the whole central directory on every call.** It is
`O(members)` per read, and a Hasheous dump is one member per call, so conversion is
roughly quadratic in member count. Measured at 426 members in 0.24 s here, but a
15k-member PS2 dump is minutes, not seconds. Filed as an observation upstream; not
worth designing around for a one-off ingest.

**Verification by published digest, and how far it actually reaches.** archive.org
publishes `sha1`/`md5`/`crc32` per file in `/metadata/{identifier}`, so a candidate can
be verified without downloading anything — which is the only way a 4 GB disc image
resolves inside a 30 s viewer budget. Measured over two samples: **12.5%** of titles
sampled mid-catalogue and **1 of 14** well-known titles matched. The misses are mostly
genuine — archive.org often holds a different dump (a hack, another revision) or only a
ZIPped copy, which this plugin excludes because it cannot verify inside one without
downloading. So the digest path is nearly free and enables streaming when it hits, but
it is **not** a substitute for prefetch.

**Match on the digest, not the name.** A MAME softlist calls a file `sns-xx-0.u1` and
an archive.org item calls the same bytes `<game> (USA).sfc`; matching names found
nothing at all in a live sample. The digest settles identity on its own, so the query
only has to find candidates — and `/metadata` is scanned for *any* file whose published
digest matches, preferring one whose name agrees so a client saves under the expected
name.

**Region tokens in the query cost every result.** `title:(<game> USA)` returns
**0** on live archive.org where `title:(<game>)` returns 4, for an item titled
"<game> (U) [h2C]". The query is built from the qualifier-free title for exactly
that reason.

**A set member is unreachable by search — measured, not assumed.** A No-Intro set is
indexed under *its own* name ("<maker> - <console> No-Intro <date>"),
not the names of the thousand games inside it, so searching for a game title can never
return the set that holds it. Over 26 sampled SNES titles: **1 resolved by search, 12
resolved only through the set index, 13 by neither.** That is why the index exists and
why it is not redundant with searching.

**The index costs nothing to build and the skip census is its useful output.** It is a
search plus one `/metadata` per set, no downloads, because a set names its per-game
archives after the games. Format coverage is the limit and it varies wildly:

| platform | zip | 7z | rar |
|---|---|---|---|
| Super Nintendo | 13,533 | 94 | 3,988 |
| NES | 13,482 | 2 | 8,507 |
| Nintendo 64 | 1,869 | 7 | 1,038 |
| Mega Drive | 12 | 2,801 | 2,577 |
| Game Boy | 4 | 1,892 | 5 |

`archive.open` reads ZIP only, so the index is worth building for the ZIP-majority
platforms and pointless for Game Boy and Mega Drive until a 7z member can be read. The
job reports the unreadable count per platform rather than quietly indexing a table of
things it cannot open.

**A platform label is not a unique key.** `title:("Game Boy")` matches the *Game Boy
Advance* set — 3,555 archives of the wrong console instead of 4 of the right one. The
set query excludes sibling platform names, and `"Genesis"` contains `"nes"`, so the
test for that is a word boundary rather than a substring.

**A ZIP's contents are not published, so a wrapper costs a download.** archive.org's
`/metadata` lists the archive and *its* digest, never the members. So verifying a
wrapped file means fetching the archive — which works for the No-Intro collections
that ship one game per `.zip` (measured: 11 KiB and 324 KiB medians, 100% under the
inline limit) and does not work for a whole-set archive. Only `.zip` is inspected,
because `archive.open` is ZIP-only; 31 of 42 wrappers measured are ZIP.

**The 32 MiB inline limit is measured, not chosen.** Over 22,125 records from seven
real MAME hash lists, a cartridge ROM is served inline 93.7% of the time at 8 MiB,
99.9% at 32 MiB and 100% at 64 MiB. N64 is the outlier that made 8 MiB wrong: only
25.1% of its ROMs fit. Disc images are 400 MB–8 GB and can never be inline, which is
what prefetch exists for.

**A Deflate range read inflates from the start of the member every time.** Reading a
34 MiB member in 1 MiB chunks inflates about 600 MiB in total. Fine for a JSON dump,
wrong for a disc image, which is why members are read whole rather than streamed.

## Layout

```
src/plugin.ts           the Ether entry point, and every route above
src/host.ts             the host surface; interfaces only, so the guest can import it
src/library.ts          the plugin id and the cache key derived from it
src/packed.ts           the packed index format: 28 B SHA-1 entries, 12 B CRC32
src/catalogue.ts        what exists, and how a hash finds it
src/romm/               the RomM payload and route handlers
src/sources/blob.ts     reading a source through the host, not the guest
src/sources/dat.ts      the streaming DAT parser (Logiqx and clrmamepro)
src/sources/hasheous.ts the dump converter, with parity against providers/hasheous.py
src/sources/ingest.ts   one platform per call, atomic, resumable
src/sources/store.ts    the packed index over KV
src/sources/refresh.ts  freshness by ETag, and the fingerprint record
src/sources/verify.ts   download, compare, serve the cached blob
src/intake/items.ts     building kind items
src/intake/publish.ts   batched publish, and removals from what we published
src/intake/resolve.ts   playback resolution inside the viewer budget
src/intake/saves.ts     save files over KV: budget, hash, upsert semantics
src/intake/devices.ts   paired devices, and which saves each has synced
src/romm/saves.ts       the RomM save endpoints
src/page.ts             the owner's page in Ether's ViewSpec dialect
src/providers/archiveorg.ts  candidate discovery
src/testing/memory-host.ts   an in-memory Ether that really digests and inflates
scripts/emit_pinned.py       generates sources/pinned.ts from dat-sources.json
scripts/emit_community.py    generates sources/community.ts from the r-Roms megathread
scripts/hasheous_parity.ts   compares our converter with the reference one
test/                        742 tests: routes, ingest, verification, publishing, resolve
```

`manifest.json` is hand-maintained and checked by `scripts/check_manifest.py` at the repository
root; there is no emitter for it. `emit_pinned.py` and `emit_community.py` **own** their outputs —
editing the generated `.ts` by hand is overwritten on the next run, which happened once and cost an
afternoon.

## Probes: measuring instead of asserting

Every one of these talks to the real network and prints what it found, because a bug in this
plugin has twice looked exactly like a correct zero.

| Script | Answers |
| --- | --- |
| `ingest_probe.ts <slug>` | does one pinned source ingest, through the guest's data envelope, and how fast |
| `romm_probe.ts <slug> <title>` | ingest → `/api/roms` search → `/api/roms/{id}` → content, the way a client walks it |
| `search_download_probe.ts <title> <slug>` | resolve through the real provider, download, and recompute the digest |
| `minerva_probe.ts <slug> <title>` | a minerva set really hands `pattern: "release"` plus a btih magnet and a member file to Ether's debrid |
| `coverage_probe.ts --community` | how many r-Roms sets answer, and how many of their files the index can keep |
| `index_probe.ts`, `collection_probe.ts` | whether a collection index beats a title search, and by how much |
| `throughput_probe.ts`, `live_check.ts` | budget headroom, and a live sanity pass over the routes |

`probe_host.ts` is the host they share: real `fetch`, guest-shaped `cache`/`archive` (a
`{bodyBase64, size}` answer, not a `Uint8Array`), and a real KV map. That combination is what makes
them honest — Node supplies the first and not the second, and Ether is the other way round.

`src/dev-server.ts --live <slug>` serves one of those real catalogues over HTTP, which is how
`scripts/validate_client.py` is run against more than a two-game fixture:

```
node src/dev-server.ts --port 8791 --live genesis
python3 ../scripts/validate_client.py --base http://127.0.0.1:8791
```

`testing/memory-host.ts` sits outside the guest's import graph on purpose: it needs
`node:crypto` and `node:zlib` to fake a host that hashes and inflates, and the guest
has neither.

## Three decisions worth knowing

**The packed format is shared with Python.** `src/packed.ts` must read exactly what
`scripts/probe_hosted_index.py` writes, or the measured byte counts in
[docs/hosted-runtime.md](hosted-runtime.md) describe a format nobody stores.
`test/format.test.ts` compares base64 output against `test/golden/packed.json`,
generated by `hosted/scripts/pack_golden.py`. Change the format and both sides fail
together, which is the point.

**The Hasheous converter is shared with Python too, and checked against it.** Four
rules (one signature source per dump, dedupe by identity, disambiguate same-named
games, normalise the region) were each a bug once. `scripts/hasheous_parity.ts` runs
both implementations over a real dump and compares record counts, game counts and the
whole sorted hash list.

**Content is a redirect, not bytes.** A hosted plugin should not return the bytes:
Ether mints a scoped, ticketed URL for the item and serves it, keeping bytes out of
the plugin entirely. Grout follows redirects and requires a final 200. Once a
download has been verified, the redirect is to a `blobRef` Ether already holds, so
the client's fetch is a cache hit rather than a second download.

## What is not here

- **The owner's button.** The two jobs exist and are tested, but the console entry
  point is a `pages` contribution plus a ViewSpec, and the ViewSpec dialect has not
  been verified. Declaring one on a guess is how a plugin fails to load, so it is
  absent rather than plausible.
- **One provider.** archive.org direct downloads. No debrid, no usenet, no archive
  extraction — so the wrapper-only third of archive.org lookups stays unresolvable,
  exactly as [docs/archive-search.md](archive-search.md) measured.
- **Saves, devices, firmware.** Planned, not built.
