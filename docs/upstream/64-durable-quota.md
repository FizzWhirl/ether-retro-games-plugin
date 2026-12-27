# plugins: durable storage is a fixed 1 GiB per plugin, while one upload may be 512 MiB

*Filed 2026-11-28 as [#891](https://github.com/braedonsaunders/ether/issues/891). Checked at `integration/0324` (`7b3f6b64b`).*

## What happens

A plugin's durable namespace (`permissions.storage: "durable"`, #856) holds 1 GiB and 10,000 blobs.
The figure is a constant. The owner can raise a plugin's upload limit to 512 MiB (#870), so a single
accepted upload can be half of everything the plugin may keep, and two fill it.

For a save-sync adapter this bites on save states. A state from a GameCube, Wii, PSP or Dreamcast
emulator runs from tens of MB to over a hundred, clients keep several per game, and a few games
reach the quota. After that every upload is refused (`blobcache: quota reached`) until the owner
deletes something through the client. The owner has disk to spare and no way to offer it.

Since #882 a download streams from the durable store and since #870 an upload is hashed while it is
staged, so size no longer costs the plugin anything. The quota is the one limit left.

## Why

- `DurableMaxBytes` is `1 << 30` and `durableMaxFiles` 10,000, both constants
  (`internal/blobcache/durable.go`); `Promote` and `BeginUpload` refuse with `ErrQuotaFull` past them.
- The upload limit beside it is owner-set per plugin, 0 to 512 MiB, default 64 MiB
  (`runtime_limits.go` `UploadBytes`, `manifest_kinds.go` `MaxAdapterUploadBytes`).
- No host call reports durable usage, so a plugin can only add up its own records, which misses
  what identical blobs share.

## What would help

1. **An owner-set durable quota per plugin**, in the Limits drawer beside the upload limit: default
   1 GiB as now, raised by the owner as far as they like (or to a ceiling such as a share of the
   free disk). The permission drawer already shows the 1 GiB figure, so the owner knows what they
   are granting.
2. **A usage call**, for example `cache.usage({durable: true})` → `{bytes, files, quotaBytes,
   quotaFiles}`, as `kv.usage()` gives for KV (#591). A plugin could then say how full the store is
   and refuse an upload with a useful message before promoting it.

Either helps alone; the first is the one that removes the limit.
