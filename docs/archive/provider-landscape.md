# Provider architecture: what comparable projects converged on

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

Checked 2026-11-13 against Prowlarr/Jackett documentation, the yt-dlp README, and RomM's README. This page records what the ecosystem actually does, so the design in [providers.md](providers.md) is a considered position rather than a guess.

## The two implementations that matter

**Prowlarr / Jackett** — indexers for the \*arr stack. Over 500 trackers supported, and the mechanism is **declarative YAML**, not code:

> "Using definitions files it's possible to support many trackers or even indexers without having to write native C# code. All you need is a little knowledge about HTML and CSS selectors."

Definitions live in a **separate repository** (`Prowlarr/Indexers`), contributed by pull request. The format is **versioned** with dated deprecations (v1 retired 2021, v2 retired 2022, v11 current), and each version ships a **JSON Schema** with a validation script that CI runs. The schema is validated per file, not just per release.

**yt-dlp** — thousands of sites. The mechanism is **Python extractor classes**, in-tree, with a **plugin system** for out-of-tree ones loaded from `yt_dlp_plugins` namespace packages in config directories, `/etc`, `PYTHONPATH`, or zip/wheel archives.

## Consensus points

1. **The core is an engine; per-source knowledge is isolated.** Neither project puts source-specific logic in its model layer. Prowlarr's engine is C# and never changes when a site is added; yt-dlp's `YoutubeDL` core is separate from its extractors.

2. **Declarative where the site has a uniform shape; code where it does not.** 500+ sites are covered by YAML because they are all "request a search page, select rows, map fields". yt-dlp needs code because each site needs real logic (signing URLs, fetching tokens). The discriminator is the *shape of the site*, not the preference of the author.

3. **Definitions live outside the application repository**, with a schema, versioning, and CI validation. Prowlarr's definitions repo is the mature form; the app is only the engine.

4. **Naming supported sources is the norm.** yt-dlp publishes `supportedsites.md`, generated from code. Prowlarr publishes a "Supported Indexers" wiki page and runs a dedicated site for **indexer requests**. Nobody treats a public list as the problem; the line is content, not names.

5. **Rate limiting is a first-class definition field.** Prowlarr's header block includes `requestDelay` — "the number of seconds in between requests to a site… mainly used for sites that limit the number of requests per period with a temporary block."

6. **Breakage is expected, so the update channel is separate from the app release.** yt-dlp ships a `nightly` channel specifically because "the latest `stable` release is often 'stale' and prone to external breakage (i.e. sites changing things on their end)". Prowlarr's definitions update independently of the binary.

7. **Loaded code is trusted, and that is stated plainly.** yt-dlp's plugin section says: "**all** plugins are imported even if not invoked, and **there are no checks** performed on plugin code. **Use plugins at your own risk and only if you trust the code!**" Discovery is by naming convention (`*IE`/`*PP`), with an underscore prefix meaning private.

## What the games ecosystem does

**RomM does not acquire content.** Its providers are *metadata* sources — IGDB, Screenscraper, LaunchBox, MobyGames, SteamGridDB, RetroAchievements — and its library model is "scan and enrich your library". Clients (Grout, Argosy) download **from RomM**. There is no upstream download-provider concept for this plugin to mirror.

**Hash identity is the established pattern in this space.** RomM's own "friends" list includes Hasheous (hash lookup mapping ROMs to metadata) and Playmatch (matching ROM hashes to games). Identity by checksum is normal here; content verification is what a *library* does and an *indexer* does not.

## Consequences for this design

Where the design matches consensus:

- Core/engine plus isolated per-source units: **yes**.
- Rate limiting per source: **yes**, and it is mandatory rather than optional.
- Plain warning that loaded provider code is trusted, not sandboxed: **yes**, mirroring yt-dlp's wording rather than inventing a security claim.
- Naming convention for discovery (`PROVIDER`, underscore for private): the same idea as `*IE` and private prefixes.

Where the design is behind consensus, and should catch up:

- **Declarative descriptors are missing.** The strongest precedent for a 500-source ecosystem is configuration, not Python modules. A descriptor covering "base URL, search path, row selector, field map" would handle most simple sources; code stays for the awkward ones.
- **Versioned schema + CI validation of definitions** is absent. Prowlarr versioned its format four times and still validates every file; a provider format with no schema and no validator will rot quietly.
- **Independent update path** is absent. Providers that break when a site changes need updating without a plugin release.
- **`SearchRequest` is thinner than the ecosystem's.** Prowlarr's search modes carry query, season, episode, year, imdbid, tmdbid, and category. Ours carries a single query, a platform slug, and a title — insufficient for the region/revision scoring the matching rubric already assumes.

Where the design deliberately diverges:

- **No bundled source definitions.** Prowlarr bundles 500+; this repository bundles one general provider. The reason is role separation, not engineering: the plugin is a component of someone else's deployment, and a bundled catalogue of content sources is a different product with a different liability.
- **A public supported-source list is not maintained here.** Precedent says a list is normal; this project still declines to maintain one, because the list would be a catalogue of where to get specific content rather than a list of services with APIs.
- **Content verification is mandatory.** No comparable tool verifies what it retrieves, because none of them is a library. Copying that precedent would be the one place where following consensus is wrong for this project.

## Not verified

- Which sources in the indexer ecosystem still work, and how often definitions actually break. No maintenance statistics were collected.
- Whether Prowlarr's declarative shape covers ROM sources specifically. Its selectors assume search-result listings; a source that pages through directories or exposes per-game archives may not fit without code.
