---
labels: enhancement
---

> Filed: [#631](https://github.com/braedonsaunders/ether/issues/631) on 2026-11-20. Commented on 2026-11-21 with the index eviction and the limits of a second-kind workaround ([comment](https://github.com/braedonsaunders/ether/issues/631#issuecomment-7050678056)). Checked against v0.3.16 (`2bc7c71d0`) and
> `main` at `0537672ad` (2026-11-20): `internal/blobcache/blobcache.go` is identical on both, the
> hosted cache calls are still `cache.put`, `cache.open` and `cache.read`, and no issue asks for this.
> **Fixed for v0.3.17 (`e62c48228`): `cache.delete(blobRef)`, idempotent, own namespaces only.** Reported 2026-11-20/21 by the maintainer on the issue. Released in **v0.3.17** (tag `15b186afa`, 2026-11-21), re-read at the tag; the issue is closed.

**plugins: a plugin cannot delete a cache blob, so its large temporary files evict the small ones it needs**

## What happens

A plugin's library cache is one namespace with one quota (2 GiB by default). When a write takes it
over quota, Ether deletes the blobs opened least recently. A plugin has no way to delete a blob it
has finished with, or to mark one as worth keeping.

So a plugin that downloads large files it needs once (an archive to check one file in, a database to
import, a file extracted for one pass over it) and keeps small files it needs every time (the files
it serves) loses the small ones first. Every download is newer than every file the plugin is keeping
for later, and the sweep only looks at age.

## Where it happens

`internal/blobcache/blobcache.go`, `Namespace.Sweep`: after TTL-expired blobs, the active blobs are
sorted by `LastOpen` and deleted oldest first until the namespace is under quota. Size and use are
not considered. `enforceGlobalLimit` does the same across namespaces.

`internal/plugins/hosted.go`: the hosted calls into the cache are `cache.put`, `cache.open` and
`cache.read`. There is no delete. `Namespace.Purge` exists, but only the host calls it (plugin
removal, the owner's console).

A TTL (`cache.ttl` on the kind) does not help: it applies to every blob in the namespace, the files
worth keeping included.

## Seen on a real install

v0.3.16, the RomM plugin. Its cache held, at various times: a 110 MB LaunchBox zip and the 521 MB XML
extracted from it for one import pass; Hasheous dump ZIPs up to 173 MB; disc archives of 500–800 MB
fetched to check one file in each; a 450 MB BIOS pack; and the small game files it had verified and
serves to players. **39 of 41 verified game files had been evicted**, so every replay downloaded and
verified its file again. The large files were all still there.

## What we do meanwhile

*Updated 2026-11-21, [ADR-0028](../adr/0028-temporaries-namespace.md).* A later test made it worse:
preparing five multi-disc sets (332 MB, 472 MB, 877 MB, 1.18 GB, 776 MB) evicted **69 of the
plugin's 73 per-platform index blobs**, each a full import to rebuild, so the API listed nothing for
nearly every platform until maintenance imported them again.

1. **A second namespace for temporaries — built, then not shipped** (ADR-0028's amendment: a declared kind
   cannot be removed later). The manifest declares a second media kind, `scratch`, with
   no `library` block. Ether accepts a cache write to its key (`cacheWriteCheck` checks the kind, not
   a library), gives it its own 2 GiB namespace, and sweeps each namespace on its own, so archives
   fetched to check a member, DATs and dumps read by an import, and the LaunchBox ZIP and its extract
   now evict only each other. What Ether serves (verified files, the BIOS pack, saves, an archive used
   as a container volume) has to stay in the library's namespace, because that is the only namespace
   Ether opens a `blobRef` or a blob descriptor from. Costs: a catalogue-source row the owner can
   see, a kind that can never be removed from the manifest, no TTL (a library-less kind gets the
   default quota), a namespace that outlives an uninstall, and up to 4 GiB of cache instead of 2.
   It is also not airtight: the shared cap still evicts across namespaces on a cache disk under
   80 GiB.
2. **Keep-warm, ordered by value.** Before a large write the plugin still reads one byte of each
   blob it wants to keep, now in three tiers, least valuable first so the most valuable end newest:
   verified files, then the catalogue's other small blobs (set indexes, Minerva listings and DATs,
   LaunchBox texts, clone lists), then every index blob (73 one-byte reads). It still costs a
   `kv.get` and a `cache.read` per blob, and still cannot run in a call with a viewer's unit budget.
3. **A lost index answers consistently and comes back fast.** Maintenance re-imports every lost
   platform its slice can afford, not one per tick; meanwhile the listing leaves the platform out of
   both `total` and `items`, and `/api/roms/identifiers` and `/api/roms/{id}` answer 503 rather than
   a delete list without the platform or a 404.

Any of the proposals below would replace (1) and most of (2): option 3 is what (1) builds by hand.

**In force on v0.3.17**, the pin since [ADR-0033](../adr/0033-adopt-ether-v0.3.17.md) ([ADR-0030](../adr/0030-delete-temporaries-on-v0.3.17.md); the call is re-read
at the tag, contract "Data services"). Proposal 1 shipped as `cache.delete(blobRef)`. On a
host that has it (`typeof cache.delete === "function"`), the plugin deletes each large temporary once
used: a rejected extract at once, an archive fetched to check a member when it leaves the reuse list
(the newest kept, older ones within 1 GiB, none past the hour), a dump when its platform is written,
a DAT after its parse, the LaunchBox ZIP once extracted and the extract when the pass ends. Nothing
a record still names is deleted, because the host counts no references. (2) stays, as a safety net
that only counts what stays; on v0.3.16 all of the above is unchanged.

## Proposed

Any one of these is enough; the first is the smallest.

1. **`cache.delete(blobRef)`** for a blob in one of the calling plugin's own namespaces. A plugin
   deletes the 521 MB extract when its pass ends, and the archive once its file is checked.
2. **A hint on `cache.put`, `http.fetchToCache` and `archive.extract`**, for example
   `{temporary: true}`, that makes the blob the sweep's first choice regardless of when it was opened
   (or gives it its own short TTL). No delete call is needed, and a plugin that forgets to clean up
   still does no harm.
3. **A second quota for small blobs.** For example, blobs under a size the kind declares are counted
   apart from the rest, so large blobs can only evict other large blobs.

Whichever is chosen, it would help if the console's cache view showed the largest blobs with their
names, so an owner can see what is using the quota.
