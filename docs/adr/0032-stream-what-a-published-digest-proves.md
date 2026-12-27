# ADR-0032: Stream what a published digest proves, and members a verifying host checks

- **Status:** Accepted; two of its assumptions do not hold at the v0.3.17 pin, see the note at the end
  and [ADR-0033](0033-adopt-ether-v0.3.17.md)
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0032; renumber this one if it lands second.
- **Realises:** [ADR-0006](0006-verify-with-published-digest.md), tier 2, which playback never reached.
- **Related:** [ADR-0010](0010-stream-unverified-as-last-resort.md) (ordering),
  [ADR-0023](0023-set-index-built-by-build-and-resumable.md) (set index),
  [ADR-0030](0030-delete-temporaries-on-v0.3.17.md) (the `cache.delete` test),
  [ADR-0031](0031-sign-sources-ether-streams.md) (signed sources),
  `hosted/src/sources/remote-streams.ts`, `hosted/src/intake/resolve.ts` (`answerFromLocal`,
  `lookupIndex`, `streamFromDigest`, `streamMember`), `hosted/src/providers/collections.ts`
  (`loosesOf`, `lookupDigest`), [upstream/contract.md](../upstream/contract.md) ("When the plugin is
  asked again"; "Release and container digests"; the preview sections these were read in are folded
  into the pinned contract since [ADR-0033](0033-adopt-ether-v0.3.17.md)).

## Context

ADR-0006 decided that a file whose published SHA-1 equals the catalogue's is answered as a `range`
source with no download. Read against the code on 2026-11-21, that never happened on a play:

- The playback route (`routes/kinds.ts`, `resolveKindsItem`) calls only `answerFromLocal`: a verified
  blob, then the set index (an archive already in the cache, checked in place). Anything else is
  `pending` for `/ether/job/prepare-item`.
- The job runs `prepare` → `resolveItem`, whose tier 3 (provider digest) and tier 2b (`http.hash`)
  return a `range` source — and `prepareFile` keeps only a progress note. The note even called it
  "offered for streaming, not verified".
- So the retried play found no blob, deferred again, and the item waited for a download that the
  job never made for a digest-matched loose file (tier 3 returns before any download tier). A file
  over the 8 GiB cache quota, or restricted with no account, could never play.

Separately, the set index stores only archives (`archivesOf`: name, size, key, bucket); loose files
and every SHA-1 were dropped, although `/metadata` reports them in the very listing the index reads.
SHA-1s survive only in the 24-hour file-list cache (`files:v2:`), sharded by identifier, which a
playback call cannot search by digest.

And Ether's v0.3.17 preview checks declared `sha1`/`crc32`/`size` on a `container` member before
serving it (ether#642), which makes downloading a whole archive in the plugin, to verify one member,
unnecessary on that host — but only there: v0.3.16 ignores the fields, and the plugin cannot read the
host's version.

## Decision

**Ordering (ADR-0010 kept):** a verified blob; then a stream a digest proves (A, B); then the set
index (a cached archive checked in place, or C); Minerva after; unverified last.

**A. The job remembers what a published digest proves.** When `resolveItem` lands on tier 3 (the
provider's published SHA-1, or CRC32 with size) or tier 2b (`http.hash`), it stores a record keyed by
the catalogue SHA-1 — URL, size, item, file, how it was proved, when — in `remote:v1:<0–63>`: 64 KV
keys of at most 48 entries each (~1.3 MiB at most), not a key per file, because KV's 50 MiB and
10,000 keys are shared with everything else. The next play answers it as a `range` source with the
catalogue's `sha1`/`crc32` declared and the remote `size`, labelled as proved by archive.org's digest
(or Ether's hash) and **not** as checked by Ether: a ranged read is not checked on either version.

**B. The set index keeps loose files by digest.** Reading a set now also keeps its loose files with a
40-digit published SHA-1 (`loosesOf`: not an archive, not one of archive.org's derived files), and
publishing writes up to 16 digest buckets by the SHA-1's first hex digit, their refs in the existing
lookup record (`digests`). Playback, before the name lookup, reads the bucket for the catalogue SHA-1
— one `kv.get`, plus one blob read only on a platform whose sets have such files — and answers a
`range` at once. A job preparing a lone file (`streams: true`) remembers the same as a record (A); a
job preparing a zipped set's file does not, because a set streams only from verified blobs
(`setState`). Indexes built before this have no digest buckets until their next build.

**C. On a host that checks members, stream the member.** When the index's archive would otherwise
be deferred to the job (too large to check in a playback call, or not in the cache), and the host has
`cache.delete` (the v0.3.17 proxy below), playback answers two `container` sources over the remote
archive — the member by the catalogue's name, then the archive's first file — with the catalogue's
`sha1`/`crc32`/`size` declared, for Ether to check and refuse another file. Only for a part with a
SHA-1 and a size of at most **64 MiB** (`STREAM_MEMBER_BYTES`), and from a 7z of at most that size
(a solid 7z is fetched whole). On v0.3.16 nothing changes: the job downloads and verifies the
archive, the only verification that host has.

**The proxy.** No host version reaches a plugin. `typeof host.cache.delete === "function"` is taken to
mean "checks declared digests": both arrive in the v0.3.17 preview (`ebb3a14a`), and the preview's
prelude adds only `cache.delete`, `cache.rasterize` and `events.publish` — none tied to #642 itself.
The risk is a host with #631 and without #642, which would serve the member unchecked. Re-check at
the v0.3.17 tag.

**Restricted items.** A playback call never signs in. Sources are signed only from a session this
instance already holds (`signWithHeldSession`, same freshness rule as `sessionForSources`); an item
only signed-in users may download is not streamed without one, and falls back to the job, which
signs in and downloads (ADR-0031).

**Staleness and failure.**

- A record is trusted for **7 days** (`REMOTE_TTL_MS`); after that the play defers and the job's
  search re-proves (or replaces) it.
- A stream that fails to open is caught by the one signal a plugin gets: Ether calls resolve only
  when it has no live saved resolution, saves only an open that succeeded, and invalidates one whose
  open fails (contract, "When the plugin is asked again"). Every stream offered is noted; asked again
  for the same file within **4 minutes** (under the 5-minute life of a signed source and the 15 of
  an unsigned one), the stream is marked failed and held back for **6 hours** (`FAILED_HOLD_MS`); the
  play falls back to the download path, and the job neither records nor offers that URL meanwhile.
  `client.exclude` is not used: Ether sends it only on the media failover path.

## Budgets

On a playback call (5 s, ADR-0019 addendum's per-step estimates): A is one `kv.get` of a shard
(≤ ~20 KiB) plus, when offered, `restrictedItems` (one `kv.get`) and one `kv.put`. B is gated like a
bucket read (`VIEWER_INDEX_READ_MS`, 2 s) and costs a blob read only when the platform has digest
buckets; when it misses there, the name read that follows may find too little time left and defer —
the job then answers, as before. C adds the same two KV operations as A and no host call.

## Consequences

- A digest-matched loose file plays on its second resolve (after one job) or its first (B), with no
  download, including files over the cache quota.
- A false re-ask (two library items sharing a file, played within four minutes) costs that file its
  stream once; it is downloaded instead. Never a wrong answer.
- C's gain is bounded by the 64 MiB cap until a v0.3.17 open of a large member is measured live:
  on that host the open reads the member whole into the cache through the check before serving it,
  on the client's request.
- Zipped sets are unchanged: their files still need verified blobs. A set disc matched by a published
  digest still ends "unproved" in the job (tier 3 returns before downloading); streaming set files
  from records is left for a later change.

## Needs a live test

1. A digest-matched loose file (and one over 8 GiB): job, then play streams by range.
2. A restricted one, with the instance's session held and not held.
3. On a v0.3.17 build: a ZIP member (deflated) and a 7z member streamed with digests; a wrong member
   refused; the open time for a 30–64 MiB member, to set `STREAM_MEMBER_BYTES`.
4. A stream made to fail (a renamed file): the next play within four minutes falls back.

## Addendum (2026-11-21): fetch a small file whole

Measured live on the v0.3.17 preview: a restricted 512 KiB PlayStation BIOS, proved by archive.org's
SHA-1, streamed signed and byte-exact, but took **13 s** through Ether against 1.4 s fetched
directly. Ether serves kind media with `http.ServeContent` over the source's `ReaderAt`
(`frontendadapter/media.go`), which reads 32 KiB at a time, and a `range` source's `HTTPReaderAt`
makes one upstream request per read with no read-ahead (`kindstream/httpreader.go`; the 1 MiB
`seqBufferedReaderAt` wraps only container volumes). Each request to archive.org also pays its
redirect to a storage node. A whole-file client (Argosy, Grout) would wait about eleven minutes for
a 26 MB ROM.

So a remote file of at most **64 MiB** (`FETCH_WHOLE_BYTES`) is offered as a `download` source
first, with the `range` stream behind it (`remoteSources`): one GET, the declared digests checked
by Ether on v0.3.17 (`newDigestVerifyReader`; v0.3.16 checks only `sha256`), and cached, so the
next play is a cache hit. The open blocks until the file is in, which is what the ceiling bounds
(about thirty seconds at the 2 MB/s measured). Above it the range stream stays: slow, but the only
way such a file plays. Buffered range reads are an upstream request
([upstream/45](../upstream/45-range-sources-read-ahead.md)).

**Part C, measured the same day on the v0.3.17 preview.** Three GBA games, each streamed out of its
remote No-Intro zip with nothing downloaded by the plugin, every one byte-exact against the
catalogue: 8 MiB in 27.8 s, 16 MiB in 27.5 s and 26.8 s to the first byte. The catalogue names these
with a `.bin` name, so the named member was not found and Ether served the archive's first
file, checked (`kindstream: archive member … not found`, then `winning=…:first`): the fallback works
as designed. The same 16 MiB game through the v0.3.16 job path (download, verify in the guest)
took 48.8 s. The time is the archive read in 1 MiB ranged windows (about 2.8 s each), not the
member's size. Ether's streaming client sets no body deadline (`defaultStreamingHTTPClient`: "honour
the request context rather than failing after 30 seconds"), so the ceiling is the client's own
timeout; `STREAM_MEMBER_BYTES` stays at 64 MiB until a client is seen to give up. Not tested live: a
wrong member refused (covered by Ether's own tests at `ebb3a14a`).

**Above 64 MiB, the job downloads it (same day).** Sampled live: a whole-file client read a 268 MB
`range` source at **40 KB/s**, so it would take nearly two hours, and a 1 MiB seek took 24 s. The job
downloaded and verified a 134 MB file in 34 s. So a proved remote file over `FETCH_WHOLE_BYTES` and up
to a quarter of the library cache (`JOB_FETCH_BYTES`, 2 GiB) is not streamed: playback defers it, and
the job downloads and verifies it (`acquire`) from the published-digest tier, the `http.hash` tier
or the digest index, leaving a verified blob. A download that fails without bytes (a restricted item
with no account) still leaves the range stream; a download that proves the file wrong leaves nothing.
Above 2 GiB the range stream is the only way the file plays, until ether#666.

**Re-measured on Ether main with ether#666 fixed (2026-11-21, `dfbdedb78`).** Range sources now read
ahead in windows growing to 4 MiB. A whole-file client, three public archive.org files, against a
direct download of the same file over the same connection:

| File | Direct | Range through Ether | Range / direct |
| --- | --- | --- | --- |
| 20 MB | 11.0 s | 24.8 s, first byte 3.1 s | 44% |
| 55 MB | 23.4 s | 73.7 s, first byte 2.6 s | 32% |
| 223 MB | 126 s | 179 s, first byte 3.0 s | 71% |

20–30 times the 40 KB/s measured before the fix, but still slower than one GET, unchecked, and
re-streamed on every play. **Both thresholds stay.** Up to `FETCH_WHOLE_BYTES` a whole fetch is 2–3
times faster, checked on v0.3.17 and cached, at the cost of about 10–35 s before the first byte. Up
to `JOB_FETCH_BYTES` the job downloads at direct speed and leaves a verified blob. Above it the range
stream is now a usable answer on v0.3.17 (about 30 minutes for 2 GB) rather than a nominal one.

## Note, 2026-11-22: what the v0.3.17 tag changes here

Re-read at the tag (`15b186afa`) for [ADR-0033](0033-adopt-ether-v0.3.17.md); nothing in the code
was changed by the adoption.

- **Container members and declared digests are as read in the preview**, and `cache.delete` and #642
  both ship in v0.3.17, so `verifiesDeclaredDigests` holds at the pin.
- **The re-ask rule no longer sees a stream that never opened.** v0.3.17 keeps a resolve's candidate
  list (memory and database) for its lifetime and reopens it on the next play without calling the
  plugin, so after a failed first open the plugin is asked again only once the list expires — five
  minutes for a signed source, fifteen otherwise, both outside `OFFER_WINDOW_MS`. A saved winner that
  later fails, and failover with `client.exclude`, still re-ask at once (contract, "When the plugin is
  asked again").
- **Each candidate's open is bounded at 30 s** (`defaultKindCandidateOpenTimeout`, `5b7cab902`, after
  the preview part C was measured on). A `download` of up to `FETCH_WHOLE_BYTES` and a digest-declared
  member of up to `STREAM_MEMBER_BYTES` are read whole inside that open, so "the ceiling is the
  client's own timeout" above no longer holds; part C's 16 MiB took 27.5 s.
