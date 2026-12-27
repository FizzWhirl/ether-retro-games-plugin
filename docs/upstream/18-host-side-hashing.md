> Filed: [534](https://github.com/braedonsaunders/ether/issues/534) against v0.3.12.

---
labels: enhancement
---

**A plugin can only verify bytes by fetching them in the guest, so verification is bounded by a
viewer-path deadline instead of by what the provider can tell us.** This is the largest single
constraint on a content plugin, and it is why a resolver's honest coverage figure is a few
percent rather than most of a library.

## The problem in one table

To answer "is this remote file the file the catalogue means?", a plugin needs a digest of the
remote bytes. Today the only way to get one is `http.fetchToCache`, which downloads the file
into the guest under the call's deadline. Measured live from a hosted plugin, resolving one Game
Boy title:

| Step | Cost |
| --- | --- |
| Search plus ~30 `/metadata` reads | 13.6 s |
| One `/metadata` response, occasionally | 21.1 s |
| A 32 KB per-game archive | 1.8 s |
| A disc image | minutes |

Against a five-second viewer deadline, the first two already exceed it and the last is
permanently impossible. So a resolver falls back on what the *provider* publishes:

| Sample | Verified by a provider's published digest |
| --- | --- |
| 16 titles (gb, snes) | 12.5% |
| 20 titles (nes, gba) | 5.0% |
| 14 well-known titles | 2 of 14 |

The remaining ~90% cannot be served verified at all. Every plausible compensation — precomputed
indexes, prefetch passes, "stream it unverified" fallbacks — exists to work around this one
limitation.

## Suggested fix

Give a plugin a way to obtain a digest of remote bytes **without pulling them through the guest
call's budget**. Any of these is sufficient:

1. **`http.hash({url, algo})`** — the host fetches the URL on its own deadline and returns
   `{sha256|sha1, size}`. No bytes enter the guest, no viewer deadline applies, and a resolver's
   verification coverage becomes whatever the network allows rather than what five seconds
   allows.
2. **`http.fetchToCache` as an action rather than a call** — the `/ether/action/` continuation
   machinery already exists and already promotes its deadline. A plugin that wants a big file
   verified would ask for a job, and the host would answer with a `blobRef` when it is done.
3. **Hash a cached blob by reference** — combined with (2), a plugin could ask for a hash of a
   blob already in the cache, which is the cheapest form of all.

Option 1 is the one to build: it needs no new plugin-side state, it is the same primitive
verification wants, and it would remove the need for most of the machinery options 2 and 3
imply.

## Why this is worth more than a faster deadline

A larger deadline only moves the boundary. Hashing server-side removes it: a disc image becomes
as verifiable as a 32 KB cartridge, and the distinction between "cheap to verify" and "impossible
to verify" — which currently decides whether a platform is playable at all — stops existing.
