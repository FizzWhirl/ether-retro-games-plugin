# End-to-end request flow

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

One Grout session, traced from first contact to bytes, with the verification points marked. Every step below is a claim that can be tested; none of it has been tested end to end yet.

```text
Grout                 Ether                         plugin (sidecar)        sources
  |                     |                                  |                    |
  |-- GET /api/heartbeat -------------------------------->|                    |
  |<-- {"SYSTEM":{"VERSION":"5.4.1"}} -------------------|                    |
  |                     |                                  |                    |
  |-- POST /api/client-tokens/exchange ------------------>|                    |
  |<-- {"raw_token": "<placeholder>"} -------------------|                    |
  |                     |                                  |                    |
  |-- GET /api/platforms -------------------------------->|  read kind level   |
  |<-- [{id, name, slug}] -------------------------------|                    |
  |                     |                                  |                    |
  |-- GET /api/roms?platform_id=..&with_files=.. -------->|  read kind items   |
  |<-- {items,total,limit,offset} -----------------------|                    |
  |                     |                                  |                    |
  |-- GET /api/roms/{id}/content/{filename} ------------->|                    |
  |                     |                                  |-- search --------->|
  |                     |                                  |<-- candidates -----|
  |                     |                                  |-- describe ------->|
  |                     |                                  |<-- files+hashes ---|
  |                     |                                  |  [V1] DAT lookup   |
  |                     |                                  |-- fetch/range ---->|
  |                     |                                  |  [V2] hash+compare|
  |                     |<-- StreamURL(itemRef) -----------|                    |
  |<-- 302 /ether/v1/kind-media/{ticket} ----------------|                    |
  |                     |                                  |                    |
  |-- GET /ether/v1/kind-media/{ticket} (Range) -------->|                    |
  |<-- 206 bytes --------------------------------------- |                    |
```

## Steps in detail

**1–2. Connection and pairing.** The adapter is mounted at `/romm` with `auth: "none_lan"`. Ether resolves the viewer from the trusted-LAN request and never reads a credential, which is what lets Grout's unauthenticated exchange through. The token the plugin returns is a placeholder: Grout stores it and sends it afterwards, and Ether ignores it. See [ADR-0001](../adr/0001-adapter-authentication-strategy.md).

The version string is `5.4.1` because that is the API behaviour being emulated. It is not spoofed to unlock features that are missing.

**3. Platform listing.** Read the kind's `platform` level. No network, no provider call. If this fails, the problem is the local store, not a source.

**4. ROM listing.** Paged read of the `game` level, filtered by `platformSlug`. Files are included only when `with_files` is set. An item with no verified source is still listed — hiding it would make a broken resolver look like an empty library.

**5. Download request.** This is the only step that touches a source, and it runs in a fixed order from [sources.md](sources.md):

1. **Provider search** for the title on the platform, then **describe** the candidate to get files and any attested checksums.
2. **[V1] DAT lookup.** Compute the file's hashes only if the source did not attest them, then look up SHA-1 → MD5 → CRC32. No hit means this candidate is unresolved; try the next.
3. **Fetch or range** the bytes — how depends on the source: a range request for a directly stored file, a container member for a wrapper, or `ResolveSources` for an Ether indexer candidate, where the owner's `Debrid.CachedOnly` setting decides whether an uncached torrent may be acquired.
4. **[V2] Verify the transfer.** Hash the received bytes and compare to what the source published. This catches truncation; it does not prove the content is right.
5. **[V3] Verify the content.** For a direct file, V2 and V3 coincide — the hash *is* the DAT subject. For a wrapper, they are distinct: V2 validates the archive, V3 validates the member inside it.

Only after V3 does an item become servable.

**6. Stream ticket.** Call `StreamURL(itemRef)`. Ether mints a short-lived ticket scoped to viewer, item, and adapter, and returns a URL under `/ether/v1/kind-media/`.

**7. Redirect and bytes.** Return a redirect to that URL. Grout follows redirects and requires a final `200`/`206`. Ether re-checks the viewer and item, then serves ranges. The plugin is no longer in the path.

This last point is the one worth restating: **media bytes never travel through an adapter response.** Adapter bodies are capped at 1 MiB in and 10 MiB out; a ROM is not.

## Failure at each step

| Step | Failure | Result |
|---|---|---|
| 1–2 | Adapter disabled, or viewer cannot see the library | `404` (never `403`, so a hidden library does not leak) |
| 3–4 | Store unavailable | `503` with a reason |
| 5, search | Provider error | Try the next source; if none resolve, `503` |
| 5, V1 | No DAT record | Refuse, naming the missing DAT — do **not** fall back to a title match |
| 5, V2 | Truncated or corrupt transfer | Discard the candidate; never serve partial bytes |
| 5, V3 | Wrapper holds the wrong content | Discard; the archive's hash proved nothing about the member |
| 6 | Item not visible to the viewer | `404` |
| 7 | Ticket expired | Grout's redirect target fails; re-resolve rather than serving stale bytes |

Two error shapes are load-bearing and must not be "helpful":

- **Never answer `200` with an empty list** when the real state is "broken". An empty library is a valid state; a resolver error is not.
- **Never serve unverified bytes** because the alternative is an error. An error is the correct outcome.

## What is not in this flow yet

- **Local files.** Deferred: the folder API cannot read bytes, so a hosted scanner cannot verify. See [ADR-0003](../adr/0003-runtime-remote-sidecar.md).
- **Save sync, device pairing, `.m3u`, box art.** Phase 4.
- **Multi-file and multi-disc titles.** The content route takes one filename; selecting among several is unaddressed.

## Open questions

- Does Grout retry the content request after a failure, and does it treat `503` as retryable? That decides whether a temporary provider outage needs a retry budget in the adapter.
- What does Grout do with a redirect to a different host? The ticket URL is on the Ether origin, which should be fine, but a reverse proxy could change the host.

## Further reading

- [sources.md](sources.md) — where a candidate comes from.
- [dat.md](dat.md) — the identity store behind V1 and V3.
- [matching.md](matching.md) — the policy these steps implement.
- [interfaces.md](interfaces.md) — the shapes each step passes.
