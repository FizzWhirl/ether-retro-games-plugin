# plugins: an adapter reply cannot serve the plugin's own durable blob, so every download of one is copied through the guest

*Filed 2026-11-28 as [#882](https://github.com/braedonsaunders/ether/issues/882). Checked at `integration/0324` (`534dcc1fa`).
Merged on `integration/0324` as `399b657`; adopted in [ADR-0055](../adr/0055-adopt-what-the-pin-already-holds.md).*

## What happens

A frontend adapter that keeps user files durably (`permissions.storage: "durable"`, #856), such as
the save files and save states a game-library client syncs, has to serve them back on download. An
adapter reply's `blob` must be a library-cache ref (`blob:…`). A durable ref (`durable:<sha256>`) is
refused, so the plugin first has to copy the durable blob into its library cache: `cache.read` it in
chunks, then `cache.put` the bytes. In a hosted (QuickJS) plugin that copy runs at about 1.1 MB/s,
because the bytes cross the bridge twice as base64. That stays true when the plugin passes the base64
through without decoding it.

Measured on `integration/0324`: the first download took 7.4 s at 8 MiB and 21.6 s at 24 MiB. At
40 MiB it ran out the adapter call's 30 s and answered 502. Since #870, uploads are staged with
their digests, and a 40 MiB upload was stored in 0.3 s. So the download is now the only thing that
limits file size, far below the route's 64 MiB and the 512 MiB an owner can allow. The library copy
can also be evicted, and then the next download pays for the copy again.

## Why

`OpenFrontendBlob` (`internal/app/frontend_adapter.go`) checks that the reply's `libraryKey` is one of
the plugin's kinds and then parses the ref with `blobcache.ParseRef`, which accepts only `blob:`.
`DurableStore.Open` already checks ownership for `cache.read` (`CacheOpen`). No host call copies a
blob from one namespace to the other: `cache.put`'s `fromBlob` promotes a staged ref only, and only
into the durable store.

## What would help

1. **Let an adapter reply name the plugin's own durable ref**, for example `blob: {ref:
   "durable:<sha256>"}` with no `libraryKey`, opened through `DurableStore.Open` with the same
   ownership check `cache.read` uses. This is enough on its own: a download then streams from disk
   and never enters the guest.
2. Or, failing that, **a host-side copy into the library cache**: `cache.put(libraryKey, name, null,
   {fromBlob: "durable:…"})`, which hard-links or copies on the host.
