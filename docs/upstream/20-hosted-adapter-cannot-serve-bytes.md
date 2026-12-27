> Filed: [541](https://github.com/braedonsaunders/ether/issues/541) against v0.3.13 branch `w0313/plugin-pending-hash`.

---
labels: bug
---

**A hosted (WASM) plugin adapter can serve metadata but cannot serve a file**, and there is no
route through the proxy that changes that. Every download over the adapter fails, whatever the
plugin does.

## The three blockers

**1. `Location` is not forwarded.** The proxy copies only an allowlist of response headers
(`internal/plugins/frontendadapter/headers.go`):

```go
var forwardedResponseHeaders = []string{
        "Content-Type", "Content-Length", "Content-Disposition", "ETag",
        "Last-Modified", "Cache-Control", "Accept-Ranges", "Content-Range", "Vary",
}
```

So a plugin that answers `302` with `Location: <minted media URL>` reaches the client as a
**302 with no target**. Measured on a mounted adapter: the response was `302`, `Content-Length:
2`, body `""`, and no `Location` header at all.

**2. The hosted runtime is not a `streamRuntime`.** `Manager.CallStream` type-asserts the
runtime; only the remote/tunnel runtimes implement it, so for a hosted plugin it returns
`ErrStreamUnsupported` and the proxy falls back to a buffered call.

**3. A buffered body is capped below any ROM.** `MaxHostedResponseBytes = 10 << 20`, and the
guest's own result cap is `4 << 20`. A cartridge is usually larger than the guest cap; a disc
image is orders of magnitude larger.

So: redirect is stripped, streaming is unavailable, and buffering is capped. A hosted adapter
can return JSON but cannot relay bytes.

## A fourth constraint, and a second consumer

Added to the issue as [a comment](https://github.com/braedonsaunders/ether/issues/541#issuecomment-6911856492)
on 2026-11-16, after building the BIOS pack far enough to hit it.

**`Response.Body` is `json.RawMessage`** (`internal/plugins/contract.go`). A hosted guest cannot
produce a byte body at all, so the caps above bound a body the guest cannot build: raising
`MaxHostedResponseBytes` changes nothing, and base64 in a string reaches the client as base64.
Whatever fixes this has to be host-side.

**`Location` forwarding alone does not fix the second consumer.** A plugin can hold verified
bytes with no URL behind them — a file read out of a cached archive, which is the only way to
serve BIOS when the operator's own copy is unreachable. `GET /api/firmware/{id}/content/{file}`
answers `503` today for exactly this reason, and redirecting is not an option because the bytes
are already local. The ask is therefore slightly wider: mint a host-served URL for a **cached
blob**, the way `frontend.streamURL` mints one for an item, or stream it.

## Reproduced with a real client

Grout v5.4.1.0's own `romm.Client` against the mounted adapter:

```
heartbeat, platforms, listing, paging, detail, by-hash, pairing, device codes, saves   PASS
binary download        FAIL  fetch artwork: unexpected status 501
range requests         FAIL
multi-file sets        FAIL
```

Browse works and is genuinely useful; the bytes path cannot work.

## Suggested fix

Any one of these unblocks it; the first is the smallest:

1. **Forward `Location`** on a 3xx. The plugin already has a scoped, ticketed URL to hand over
   — minting it is a host capability — so relaying the header is the whole fix, and it keeps
   the bytes out of Ether's plugin path entirely.
2. **Let the hosted runtime stream.** The proxy already has `writeStream` and
   `copyResponseHeaders`; only the runtime side is missing.
3. **Raise the buffered cap** and accept base64 bodies for small files. Strictly worse than 1
   or 2: it cannot cover a disc image, and it spends guest memory on bytes that are already
   available by URL.

Option 1 is what a plugin nudges toward today and is what the minting API (`frontend.streamURL`)
appears to exist for.

## What a plugin does instead at the moment

Answers `501` naming the three blockers and returns the minted URL in the detail, so an operator
can fetch it directly and see that the mint itself works. That is honest, and it is not
playable.
