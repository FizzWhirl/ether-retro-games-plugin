# ADR-0006: Verify against a provider's own published digest

- **Status:** Accepted
- **Date:** 2026-11-15
- **Amends:** the "never serve unverified bytes" rule as applied to *disc images*,
  by widening what counts as verification
- **Related:** [ADR-0002](0002-provider-agnosticism.md),
  [content-serving.md](../archive/content-serving.md), [archive-search.md](../archive/archive-search.md)

## Context

The project's central rule is that no byte reaches a client without a digest check
against the catalogue. That rule has always been affordable for cartridges and
impossible for discs, and the reason is arithmetic rather than policy.

`resolve` is a **viewer request path**: Ether clamps it to **5 s**

> **Correction 2026-11-16.** This said 30 s. 30 s is `DeadlineFor`'s `default` arm, which a
> `/ether/v1/kinds/…` path never reaches: `internal/plugins/manager.go` lists that prefix
> explicitly and gives `/resolve` and `/match` **five seconds** (everything else under the
> prefix gets ten). `wasm.ViewerRequestPath` names the same prefix, so both agree. The code
> always used 5 s (`ROUTE_BUDGET_MS.resolve`); this prose was wrong, and it made the budget
> look six times more generous than it is.
>
> Measured on live archive.org the same day: a resolve over ~30 metadata reads took **13.6 s**,
> and one single `/metadata` response took **21.1 s**. Against a five-second deadline that is
> not a slow call, it is a killed one. The consequence is argued in
> [time-to-play.md](../archive/time-to-play.md): the search tier cannot be relied on inside a viewer
> path, which is what the index is for.
(`internal/plugins/wasm/background.go`, `ViewerRequestPath`). A 4 GB PlayStation 2
image is about 200 s at 20 MB/s, so no amount of code makes that download finish
inside the call. Grout is not the constraint — its own download timeout defaults to
**60 minutes** (`settings/config.go`, `DownloadTimeout`), so it would wait happily.
The constraint is Ether's deadline on the call that hands it the URL.

Three ways out were considered:

1. **Download inside resolve.** Fails for discs. Current behaviour for cartridges.
2. **Stream unverified** — return a `range` source and let Ether pass bytes through.
   Playback starts instantly and verification never happens. This is what every
   other ROM manager does, and it is what the rule forbids.
3. **Verify without downloading.** Requires a digest of the remote bytes that we can
   trust.

Option 3 is possible because archive.org publishes per-file digests in
`/metadata/{identifier}`: `sha1`, `md5` and `crc32` for each stored file. A candidate
can therefore be checked against the catalogue with one small JSON call, and the
digest describes the same bytes a download would return.

A fourth option — stream now, verify in the background — was rejected on evidence:
Grout decides "already downloaded" with a **file-exists check**
(`catalog/downloaded.go`, `IsDownloaded` → `cfw.RomLayout.IsDownloaded`), so it never
re-downloads. A verification that arrives after the client has saved the file helps
only the next device, which is not good enough.

## Decision

**A provider's published digest counts as verification when it matches ours.** It is
the same evidence the rule asks for — a cryptographic digest of the exact bytes —
supplied by someone other than us. The rule is therefore unchanged in substance and
widened in source.

Concretely, resolution is ordered cheapest-first:

1. A blob already verified and cached for this digest.
2. A candidate whose **published** digest matches → `range` source, no download.
   This is what lets a disc image play on first request.

   > **Amendment 2026-11-21: this tier was never reached by a play until
   > [ADR-0032](0032-stream-what-a-published-digest-proves.md).** Once playback was split from
   > searching (`answerFromLocal` answers from local state; the `prepare-item` job runs
   > `resolveItem`), the job found the match and discarded the `range` answer, and the retried play
   > deferred again. ADR-0032 makes the job remember it and playback answer it, and adds the set
   > index's loose files by digest. The intent here is unchanged.
3. A direct file with no published digest, under the inline limit → download, verify,
   serve the cached blob.
4. A file inside a provider ZIP → download the archive, verify the member by CRC32
   and size, serve it as a `container` source.

Choices inside the decision, each made for a reason:

- **Match on the digest, never the name.** A MAME softlist calls a file
  `sns-y5-0.u1` where a No-Intro set calls the same bytes
  `Claymates (USA).sfc`. A name match found *nothing* in a live sample.
- **CRC32 is accepted only with a size that agrees** — the same corroboration rule
  already applied to downloads. It is 32 bits over tens of thousands of records.
- **The search query omits region and revision tokens.** Measured:
  `title:(Clay Fighter USA)` returns 0 live where `title:(Clay Fighter)` returns 4.
- **Only ZIP wrappers are inspected.** `archive.open` is ZIP-only, so a `.7z` could be
  served by Ether but not verified by us. Measured: 31 of 42 wrappers are ZIP.

## Consequences

**Good.** A disc image can play on first request, verified, with no prefetch step and
no timeout — when the provider publishes a digest. Prefetch stops being mandatory for
playback and becomes pre-warming. The app can now be verified on Grout's own terms:
it downloads, so it gets a URL, and it never waits on a 30 s budget.

**Bad, and measured rather than hoped.** Coverage is low. Samples taken 2026-11-15:

| Sample | Verified by published digest |
|---|---|
| 16 titles sampled mid-catalogue (gb, snes) | 12.5% |
| 20 titles sampled mid-catalogue (nes, gba) | 5.0% |
| 14 well-known titles | 2 of 14 |

The misses are of two kinds, and only one of them is our fault. Mostly archive.org
holds a **different dump** — often a hack or another revision — and refusing those is
the rule working correctly. Partly, though, the queries are not finding the item that
does hold our bytes, which is a recall problem to keep measuring rather than a policy
problem.

**So prefetch stays.** It is not vestigial: it is the only path for a disc image whose
provider publishes nothing we can match. The honest description of the system is
"cartridges play on first request; discs play on first request when the source
publishes a digest we can verify, and otherwise need the prefetch pass".

**What would change this.** A provider that publishes digests reliably (a proper DAT
mirror) would make tier 2 the norm rather than the exception. So would a host service
that hashed a URL server-side, which would remove the 30 s constraint entirely and
make every tier uniform.

## What was not done

- **No streaming without a digest.** Option 2 remains rejected. If it is ever wanted,
  it needs its own ADR, because it changes the product's promise rather than its
  implementation.

  **Superseded 2026-11-16 by [ADR-0010](0010-stream-unverified-as-last-resort.md),**
  which does exactly that: it permits unverified streaming as the *last* tier, after
  every verified path has failed. The rejection above stands for every other tier.
- **No 7z member verification.** It would need `archive.open` to support 7z, or a
  guest-side decompressor.
- **No upstream request.** `range` is a documented playable source and archive.org
  honours byte ranges, so nothing was filed. The one thing worth watching is that
  `kindstream` demotes a `range` source to a full cache download when the host cannot
  range — acceptable, since that download happens in Ether rather than inside our
  30 s call.
