---
labels: enhancement
---

> Filed: [#448](https://github.com/braedonsaunders/ether/issues/448) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`), hosted-only as asked.
> Verified shape and consequences: [contract #02](contract.md#02--file-playable-source).

## Problem

A kind resolver cannot return a local file, even though the machinery to serve one already exists.

`docs/plugin-kinds.md` documents five resolve patterns: `range`, `download`, `direct`, `container`, `release`. There is no `file`.

The Stremio/stream path, meanwhile, has accepted a local file for a while — `kit/check.go`:

> `streams[%d].ether.file requires folders: read permission`

and `adapters/streams.go` serves it, with `validateLocalFile` resolving symlinks on root and target, refusing `..`, and `openGrantedLocalFile` opening through the granted directory descriptor so a symlink swap between check and open cannot escape.

So the capabilities are asymmetric for no reason a plugin author can act on: a `stream_source` can offer a path inside a grant, and a `kind_resolver` cannot.

## Proposed change

Accept a `file` pattern in a kind resolver's `resolve` response:

```json
{ "pattern": "file", "path": "/granted/library/Game (USA).nds" }
```

Behaviour identical to `ether.file`:

- Requires `folders: read` and a non-revoked grant.
- Hosted runtime only — `openGrantedLocalFile` already refuses anything whose `RuntimeKind() != "hosted"`, which is the correct restriction and should be kept.
- Containment, symlink evaluation and revocation all reuse the existing functions rather than a parallel implementation.
- The path is validated at resolve time **and** at open time, as `validateLocalFile` does today.

## Precedent

`adapters/streams.go` — `validateLocalFile`, `openGrantedLocalFile`, `StreamSources.media.Open`. This is exposing an existing path to a second caller, not building a new one.

## What it unlocks

Hosted content kinds backed by files the owner already has. Without it, a hosted ROM library can identify a local file (given a digest service) and still not play it — leaving local files permanently sidecar-only.

For us specifically it is the second of two prerequisites for dropping the sidecar: request 01 gives us identification, this gives us playback.

## Fallback if declined

Local files stay out of the content kind and, if offered at all, are served by the sidecar as a remote `range`/`download` source over the mounted path. Same result for the owner, one more process to run.
