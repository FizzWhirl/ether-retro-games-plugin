# 0004 — Catalogue universe is the DAT; availability gates on a candidate, not on bytes

Status: accepted (2026-11-15)

## Context

Two decisions were open in [catalogue.md](../archive/catalogue.md) and both change what a first run looks like:

1. **Universe.** Ether enumerates a complete external catalogue (titles that exist), prunes it to what the host holds, then gates browsing on a verified release. Game metadata could be sourced the same way from IGDB — which lists far more titles than any DAT, including digital-only re-releases. But the identity we verify against comes from a DAT manifest, and IGDB has no hash dumps.

2. **Gate.** Ether hides a title until a playable release exists. For this plugin, "verified" is expensive: it means fetching and hashing bytes through the provider.

## Decision 1 — the DAT is the universe; IGDB is enrichment

An item enters the catalogue because a **DAT record** says it exists, and it stays only if a provider can offer it. IGDB supplies metadata for items the DAT already established.

Consequences:

- **No IGDB-only titles.** A title IGDB knows and no DAT lists is not ingested, however famous. Mostly digital-store re-releases and modern ports — not what an archive or file provider serves.
- **Identity never depends on IGDB.** Stage 2 verification reads hashes from the DAT. An IGDB match can enrich a record but can never promote one.
- **One metadata provider in v1: IGDB. One identity source: the DAT.** No ScreenScraper, no Hasheous. Both hash-native options overlap manifests we already hold; ScreenScraper additionally needs an account and respects tight rate limits. A second provider is added only if a *measured* gap appears — the likely candidate is a platform with no maintained No-Intro or Redump set, in which case the gap is reported as `platform_unmapped`, not papered over.

The falsifier, stated up front: if a chosen set of platforms turns out to want titles the DATs do not carry, the universe decision is revisited. It is not revisited on the strength of one missing game.

## Decision 2 — gate on a candidate, not on verified bytes

An item is **browsable when at least one provider returns a candidate** — a declared path to a source that matches the DAT's expectation. Bytes are verified at resolution time, per request, and only then.

- **Not** "verified before browsing": hashing every title at ingest means fetching every title at ingest. That is the whole library downloaded to fill a menu.
- **Not** "everything browsable": a title with no candidate is a download that fails after the user has chosen it. A pre-flight search is cheap; a failed fetch is not.
- **Default is `hide`**, matching Ether's behaviour. A title with no candidate is absent, not greyed out. The owner may set `availabilityGate: "badge"` to list it with a marker instead — useful while a provider is misconfigured and you want to see what is missing.

The gate therefore measures *"can this be fetched?"*, not *"has this been fetched?"*. Cache status is reported honestly from the provider and is not a second gate — see the `Debrid.CachedOnly` note in [plan.md](../archive/plan.md).

A corollary worth stating: an empty library means the providers returned nothing, not that verification failed. Those are different failures and the plugin reports which.

## Consequences

- Ingest needs only a DAT and a provider search per item — no byte fetches.
- A broken provider empties the library rather than filling it with dead links.
- Resolution remains the only place bytes are verified, so verification cost is per download, not per title.
- IGDB-only titles never appear, which is a deliberate narrowing and should be said plainly in the README rather than discovered by a user searching for a game.

## Amendment (2026-11-13): Hasheous

The decision above dismissed Hasheous in one clause — "both hash-native options
overlap manifests we already hold". That was true and incomplete.

Measured later:

- Hasheous distributes **633 per-platform dumps** containing `Crc`, `Md5`, `Sha1`,
  `Sha256`, `Size` and `RomType` per ROM, free and with **no account**.
- It is derived from TOSEC, MAME, MESS, Redump and No-Intro — so the overlap claim
  stands. It is **not an independent authority**, and a record from No-Intro
  cannot be corroborated by a Hasheous hit that came from No-Intro.
- It **is** the only free path to Redump and No-Intro coverage, and it covers 14 of
  the 15 platforms that were otherwise operator-supplied.

So the position is refined, not reversed:

1. **The DAT still defines the universe and identity** (unchanged). A Hasheous
   lookup may never mark something playable, because it answers "what is this
   file?" and not "is this the record the catalogue meant to serve?".
2. **Expected hashes may come from either place.** A Hasheous dump inverted into
   the index is a distribution channel for the same authorities, recorded with its
   own provenance, so `dat_key` still says which source vouched.
3. **Bulk reuse of Hasheous dumps is an open question.** Nothing found states
   terms. It must be asked before this ships, not assumed because the endpoint is
   open.

Details and the live evidence are in [authenticity.md](../archive/authenticity.md).

## Amendment (2026-11-14): the host half shipped, and we are not using it

[#451](https://github.com/braedonsaunders/ether/issues/451) shipped in v0.3.10: a
synced item may declare `unavailable: {code, detail}`, and Ether stores it, keeps
the item **visible**, renders the reason where it renders its own not-playable
reasons, refuses to resolve it or anything beneath it, and clears the declaration
on the next upsert that omits the field.

Decision 2 above said **default hide, with a badge opt-in**. Ether kept items
visible by default — and, verified in the source, **no library rule can test the
flag**, so an owner has no way to hide what a plugin declares unavailable. The
premise of the planned split ("owners can hide them with a rule") is false.

Consequently the policy does not split after all. **We keep omitting titles we
cannot serve and do not emit `unavailable`**, because declaring one would put a
visible, unplayable entry in the library with no owner-side way to remove it —
the exact failure this gate exists to prevent. `availabilityGate: "badge"`
remains our own visible-marker path, rendered by the adapter, because we control
it.

What survives unchanged: the gate still measures *"can this be fetched?"*, the
pre-flight candidate search is still ours, and an empty library still means the
providers returned nothing. What was withdrawn: the claim that the host would
take over the reason copy. The decision and its consequences are recorded in
[ADR-0005](0005-adopt-ether-v0.3.10.md), and the verified shapes are in
[the upstream contract](../upstream/contract.md#05--declared-unavailable-items).

## Related

- [catalogue.md](../archive/catalogue.md) — the model this amends.
- [platforms.md](../archive/platforms.md) — mapping, and what happens when a platform has none.
- [ADR-0003](0003-runtime-remote-sidecar.md) — the runtime constraints these decisions live inside.

## Amendment (2026-11-25): every catalogued game is shown

Decision 2's default, `hide`, was never built: every game the DAT lists and 1G1R keeps is published.
On 2026-11-25 the owner decided that is the behaviour to keep. A game nobody holds today stays listed,
because a release can appear later (a set is added to an archive, a debrid caches a torrent) and the
owner can add indexers or providers at any time; hiding it would make the library depend on what was
reachable on the day it was built. A play of such a game answers "no playable source" and is asked
again on the next play. There is no `availabilityGate` setting.

Measured the same day, downloading each platform's smallest game through the RomM API: 24 of 73
served; most of the rest had no copy in any index the plugin reads (often homebrew, demos and
TOSEC oddities).
