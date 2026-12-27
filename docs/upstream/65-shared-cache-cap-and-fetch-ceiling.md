# plugins: the shared plugin-library cache is fixed at 10 GiB, and one download at 8 GiB, so a disc image larger than that cannot be served

*Filed 2026-11-28 as [#894](https://github.com/braedonsaunders/ether/issues/894). Checked at `integration/0324` (`7b3f6b64b`).*

## What happens

A plugin that serves disc images downloads a copy, checks it against the catalogue's digest and
serves it from its library cache. Two constants bound that, whatever the owner's disk holds:

- **Every plugin library together shares min(10 GiB, 5% of the disk).** One 8 GiB image evicts
  nearly everything else cached, and a zipped image needs the archive and the expanded image at
  once: a 6 GB zip of an 8 GB image cannot be served at all.
- **One `http.fetchToCache`, and one archive member, is at most 8 GiB** (`defaultRuntimeCeilings`).

DVD and Blu-ray platforms are mostly over these. In one game catalogue of 186,000 items: 615 of
1,836 PlayStation 3 games and 245 of 249 Wii U games are over 8 GiB, and 2,507 PlayStation 2 and
1,713 Wii games are over 2 GiB, so a handful of them fill the shared cache. The owner here has
99 GB free and no way to offer it.

## Why

- `DefaultSharedCap` is `10 << 30` and `sharedDiskPercent` 20 (`internal/blobcache/blobcache.go`,
  `EffectiveSharedCap`); the console reads the figure (`libraries_console.go`) but nothing sets it.
- `defaultRuntimeCeilings` (`internal/plugins/runtime_limits.go`) holds `fetchBytes` and
  `archiveMemberBytes` at 8 GiB.

## What would help

1. **An owner-set shared cap** for plugin libraries, beside the per-library quota: default as now,
   raised by the owner to what their disk can spare.
2. **Higher owner-set ceilings for `fetchBytes` and `archiveMemberBytes`**, so an owner can let a
   plugin they trust fetch a Blu-ray image.
3. Or, for archives, **serving a compressed member without first holding the whole expanded file**,
   which would halve what a zipped image needs.

The first alone stops large games evicting each other; the second is what lets the largest be
fetched at all.
