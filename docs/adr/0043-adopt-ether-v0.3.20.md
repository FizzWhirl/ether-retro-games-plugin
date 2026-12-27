# ADR-0043: Adopt Ether v0.3.20

- **Status:** Accepted
- **Date:** 2026-11-24
- **Related:** [ADR-0040](0040-adopt-ether-v0.3.18.md) (the previous pin), [ADR-0033](0033-adopt-ether-v0.3.17.md)
  (the ten-minute download bound), [ADR-0034](0034-debrid-first-for-small-files.md) (debrid first),
  `docs/upstream/contract.md`

## Context

v0.3.19 (2026-11-23) answered most of what this plugin had filed: #730 (a download cut at ten
minutes), #733, #734/#736 (plugin sources opened one at a time, in fixed order), #735, #746 (a download
TorBox queues read as refused) and #712. v0.3.20, the same day, fixes only marketplace installs. The
owner asked to move the pin and adopt what applies, and the plugin keeps no path for an older host.

Read at the `v0.3.20` tag (`26d15a67b`), for every file the contract cites that the two releases
changed: `host_data.go` and `wasm/wasm.go` (#730), `kindstream/kindstream.go` (#734/#736, `0d5e938c4`),
`debrid/torbox.go` and `service.go` (#746), `hosted.go` (`sources.resolve`'s answer, `media.probe`),
`adapters/kindresolver.go` (`e66c4a65c`: pending indexer searches answered as preparing, not used
here), `kinditem.go` (`SourceResolveResult`). One migration (`sessions` 11, two columns on
`plex_sessions`) touches nothing of the plugin's.

## Decision

1. **Downloads run to the job's deadline and resume** (#730). `BlobStore.fetch` asks every
   `http.fetchToCache` for `timeoutMs` 2 h and `resume: true`; Ether holds a viewer path to ten minutes
   whatever is asked. `ONE_FETCH_BYTES` becomes the manifest's `fetchBytes` (4 GiB) and a job's
   download is bounded by its share of the cache, a quarter (**2 GiB, up from 768 MiB**): every CD
   image and most PSP and small DVD images are now downloaded and verified whole instead of streamed
   by range. `http.hash`, which #730 did not change, keeps its own 768 MiB bound (`ONE_HASH_BYTES`).
2. **Copies of one SHA-1 share a tier** (#734/#736). The debrid-first answer for a small file offers
   the debrid's copy and archive.org's of the same digest; `sameTier` gives them `tier: 0`, so Ether
   races them and keeps whichever it measures faster, a stalled one overtaken after 2 s. Sources
   without a proven digest keep their place.
3. **An uncached release is offered last, not dropped** (#708, #746). `rankByDebridCache` dropped
   releases the debrid does not hold, on the v0.3.17 behaviour that a plugin release was always
   cached-only; Ether now follows the owner's setting and follows a download TorBox queues, so held
   releases come first and the rest follow.
4. **Not adopted:** `indexer_search` streaming (#733; the plugin calls no `indexer_search`),
   `media.probe` and duration checks (#712; nothing here is video), background `usenet_check` (#735;
   no Usenet), plugin screens and branching item levels (new features, no current need).
5. `schemas/plugin-manifest.v1.json` is re-vendored from the tag.

## Consequences

- A disc game up to 2 GiB from archive.org is downloaded and verified by the job, then served from the
  cache, where a 768 MiB–2 GiB one was streamed by range at Ether's range-read rate.
- The test instance runs v0.3.20 from 2026-11-24 (`/private/tmp/ether-v0320-bin`, built from the tag).
