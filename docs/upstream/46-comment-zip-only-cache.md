> Posted 2026-11-22 on [#667](https://github.com/braedonsaunders/ether/issues/667#issuecomment-7075207703), pointing to #709. Drafted
> 2026-11-22 against v0.3.17 (`5521241e7`) and `preview/0317` (`884876dd8`).

A follow-up from testing with TorBox, since it affects whether `allow_zip=false` reaches the torrents
this was about:

**TorBox keeps a torrent of 100+ files cached only as its zip, and `allow_zip=false` doesn't change it.**

- A public 2,313-file collection torrent, added by hand on TorBox's site with zipping turned off,
  completed instantly as a single zip; TorBox's page said it had been cached seven months earlier.
- Minutes before, `/torrents/checkcached` (through `debrid_check`) had reported the same hash **not
  cached**. A zip-only cache entry apparently reads as not cached there.
- With the account copy deleted and no `checkcached` beforehand, v0.3.17's cached-only `Acquire`
  (`createtorrent` with `add_only_if_cached=true`) **succeeded in about 1 s** and returned the single
  zip, so the open failed `file matched 0 files`.

So the cache check and the add disagree for these torrents, and the add always returns the existing zip.
On v0.3.18 that means:

1. Where `debrid_check` ran first, its "not cached" is remembered (`knownFor`, 30 minutes) and the
   release is skipped without trying the add.
2. Where the add runs, `allow_zip=false` has no effect on an already-cached zip, and the new
   `errProviderZipped` check refuses it.

Either way, a large torrent TorBox already holds (likely most popular ones) stays unplayable for a
release that names one file.

The first step is finding them: since `checkcached` can't see a zip-only torrent, Ether would have to
try the cached-only add for a torrent likely to be zipped, for example one with 100 or more files (from
its metadata, or a hint on the source when Ether hasn't seen the file list yet), instead of trusting
"not cached". The second is reading the named file inside TorBox's zip once it has it. Both are written up in #709.
