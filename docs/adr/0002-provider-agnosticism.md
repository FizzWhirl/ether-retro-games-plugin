# ADR-0002: Providers are separate units

- **Status:** Accepted; **partly superseded by [ADR-0014](0014-indexers-and-providers.md)** (2026-11-19) — the plugin now names its sources, has indexer and provider roles, and builds the r-Roms index at runtime. Shared verification and per-source discovery living with the source still stand.
- **Date:** 2026-11-13
- **Related:** [ADR-0001](0001-adapter-authentication-strategy.md)

## Context

The plugin needs content sources at resolution time. Two designs were available:

1. **Provider implementations live in this repository**, alongside the RomM adapter and the catalogue.
2. **Providers are separate units**, loaded through a contract, with this repository shipping at most one general implementation.

The earlier drafts had drifted toward (1): a provider doc that named specific sources, listed concrete collection identifiers, and recorded working discovery queries. That created two problems. It made the repository a guide to locating particular content, which is not a role it should hold, and it made every new source a change to the core plugin.

## Decision

**Providers are separate units behind a stable contract. The plugin is agnostic and names no source.**

- `providers/contract.py` defines the interface: `search`, `describe`, `cache_check`, `resolve`, plus `key` and `label`.
- `providers/registry.py` loads one bundled provider plus any directories an operator names explicitly in settings.
- `providers/verification.py` holds the identity rules, so they cannot drift between providers.
- The one bundled provider is a **general-purpose archive** (Internet Archive), chosen because it is a general library rather than a source built for particular content. It carries its own source-specific discovery knowledge (how that service's items are organised), because that knowledge is the provider's job and the core cannot do it.
- This repository documents the contract, the mechanics, that one provider, and a synthetic example. It does not name, describe, or address any other source.
- Discovery knowledge lives **in the provider, not the core**. Adding a source means supplying its rules in its own unit, so the core never accumulates per-source branches.
- An operator who wants another provider writes one, places it in their own directory, and enables its key. That is their act, on their responsibility.

## Consequences

Accepted:

- Adding a provider is an operator action, not a change to this repository. The core stays small and neutral, and per-source discovery rules never accumulate there.
- The plugin can still find content: a provider knows how its own service is organised, so search quality does not depend on the operator guessing query syntax.
- Loading an operator directory executes its code. The registry mitigates this by requiring explicit paths, never scanning defaults, and isolating failures per module. The remaining trust decision belongs to the operator, as with any plugin.
- The settings UI is configuration, not installation: enable a key, name a directory, set an order. No in-app provider discovery, because that would make the plugin an unreviewed installer for anything published.

Costs:

- Verification quality now depends on each provider implementing `describe` honestly. This is contained by keeping the identity rules in shared code rather than in providers.
- A provider whose content is wrapped in an archive cannot be served until an extractor can verify a member. That is an accepted unresolved state, not a reason to weaken verification.

## Superseded positions

- The former "source-specific integrations are out of scope" exclusion, replaced by the contract-and-registry model above.
- The former provider document that listed collection identifiers as if they were part of the plugin's configuration; discovery knowledge now lives in the provider that uses it.

## Known gaps against precedent

Recorded in [provider-landscape.md](../archive/provider-landscape.md) with evidence. This decision establishes the separation but does not implement two conventions the ecosystem has settled on:

- **Declarative descriptors.** Prowlarr covers 500+ sources with YAML definitions and no per-source code, because those sources share a listing shape. This plugin requires a Python module for every source, which is more work than most sources need.
- **Versioned schema with CI validation.** Prowlarr versioned its definition format repeatedly and validates every definition file against a JSON Schema. This plugin's contract has no serialized form to validate yet.

Both are additive: a descriptor loader and a schema can sit on top of this contract without changing it.
