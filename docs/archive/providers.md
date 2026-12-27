# Providers

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

A provider is a source of content that an operator configures. It is **not part of this plugin**: the plugin defines a contract and a registry, ships one general-purpose implementation, and knows nothing about any other source.

That separation is deliberate. The plugin never lists, names, describes, or ships a source. Adding one is the operator's own act; the plugin only supplies the mechanism and the verification rules that apply to whatever the operator adds.

How this compares with Prowlarr/Jackett, yt-dlp, and RomM — and where it is behind them — is in [provider-landscape.md](provider-landscape.md). Read that before changing the contract: two conventions there (declarative descriptors, versioned schema) are not implemented yet and are the known gaps.

## The contract

Defined in `providers/contract.py`. Lifecycle: `search` → `describe` → `cache_check` → `resolve`.

| Method | Purpose | Must not |
|---|---|---|
| `search(request)` | Cheap candidate discovery from a query, platform slug, or title. | Fetch content. |
| `describe(candidate)` | Attach the candidate's file entries with whatever identity the source can attest (size, CRC32, MD5, SHA-1). | Invent a checksum it cannot attest. |
| `cache_check(candidate)` | Return `cached`, `not_cached`, `unknown`, or `not_applicable`. | Return `cached` without a positive result. |
| `resolve(candidate, filename)` | Return a servable `range` source for one stored file. | Serve a wrapper as if it were content, or retrieve something the caller did not choose. |

A provider also declares a stable `key` (used in settings and logs) and an operator-facing `label`.

`not_applicable` means the source has no cache concept. It is **never** equivalent to `cached`, and never routes a candidate down the instant-play path. `unknown` and errors never satisfy the cache gate either.

## The bundled provider: a general archive

`providers/archive_org.py` implements the contract against Internet Archive, chosen because it is a general-purpose library with a public, keyless API rather than a source built for any particular content. It is the reference implementation, and it is the only provider this repository contains. An operator can enable it, leave it off, or add their own alongside it.

What the plugin relies on is the API shape, not any particular item:

- **Search.** `advancedsearch.php` returns JSON for a keyless query with `fl[]`, `rows`, `page`, `sort[]`, and `output=json`. The envelope is `{responseHeader, response: {numFound, start, docs}}`. Two ceilings matter: `rows` accepts 10,000, and pagination stops at result 10,000 with HTTP 507. Bulk enumeration belongs on `services/search/v1/scrape` instead, which walks the whole corpus (17,930 identifiers in two requests) but only advances its cursor at `count` ≥ ~300. Both are measured in [archive-search.md](archive-search.md).
- **Metadata.** `metadata/{identifier}` lists each file with `size`, `crc32`, `md5`, `sha1`, and `format`. Bookkeeping files (`_meta.xml`, `_files.xml`, the torrent) are filtered out by default.
- **Transfer.** `download/{identifier}/{filename}` answers `206` to a Range request, so byte ranges work. Verified against the live service.

### How this source is actually organised

Discovery knowledge belongs in the provider, not the core. These are the queries that work here, and they are the provider's own business. The measurements behind each line are in [archive-search.md](archive-search.md).

- **A subject is not an entry point.** `collection:no-intro` returns nothing; `subject:no-intro` returns 748 items. But it is a hard AND, and intersecting it with a game title returned **0** results for six of eight sampled titles. It remains available to a caller and is not applied by default.
- **`mediatype:software` is the filter that pays.** Without it a game-title query's top ten are books, videos, wiki dumps and Thingiverse models. With it they are items that hold ROMs. Widening to `(software OR data)` *cost* recall — 6 of 12 titles against 9.
- **Titles go in as term groups, not phrases.** `title:("Nintendo DS")` requires adjacency and misses an item titled `Nintendo - Nintendo DS (<date>)`; `title:(nintendo ds)` matched 6–45% more across the titles sampled. A client slug is mapped to its display name first — `title:("nds")` matched nothing at all. Accents are folded before tokenising: the analyser matches `Pokemon` to `Pokémon`, but a naive split produces `pok mon`, which matches nothing.
- **A platform query sorts by `item_size desc`; a game query does not sort at all.** Size ranking put 36 of 120 sampled platform slots on a real ROM set against 8 under relevance. For a game, `item_size` was worse (6 of 12 against 8) and cost ten times the describes; neither `downloads` nor `week` found more games across 50 sampled titles.
- **A game query is never scoped to the platform name.** AND-ing `title:(playstation)` into a PlayStation game's `title:(…)` clause left 1 item and no hit, where the unscoped query found the game in 10 of 10 titles. The item a ROM lives in rarely names the console, and the DAT checksum is what decides correctness anyway.
- **Items that are themselves archives are excluded.** `-format:(7z OR zip OR rar)` removed work `resolve` could never have used, and took set discovery from 41 of 150 platform slots to **101 of 150**. Only those three terms are shipped; `tar` and `gzip` are indexed but were not measured.
- **A platform name is not unique, so siblings are excluded.** `title:(game boy)` matched Game Boy Advance and Color items, so a Game Boy query found **0** usable sets; excluding the sibling names took it to 2, and PlayStation from PS2/PSP hits to PS1 sets with 3,429 own-platform files at rank 1.
- **An optical title is searched twice, interleaved.** `format:(iso OR cue OR bin)` doubles precision and halves the rank of the hit, but misses the few items whose format is `unknown`; merging the filtered and unfiltered lists keeps the best coverage at a quarter of the describes. Cartridges get no format clause: there is no indexed format for them, and the clause returns **0** items.
- **Platform items also live in one collection.** `collection:softwarecapsules_consoles AND subject:no-intro` returns 86 items whose titles include the platform names. The collection is a mixed bag: it also holds single games, CDN supplements, and ad-hoc uploads, so the title must be checked before an item is treated as a platform. `discover_platforms()` enumerates it for catalogue bootstrap; the platform query itself is not scoped to it, because the collection costs more than it selects.

None of this is in the core. A different provider supplies its own discovery rules, and the contract does not care.

### Direct files versus wrappers

This distinction matters more than any single source. Sampled across subjects, the split is by family rather than universal:

- **Direct file** — the content *is* the file. Its published checksum is the DAT subject, so it can be verified and served with no extraction step. Preferred, and where the volume is: `subject:redump`'s top 20 items carried 11,856 direct files (`chd_psx_example` alone has 2,057 `.chd`), and a single "software capsules" item has 3,856.
- **Wrapper** — the content is inside an archive, so the published checksum describes the archive. Serving it requires extracting the member and verifying that against the DAT. The whole `subject:no-intro` and `subject:tosec` families are wrappers: 0 direct files in 40 sampled items, `.7z` or `.zip` per game.

`resolve` refuses a wrapper *on its own* rather than handing the client an archive it cannot use on a checksum that describes only the packaging. `verification.rom_files()` is what encodes the preference: it returns servable content and never a wrapper.

Because both families exist, direct files are preferred. Wrappers are not written off, though: `providers.extract` reads a named member out of an archive, and the member is then hashed against the DAT exactly like a directly stored file. The archive's own checksum never participates in that decision — a well-transferred archive of unknown contents is the exact state the two-stage rule exists to keep out of the cache. The subject does not predict which family an item belongs to; its file list does.

Some items also ship a self-describing checksum file. `verification.checksum_manifests()` exposes those as a free consistency check against the source's own metadata.

### Extraction, and what it costs

Measured on 30 game lookups: 19 had a directly servable ROM, 9 had the game **only inside** an archive, and 2 had nothing. Extraction is what reaches the middle 9 — no query shape does, because the file the client needs does not exist on the item in any other form.

- **Selection is by name, before anything is downloaded.** `match_member` picks the archive whose name matches the DAT rom name, so a candidate holding 2,774 per-game `.7z` files costs one download, not 2,774. A tie is refused, not broken. Tag-exact matching runs first: a `(USA) (Beta)` record prefers the `(USA) (Beta)` archive over a `(Japan)` one, because measured on 10 records the tagless comparison chose the wrong regional variant and the hash then refused it.
- **The member is chosen from the archive's own listing.** The name handed to `resolve` is a request made before anything was read; `extract.select_member` then decides, tolerating a `(Rev 1)` suffix but never choosing between two plausible members.
- **Backends are discovered, not required.** ZIP is the standard library. 7z, RAR, tar and gzip need `bsdtar` (macOS, `libarchive-tools` on Linux) or `7z`; `extract.capabilities()` reports which are present, so a missing reader is a stated reason rather than a silent failure.
- **The cost is the whole archive.** A per-game `.7z` is a few hundred kilobytes; a set that packs 800 games into one archive is not worth it, and a container larger than the content ceiling is refused before download.
- **Extraction is a second search, not a filter.** The default query excludes archive-format items (`-format:(7z OR zip OR rar)`), which would exclude exactly the items the fallback needs. `resolve_record` therefore runs two passes: direct-only first, and wrappers-allowed only when that finds nothing. A direct hit never costs the second search.

Verified end to end against a real No-Intro item: 2,097,152 bytes extracted from a 738 KB `.7z`, hashed, and cached under the member's own SHA-1. Isolating the extractor from search ranking — 13 real genesis DAT records whose archive is in a wrapper-only set — **12 verified byte-for-byte, 1 refused by the hash** because the set held only a different regional revision. That refusal is the design working, not failing.

## Verification rules

Every provider is subject to the same rules, which live in `providers/verification.py` so they cannot drift between sources.

**Two-stage identity.** The stages are distinct and one never substitutes for the other:

1. **Transfer integrity** — the received bytes hash to what the source published. Catches truncation and corruption.
2. **Content identity** — the file intended for serving hashes to the trusted DAT record. The only stage that decides whether this is the right content.

An archive matching its own published checksum is a well-transferred archive of unknown contents. `compare()` treats a missing expectation as a **failure**, not a pass: if nothing can be checked, the candidate is unverified and must not be served.

**DAT verification is the only acceptance criterion.** A source's own claim that a file matches a known dump is not evidence. Trusted checksum plus expected size, or no service.

**Direct-file preference** is a resolution-order rule, not a ranking bonus: it decides whether a candidate is verifiable at all.

## Adding a provider

### Operator UI versus bundling

Recommended split, and what the settings schema implements:
- **Bundle the general provider.** Internet Archive ships with the plugin, enabled by default, because it is a general library rather than a content source. Bundling it is what makes the plugin useful on first run.
- **Do not bundle anything else.** A source integration is the operator's choice, and bundling more would make this repository a distributor of them.
- **Give the operator a settings screen, not a marketplace.** `settings.schema.json` renders in Ether's plugin settings UI, so an operator gets enable/disable per provider key, a list of provider directories, and a resolution order, all in the console. That is the frontend: configuration of what is already installed.
- **Do not build in-app discovery or installation** of third-party providers. It turns the plugin into an installer for whatever anyone publishes, with no review step, and it is the one capability that would make the boundary meaningless.

What that means concretely: a provider is added by placing a module in a directory the operator controls and naming it in settings. The console shows the result and reports any key that failed to load; it does not fetch code.

### Mechanics

1. Write a module that exposes a module-level `PROVIDER` satisfying the contract.
2. Put it in a directory the operator controls.
3. Name that directory in `providers.directories` and its key in `providers.enabled`.

```python
# my_provider.py, in a directory you name in settings
from providers.contract import CACHE_NOT_APPLICABLE, Source


class MyProvider:
    key = "my_provider"
    label = "My source"

    def search(self, request):
        return []

    def describe(self, candidate):
        return candidate

    def cache_check(self, candidate):
        return CACHE_NOT_APPLICABLE

    def resolve(self, candidate, filename=None):
        return Source(id="my:1", pattern="range", url="https://example.invalid/1")


PROVIDER = MyProvider()
```

**Security note.** Loading a directory imports and executes its code. The registry only loads directories named explicitly in settings, never by scanning defaults, and a module that fails to import is reported and skipped rather than taking down the others. Treat a provider directory as executable code with the same trust you would give any plugin.

A loaded module that does not satisfy the contract is rejected, with the missing members listed.

### An archive.org account, for the restricted items

Most of archive.org is anonymous. A meaningful slice is not: the service marks an
item `access-restricted-item`, lists its files honestly, and refuses every
anonymous request for one with **401**. The bytes exist and the listing is not a
lie — the client is simply not entitled. Measured 2026-11-16:

| Item set | Restricted |
| --- | --- |
| No-Intro sets | 18% |
| Redump sets | 12% |
| PlayStation 2 | 17% |

`chd_psx_example` is the clearest case: it lists 2,057 `.chd` files and answers 401 to
each of them anonymously. So this is between one in eight and one in five of the
sets a user is likely to want, and it is the difference between a title being
reported as available and reported as gone.

Configure it under `providerSettings.archive_org`:

```json
{ "providerSettings": { "archive_org": { "cookie": "logged-in-user=…; logged-in-sig=…" } } }
```

- **`cookie` is preferred.** An operator already logged in copies the header from
  their browser. Nothing is scraped, no password is stored, and no login form has
  to be understood. That matters because the form is HTML with no contract:
  `GET /account/login` answers a 302 to `/login`, and a *rejected* POST is answered
  **200** rather than 401.
- **`email`/`password` also work**, by posting to that form and reading the
  session cookies off the response. Because a rejected login is a 200, success is
  judged only by whether session cookies came back — a status check would report
  success for a wrong password.
- **A bad `cookie` is an error, not a fallback to anonymous.** An operator who
  configured a credential expects restricted items to work; quietly serving fewer
  of them is the failure this exists to prevent.
- **The credential never appears in a string.** `ArchiveSession` suppresses its
  generated `repr`, because that is precisely what turns up inside a traceback or a
  debugger's watch, and a failed login never quotes the request body.
- **A 401 stays a 401.** It is reported as an entitlement problem — one an
  operator can act on — rather than a request failure that looks worth retrying.

Entitlement is not verification. Unlocking a download is orthogonal to the digest
check: the bytes still have to hash to the DAT record before anything is served.

### Optional engines that ship here

Four provider mechanisms are in `providers/registry.ts`'s `OPTIONAL` map. None of
them loads unless an operator names its key in `providers.enabled`, and a clean
install loads only `archive_org`.

| Key | What it needs | Why it is optional |
| --- | --- | --- |
| `open_directory` | A descriptor: `baseUrl` and `platformPaths` | Names no host at all. The mechanism is ours; the source is the operator's choice. |
| `nopaystation` | Nothing (reads a published catalogue) | Names one host, and a source integration is the operator's decision. |
| `minerva` | A descriptor naming sets per platform, plus the fact that Ether's debrid must be configured | Its content can never be verified, and there is no default set list to assume. See below. |
| `magnet_list` | A descriptor, plus `selectsMembers` | Its content can never be verified. See below. |

`open_directory` and `nopaystation` take their settings mapping directly.
`magnet_list` needs a descriptor *and* an option, so it nests the descriptor:

```json
{
  "providerSettings": {
    "magnet_list": {
      "descriptor": { "baseUrl": "https://…/", "platformPaths": { "gb": "gb.html" } },
      "selectsMembers": true
    }
  }
}
```

Minerva nests its descriptor too, and its descriptor names *sets* rather than a host:

```json
{
  "providers": { "enabled": ["archive_org", "minerva"] },
  "providerSettings": {
    "minerva": {
      "descriptor": {
        "version": 1,
        "platformSets": {
          "n64": ["No-Intro/Nintendo - Nintendo 64 (BigEndian)/"],
          "gb": ["No-Intro/Nintendo - Game Boy/"]
        }
      }
    }
  }
}
```

### Minerva: a set listing whose torrent is the delivery mechanism

minerva-archive.org is a Myrient-style mirror, organised in the same library/set
layout. Two measured properties decide the whole design:

- **There is no per-file download.** `/rom?id=N` is an HTML detail page. Every
  other provider here hands over a URL this plugin fetches and hashes; this one
  cannot.
- **The magnet is per collection.** On `/browse/No-Intro/Nintendo - Nintendo 64
  (BigEndian)/`: 1,193 rows, 1,193 distinct `/rom?id=` values, **one** infohash.
  The set is the torrent and a row is a member of it.

So a match is answered as a `release` source **with an explicit member**:
`{ pattern: "release", release: { magnet, file } }`. Ether hands the magnet to
the operator's debrid, which opens the torrent, selects `release.file` and streams
it. The plugin never fetches the torrent or the file, which is why nothing it
answers can be checked against a DAT record — the same trade `magnet_list` makes,
with one thing in its favour: it names the member instead of leaving the choice to
a picker built for video.

Three consequences worth knowing before enabling it:

- **A debrid account must be configured.** With none, Ether answers
  `ErrSourceUnavailable` for every release. The plugin does not carry a debrid
  client and must not: the operator's own account is the delivery path.
- **No set list is shipped.** 213 distinct minerva sets are linked from the r-Roms
  megathread, so naming them is the operator's choice; the plugin hardcodes none.
  A platform with no configured set contributes nothing and the reason says so.
- **A listing is indexed per platform, in KV**, behind `minerva:v1:<platform>` and
  a 24 h TTL, with parsed listings cached the same way. The set path must end in
  `/`, because that host answers a ~208-byte redirect page otherwise; the slash is
  added when a descriptor omits it, and an empty parse is refused rather than
  stored as "this set has no games".

### Magnet sources: reach traded for verification

A magnet names a torrent and attests nothing about what is inside it. There is no
file list to read and no digest to check, and the bytes are streamed by Ether's own
debrid/torrent pipeline, so they never reach this plugin. Everything else here hands
over a URL the plugin fetches and hashes before a byte is served; `magnet_list` is
the one exception, and that is the whole reason it is opt-in.

Two consequences are enforced rather than documented and hoped for:

- `providers.content` **refuses** a `release` source instead of attempting a
  download. A `magnet:` URI handed to an HTTP client fails as though the network
  were at fault, which would send an operator looking in the wrong place.
- `selects_members` defaults to **false**. Before v0.3.11 the release pipeline picks
  "the largest video" and refuses everything else with `errNoVideo`, so every ROM
  torrent fails. `release.file` and `release.fileIndex`
  ([ether#479](https://github.com/braedonsaunders/ether/issues/479)) are what make a
  ROM torrent openable; they shipped in v0.3.11 (`cd93361`, 2026-11-15) and are
  verified at that tag. **v0.3.10 shipped the day before, so the gate is not
  obsolete** — an operator who has not upgraded is still on the release where this
  fails. A plugin cannot ask the host its version (the manifest has no
  minimum-version field), so the operator states it; with the flag off, `resolve`
  refuses with that reason rather than promising a stream that will fail.

## Failure semantics

- A provider error is not evidence of availability, a cache hit, or a match.
- A blocked, rate-limited, or layout-changed source produces an **unresolved candidate**, never a near-match substitution and never a partially verified stream.
- An enabled key that fails to load is reported, not silently replaced.

## BIOS

BIOS handling follows the same rules: a file enters the content-addressed permanent cache only after its trusted hash matches the manifest, and an unidentifiable file is reported as missing rather than substituted. See [bios.md](bios.md).

## Further reading

- [Matching pipeline](matching.md) — the gate, scoring, and verification rules providers feed into.
- [Architecture](architecture.md) — how a resolved source becomes a served byte stream.
- [ADR-0002](../adr/0002-provider-agnosticism.md) — why providers are separate units.
