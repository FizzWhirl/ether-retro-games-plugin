---
labels: enhancement
---

> Filed: [#576](https://github.com/braedonsaunders/ether/issues/576) against v0.3.14.

**78% of a DAT-built catalogue plays; the other 22% is refused by the resolver because
a multi-file item has no way to be expressed, and Ether never asks for one part.**

Measured on a real catalogue of 31,101 items: **6,770 (21.8%) list more than one file**.
A resolver refuses them, because it may return one `sources` list for the item and a
multi-file ROM is not one file.

## What the plugin is asked

`internal/plugins/adapters/kindresolver.go`, `openItemByteSource` — **every** call site
passes `nil` for the part:

```go
bs, err := r.openItemByteSource(ctx, rec, lib, item, nil, accept)
```

so `resolveItemSources` takes the `partIdx == nil` branch and calls the plugin once for
the whole item. The request therefore carries no `partIndex`, and the reply is expected to
name a source for the item.

`KindResolveRequest.PartIndex` exists, and `resolveItemSources` does forward it when it is
non-nil (`if partIdx != nil { return r.callPluginResolve(...) }`) — but nothing ever sets
it for a plugin item, so that path is unreachable from a viewer request.

## Why one source cannot work

A concrete case, from this catalogue:

```json
"hints": { "platformSlug": "c64", "parts": [
  { "rom": "u", "sha1": "…", "size": 8192 },
  { "rom": "3", "sha1": "…", "size": 8192 },
  { "rom": "2", "sha1": "…", "size": 8192 }
] }
```

Three 8 KB files are one disk image. Serving any one of them hands the client a third of a
game that will not run, so refusing is the only honest answer available today. The
alternative shapes do not fit either:

- a `container` source names one member, and Ether's `selectArchiveMember` picks one file
  (the first, or a unique basename);
- a `release` source names one file index in a torrent;
- `PlayableSource` has a single `url`/`blobRef`/`container`, and no list.

## What would fix it

Any one of these makes the 22% expressible:

1. **Ask per part.** Pass `PartIndex: &i` when an item lists parts and let the resolver
   answer for that one file. The plumbing exists (`callPluginResolve` takes `partIdx`);
   only the call sites pass `nil`.
2. **Let the resolver declare the item multi-file**, so a client can ask for a named file
   and have Ether hand that one over. The RomM adapter already knows the filename the
   client asked for — it currently mints an item URL and loses it.
3. **Assemble a container client-side**: accept a `container` whose volumes are the parts
   in order, since the parts are the members of one logical file.

Option 1 is the smallest change and matches the field that is already in the request
struct.

## Reproduce

Any Commodore 64 disk title in this catalogue: `POST /ether/v1/kinds/platform/resolve`
arrives with three `hints.parts`, no `partIndex`, and whatever the plugin answers for a
single part is a third of the program.
