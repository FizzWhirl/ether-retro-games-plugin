# ADR-0030: On Ether v0.3.17, delete large temporaries once used, and read flagged members by index

- **Status:** Accepted; in force since the pin moved to v0.3.17 ([ADR-0033](0033-adopt-ether-v0.3.17.md),
  2026-11-22). Inert on v0.3.16 and older, which it still detects
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0030; renumber this one if it lands second.
- **Amends:** [ADR-0028](0028-temporaries-namespace.md) (keep-warm becomes the safety net, not the
  protection)
- **Related:** `hosted/src/sources/discard.ts`, `hosted/src/sources/blob.ts` (`archiveForChecking`,
  `keepRecent`, `pruneRecentArchives`, `readsFlagged`, `rescue`), `hosted/src/intake/keep.ts`
  (`keptRefs`, the guard), `hosted/src/sources/verify.ts`, `hosted/src/sources/ingest.ts`,
  `hosted/src/routes/jobs.ts` (`metadataStep`), `hosted/src/intake/maintain.ts`,
  [upstream/contract.md, "Data services"](../upstream/contract.md#data-services) (`cache.delete`; member
  names and reading flagged members by index),
  [request 38](../upstream/38-cache-eviction-by-value.md) (ether#631),
  [request 39](../upstream/39-refused-member-names-cannot-be-read.md) (ether#632)

## Context

Both upstream requests behind ADR-0028 and `zip-rescue.ts` are fixed in the v0.3.17 preview
(`ebb3a14a`, ether PR #655), read in source and recorded in the contract:

- `cache.delete(blobRef)` removes a blob from **every** cache namespace the plugin owns, frees its
  quota at once, is idempotent, and is refused only in a read-only tool context. It counts no
  references: the same bytes are one blob, so deleting a temporary deletes a served copy with the
  same content, and a playable `blobRef` naming it then fails until resolved again.
- `archive.open`, `archive.read` and `archive.extract` open a member `archive.list` flags `unsafe`,
  by index; the flag stays in the listing. `archive.read` still fails a whole batch for any error.

The pin stays at v0.3.16 until v0.3.17 is released, so everything here has to be a no-op there.

## Decision

### 1. Detect, never assume

- **Delete** when `typeof host.cache.delete === "function"` (`canDeleteCache`). On v0.3.16 the
  prelude has no such method, and nothing is deleted.
- **Flagged members**: one one-byte `archive.open` of a flagged member, once per instance
  (`BlobStore.readsFlagged`). Success → they are read like any other member, in the batch. The old
  refusal (`unsafe archive member`) → the rescue, as on v0.3.16. Any other error decides nothing and
  that read goes through the rescue, which works on both hosts. The rescue stays for v0.3.16.

### 2. What is deleted, and when

| Temporary | Deleted |
| --- | --- |
| Archive fetched to check a member (`archiveForChecking`, not durable) | When it leaves the recent-archives list: the **newest** temporary copy is always kept, older ones while those newer total under 1 GiB (`RECENT_TEMPORARY_BYTES`), none past the hour (`RECENT_ARCHIVE_MS`, unchanged). Maintenance prunes expired ones each tick. |
| Member extracted to check it, that did not match (`verifyInArchive`) | At once |
| Hasheous dump (`BlobStore.archive`) | When the platform is written, after its cursor is cleared; not during slices, and not while a conversion waits for a longer call (it re-lists the dump) |
| DAT read by an import (`BlobStore.text`) | After the parse, success or not |
| LaunchBox `Metadata.zip` | As soon as `Metadata.xml` is extracted (every later read, resumed calls included, is of the extract); without `archive.extract`, when the pass ends |
| LaunchBox `Metadata.xml` extract | When the pass ends, after `metadata:v1:progress` is cleared |
| Rescue archive (`rescued-members-*`) | As soon as it is read |

**Why keep the newest archive copy rather than delete at once.** A prepare checks one file per call;
a Neo Geo set is 13 files from one archive, and a multi-disc set in one archive is prepared disc by
disc. Deleting after each check would download the set once per file (measured live before the
reuse list: 13 times for one Neo Geo set). The newest copy is the one the next file needs; older
copies are another set's, and go as soon as a newer set passes the byte budget.

**Never deleted**, checked against the plugin's own records before every delete (`keptRefs`, read at
most once a minute per instance, plus refs this instance kept since: `noteKept`): verified files
(`verified:v2:*`), the BIOS pack (`bios:v1:pack`), recent archives kept `durable` (container volumes),
every ref behind the catalogue pointer prefixes, every index blob, and the refs of passes in progress
(dump cursors, LaunchBox progress). A caller that has just cleared such a record names it
(`released`), so a cached copy of the set does not keep what it named. No delete runs in a call whose
unit budget is under 10 M (a viewer call); the next job call or the sweep removes what it left.

### 3. Keep-warm stays, as a cheap safety net

On a host that can delete, a temporary write is **not counted** towards the guard's next refresh
(`guardedCacheWrite(…, {temporary: true})`); durable writes are (verified extracts, durable archives,
the BIOS pack). So the guard refreshes after 64 MiB of what stays, which is rare, and when it does
it still orders the kept blobs so the index is the last the sweep takes.

Not switched off, because deletion leaves two gaps it still covers: a call killed between a write
and its delete leaves the temporary for the sweep, and while a 1.2 GB archive is in use beside a
nearly full namespace the sweep still runs, least recently opened first. The ROM and catalogue tiers
stay for the same reason; ADR-0028 expected to drop them, but they cost nothing between refreshes.
On v0.3.16 nothing changes: every write is counted, as before.

## Consequences

- On v0.3.17 a five-set multi-disc prepare holds at most the newest set's archive plus 1 GiB of
  older ones, then the verified discs; the 521 MB LaunchBox extract and 173 MB dumps are gone when
  their passes end.
- The residual race: another instance recording the same bytes as a verified file between the
  kept-set read and the delete. It costs that item one re-resolve.
- Reading the kept set is one `kv.get` per record (the keep-warm walk), at most once a minute in a
  job call that deletes something.
- Flagged Hasheous members (991 across the pinned dumps) are read in the batch on v0.3.17: no guest
  ZIP parsing and no rescue blob per slice.
- Not verified on a live install: all of it. The calls are read in the preview source at `ebb3a14a`
  and exercised against `MemoryHost` with `cacheDelete` and `flaggedMembersOpen`.
- When the pin moves to v0.3.17: keep the detection (a host can be older), and consider deleting
  `zip-rescue.ts` once no supported host refuses flagged members.

## Note, 2026-11-22: v0.3.17 released and pinned

Ether v0.3.17 (tag `15b186afa`, commit `5521241e7`) ships both calls as read in the preview:
`cache.delete` (#631) and by-index reads of flagged members (#632) were re-read at the tag and are
unchanged from `ebb3a14a` ([contract](../upstream/contract.md#data-services)); both issues are closed.
The pin moved with [ADR-0033](0033-adopt-ether-v0.3.17.md). The detection stays, as decided above,
because a host can be older than the pin; `zip-rescue.ts` stays for the same reason. One thing the
tag adds that touches this ADR: every `http.fetchToCache` is bounded at 10 minutes, so an archive
fetched to check a member (`archiveForChecking`) that takes longer to download fails before any of
the above applies to it (ADR-0033, Consequences). Still not verified on a live install.

## Amendment, 2026-12-25: a copy in use is kept

"Older copies are another set's, and go as soon as a newer set passes the byte budget" was wrong when two
sets are prepared at once. Each set's next file deleted the other's archive, so two six-file sets downloaded
their archives six times each. A copy a job used in the last ten minutes (`ARCHIVE_IN_USE_MS`) is now kept
whatever its size; maintenance deletes it once it is not. Room for a download is still made by Ether's
own eviction. The member list of a copy in use is kept in memory (`listedArchives`), so a 99-file disc lists its
archive once, not 99 times.

**While the cache has room** (added the same day). Two sets prepared together in a cache of about 3.3 times one set never
finished: both archives stayed, and Ether evicted the discs already verified. Ether does not tell a plugin how full its cache
is, so the sign is a file verified within the last hour and found evicted (`noteEvicted`). For an hour after it only the newest archive
is kept whatever its size, as before this amendment. Measured on the memory host, each of the two six-file sets finished
after 3 downloads of its archive, from 8 and 9 before the amendment. A cache of three sets or fewer cannot hold both sets and an archive, and finishes neither, as before.
