---
labels: enhancement
---

**Filed as [#548](https://github.com/braedonsaunders/ether/issues/548).**

**`archive.open` returns a member's bytes but never its digests, so a record that publishes SHA-1
and no CRC32 cannot be served from an archive.** The guest has no hashing module, which means the
only way to verify an extracted member is the guest's own CRC32 implementation — and a whole class of
DATs publishes SHA-1 alone.

## Measured

Building the collection index for one disc platform, then resolving its own games:

```
3do: 2,003 indexed archives after #<index-size fix>
  game  Example Game (USA)  ->  archive "Example Game (USA).zip" IS in the index
  part  {"sha1": "<the catalogue's>", "crc32": "", "size": null}
  result: skipped — "this record has no CRC32 and size, so a member extracted from an archive
          cannot be verified"
```

The name matched. The archive exists. There is simply nothing to check it against.

The gate is in our `verify.ts`, and it is **correct for the capability we have**:

```ts
if (!expected.crc32.trim() || expected.size == null) {
  return { ok: false, reason: "this record has no CRC32 and size, so a member extracted from an
    archive cannot be verified" };
}
```

Every member comparison then goes through `crc32(bytes)` — a pure-TS CRC32 in the guest — because
there is no host call that hashes bytes we already hold.

## Why it is not fixable cheaply from the plugin

There is a workaround, and it is not acceptable: read the member in ≤1 MiB `archive.open` calls,
concatenate it in guest memory, then `cache.put` it, because `cache.put` **does** return
`{blob, size, sha1, md5, crc32}` from the host. For a per-game cartridge archive (medians 11 KiB
and 324 KiB) that is merely wasteful. For a disc image it is 364 MB buffered inside a 384 MiB heap,
in 364 host calls, to learn one digest — and the point of the prefetch job is exactly those files.

`host.hash` does not help either: it streams a **URL** and returns that resource's digests, which is
the archive's own digest, not a member's.

## Suggested fix

One of these, in rough order of preference:

1. **`archive.extract(blob, memberIndex)` → `{ref, size, sha1, md5, crc32}`**, writing the member
   into the plugin's own cache and returning the digests `cache.put` already computes host-side. It
   mirrors an existing return shape, needs no new hashing primitive, and turns "download the whole
   archive into the guest" into "the host extracts and hashes it".
2. **`archive.memberDigests(blob, memberIndex)`** if extraction is unwanted: digests only, no bytes.
3. **`crypto.digest(bytes \|\| blob, algo)`** as a general host primitive — the most flexible and the
   largest surface.

## Fallback

We can work around it today by extracting into `cache.put` per member, and we will if this is
declined. The cost is stated above: it makes every disc-platform verification a whole-member buffer
plus a round trip, which lands as prefetch slowness rather than a hard failure.

## Impact

- Disc platforms whose DAT publishes SHA-1 but no CRC32 (3DO, and PSX/Sega CD-class lists where the
  size is absent too) cannot serve bytes from an archive **at all** — the archive is located and then
  rejected for lack of a verifier.
- It is the last blocker after the index fixes below, and it affects the case the prefetch job exists
  for.

## Related, fixed on our side

- `CollectionIndexer` used to drop every file over 32 MiB, which emptied disc platforms by
  construction: `redump.example_3do` is 527 zips, only 24 of them under 32 MiB (median 364 MB), so
  the platform's index matched 0 of its games. Now lists every sized file; the live 3DO index went
  110 → 2,003 archives.
- The prefetch job did not pass the platform slug to the resolver, so it never consulted the
  collection index. Fixed on our side; noted only because the reproduction above depends on it.
