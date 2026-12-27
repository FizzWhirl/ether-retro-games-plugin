# ADR-0005: Adopt Ether v0.3.10

- **Status:** Superseded by [ADR-0008](0008-adopt-ether-v0.3.11.md), and since by the
  v0.3.14 pin in [upstream/contract.md](../upstream/contract.md). The Python plugin
  whose minimum it set was deleted ([ADR-0009](0009-hosted-only.md))
- **Date:** 2026-11-14
- **Supersedes:** the pending-release assumptions recorded in
  `docs/upstream/assumed-contract.md` (replaced by
  [upstream/contract.md](../upstream/contract.md))
- **Amends:** [ADR-0003](0003-runtime-remote-sidecar.md),
  [ADR-0004](0004-catalogue-universe-and-availability.md)
- **Related:** [ADR-0001](0001-adapter-authentication-strategy.md),
  [ADR-0002](0002-provider-agnosticism.md)

## Context

Ether `v0.3.10` (tag `16053c6`) shipped all six changes this repository asked
for. Each was verified in the source at the tag rather than taken from the
release notes; the shapes are recorded in
[upstream/contract.md](../upstream/contract.md). Three of the six change what we
should build, one reverses a decision, and two change nothing because they need a
hosted runtime.

The release also makes visible a gap that predates it: the manifest declares
`catalog_provider` and `kind_resolver` with a `Platform → Game` kind, and the
sidecar implements neither. `plugin.py` registers a frontend adapter and a setup
test, and nothing else. No item is ever upserted, so the declared library is
empty in the console and its sorts and facets have nothing to sort or count. The
adapter serves its own SQLite catalogue, so users see content — but the native
half of the plugin, which the manifest promises, does not exist.

## Decision

### 1. The pin moves to `v0.3.10`, and the schema becomes the structural authority

`schemas/plugin-manifest.v1.json` is re-vendored unmodified from the tag and this
repository's manifest validates against it with zero errors.

`scripts/check_manifest.py` splits in two: JSON-Schema validation for structure
(identifier format, version, kind, capability vocabulary, declared shapes), and a
shrunk hand-written checker for the cross-field rules a schema cannot express
(a facet must name an indexed field, a field may not shadow an envelope key,
levels and adapters and setup steps must agree with each other).

Rejected: keeping the old single-purpose checker. It duplicated rules the schema
now owns, and two implementations of one rule is exactly the drift the request
existed to remove.

### 2. Year and rating are facets; no duplicate fields

`browse.facets` gains `year` and `rating`, which v0.3.10 accepts directly from the
item store's columns. The `releaseYear` / `userRating` parallel fields proposed in
[plan.md](../archive/plan.md) are **withdrawn**, not deferred: they existed only to work
around this gap.

`released` is legal but not declared, because our items do not publish a release
timestamp to the item store. Declaring a facet over a field we never populate
would produce a picker with one empty bucket.

### 3. Owner-level filtering is delegated, for four fields only

Library rules are now available on plugin libraries, so owner-side show/hide is
the host's job. But the editor offers a fixed vocabulary, filtered for plugin
items to `year`, `rating` and declared indexed fields whose key matches a known
alias. Of our fields only `genre` and `language` match. `region`, `platformSlug`,
`format` and `size` do not.

Consequently: filtering by **year, rating, genre or language** belongs to the
owner and we build nothing. Filtering by **platform, region or format** stays
ours, in ingest settings and browse facets.

Rejected: renaming `region` to `country` to buy rule support. It would work
today, and it is tempting, but it names a DAT region token ("World", "Europe")
as a country, and it is a vocabulary change made to satisfy a UI alias. Recorded
as an open question in [filters.md](../archive/filters.md) instead; if owner-side region
filtering turns out to be a real need, that is the cheap experiment.

### 4. We do not declare items `unavailable` — yet

v0.3.10 lets an item say why it cannot be played, and keeps it visible. We will
not use it, because no library rule can test the flag and there is no hide
switch, so declaring a title unavailable puts a visible, unplayable entry in the
library with **no owner-side way to remove it**.

[ADR-0004](0004-catalogue-universe-and-availability.md) chose default-hide for
titles we know exist and cannot serve. Omitting them remains the way to honour
that. `availabilityGate: "badge"` remains our own visible-marker path, rendered by
the adapter, because we control it.

This is a reversal of the split recorded in ADR-0004's second amendment, which
assumed owners could hide unavailable items with a rule. They cannot.

### 5. The runtime stays remote

`folders.hash` and the `file` playable-source pattern both require the hosted
runtime: the SDK returns "requires the hosted runtime" for all four folder-hash
calls, and both local-file paths check `RuntimeKind() == "hosted"`. Local files
therefore stay on a mounted path the sidecar hashes itself, exactly as
[ADR-0003](0003-runtime-remote-sidecar.md) decided.

The revisit condition in ADR-0003 loses its strongest objection and keeps one: the
256 MiB ceiling is gone for background jobs (background `hashStart` has no
cap), so a hosted scanner could now hash a PS2 image. The remaining question is
narrow — is a hosted rewrite worth losing `providers/`, streaming DAT parsing and
the single verification implementation? **Not decided here.**

### 6. The native item store becomes the next build

Since `frontendAdapters[].libraries` binds the adapter to a library that the kind
declaration creates, the kind cannot simply be dropped: an adapter with no
library key is invalid. A declared catalogue that never syncs is the same class of
misrepresentation as the version string that promised a device-auth flow the
adapter did not have, and it was fixed the same way — by building it.

So the plan's centre moves to populating the item store from the catalogue the
sidecar already builds: one upsert pass over the DAT-backed catalogue, then
children and playable leaves. v0.3.10 is what makes that cheaper than it was —
owner filtering, year/rating facets and honest unavailability all arrive without
plugin-side UI.

Not decided here: whether the store becomes the source of truth for the adapter
too, or the SQLite catalogue keeps that role and the store is a projection.

## Consequences

Accepted:

- One less implementation to maintain (the manifest checker), and a manifest that
  is validated by the same schema every other content-kind author uses.
- Two filters we planned to build no longer exist.
- The plugin still ships an empty native library until the sync is written. That
  is a known, recorded gap rather than an oversight, and it is the top item in
  [phases.md](../archive/phases.md).
- `unavailable` stays unused even though it is shipped, for a reason that could
  disappear: Ether could add a hide switch or an availability rule field.

Rejected:

- **Declaring `unavailable` now.** It would look honest and behave dishonestly:
  visible dead entries with no owner control.
- **Dropping the kind capabilities** to match the adapter-only implementation.
  The adapter's library binding requires a declared kind, so this is not
  available without changing how the adapter is published.
- **A hosted rewrite**, on the strength of the new hashing service. Still a
  rewrite of the verification core, now without the size argument.
- **Renaming `region` to `country`**, on vocabulary grounds.

## Follow-ups

1. Build the kind sync, then delete `present.adapterOnly` only when a native
   presentation exists to fall back to.
2. Re-run `tools/grout-validation` against a real Ether listener. Unchanged and
   still outstanding.
3. Remove the `assumed` status from `docs/README.md` once no document uses it;
   nothing is assumed today.
4. Re-check, when Ether next releases, whether `unavailable` gained an owner-side
   hide, and whether the rules editor offers `region`-style keys.
