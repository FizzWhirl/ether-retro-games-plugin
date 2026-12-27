# ADR-0055: Saves and states served from durable storage, up to 63 MiB; the icon workaround removed

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** [ADR-0052](0052-follow-integration-0324.md) decision on the size limit (24 MiB, set by
  the download)
- **Related:** [ADR-0054](0054-downloads-wait-for-the-file.md) (the pin, `7b3f6b64b`),
  [ether#882](https://github.com/braedonsaunders/ether/issues/882),
  [#884](https://github.com/braedonsaunders/ether/issues/884),
  [#885](https://github.com/braedonsaunders/ether/issues/885),
  [#855](https://github.com/braedonsaunders/ether/issues/855), `docs/upstream/contract.md` ("In the pin
  since `cca6a01d0`")

## Context

The pin holds four fixes the plugin asked for and did not yet use.

- **#882** (`399b657`): an adapter reply may name the plugin's own `durable:` ref, and Ether streams it
  from disk. Until now a download copied the durable blob into the library cache through the plugin,
  at about 1.1 MB/s inside the adapter's 30 s, which capped a save or state at 24 MiB.
- **#885** (`af34556`): the console's catalogue and library cards use a kind's `library.icon`, then
  `ether.icon`. The manifest's top-level `logo` was pointed at the plugin's own icon route as a
  workaround.
- **#884** (`af34556`): the console hides Tabs, card shape and Releases for an adapter-only library.
- **#855**: a range answered by another replica is accepted on a matching strong ETag and length.

## Decision

1. **A save, a state and a state's thumbnail are served by their durable ref** (`blob: {ref}`, no
   `libraryKey`). The copy into the library cache (`servedCopy`) is deleted.
2. **The limit is 63 MiB** for a save, and for a state with its thumbnail (`MAX_KEPT_BYTES`), with
   the upload routes at 64 MiB: Ether's default upload limit for a plugin
   (`DefaultAdapterUploadBytes`). Nothing in the plugin limits it any more. It is not raised to
   Ether's 512 MiB maximum because that applies only if the owner raises the plugin's limit, and one
   file would then take most of the 384 MiB save budget. Raising it later is two constants.
3. **The manifest's `logo` is removed.** `ether.icon` now reaches the catalogue card. No
   `library.icon` is set: the library uses the plugin's mark.
4. **Nothing is changed for #884 or #855.** The library is already `adapterOnly`, and downloads
   already ask for six connections.

## Consequences

- A download of a save or state takes no plugin time, whatever its size, and supports Range.
- GameCube and most PS2 states now fit. One over 63 MiB stays on the device.
- **Measured on the test instance, 2026-11-28** (Ether `7b3f6b64b`): states of 3, 40 and 62 MiB and a
  40 MiB save stored in under 0.5 s and downloaded byte-identical in under 0.1 s (it was 21.6 s at
  24 MiB), with thumbnails and a byte range; a 65 MiB upload was refused. The catalogue source and
  library report the plugin's icon, and the library `adapterOnly`. One archive.org download ran five
  connections to one server and one to another. The console pages themselves were not looked at.

## Addendum, 2026-11-28

Decision 2's 63 MiB is superseded by [ADR-0056](0056-one-pool-for-saves-and-states.md): the plugin sets
no size limit of its own, and the limit in force is Ether's upload limit for the plugin.
