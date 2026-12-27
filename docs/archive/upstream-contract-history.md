# The upstream contract: what Ether gives us, and what it does not

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

**Two pins, both released. v0.3.11 is now the current pin.**

**Pin 1 — `v0.3.10`, tag commit `16053c6`, verified 2026-11-14.** Read from the
source at that tag, not from the release notes. It replaces the
`assumed-contract.md` that stood here while the release was pending. Still
supported: v0.3.10 shipped 2026-11-14, so operators will be on it.

**Pin 2 — `v0.3.11`, tag commit `cd93361`, released 2026-11-15, verified
2026-11-15 at the tag.** Previously read at PR
[#482](https://github.com/braedonsaunders/ether/pull/482) head `ac57706` while it
was unreleased; **the tag was cut at a different commit (`cd93361`), so every
claim below was re-read at the tag rather than assumed to carry over.** The
re-read found one claim that did not carry over and two that did — see
[v0.3.11 at the tag](#v0311-at-the-tag-re-read-after-release).

Six requests filed against v0.3.9 are closed and shipped in Pin 1. Six filed
against v0.3.10 on 2026-11-14 are answered in Pin 2. What follows is each one's
verified shape, where it differs from what we had assumed, and what it changes
here.

Rules for this file:

1. **Verified means read in the source at the pinned commit**, with the file named.
2. **Anything unverified says so**, in the last section. It must not be presented
   as available in the README, the wizard copy or an error message.
3. **A new assumption is recorded here before code depends on it**, citing the
   issue it waits on.
4. **A difference between the promise and the release is a plan change**, not a
   workaround. Two are recorded below, and both changed what we will build.
5. **A released fix is available only on its release.** v0.3.10 shipped a day
   before v0.3.11, so a Pin 2 behaviour still needs a fallback on v0.3.10 even
   though nothing is "unreleased" any more. Where a behaviour is gated, the gate
   is named.

## Status

| # | Request | State | Changes for us |
|---|---|---|---|
| [01](#01--foldershash) | `folders.hash` | **shipped**, and extended | none today: hosted-only |
| [02](#02--file-playable-source) | `file` playable source | **shipped** | none today: hosted-only |
| [03](#03--library-rules-on-plugin-libraries) | Rules on plugin libraries | **shipped** | deletes planned filter UI, but for four fields only |
| [04](#04--envelope-keys-as-facets) | `year`/`released`/`rating` facets | **shipped** | applied: manifest and checker updated |
| [05](#05--declared-unavailable-items) | per-item `unavailable` | **shipped** | **policy reversed**: we will not use it yet |
| [06](#06--manifest-schema) | schema covers content kinds | **shipped** | applied: vendored, our manifest validates clean |
| [07](#07--the-built-in-source-surface-as-a-plugin-sees-it) | `ResolveSources` as a plugin sees it | **verified, not a request** | providers stay the byte source; no `sources` permission, no `release` source |

Pin 2, all **released in v0.3.11** (`cd93361`) — see [v0.3.11](#v0311--the-six-later-requests-verified-in-the-release-branch):

| # | Request | State | Changes for us |
|---|---|---|---|
| [08](#08--fetch-to-cache-and-ranged-reads-gh-474) | fetch to cache, ranged reads | **answered in full** | verification without guest bytes; the decisive objection is gone |
| [10](#10--archive-read-in-the-host-gh-477) | archive member read | **answered in full** | a 34 MiB DAT becomes readable; no reassembly |
| [07](#07--jobs-that-span-calls-gh-475) | jobs spanning calls | **answered**, plus an unfiled `ether.schedule` | ingest becomes minutes, not days — with a trigger caveat |
| [09](#09--declared-runtime-limits-gh-476) | declared limits | **answered**, generous | declare `memoryBytes` or the heap stays 32 MiB |
| [11](#11--source-query-fields-gh-478) | `category`, `fileIndex` | **answered** | `category: "console"` scopes a ROM search |
| [12](#12--release-for-non-video-gh-479) | `release` for non-video | **answered** | ROMs can use `ResolveSources` at all |
| — | `blobRef` playable source | **verified, never filed** | verify-then-serve needs no second download |

## 01 — `folders.hash`

**Verified** in `internal/plugins/host.go`, `internal/plugins/hash_jobs.go`,
`sdk/go/host.go`, `docs/plugin-kinds.md`.

- `folders.hash(root, path)` returns `{size, modTime, crc32, md5, sha1}`.
  `modTime` is Unix seconds; digests are lowercase hex, CRC32 IEEE 8 digits,
  MD5 32, SHA1 40. Requires `folders: read` and a live grant; refuses traversal,
  symlink escapes and non-regular files; all three digests in one pass.
- **The synchronous call still caps at 256 MiB**, exactly as promised.
- **Beyond the promise:** `hashStart(root, path)` starts a background job and
  returns `{id, state, bytes}`; `hashPoll(id)` reports progress and terminal state
  (`running`/`done`/`canceled`/`error`); `hashCancel(id)` requests cancellation.
  **Jobs have no size ceiling.** One job per plugin, two per process, 24-hour
  deadline, yields 2 ms per 1 MiB, rechecks grants every chunk, and aborts without
  caching if the file changes.
- Digests are cached host-side, keyed by plugin, resolved path, size and
  nanosecond mtime; unchanged files reuse the cached value. Rows are removed on
  uninstall.
- **Still hosted-only.** `sdk/go/host.go` returns "folders.hash requires the
  hosted runtime" from all four calls, and `sdk/python/README.md` states that
  sidecars cannot call them.

**What this means:** the 256 MiB complaint we filed is answered — jobs removed the
ceiling, which is the variant we asked for. It changes nothing here, because this
plugin is a remote sidecar and cannot call the service at all. The revisit
condition in [ADR-0003](../adr/0003-runtime-remote-sidecar.md) is now one
question: is a hosted rewrite worth losing `providers/` and DAT streaming? The
size argument is no longer part of it.

## 02 — `file` playable source

**Verified** in `internal/plugins/adapters/kindresolver.go`,
`internal/plugins/adapters/streams.go`, `docs/plugin-kinds.md`.

- A resolver may return `{"pattern":"file","path":"/picked/library/Game.nds"}`.
  It is validated at resolve time and again at open time by
  `validateLocalFile` / `openGrantedLocalFile`; it requires `folders: read` and a
  non-revoked grant.
- **Hosted only:** those functions require `RuntimeKind() == "hosted"`, and the
  docs say plainly that "remote/sidecar resolvers cannot serve host files with
  this pattern".

**What this means:** unchanged. Our resolver returns provider URLs, never paths.
Local files stay on a mounted path the sidecar hashes itself.

## 03 — Library rules on plugin libraries

**Verified** in `web/src/pages/libraries/LibraryPage.tsx`,
`web/src/pages/libraries/browser/LibraryVisibility.tsx`,
`internal/experience/plugin_libraries.go`.

- The **Rules tab is unconditional** for every library source, including
  `plugin`: the same ordered show/hide rules, `all`/`any`, fallback,
  discovery-only hides and live preview as any other library.
- **The field vocabulary is narrower than "our whole filter UI story".** The
  editor's fixed list is genre, keyword, studio, country, language,
  contentRating, year, rating, votes, popularity and runtime. For a plugin
  library it is filtered to `year`, `rating`, plus **declared indexed fields whose
  key matches an alias**:

  | Offered | Alias keys accepted |
  |---|---|
  | Genre | `genre`, `genres`, `tags`, `tag` |
  | Country | `country`, `countries` |
  | Language | `language` |
  | Studio | `studio`, `studios` |
  | Keyword | `keyword`, `keywords` |
  | Runtime | `runtime`, `duration`, `length` |
  | Votes, Popularity | the same key |

  `contentRating` is never offered for plugin items, and **`released` is not
  offered in the editor** even though it is a legal facet.
- Enforcement is host-side, through the same `PageExclusions` /
  `viewerBrowseFilter` path plugin browse already uses.
- **Correction to what we assumed:** the upstream comment said owners could hide
  unavailable items "with a library rule". They cannot. No rule field can test the
  `unavailable` flag; the offered set is the list above.

**What this means for us:** of our declared fields, `genre` and `language` are
recognised; **`region`, `platformSlug`, `format` and `size` are not**. So:

- Owner-level filtering is free for **year, rating, genre and language**.
- Platform, region and format stay in **ingest settings** and browse facets,
  because the rules editor cannot reach them.
- If owner-side region filtering turns out to matter, the cheap fix is to declare
  the field under a recognised key: renaming `region` to `country` would be
  offered today. It is recorded as an open question in [filters.md](filters.md),
  not decided here.

### Facet values are ordered by count, not alphabetically (verified at v0.3.14)

`GET /ether/api/libraries/{id}/facets/{field}` answers **most common first**:
`internal/pluginitems/browse.go` builds it with

```sql
... GROUP BY f.v_text ORDER BY cnt DESC, f.v_text ASC LIMIT ?
```

The name is only a tiebreak. Measured on our own library, the Region facet reads
`Japan (681), Europe (623), World (433), USA (391), Taiwan (115), unknown (88), …` — nothing like
alphabetical, because that is a ranking by how many games carry each value.

**A plugin cannot change this.** Ordering is decided inside the host's query, there is no
per-field `order`/`sort` on a kind declaration, and the console renders what the endpoint returns.
A plugin that wants an alphabetical list has to publish its own page rather than use the library
facets, which trades a working filter for a sorted one.

Two consequences worth keeping:

- The list is also **capped** (`limit` defaults to 200, maximum 500), so a platform with more than
  200 distinct values in a field silently shows a truncated facet. Not a problem for our six
  fields, but it is the same query.
- **The values are ours to keep clean.** `unknown` appearing in that list was our doing, not the
  host's: Hasheous publishes `Country: Unknown` for unattributed records and we passed it through.
  A facet value an operator cannot act on reads like a library defect. See `items.ts`, which now
  drops it.

## 04 — Envelope keys as facets

**Verified** in `internal/plugins/manifest_kinds.go`:

```go
for j, f := range k.Browse.Facets {
    if f == "year" || f == "released" || f == "rating" {
        continue
    }
    // ... otherwise: must name a declared, indexed field
}
```

Exactly those three bypass the declared-and-indexed rule; other envelope keys stay
refused. Values are read from the item store's own columns.

**What this means:** `year` and `rating` are now in `browse.facets`, and
`scripts/check_manifest.py` accepts the three keys. We still do not declare
`releaseYear` / `userRating` duplicate fields — that workaround is withdrawn.
`released` is legal but unused: our items do not publish a release timestamp to
the item store.

## 05 — Declared-unavailable items

**Verified** in `internal/core/kinditem.go`, `internal/pluginitems/limits.go`,
`internal/plugins/adapters/kindcatalog.go`,
`internal/plugins/adapters/kindresolver.go`, `docs/plugin-kinds.md`.

- Shape `{"code": "...", "detail": "..."}`. `code` must be non-empty and at most
  128 bytes; `detail` is optional and at most 2000.
- The item **stays visible** in browse and counts, reports `playable: false`, and
  the reason appears where Ether shows its own not-playable reasons.
- **It reaches frontend adapters:** `PluginItemView.Unavailable` and
  `kindcatalog.go` both carry it, and `frontend.ItemDetail` has an `Unavailable`
  field. A RomM adapter can therefore see it — though RomM's own API has no field
  to put it in.
- **Never played:** `OpenKind` returns `ErrNotAvailable`; the playable-leaf walk
  refuses a parent declared unavailable and skips a child that is.
- The next upsert without the field clears it, even at the same etag. Clearing a
  reason does not make a non-playable level playable.

**What this means — and this is a reversal.** [ADR-0004](../adr/0004-catalogue-universe-and-availability.md)
chose default-hide for titles we know exist and cannot serve. Declaring them
`unavailable` puts them back in the library as visible, unplayable entries.
Combined with the finding above — no library rule can hide them — that hands an
owner a list of dead entries with no control over it, which is the exact failure
the gate exists to prevent.

So **we keep omitting unservable titles and do not emit `unavailable` yet.** The
gate split in ADR-0004 is real, but the host half is unusable for us until either
a rule can test the flag or Ether offers a hide switch. Revisit when it does.

## 06 — Manifest schema

**Verified by running it:** `schemas/plugin-manifest.v1.json` at `v0.3.10`
validates this repository's `manifest.json` with **zero errors**, and the promised
drift test exists at `internal/plugins/studio/manifest_schema_test.go`.

The schema now owns: identifier format, version, `kind` (including `content`), the
capability vocabulary and which kinds may declare each one, and every declared
object's shape, including the field type enum.

It still does **not** own, because no schema can: which levels exist and whether
one is playable, key formats, envelope shadowing, `facets` naming an indexed
field, the sort list, `searchFields` typing, `liveSearch` needing a provider,
adapter and setup cross-references, and the style rules for user-facing text.

**What we did:** vendored the schema, added a validation pass to
`scripts/check_manifest.py`, and removed the structural checks it duplicated. The
script keeps only the cross-field remainder. CI installs `jsonschema` and fails
when it is missing rather than skipping half the check.

## 07 — The built-in source surface, as a plugin sees it

Not a shipped request: this is the shape `ResolveSources` and the indexer layer
actually have, verified at `16053c6` because [11](../upstream/11-source-query-fields-ignored.md)
and [12](../upstream/12-release-source-non-video.md) depend on it.

- **Ether ships the Cardigann engine and no definitions.** `internal/cardigann`
  parses the Prowlarr/Jackett YAML format; owners install definitions through
  `Service.Install` (stored in the DB, not on disk). A site therefore needs no
  Ether change to be added. A probe definition for Internet Archive ran through
  Ether's own `Runner` against the live service: 45–50 releases for each of four
  game titles, 296–654 ms, `response.type: json` with dotted-path rows and
  `infohash` read from IA's `btih` field.
- **A definition is torrent or usenet, nothing else.** `Definition.Protocol` is
  `"usenet"` or treated as torrent; `toFound` builds `ProtocolTorrent` for
  everything else. There is no DDL/HTTP protocol. `core.ProtocolHTTP` releases
  originate only with Stremio add-ons, Xtream VOD, Plex's HTTP handler and plugin
  kind streams.
- **Torrent file selection is video-only.** `debrid.ChooseFile` accepts a file
  only if its extension is in `videoExts` (`.mkv .mp4 .m4v .avi .mov .ts .m2ts
  .webm .wmv .mpg .mpeg`), otherwise `errNoVideo`. Measured on four live IA items
  returned by a game query: `files=5, videos=0`.
- **`FetchNZB` refuses torrents.** `internal/newznab/client.go` returns "it
  streams through a debrid provider", so usenet is the only alternative route and
  a torrent has exactly one.
- **A candidate is hints, not content.** `SourceCandidate` is `infoHash`,
  `magnet`, `nzbUrl`, `fileIndex`, `title`, `size`, `seeders`, `cached` — no
  digest. `debrid_acquire` returns the same shape and only side-effects the
  acquire, so a plugin never receives bytes and cannot verify.
- **Two of those fields do nothing.** `SourceQuery.Category` and
  `SourceCandidate.FileIndex` are in the Go and TypeScript SDKs and are read
  nowhere under `internal/`; `indexer_search` builds `SearchRequest{Title}` and
  nothing else.
- **The media model is movie/TV.** `core.MediaType` is `movie`, `show`, `season`,
  `episode`; `ProfileMediaTypes` is `{MediaMovie, MediaTV}` and its own comment
  says adding a media restructures the resolver. `releaseparse.Parse` returns
  empty container/height/source/codec/group for a ROM-style name.
- **A viewer call gets about one second, not the five its deadline advertises.**
  Read at the v0.3.14 pin. `Manager.DeadlineFor` answers **5 s** for
  `/ether/v1/kinds/…/resolve` and sends it as `X-Ether-Deadline`, but
  `limitsForRequest` (`internal/plugins/wasm/background.go`) also clamps every
  viewer path to `UnitBudget = 10000`, and `callState.chargeWall` spends one unit
  per `WallUnitInterval` of **100 µs** (`internal/plugins/wasm/wasm.go`). So the
  guest is stopped after roughly a second of wall time — measured on the live
  install at 1,624 / 1,632 / 1,698 ms, always
  `wasm: governance: governance budget exceeded`. **The smaller limit wins**, and
  a plugin that budgets against the advertised figure starts work it cannot
  finish. Consequence recorded here because we got it wrong once: a playback
  request cannot afford to download anything at all, so the tiers that used to
  "download what fits in 5 s" belong to a job. `/ether/job` is likewise
  **5 minutes per call**, not the plugin's granted 2 h.
  **Filed as [#572](https://github.com/braedonsaunders/ether/issues/572)**, asking
  for the clamp to be raised on the kind routes, the effective figure to be
  reported, or the advertised deadline to say one second. Until it is answered we
  treat ~1 s as the budget on any `/ether/v1/kinds/` route
  (`intake/budget.ts`, `VIEWER_GOVERNANCE_MS`).
- **7z and RAR are readable by a plugin, since v0.3.12** (#502):
  `internal/plugins/host_archive.go` detects the format by signature and
  `archive.list`, `archive.open`, `archive.read` and `archive.extract` all work
  for ZIP, 7z, RAR4 and RAR5. Not present at the v0.3.11 pin. **The
  client-facing container path is narrower**: `kindstream.ExtractMember` still
  refuses anything but ZIP, so streaming a *compressed* member of a 7z or RAR
  fails even though we can read it. A verified member must therefore be served
  as its own blob rather than as a container volume. **Filed as
  [#573](https://github.com/braedonsaunders/ether/issues/573)**; until it is
  answered, a verified member is served as a `download` of its own cached blob
  (`sources/verify.ts`, `memberBlobSource`).
- **A pending reply replaces "not ready yet".** Shipped in v0.3.13 from
  [#533](https://github.com/braedonsaunders/ether/issues/533) and read at the
  v0.3.14 pin in `internal/plugins/pending.go`: `/ether/v1/kinds/…/resolve` and
  `/match` may answer `{pending: true, retryInMs: N, job: "/ether/job/<route>"}`.
  `retryInMs` is clamped to **250–5000 ms**; the host then calls again, or as soon
  as a named job finishes, within a **25 s total** (`ResolverTotal`) for one Play
  attempt. A pending reply **never counts against plugin health**. The job is
  called with the plugin's *own resolve response body* as its payload plus a
  `continuation` token, deduplicated per plugin, kind and item, and at most two
  may run at once. This is the supported way to defer resolver work, and it is why
  no per-file prefetch sweep is needed.
- **A release source can still only select video files.** `isVideo` in
  `internal/debrid/provider.go` gates `ChooseFile`, so a magnet whose files are
  `.bin`/`.iso`/`.zip` cannot be played however the plugin names it. Filed as
  [#574](https://github.com/braedonsaunders/ether/issues/574); the magnet path says
  so in its own reasons rather than implying the release was tried.
- **The runtime does not change any of it.** A hosted plugin reaches the same
  `kindresolver.go` and the same debrid service, so every row above holds in both
  runtimes. What hosted adds is `folders.*`, `rule_condition`, and (via request
  [08](../upstream/08-large-fetch-and-ranged-blobs.md)) a way to fetch bytes and get their
  digest — a different job from the indexer surface.
**What this means:** for a content kind, the usable surface is `kind_resolver`
plus the plugin's own providers (and, hosted, `folders.*` and `fetchToCache`).
Ether's indexers cannot supply what verification needs, and its debrid path
cannot open a non-video file.

**Amended 2026-11-17: the plugin now declares `sources: "search"`, for
`debrid_check` only.** Read at the v0.3.14 pin. `internal/plugins/wasm/js.go`
puts `sources.resolve` in the guest prelude on every host, so its presence
proves nothing — `internal/plugins/host_kinds.go` enforces
`Permissions.Sources` per query kind, and `debrid_check` needs `search` (only
`debrid_acquire` needs `acquire`). `SourceCandidate.cached` is the answer, and
`internal/plugins/host_kinds.go` requires at least one info hash to ask at all.

What it changes: a magnet or Minerva release can be **ranked by whether the
operator's debrid already holds it**, instead of being offered as though ready.
The two rules above still hold and are why nothing more is used —
`indexer_search` and `debrid_acquire` remain undeclared and uncalled, no
candidate carries a digest so nothing from this surface can be verified, and a
denial or an outage is reported as "could not check", never as "nothing
cached" (`hosted/src/sources/debrid.ts`, `hosted/test/debrid.test.ts`).

> **Amended by v0.3.11.** `release.file`/`release.fileIndex`
> ([#479](#12--release-for-non-video-gh-479)) make a ROM torrent openable, so a
> `release` source is now possible where the paragraph above says it is not. That
> does not change the rest of the claim: the plugin still never sees the bytes, so
> a magnet source cannot be verified and stays opt-in
> (`providers/magnet.py`, [providers.md](providers.md)). The pin that matters
> is unchanged — v0.3.11 shipped on 2026-11-15 (`cd93361`), and v0.3.10 shipped the
> day before, so the gate stays: an operator on v0.3.10 still cannot open a ROM
> torrent.

---

## v0.3.11 — the six later requests, verified in the release branch

**Read at PR [#482](https://github.com/braedonsaunders/ether/pull/482) head
`ac57706` on 2026-11-15. No tag, no release.** Files: `internal/plugins/host_data.go`,
`runtime_limits.go`, `action_jobs.go`, `wasm/background.go`,
`adapters/kindresolver.go`, `schemas/plugin-manifest.v1.json`, and the generated
reference at `web/public/plugins/reference/llms-full.txt`.

All six answers are accurate about behaviour. Three of them leave out something
that changes what we build, and those are called out per section rather than in a
list at the end.

### 08 — fetch to cache and ranged reads (GH #474)

- `http.fetchToCache({url, headers?, libraryKey, name})` →
  `{blob, size, crc32, md5, sha1, status}`. GET only. Streams into the plugin's own
  library cache, bounded by `min(owner fetch ceiling, library cache quota)`;
  defaults are 8 GiB fetch and 2 GiB cache.
- **The digests come from the same host-side pass**, which is the `http.digest(url)`
  asked for in [hosted-support](hosted-support.md) — it arrived as a side effect of
  caching the bytes rather than as its own service. One call both acquires and
  verifies.
- `cache.read(blob, {offset, length})` returns ≤ 1 MiB per call.
- Direct `http.fetch` keeps its 10 MiB allowance, and `callState.dispatch`'s 4 MiB
  general cap no longer blocks it because the JSON allowance now covers base64 and
  escaping expansion. **Every other host result is still 4 MiB.**
- Non-2xx, size overflow and quota failure error out; `boundedDataReader` reads one
  byte past the limit precisely so a truncated file is never published as a
  successful content-addressed entry.
- Needs a writable tool context and a `libraryKey` naming one of our own kinds, plus
  `catalog_provider` or `kind_resolver`. We declare both, so no new permission.

### 10 — archive read in the host (GH #477)

- `archive.list(blob)` → `[{index, name, size}]` from the central directory alone.
- `archive.open(blob, memberIndex, {offset, length})` → ≤ 1 MiB of the
  **uncompressed** member. A read at EOF is empty; one crossing EOF returns the
  available suffix.
- **The archive must already be a cached blob.** The docs are explicit: owner-granted
  paths are not archive inputs, "first use a plugin-owned cached blob".
- Hardening, read in `openDataZIP`: Store and Deflate only; encrypted refused; split
  archives refused; ZIP64 parsed and cross-checked against the classic record; names
  refused if absolute, `..`, non-clean, or containing `\`, `:` or NUL; non-regular
  members refused; 65,535 members, 64 MiB directory, 1000:1 per-member ratio, 8 GiB
  member, 32 GiB expanded. The central directory is walked by hand before
  `zip.NewReader` is allowed to allocate it.
  **Changed on main for v0.3.14** (`69d315d72`, our #545): the directory is charged for
  what it *retains* — `1024 + cap(members)×(sizeof(ArchiveMember) + 128) + Σ(name +
  unsafe-reason)` — instead of the `1024 + cap×2048 + 2×Σ(name+256)` estimate, and the cap
  is grant-scaled `min(64 MiB, archiveMembers×65536, archiveMemory/8)` shared with the data
  parser. For our declared grant (`memoryBytes: 402653184`) that is a **48 MiB** cap, and
  the 26,102-member PS3 dump that was refused at ≈69 MiB now measures ≈7 MiB.
- **Cost to know:** a Deflate range read inflates and discards up to the offset on
  *every* call. A 34 MiB member read in 28 × 1 MiB chunks inflates ~600 MiB in
  total. Fine for a DAT, wrong for a disc image.
- **The per-call directory parse is gone (#530, in v0.3.13); the round trip is what is left.**
  Verified on the v0.3.14 branch with one dump read to completion in slices: members
  `0→49, 49→102, 102→160, 160→221, 221→287, 287→353` cost `204, 195, 192, 188, 214, 190` ms each,
  **flat**. So the quadratic term really is fixed, and an earlier reading of ours that saw cost
  grow with position was comparing different platforms' dumps rather than one archive's
  positions. What remains is ~200 ms to fetch a member that averages **37 KiB** (`c128` 34.4,
  `3ds` 38.2, `amiga` 37.2 KiB) — the call, not the payload. Extrapolated per dump: `ps3` ~1.5 h,
  `amiga` ~2.4 h of round trips. Requested upstream as **#552**
  (`docs/upstream/26-archive-batch-read.md`): several members per call under the existing 1 MiB
  result ceiling. Nothing is blocked on it — 25 dumps finish today, in hours.
- **v0.3.14 changed the shape of a member read, and adopting it is a 300x difference.**
  Verified on `integration/0314`:
  - `archive.read(blob, [{member, offset, length}, …])` takes **1..4,096** reads per call, returns
    them in request order, and the requested lengths must sum to at most `readBytes`. Over that it
    is an **error, not a truncation**, so a batch must be sized from the live grant.
  - **The result envelope is `{index, member, size, bodyBase64}`** — there is no `body` byte array.
    Typing it as bytes made every batch throw, and the fallback hid it: measured at 1,006 ms per
    member while the fast path "looked present".
  - **`runtime.limits().readBytes`** is `clamp(memoryBytes/4, 8 MiB, 512 MiB)` — **96 MiB** at our
    384 MiB grant, versus the flat 1 MiB of v0.3.11–v0.3.13. It bounds `cache.read`,
    `archive.open` and `archive.read`.
  - **Two native codecs exist in the guest and nothing else**: `__ether_b64_decode(text)` →
    `ArrayBuffer`, and `__ether_host_binary(name, argsJson)`. For `archive.read` the latter returns
    `{metaJson, buffer}`: one contiguous `ArrayBuffer` plus an offsets array, which skips base64 and
    a multi-megabyte `JSON.parse` entirely.
  - **`TextDecoder` does NOT exist in the guest.** `atob`/`btoa` do not either. So every
    bytes-to-text conversion is JavaScript, and the shape matters: a per-byte append is 445 ms per
    37 KiB member, batching ASCII runs into `String.fromCharCode.apply` is 130 ms, and
    `JSON.parse` of the same member is ~10 ms. Filed as **#556**
    (`docs/upstream/28-native-text-decode.md`).
  - Judged on a live slice: read **0.3 s** for 240 members, `JSON.parse` 2.3 s, our walk 0.6 s,
    UTF-8 decode **31 s**.
- **`archiveMembers` is a real constraint, and it is ours to set.** Measured on a
  clean install at v0.3.14 (`bb/0-3-14-w5-archive-extract-548`, the two-parser
  state above): the Amiga dump
  (`hasheous.org/api/v1/Dumps/platforms/Commodore%20Amiga.zip`) has **42,919**
  members, a 3.24 MiB central directory and 1.36 MiB of names. At our old
  `archiveMembers: 32768` the host refused it whole —
  `plugins: ZIP directory exceeds owner limits or has unsupported layout` — and the
  platform reported zero games and was the single failure in an otherwise complete
  73-platform build. The term tripped was `count > limits.ArchiveMembers` in
  `openDataZIP`; directory and name bytes were never close to the 48 MiB the same
  grant scales the cap to. **Declaring 65,535 fixes it and needs no upstream
  change.** Note the two failure messages are different checks in the same
  function: "exceeds owner limits or has unsupported layout" covers the count, the
  directory size, the 1000:1 ratio and a bad EOCD, so the count is not the only
  thing that message can mean — measure the archive before raising a grant.
### 07 — jobs that span calls (GH #475)

- An **owner page action** may return `{job: "build-catalogue"}`; Ether then drives
  `POST /ether/job/build-catalogue` repeatedly. Each response may carry
  `continueInMs` (0–300000, floor 100 ms), an opaque JSON `continuation` (≤ 64 KiB),
  `progress` (≤ 1024 bytes), `done`, and `failed`.
- **`continueInMs: 0` means "immediately", not "finished".** Only `done: true` or an
  omitted `continueInMs` ends a job. A handler that keeps returning
  `{continueInMs: 0}` runs to the 1,000,000-call sanity cap.
- Two jobs per plugin, sixteen status snapshots retained, a duplicate request for an
  already-running path is dropped silently and without an error the owner can see.
  Cancellation is **checked between calls** and the job's context is passed into each
  call — the shipped test only proves the between-calls check, so a handler should
  assume a long call runs to its own deadline before a cancel is observed.
- Runs on a lowered-priority OS thread and calls `WaitBackground` before each call, so
  a job parks while playback, Live TV or a busy host has the box.
- **"Busy" is system-wide CPU above 85%, not this process's.** `app/plugins.go` reads
  `sysload`'s `Snapshot().CPU`, computed as `(busyΔ/totalΔ)*100` across all cores. On a
  loaded desktop that holds for long stretches, and the symptom is the console's Build
  button reporting a job and then nothing happening — no plugin call, no log line, no
  progress. Measured here at load average 6.7 with two Ether instances and an editor
  running. It is deliberate, so it is not a defect to fix, but it is the first thing to
  check when a job "does nothing"; `POST /api/plugins/{id}/jobs/cancel` clears a parked one.
- **`GET /api/plugins/{id}/jobs` is the only honest progress signal, and it needs care.**
  `state: running` with `attempts: 1` and empty `progress` means the **first call is still
  in flight**, not that the job is wedged — a slow step (our LaunchBox pass is ~30 min by
  design) looks identical from outside. Tell them apart with `plugins_calls`: a completed
  call is recorded there, an in-flight one is not. Concluding "stuck" from the jobs endpoint
  alone got a working job cancelled once.
- Deadline is the granted one (12 h default), not the 30 s viewer figure.
- **The 30 s figure still applies when a job route is called through the frontend adapter.**
  Measured on the v0.3.14 integration build against `/romm/ether/job/build-catalogue`: the
  call returned `adapter unavailable` after 30.022 s, and Ether logged
  `request over performance budget … route=/romm/ether/job/build-catalogue duration=30.004s`
  and `plugins: action job … err="context canceled"`. The promoted deadline therefore
  belongs to the **action job** path (`POST /ether/action/<name>` returning `{job: …}`, which
  Ether then drives), not to `/ether/job/…` itself.
  The failure this produces is a *loop*, not a slow step: a platform whose ingest completes
  and whose publish then overruns is left with no published items, and because a completed
  ingest clears the dump cursor, the next attempt re-reads the dump from zero. Measured on
  `mac` (a 1,509-member Hasheous dump): slices of 240 members per call, ingest reaching
  1,392 of 1,509, then a call that never returns — 0 items and no `publish:v1:mac` record
  after four full cycles. `cpet` is in the same state.

**The part nobody asked for.** `ether.schedule` exists and takes
`[{every: "≥15m", call: "/route"}]`. `runOnce` (`internal/plugins/events.go`) fires
`POST <call>` **directly**, not through the action path, so **a `{job: …}` reply from
scheduled call is ignored** — a scheduled tick is one ordinary call with the granted
limits. It is not continuable, has no progress, cannot be cancelled, and does not
yield to playback.

That shapes our build more than the job driver does: "hourly" and "cancellable and
resumable with visible progress" are two different vehicles, and only an owner click
buys the second. Our ingest is already one platform per call, so a schedule can drive
it — it just runs without the affordances.

### 09 — declared runtime limits (GH #476)

`ether.runtime.limits` accepts `memoryBytes`, `deadline`, `unitBudget`, `fetchBytes`,
`archiveMemberBytes`, `archiveExpandedBytes`, `archiveMembers`, each clamped by an
owner ceiling: 2 GiB memory (raisable to the 4 GiB wasm32 maximum), 12 h (up to a
year), 2^60 units, 8 GiB fetch, 8 GiB member, 32 GiB expanded, 65,535 members (up to
1,000,000).

Three details the comment left out:

- **`memoryBytes` still defaults to 32 MiB even when the owner ceiling is 2 GiB.**
  `runtimeLimitsWithCeilings` starts at `min(32 MiB, ceiling)`. A plugin that wants a
  bigger heap has to ask by number, or it gets what it had before.
- `unitBudget` already defaults to 2^60, so compute was never the binding constraint
  *outside* a viewer path. **Corrected at the tag:** the 10,000-unit default is not a
  viewer-path clamp at all — it is `wasm.Limits.UnitBudget`'s fallback when a caller
  passes none (`wasm/wasm.go:158`), and the remote runtime has no unit accounting
  whatsoever. What a viewer path is actually squeezed by is its **deadline**; see the
  per-route table in
  [v0.3.11 at the tag](#did-not-carry-over-the-request-path-budget-is-per-route-and-tighter).
- **Viewer paths stay tight:** `/stream/`, `/catalog/`, `/meta/`, `/subtitles/`,
  `/ether/open`, `/ether/metadata/`, `/ether/subtitles/`, `/ether/markers` and
  **`/ether/v1/kinds/`** all return true from `wasm/background.go`'s
  `ViewerRequestPath`, which is what stops them being promoted to the long background
  deadline. Their *own* budgets come from `Manager.DeadlineFor` and are per route —
  **2 s to 20 s, with `/ether/v1/kinds/…/resolve` at 5 s**, not a flat 30 s. The
  **frontend-adapter proxy path** (`/ether/v1/frontend/<id>/…`) is *not* in the list,
  so an adapter call follows the granted deadline and its real bound is the adapter's
  per-viewer token bucket (600 req/min default, `frontendadapter/limits.go`). That is
  worth knowing in both directions: our kind surface is squeezed, our RomM surface is
  not, and neither should be used to do real work on a browse request.

Saving the owner settings closes runtimes and **stops running jobs**, so lowered
ceilings apply immediately.

### 11 — source query fields (GH #478)

- `category` is validated by `core.SearchCategories` and reaches
  `SearchRequest.Category` for Newznab, Torznab and Cardigann; Stremio and add-on
  sources **reject** a scoped search instead of ignoring it. Accepted: comma-separated
  Newznab ids, or `console`, `movies`/`movie`, `audio`/`music`, `pc`, `tv`, `adult`,
  `books`, `comics`, `other`.
- **`console` is the one that matters here** — a ROM search can scope an indexer
  without depending on whatever category the Cardigann definition hardcodes.
- `SourceCandidate.FileIndex` is now `*int` in Go, so an omitted index is
distinguishable from file 0. `release.file` selects an exact path or a unique
basename. A selection that is missing, out of range, ambiguous or mismatched is
refused; there is no fallback to the largest video. Explicit selection on an NZB is an
error, because the Usenet engine cannot honestly pick arbitrary members.

### 12 — `release` for non-video (GH #479)

`release.file` and `release.fileIndex` open audio, books, comics, **ROMs** and
archives. The selection is part of the release identity *and* of the debrid cache
key: `kindresolver.go` appends `:file:<sha256 of the selector>` to the release id, so
two files of one torrent stay separate. Without a selector, video behaviour is
unchanged.

## Serving a blob you already fetched — not filed, found while checking the serve path

Without this, [08](#08--fetch-to-cache-and-ranged-reads-gh-474) only *verifies*: the
bytes would land in the cache and then be downloaded a second time by whatever source
served them, which was the original objection. It exists, and it was never asked for.

**Verified** in `internal/core/kinditem.go`, `internal/kindstream/kindstream.go`, and
the kind validation rules in the generated reference.

- `core.PlayableSource` carries **`blobRef`** (`json:"blobRef,omitempty"`) beside
  `url`. Resolution validation accepts it: a pattern needs "a url or blobRef".
- `kindstream.Open` has an explicit **fast path**: if `blobRef` is set and the pattern
  is not `container` or `file`, it opens the library's blob-cache namespace directly,
  with no HTTP fetch. If the declared `size` disagrees with the cached blob it errors
  rather than serving it.
- The namespace is bound to **plugin + library** (`deps.Cache = Namespace(lib.Key,
  quota)`, `BindPluginLibrary`), which is the same namespace `fetchToCache` writes to
  when `libraryKey` is `core.PluginLibraryKey(plugin, kindKey)`. So the ref we got
  back from a fetch is the ref we may serve.
- **Eviction still applies.** A `blobRef` is a claim, not a guarantee: the resolve path
  must treat a missing blob as "acquire again", not as an error the viewer sees.

The chain is therefore closed for external content: `fetchToCache` downloads and
digests once, we compare against the packed index, and `resolve` returns
`{pattern:"download", blobRef:"blob:<sha256>", size, sha256}`. **One download,
verified, no guest bytes.**

**The prerequisite this exposes:** a playable source is resolved for a **kind item**,
so serving provider content still means the item store is populated — see
[hosted-plan](hosted-plan.md) step 6. That is our build, not an Ether gap.

## v0.3.11 at the tag: re-read after release

The tag is `cd93361`, not the PR head `ac57706` the section above was read at. So
each behaviour was re-read at the tag rather than assumed. Two carried over, one
did not, and one new mechanism appeared that changes what a job may do.

### Carried over unchanged

- **`release.file` and `release.fileIndex`** ([#479](#12--release-for-non-video-gh-479)).
  Verified in `internal/plugins/adapters/kindresolver.go` at `cd93361`:
  `hint.FileIndex` is validated (`"release fileIndex must be non-negative"`) and
  folded with `hint.File` into `core.ReleaseTarget{FileIndex, ExactFile}`. A ROM
  torrent is openable on this release. The release notes list it: *"Non-video
  content plugins can play releases"*.
- **`release.fileHint` is an archive member, not a release selector.** Re-read
  at the tag in `internal/kindstream/kindstream.go` (`openReleaseSource`) and
  `internal/core/kinditem.go`: `ReleaseHint` carries both `file` and `fileHint`,
  and they are different fields. When the selected file of a release *is* an
  archive and the declared MIME is not an archive MIME, Ether composes
  release+container automatically and passes `fileHint` to
  `selectArchiveMember` as the **member name inside that archive**; `file` is
  what selects the file within the torrent. A non-empty `fileHint` that names no
  member fails the open (`archive member %q not found`), and an empty one takes
  the first non-directory member (`selectArchiveMember`, `wantName == ""`). So a
  provider that serves a torrent of per-game `.zip`s must set `file` and leave
  `fileHint` alone; setting both to the same string breaks every zipped set.
  `fileHint` is also the fallback release name (`firstNonEmpty(hint.FileHint, …)`
  in `kindresolver.go`).
- **`archive.open` is still ZIP-only.** Verified in
  `internal/plugins/host_data.go`: `openDataZIP` calls `zip.NewReader` and nothing
  else is wired. **[#502](https://github.com/braedonsaunders/ether/issues/502) is
  still open**, so the `7z`/`rar` gap measured in
  [ADR-0007](../adr/0007-index-sets-ranked-newest-first.md) is unchanged by this
  release. The notes mention "ZIP members can be read in pieces" (#477), which is
  a read-window improvement, not a new format.
- **`ResolutionCacheMaxTTL = 15 * time.Minute`** — `internal/pluginitems/store.go:1219`.
- **The manifest schema is byte-identical** to the copy vendored in `schemas/`.

### Did not carry over: the request-path budget is per route, and tighter

This file previously said the viewer paths were "clamped to 30 s and 10,000 units".
**The 30 s is wrong for almost every route.** `Manager.DeadlineFor`
(`internal/plugins/manager.go:507`) sets a per-route deadline, and only the
`default` arm is 30 s:

| Route prefix | Deadline |
| --- | --- |
| `/ether/configure`, `/ether/health` | 5 s |
| `/ether/test` | 15 s |
| `/ether/options`, `/ether/view` | **2 s** |
| `/ether/open`, `/stream/` | **3 s** |
| `/ether/tool` | 15 s |
| `/ether/job` | 5 min |
| `/meta/`, `/ether/metadata/`, `/catalog/`, `/ether/event`, `/ether/action`, `/ether/markers` | **10 s** |
| `/subtitles/`, `/ether/subtitles/` | 5 s |
| `/ether/v1/setup/` | 20 s |
| `/ether/v1/kinds/…` ending `/resolve` or `/match` | **5 s** |
| `/ether/v1/kinds/…` otherwise | 10 s |
| anything else | 30 s |

Two consequences, both of which our code already happened to satisfy but the docs
were describing wrongly:

- **`/ether/v1/kinds/{kind}/resolve` has 5 s, not 30 s.** That is the route that
  searches archive.org, reads `/metadata`, and opens the archive. Five seconds is
  the real budget, which is why resolution is designed to be a cache read or a
  `blobRef` serve rather than a live multi-request lookup.
- **`/ether/view/…` has 2 s.** The owner page must be a static render, which it is.

### New in this release: background routes get the granted deadline

`Manager.Call` (`manager.go:567`) promotes a call to the plugin's **granted
runtime deadline** — 12 h by default, or whatever `runtime.limits.deadline`
declares — when the path is *not* a viewer path and starts with `/ether/job/`,
`/ether/v1/setup/`, `/ether/action/`, `/ether/tool/` or is `/ether/event`. This is
[#475](https://github.com/braedonsaunders/ether/issues/475) arriving.

So our `/ether/job/build-catalogue`, `/ether/job/prefetch`,
`/ether/job/index-collections` and `/ether/action/*` routes get hours, not seconds,
and the viewer path stays tight. That is the shape the build/prefetch/index jobs
were written for.

### The unit budget was never a viewer-path clamp

The "10,000 units" figure is `wasm.Limits.UnitBudget`'s default when unset
(`internal/plugins/wasm/wasm.go:130,158`). It is a **wasm sandbox** concept: it is
charged per call against host calls plus wall-time. It does not exist for the
Python sidecar on v0.3.10 or v0.3.11 — `internal/plugins/remote/remote.go` has no
budget logic at all. What *does* apply to a remote plugin is the deadline, which
`Manager.Call` enforces with a context timeout around the call, independently of
runtime.

So: on v0.3.11 the hosted build is bounded by deadline **and** units, and the
Python plugin is bounded by deadline only. The docs used to say "30 s and 10,000
units" as if both applied everywhere; neither half was right.

## Frontend presentations of plugin kinds, verified at `cd93361`

Read while answering which other clients this could support
([client-landscape.md](client-landscape.md)). Not a request: this is the surface
as it stands, and it decides two of the candidates.

- **Every protocol projector is skipped when `Presentations.AdapterOnly` is set**
  (`internal/app/frontend_library_presentation.go`), which is why our
  `adapterOnly: true` hides the kind from all of them. The map is `plex`,
  `jellyfin`/`emby`, `silo`, `stremio` and `xtream` with their own projectors, and
  `dlna`, `webdav`, `m3u` sharing `fileLibraryPresentation`.
- **WebDAV accepts plugin kinds, but only as movies or TV, and it reads the Plex
  field to decide.** `fileLibraryPresentation` publishes a kind when
  `present.mediaBrowser.collectionType` is `movies` or `tvshows`, **or** when
  `present.plex.base` is `movie` or `show`. Anything else returns `false` and the
  library does not appear at all.
- **The level-to-type map is positional** (`internal/pluginitems/project.go`): a
  one-level kind is `Movie`; a two-level kind is root `Show` and leaf `Episode` with
  `Season = 1`; three levels are `Show`, `Season`, `Episode`.
  `mediaBrowser.itemTypes[level]` overrides per level, and `plex.base == "movie"`
  makes **every** level `Movie`, so a container and its contents both become movies.
- **The WebDAV tree is fixed to `Movies`, `TV` and `Collections`**
  (`internal/frontends/webdav/files.go`). A movie is exactly one `<name>.mkv`, and a
  show descends **only** into `Season` children. GET does not reach the kind
  resolver: it calls `LazyStreams.ServeAuthenticated` with a `PlanRequest` for
  protocol `webdav` and `DirectPlay`, so the file is treated as playback media.
  RFC 4918 support is partial: `OPTIONS`/`PROPFIND`/`GET`/`HEAD` only, `Depth` 0 or 1
  only, Basic auth with a per-viewer app password whose username must equal the
  viewer id (`internal/frontends/webdav/frontend.go`). It advertises `Infuse`, `VLC`,
  `Kodi` and `rclone`.
- **Consequence: a two-level `platform → game` kind cannot be shown usefully over
  WebDAV, and each declaration fails differently.** `plex.base: "movie"` makes every
  level a `Movie`, so each platform is listed as one `.mkv` and its games never
  appear. `collectionType: "movies"` with the default projection is worse: the view
  is a movie library while the items are `Show`/`Episode`, so the folder filters down
  to nothing. `tvshows` (either mechanism) lists a platform as a folder, but the show
  branch appends a child only when it is a `Season`, and ours are `Episode`s, so the
  folder is empty. Per-level `itemTypes` cannot rescue it: the view type comes from
  the root level's projection and only `movie` and `tvshows` views are read.
- **`silo` is the surface that accepts a kind with its own label.**
  `internal/frontends/silo` is a first-party frontend with Android, Apple and Apple
  TV conformance profiles (`internal/conform/profiles/silo/`), and `present.silo.type`
  publishes a kind with an arbitrary string:
  `internal/frontends/silo/library_projection.go` maps `movies`/`movie` and
  `tvshows`/`series`/`show` to the two known media types and keeps the fallback for
  anything else. It is still no shortcut past the item store: every frontend reads
  `Experience` views, and for a plugin library those come from `KindCatalog`
  (`internal/experience/plugin_libraries.go`), which is the store we have not filled.

## What the fixes did not fix

- **No large local file into the cache.** `archive.*` reads a cached blob, `cache.put`
  takes bytes from the guest, and there is no `folders.copyToCache`. A 34 MiB
  `ps2.dat` sitting in an owner's folder still cannot be read hosted — only
  downloaded. Not filed, because fetching from a URL covers our case.
- **The TypeScript SDK caps `DataRange.offset` at 256 MiB** (`checkDataRange`,
  `sdk/typescript/src/host.ts`) while the host accepts up to 2^60 and the docs say
  only "nonnegative integers". A guest reading past 256 MiB of a large blob is
  refused client-side only. Irrelevant to a DAT; worth a comment on #474.
- **Ask C is still open** — no exact-match lookup over kind items, so the packed KV
  index remains the identity index.
- **Ask E is still open** — `folders.list` still stops at 1,000 entries with no cursor
  and no truncation flag.
- **`cache.open` still reads a whole blob**, so it stays useless for anything large;
  `cache.read` is the only way in.

## What is not in v0.3.10

Each of these is a thing someone might assume, and none of them is true. Where Pin 2

supersedes a row, the row says so:

- **No host-file access from a sidecar.** All four `folders.hash` calls and the
  `file` pattern require the hosted runtime.
- **No raised synchronous hashing ceiling.** 256 MiB stands; only background jobs
  are uncapped.
- **No batch hashing.** One path per call, so a scan is one round trip per file.
- **No availability rule and no hide switch.** `unavailable` items are visible and
  the owner cannot filter them out.
- **No `rule_condition` for remote plugins.** Still hosted-only, still unnecessary.
- **No remote credential issuance.** Nothing here mints a credential for a
  `plugin:<id>:<key>` surface, so [ADR-0001](../adr/0001-adapter-authentication-strategy.md)
  stands: LAN-only in v1.
- **Transport caps unchanged.** Adapter request bodies 1 MiB
  (`internal/plugins/frontendadapter/adapter.go`), hosted plugin responses 10 MiB
  (`MaxHostedResponseBytes`). The setup route deadline is still 20 s
  (`internal/plugins/manager.go`).

## BLOCKED: a plugin frontend adapter cannot mount with `auth: "none_lan"`

Found on a real v0.3.11 instance, 2026-11-15. Not a plugin defect and not fixable from the plugin
side.

Ether only supplies a LAN viewer resolver to the **built-in DLNA frontend**:

```go
// internal/app/frontend_runtime.go:262-268
var lanViewer func(context.Context, *http.Request) (*core.Viewer, error)
if id == "dlna" {
        lanViewer = func(ctx context.Context, req *http.Request) (*core.Viewer, error) {
                return a.dlnaViewer(ctx, req, settings())
        }
}
```

That value is the only assignment of `host.LANViewer` in production code (`frontend_runtime.go:367`),
and `frontendadapter.Mount` refuses without it:

```go
// internal/plugins/frontendadapter/adapter.go:115-119
if f.decl.Meta.Auth == AuthNoneLAN {
        if host.LANViewer == nil {
                return nil, errors.New("frontendadapter: none_lan adapter needs a LAN viewer resolver")
        }
}
```

So for a plugin adapter, `host.LANViewer` is **always nil** and the mount always fails. The Apps
page shows exactly this: the adapter appears, can be switched on, and then reports
`frontendadapter: none_lan adapter needs a LAN viewer resolver` with `/romm/…` still 404.

**Why no other auth mode substitutes.** The three declared modes are `ether_token`, `basic` and
`none_lan`. The first two resolve the credential through Ether's identity surface *before* the
plugin runs, so they gate even `POST /api/client-tokens/exchange` — the route a RomM client must
reach unauthenticated to obtain its own token. Only `none_lan` lets a RomM client complete its own
handshake, and it is the one mode a plugin cannot have.

**What Ether would need.** Either supply `LANViewer` to any adapter declaring `none_lan` (the
natural reading of §6.5, and a reordering of the existing closure at `frontend_runtime.go:262`), or
declare a mode that trusts a request Ether has already classified as LAN without a viewer
selection. One-line change; no plugin-side workaround exists.

Report ready to file: [13](../upstream/13-none-lan-adapter-auth.md).

**What this costs today.** The library fills and is browsable in Ether's own console (verified:
19,903 items, 40 platforms). No external client can reach the RomM adapter on this version, so
Grout cannot connect. The adapter's own HTTP surface is verified separately by
`scripts/validate_client.py` against a listener built from a real catalogue — everything except
Ether's mount.

## BLOCKED: library Rules cannot filter on a plugin's own facets

The Browse bar honours a plugin's declared fields — `platformSlug`, `region`, `format`, `language`,
`genre`, `size` all appear as facets. The **Rules** tab, which is what narrows what is seen
downstream, offers a hardcoded video vocabulary and rejects a plugin field:

```
"field": "browse:platformSlug"   ->   unknown browse condition "platformSlug"
```

`internal/libraryfilter/filter.go` validates the `browse:<key>` suffix against the JSON fields of
`core.Filter`, which is Ether's own video filter; `web/src/pages/libraries/browser/RuleCondition.tsx`
hardcodes the editor's list. So an operator with 23,000 games across 40 platforms cannot narrow the
library to one platform by rule — the single most useful thing to do with it.

This is the same shape as the `none_lan` gap: plugin-declared vocabulary is honoured in one place
and not the other. Report ready to file:
[14](../upstream/14-plugin-facet-rule-conditions.md).

## Pin moved to v0.3.12 (2026-11-15, `75ccc10`)

One request of ours shipped, and it is the one that changes what this plugin can catalogue.

**`archive.list` and `archive.open` read 7z and RAR** ([#502](https://github.com/braedonsaunders/ether/issues/502),
filed as [10](../upstream/10-archive-read-hosted.md)). Verified in source, not read off the release notes:

- `internal/plugins/host_archive.go` dispatches on `container.Detect` over the first 8 bytes, so
  **format is sniffed**, not inferred from the filename: `Rar!\x1a\x07\x00` (RAR4),
  `Rar!\x1a\x07\x01\x00` (RAR5), `7z\xbc\xaf\x27\x1c` (7z), `PK\x03\x04` (ZIP).
- 7z goes through `container.List7zData` / `Open7zData` with the **same** `ArchiveExpandedBytes`
  and `ArchiveMembers` grants as ZIP.
- RAR goes through `rardecode` with `MaxDictionarySize(memory/8)`.
- **Multi-volume RAR is refused** (`if v.MultiVolume || v.MoreVolumes`), so a `.part1.rar` errors
  rather than listing a partial set. That matters here: a silent subset would look like a complete
  catalogue entry and serve the wrong bytes.

**What changed in this plugin.** `inspectable()` in `providers/archiveorg.ts` was `/\\.zip$/`;
it now accepts `.7z` and `.rar` too, so the collection index keeps those members instead of
counting them as unreadable. Measured on the 40-set sample: unreadable fell from **4,037
(7z 3,878, rar 1)** to **158 (other only)**, and indexed files rose 72,132 → 73,309.

**What did not change.** `servable()` still excludes archives, because a wrapped file is not a
playable source by itself. The `wrapped()`/`servable()` split already existed for exactly this
shape, so the change is one predicate and no restructuring.

## When the pin moves again

There are two ways the pin moves: a Pin 2 fix is tagged, or a new release lands.
Both end in the same place.

1. **Pin it.** Record the tag and commit in [architecture.md](../architecture.md)
   and [plan.md](plan.md), and re-read the Pin 2 section above against the tag —
   an integration branch can still change before it is cut.
2. **Re-vendor `schemas/plugin-manifest.v1.json`** and re-run both halves of
   `scripts/check_manifest.py`. Pin 2 adds `ether.runtime.limits`, so the vendored
   schema is now behind.
3. **Read the plugin section of the changelog, then confirm each claim in the
   source.** Release notes describe intent. In v0.3.10 all six claims were accurate
   and one *consequence* stated in a comment was not. In the v0.3.11 branch all six
   answers are accurate and three leave out something load-bearing.
4. **Re-run the Grout integration test** (`tools/grout-validation`) against a real
   Ether listener. This is still outstanding, and it is the only thing between
   "the adapter works" and "the plugin works".
5. **Collapse the dual pin.** Now that v0.3.11 is tagged, every "unreleased"
   marker in this file, the README and the docs comes out in one commit, and the
   fallbacks the plan keeps for v0.3.10 are retired rather than left to rot.
6. **Update this file** before changing code that depends on a corrected row.

## v0.3.13 — answered, not yet released

Checked 2026-11-16: the latest tag is still **v0.3.12**, and every fix below lives on a
`w0313/*` branch. Each claim was verified in the branch source, not taken from the comment.

| Issue | Branch | Verified in source | What it changes for this plugin |
| --- | --- | --- | --- |
| [#520](https://github.com/braedonsaunders/ether/issues/520) | `w0313/plugin-none-lan` | — see below | **The frontend adapter mounts.** Ours declares `auth: "none_lan"`, so this is the last thing between the add-on and a client reaching it. |
| [#521](https://github.com/braedonsaunders/ether/issues/521) | `w0313/plugin-rule-facets` | — | The Rules tab accepts the kind's declared, indexed fields (`platformSlug`, `region`, `language`, `genre`). Nothing to change; the facets are already declared. |
| [#525](https://github.com/braedonsaunders/ether/issues/525) | `w0313/plugin-first-run` | `plugins_schedule_runs` table, `scheduleLastRun`, dispatch recorded *before* the call | A never-run schedule entry fires on the first tick (**5 s** ticker), not 15 minutes later. Page copy and `setup.md` must stop saying "within 15 minutes". |
| [#530](https://github.com/braedonsaunders/ether/issues/530) | `w0313/archive-dircache` | `archiveDirectoryCache`, 32 MiB LRU keyed by blob ref, wrapping both `archive.list` and `archive.open` | The per-member cost of a dump collapses. **Done: the slice now self-calibrates** (`SLICE_TARGET_MS`), so this plugin gets faster without a release of its own. |

### #533 and #534 — answered, verified in `w0313/plugin-pending-hash`

Both were filed empty and answered together. Verified in source at branch head `6541613`, not
taken from the comment:

**`http.hash` (#534)** — `internal/plugins/remote_hash.go`:

```go
type HashRequest struct {
        URL        string `json:"url"`
        Algo       string `json:"algo"`        // sha256 | sha1 | md5, validated
        ExpectSize *int64 `json:"expectSize,omitempty"`  // optional, capped
}
type HashResult struct {
        Pending   bool   `json:"pending,omitempty"`
        RetryInMS int64  `json:"retryInMs,omitempty"`
        Size      int64  `json:"size"`
        SHA256    string `json:"sha256,omitempty"`
        SHA1      string `json:"sha1,omitempty"`
        MD5       string `json:"md5,omitempty"`
}
```

- **All three digests come from one read**, so `algo` selects the validation, not the output.
- `RemoteHashMaxBytes = 64 << 30`: a 4 GB disc image is inside the cap.
- Gated by `AllowNetworkHost`, so it needs the host in `permissions.network` — `archive.org` and
  `*.archive.org` already are.
- A miss returns `pending: true` and computes in the background, deduplicated per URL, cached by
  ETag/Last-Modified and size.

**A resolver can answer "not yet" (#533)** — `internal/plugins/pending.go`:

```go
const ResolverTotal = 25 * time.Second

type PendingReply struct {
        Pending   bool   `json:"pending"`
        RetryInMS int64  `json:"retryInMs,omitempty"`  // clamped 250..5000
        Job       string `json:"job,omitempty"`        // optional /ether/job/ route
}
```

- Only `/ether/v1/kinds/…/resolve` and `/match` are affected; everything else still gets one
  call. Each individual call keeps its **5 s** cap; the host re-calls up to **25 s total**, then
  answers `202 {"pending":true}`.
- An optional `job` route is driven through the existing continuation machinery, deduplicated
  per plugin + kind + item.
- **`timeoutMs` exists on `http.fetch`** (`contract.go`, `FetchRequest.TimeoutMS`), clamped to
  24 h and nested under the call deadline, so one slow upstream response cannot consume the
  whole budget.

### What was adopted here, and what was not

**Adopted — `http.hash` as a resolve tier.** `host.ts` declares it optional (`Absent before
Ether v0.3.13`), and the ladder tries it between the published-digest tier and the download
tier. Verified behaviour:

| Case | Result |
| --- | --- |
| Digest matches | `range` source, **nothing downloaded** |
| A 4 GB file | verifiable, `range` source, nothing downloaded |
| Digest differs | **refused**, and never offered to the unverified tier |
| `pending` | falls through to the older tiers |
| No `http.hash` (v0.3.12) | inert; the ladder behaves exactly as before |

The size case is the one that matters: before this, anything above ~32 MiB could not be
verified at all, which is why disc platforms needed prefetch.

**Not adopted — the `pending` reply.** A resolve that returns `{pending:true}` is only useful
if the host retries, and on v0.3.12 nothing does: the client would receive an answer with no
sources and no second attempt. Returning it today would make the plugin strictly worse on the
version it is pinned to. The migration note is in the checklist below.

### What must change here when v0.3.13 lands

Recorded now so the change is a checklist rather than a rediscovery. **Nothing below is
applied yet**, because a requested behaviour that is not in a released tag does not exist.

0. **Adopt the `pending` reply.** Once `/resolve` retries, the index can be built on demand
   instead of ahead of time: answer `{pending:true, retryInMs:N, job:"/ether/job/index-collections"}`
   and the host drives the build while the client waits up to 25 s. That removes the need for
   the scheduled index sweep entirely. Do not ship this before the host retries — see above.
1. **Copy and `setup.md`.** The catalogue panel says the schedule starts ingesting within 15
   minutes, and `setup.md` has a section proving that with `events.go`. Under #525 the first
   run is immediate, so both become wrong. The 15-minute `every` floor still applies to
   subsequent runs.
2. **`DUMP_MEMBERS_PER_SLICE` stops mattering.** It is now only the *initial* estimate before a
   measurement exists; #530 lowers the measured cost and the calibre raises the slice by
   itself. No release needed — but the first slice after an upgrade is still sized from the old
   measured rate, which is correct and self-corrects within a few slices.
3. **The adapter becomes testable end to end**, which is the first time a client can reach
   `/romm` through Ether. That is the Grout integration test still outstanding in
   `tools/grout-validation`.
4. **`ether.md`/`providers.md` caveats about the adapter being unmountable** come out.

## Argosy's save-sync contract, read at `rommapp/argosy-launcher` main (2026-11-17)

Read from the client's own sources, because the route shapes decide whether save sync
works at all and a guess would put a fiction on the wire.

**Why it matters:** `SaveSyncStrategySelector.current()` is

```kotlin
if (caps.supportsSyncNegotiate && !caps.supportsSnapshots) negotiator else legacy
```

and `RomMCapabilities.from(version)` sets

- `supportsSyncNegotiate = compareVersions(version, "4.9.0") >= 0`
- `supportsSnapshots = snapshotsEnabled` — a **caller parameter defaulting to `false`**,
  not a version gate.

This adapter reports `5.4.1`, so `supportsSyncNegotiate` is true and `supportsSnapshots`
is false: **the client uses the negotiate engine against us.** A 404 there is not a
cosmetic miss — `SaveSyncWorker` logs `[SaveSync] WORKER | Server did not answer
negotiate, retrying later` and returns `Result.retry()`, so save sync never converges.

### Routes, exactly as the client declares them

| method | path | body → answer |
| --- | --- | --- |
| POST | `api/sync/negotiate` | `RomMSyncNegotiatePayload` → `RomMSyncNegotiateResponse` |
| POST | `api/sync/sessions/{id}/complete` | `RomMSyncCompletePayload` → `RomMSyncCompleteResponse` |
| GET | `api/sync/sessions?device_id&limit` | → `[RomMSyncSession]` |
| GET | `api/sync/sessions/{id}` | → `RomMSyncSession` |

`RomMSyncNegotiatePayload`:

```json
{ "device_id": "…",
  "saves": [{ "rom_id": 0, "file_name": "", "slot": null, "emulator": null,
              "content_hash": null, "updated_at": "", "file_size_bytes": 0 }],
  "rom_ids": null, "restore_unlisted": false }
```

`RomMSyncNegotiateResponse`:

```json
{ "session_id": 0,
  "operations": [{ "action": "", "rom_id": 0, "save_id": null, "file_name": "",
                   "slot": null, "emulator": null, "reason": "",
                   "server_updated_at": null, "server_content_hash": null }],
  "total_upload": 0, "total_download": 0, "total_conflict": 0, "total_no_op": 0 }
```

`RomMSyncCompletePayload` is `{operations_completed, operations_failed, play_sessions?}`
and the answer is `{session: RomMSyncSession, play_session_ingest?}`.

### What is verified and what is not

**Verified:** the route paths, the JSON field names above, and the capability gate. All
read from `RomMApi.kt`, `RomMSyncModels.kt` and `RomMCapabilities.kt` at the commit this
section was written against.

**Not verified — and therefore not implemented:** the **action semantics**. The client's
enumeration is visible (`NO_OP`, `UPLOAD`, `DOWNLOAD`, `CONFLICT` in
`SaveSyncRepositoryPreLaunchTest`), but which one the real server returns when a
`content_hash` differs on both sides, and how `restore_unlisted` and `rom_ids` narrow the
inventory, are server behaviours with no published specification. Its own docs insist on
live proof for this area — `AGENTS.md`: *"pre-launch negotiation … requires live-data
proof — `GET /api/saves`, negotiate `no_op` twice. Code-reading is never sufficient
evidence of correctness here."*

So the routes are **not** implemented rather than implemented from a guess. To do it
properly: stand a real RomM 4.9+ beside this adapter, run one negotiate against each with
the same inventory, and diff the operations. Record those answers here first, then write
the code against them.
