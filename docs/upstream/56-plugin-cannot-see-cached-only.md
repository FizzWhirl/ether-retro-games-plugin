# plugins: a kind resolver cannot tell whether the owner allows uncached torrent downloads, so it cannot offer one safely while another copy is still being prepared

*Filed 2026-11-27 as [#853](https://github.com/braedonsaunders/ether/issues/853). Checked at v0.3.22 (`37b6e0200`).*

## What happens

A kind resolver finds a torrent through `indexer_search` that the owner's debrid does not hold yet. If
the owner turned "Cached torrents only" off, offering it without `cachedOnly` is useful: Ether queues it
on the debrid (`settleUncachedReleases`, `internal/plugins/adapters/kindresolver.go:3078`) and the
client is told `preparing` until it is ready.

The resolver has to choose between that torrent and `pending` (a slower copy it is preparing in a job),
because a reply with `pending: true` ignores its `sources` (`Manager.Call`,
`internal/plugins/pending.go`). With "Cached torrents only" **on**, answering with the torrent fails the
play (`core.UncachedError` with `CachedOnly: true`, which `openFailure` in
`internal/plugins/frontendadapter/media.go` does not answer as `preparing`) where `pending` would have
kept the client waiting for the other copy. With it **off**, answering `pending` wastes the chance to start the torrent.

The resolver cannot tell which: `KindResolver.debridCachedOnly()` (`kindresolver.go:2992`) is private,
and no `sources.resolve` kind or host call reports the owner's debrid policy.

## What would help

1. **Report the policy to a plugin with `permissions.sources`**: for example a `kind: "debrid"` query
   answering `{enabled, cachedOnly}` (what `debrid.Service.Status` already holds, without providers'
   credentials), or `cachedOnly` on the `release_files` / `debrid_check` answer.
2. Or let a resolve answer **both**: `sources` to try now and `pending` to fall back to, so Ether queues
   an uncached torrent when the owner allows it and keeps the client on `preparing` otherwise.
