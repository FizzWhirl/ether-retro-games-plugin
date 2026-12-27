---
labels: enhancement
---

> Filed 2026-11-22 as [#708](https://github.com/braedonsaunders/ether/issues/708). Drafted 2026-11-22 against `preview/0317` (`884876dd8`), the same in v0.3.17
> (`5521241e7`): `internal/debrid/service.go` (`Service.Acquire`, `acquireOn`, `QueueDownload`),
> `internal/plugins/adapters/kindresolver.go` (the `debrid_acquire` stage). No open or closed issue asks
> for it.

**debrid: a plugin's release source is always cached-only, even when the owner turned "Cached torrents only" off**

## What happens

A kind plugin can answer a resolve with a `release` source: a magnet and the file it names. Ether opens
it through `Service.Acquire`, which calls `acquireOn(..., download=false)`, so the provider is asked with
`CachedOnly: true` (TorBox: `add_only_if_cached=true`). A torrent the debrid service does not already
hold is refused at once, `not cached by any debrid provider`, and the verdict is remembered for 30
minutes (`knownFor`, `defaultUncachedTTL`).

The owner's "Cached torrents only" setting (on by default) is honoured only by Ether's own resolver:
with it off, `QueueDownload` sends the best uncached release to the debrid service and the play waits for
it. A plugin's release never takes that path, so turning the setting off changes nothing for it.

## Why it matters

A plugin whose sources are whole-collection torrents (one torrent per set, the plugin naming one file)
can only ever use sets the owner's debrid service happens to hold. Measured with TorBox: of four
public collection torrents of 1,600 to 3,700 files, none was held, so none could play, whatever the
owner chose. It also means #667's `allow_zip=false` only reaches a large torrent the service already
holds, possibly as the zip it made before.

## Proposed

When the owner has turned "Cached torrents only" off, let a plugin's `release` source take the same path
as the resolver's own releases: send the uncached torrent to the first debrid service (with
`allow_zip=false` for TorBox) and answer the open as "preparing" (503 with `Retry-After`, as a pending
resolve does) until it is ready. With the setting on (the default), nothing changes.
