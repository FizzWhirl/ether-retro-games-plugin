# Matching pipeline

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The objective is to select a source only when its identity is sufficiently supported. The [Ether](https://github.com/braedonsaunders/ether) resolver contract and provider APIs must be verified before implementation. Relevant precedents include the two-query pattern per [ROMarr](https://github.com/romarr/romarr), library organization in [Gamarr](https://github.com/gamarr/gamarr), verification concepts in [Igir](https://github.com/emmerich/igir), and stream orchestration in [AIOStreams](https://github.com/Viren070/AIOStreams).

## Pipeline

1. Normalize the requested title, platform slug, region/revision, and known DAT metadata. Preserve the original client title for diagnostics and manual review.
2. Search configured sources. For each provider, search packs and individual titles as supported; do not assume category labels are consistent.
3. For debrid candidates, call Ether's `debrid_check` helper with candidate info hashes. Its SDK contract requires `permissions.sources: "search"` and returns a `cached` flag; a helper exists, so basic checks need not call each provider API directly.
4. For debrid candidates, report the cache status you observed and let Ether's **`Debrid.CachedOnly` setting** decide whether an uncached candidate may be acquired. That setting is the single source of truth; this plugin does not run a second, competing policy. What the plugin must still do is tell the truth: `unknown` or a failed check is never reported as `cached`.
5. For direct-download (DDL) candidates, report cache-check as not applicable; do not treat that as a cache hit or route the candidate through the instant-play path. Fetch to temporary storage, then verify using the best supported format-specific identity check before exposing any bytes.
6. Inspect eligible candidates and score only those with recorded evidence. Reject ambiguous or contradictory results; allow a user-selected manual override without rewriting the candidate's verified facts.

The inspected Ether rank-key template gives cached candidates a score bonus, and Ether's resolver routing prefers cached torrents only within an equivalent quality group. Neither is a policy: the owner's `Debrid.CachedOnly` setting is, and its value is part of the resolver's cache key, so changing it invalidates cached search results. The plugin's obligation is narrower than it first appears — never report `unknown` as `cached`, and never claim instant play for a candidate whose status was not established.

## Search and provider gate

Category tolerance means trying sensible category variants and not depending on one indexer's taxonomy; it does not mean accepting a weak title match. Use platform, title, region, revision, archive/member names, and known hashes where available. Deduplicate equivalent results across indexers and providers.

Use one source-neutral contract:

| Operation | Purpose | Cache result |
|---|---|---|
| `search` | Find candidate source records from configured providers. | Does not establish cached availability. |
| `cache_check` | Determine whether an instant-play provider already has the identified candidate. | `cached`, `not_cached`, `unknown`, or `not_applicable`. |
| `resolve` | Return a streamable or fetchable source for the candidate through the provider's supported mechanism. | Must not silently acquire an uncached debrid item. |

`not_applicable` is reserved for sources that do not offer a cache concept, such as a configured direct-download provider. It is not equivalent to `cached`: DDL candidates follow the verified-fallback path and must be fetched and verified before serving. `unknown` and errors are never reported as `cached`.

Ether's `ResolveSources` abstraction covers `indexer_search`, `debrid_check`, and `debrid_acquire`. Prefer the shared `debrid_check` operation for the debrid gate; use provider-specific APIs only if the Ether helper lacks a required capability. The provider layer must isolate search, cache eligibility, source metadata, and retrieval capability, and document provider-specific limits:

- [TorBox](https://torbox.app/) — check cached availability using its `checkcached` operation.
- [Real-Debrid](https://real-debrid.com/) — check instant availability for the candidate.
- [AllDebrid](https://alldebrid.com/) — add-and-check the candidate, then accept only if the operation establishes cached availability; verify side effects and API semantics.
- [Debrid-Link](https://debrid-link.com/) — use bare-hash availability checking where supported.

These provider operations are references, not verified request shapes for direct plugin calls. The Ether helper implementation was confirmed in the inspected Ether source; current provider-side limits, privacy implications, and live behavior still require verification. A provider check failure is not proof of cache availability.

## Direct-download fallback

DDL is an optional verified-fallback class, not an instant-play backend. Provider configuration and use are the operator's responsibility. A DAT match proves file identity; keep provider/source metadata separate from hash evidence. This repository defines the generic interface and does not provide source-specific scraping integrations.

All sources are configured by the operator at runtime. A provider is a separate unit behind the contract in [providers.md](providers.md); this repository ships one general-purpose implementation and names no other source. Each provider carries its own discovery rules, so the core stays neutral while search still knows how its service is organised. The setup wizard should default to whatever the operator has enabled.

Out of scope: shipping content, credentials, or a source list. Verification rules are shared and never delegated to a provider's own claim of a match.

DDL providers implement `search` and `resolve`; `cache_check` returns `not_applicable`. Never interpret that result as cached debrid availability. On resolution, retrieve the complete candidate to temporary storage, verify expected size and trusted DAT checksum (including the relevant archive member where applicable), and only then hand verified bytes to Ether's serving path. No unverified prefix or partial client range may be exposed before verification completes. This intentionally trades first-access latency for deterministic verification.

Fallback order is policy-driven: try sources in the order set out in [sources.md](sources.md) — verified provider results first, then Ether's own indexer/debrid candidates. Local files would rank ahead of both once they exist. Acquisition policy for debrid is the owner's `Debrid.CachedOnly` setting. Schedule and rate-limit each configured provider independently; provider failures or unavailable trusted hashes must stop automatic serving.

A blocked, rate-limited, or layout-changed provider produces an unresolved candidate, never a near-match substitution and never a partially verified stream.

Verification is mandatory regardless of provider. Every automatically served candidate must match trusted identity data using the appropriate checksum (CRC32, MD5, SHA-1, or a format-specific equivalent) and expected size. The provider interface has no trust shortcut: candidates must pass the same identity checks.

## Resolution order

Order is policy, not ranking. Within every enabled provider, prefer a source that stores the content directly over one that wraps it, because a wrapper's checksum does not establish the content's identity and serving it needs an extractor.

Across providers, the operator's configured order applies. No rule ever permits an uncached debrid acquisition, and no rule permits serving a candidate before verification completes.

Every provider reports one cache result. `not_applicable` means there is no cache concept; it is never a cache hit and never routes a candidate down the instant-play path. No provider is trusted on its own claim of a match. Details are in [providers.md](providers.md).

Every one of these reports `cache_check: not_applicable`. None of them may be routed through the instant-play path, and none of them is trusted on the site's own claim of a match. Details, verified/unverified status, and operator conditions are in [providers.md](providers.md).

## Live search and rate-limit gate

Pack-first searching has not been validated against live indexers. No indexer credentials, debrid account, or Grout handheld were supplied for this work. Before building broader search abstractions, validate queries against configured providers and record their limits and results.

Provider quotas have not been independently confirmed. Build bounded per-provider concurrency, scheduling, and backoff for rate-limit responses before enabling multiple providers. In particular, verify any TorBox usenet creation limit against current provider documentation rather than treating an assumed hourly quota as universal.

## Verification by format

| Format/source shape | Verification approach | Acceptance condition |
|---|---|---|
| ZIP or compatible archive | Read central directory and compare member size and CRC32 to trusted DAT data. | Required member(s) match; archive name alone is insufficient. |
| CHD | Parse the CHD header and compare its SHA-1 identity with trusted metadata. | Valid header and matching hash for the relevant CHD identity. |
| Raw ROM stream | Fetch the complete candidate to temporary storage, then compare its exact size and trusted hash before serving. | Exact size and trusted hash match; partial ranges are never exposed as verified. This v1 choice sacrifices instant-start playback to avoid serving bytes before the final hash result. |
| Unknown/container format | Identify structure and use a format-specific trusted check, or leave unverified. | No automatic acceptance without a reliable identity test. |

## DAT ingestion and fallback

Ingest platform DAT records into normalized title, size, region/revision, and available checksums. Retain source and version provenance so that verification decisions can be reproduced. Validate DAT schema and update policy before selecting sources. If no suitable DAT identity exists, [Hasheous](https://hasheous.org/) may provide a fallback identification source; verify its coverage, API, and reliability first. Fallback metadata must not be presented as stronger than a trusted DAT match.

## Scoring rubric

Scoring ranks plausible candidates; it never overrides a failed verification check. The weights total 100.

| Evidence | Weight | Reason |
|---|---:|---|
| Trusted checksum match (format-appropriate) | 40 | Strongest identity evidence. |
| Exact platform and DAT title match | 20 | Confirms requested system and canonical title. |
| Expected size and archive member match | 15 | Useful structural evidence; not sufficient alone. |
| Region, revision, and edition match | 10 | Distinguishes variants that share a base title. |
| Provider availability and supported retrieval shape | 10 | Ensures the source can be served through the supported path. |
| Filename/category quality | 5 | Helpful discovery evidence but inherently noisy. |

Automatic acceptance requires a passing identity check and score ≥80, with no contradictory platform, size, or checksum evidence. A candidate lacking trusted checksum data may be surfaced for manual review but is not automatically accepted. Tune the threshold only with test fixtures and measured false-positive behavior.

## Manual override

Allow a user to select among candidates or mark a result unresolved. Record the chosen candidate, evidence, and actor; do not convert the override into a verified checksum claim. Provide a way to clear the override and rerun matching when catalogue or DAT data changes.

## Worked example: a DAT-identified title

Assume a trusted DAT entry for a test title contains a canonical title, expected size, and CRC32; verify the actual record before using it. Search configured providers:

1. Search for pack or title candidates using the source's documented interface.
2. For a debrid candidate, require a positive cache check; do not trigger uncached retrieval.
3. For a DDL candidate, mark cache check not applicable, fetch to temporary storage, and inspect its contents.
4. Accept for automatic resolution only if platform/title and expected member are established and the trusted checksum and size match. The DDL candidate remains a verified fallback, not an instant-play result.
5. If provider results, hash, size, or cache status are unknown where required, do not automatically serve it.
