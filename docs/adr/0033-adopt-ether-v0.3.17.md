# ADR-0033: Adopt Ether v0.3.17

- **Status:** Accepted; superseded by [ADR-0040](0040-adopt-ether-v0.3.18.md) (the pin)
- **Date:** 2026-11-22
- **Supersedes:** the v0.3.16 pin ([ADR-0019](0019-adopt-ether-v0.3.16.md))
- **Completes:** [ADR-0030](0030-delete-temporaries-on-v0.3.17.md) (delete temporaries, read flagged
  members), the v0.3.17 amendment of [ADR-0027](0027-publish-only-what-changed.md) (publish batch
  sizing), [ADR-0010](0010-stream-unverified-as-last-resort.md)'s second addendum and
  [ADR-0032](0032-stream-what-a-published-digest-proves.md) (declared digests), whose code was written
  to work on v0.3.17 and be inert on v0.3.16
- **Related:** [upstream/contract.md](../upstream/contract.md), [upstream/README.md](../upstream/README.md)

## Context

Ether v0.3.17 (tag `15b186afa`, commit `5521241e7`, released 2026-11-21) is one test-only commit past
`main` at `dfbdedb78`, which the contract had already read as "v0.3.17 on main". Read in source at the
tag, it ships seven of this plugin's filed requests:

| Request | What shipped |
| --- | --- |
| [38](../upstream/38-cache-eviction-by-value.md), #631 | `cache.delete(blobRef)`, idempotent, every namespace the plugin owns |
| [39](../upstream/39-refused-member-names-cannot-be-read.md), #632 | Flagged archive members open by index; still flagged in `archive.list` |
| [41](../upstream/41-release-sources-cannot-be-verified.md), #642 | `sha1`/`crc32`/`size` on a source, checked against the bytes served |
| [42](../upstream/42-non-json-adapter-body-crashes-runtime.md), #645 | `bodyBase64` and `contentType` on every adapter request; 415, never a crash |
| [43](../upstream/43-unchanged-upsert-holds-writer.md), #646 | Unchanged items skipped by content hash; 200-item chunks; `{accepted, added, updated, unchanged}` |
| [44](../upstream/44-hash-cannot-send-headers.md), #660 | Headers on `http.hash`, and derived secrets (`secret.set`/`delete`) |
| [45](../upstream/45-range-sources-read-ahead.md), #666 | Range sources read ahead in windows up to 4 MiB |

[40](../upstream/40-failed-candidates-not-logged.md) (#641) mostly shipped: every failed candidate is
logged at WARN, and a fallback after a failure on the plugin's own answer is not saved as the item's
resolution. The maintainer keeps the issue open for two gaps fixed for v0.3.18.
[46](../upstream/46-torbox-zips-large-torrents.md) (#667) is fixed for v0.3.18, not here.

Re-reading every contract section at the tag also found changes nobody asked for, which matter here:

1. **A timed-out call is no longer a crash** (#627, #628): it marks the plugin "slow", discards that
   one instance, and neither closes the runtime nor counts toward the five-in-ten-minutes disable.
2. **Every host call has its own ceiling**: `http.fetch` 60 s (30 s unless `timeoutMs` asks for more),
   `http.fetchToCache`, `http.hash`, the archive and cache calls 10 min, `sources.resolve` 35 s,
   everything else (KV, `kinds.upsert`) 30 s. A job's 2 h grant no longer bounds a single download.
3. **Each playback candidate's open is bounded at 30 s** (`5b7cab902`), and the open includes every
   whole read a source needs before its first byte: a `download`, a digest-declared member or release
   file, an extraction.
4. **A resolve's candidate list is reused**: kept in memory and in the database for the resolve's
   lifetime (15 minutes, or the earliest `expiresAt`), and a play with no saved winner reopens it
   instead of calling the plugin.
5. **A plugin fetch drops credentials on a redirect to a subdomain** (`697a777b1`), which breaks a
   signed archive.org `/download/` URL. Already worked around (`archive-storage.ts`) and filed as
   [48](../upstream/48-plugin-fetch-drops-credentials-on-subdomain-redirect.md), #688.
6. Smaller: a torrent release's `infoHash` is read from its magnet; a `partIndex` on an item with no
   parts is "not found"; resolver jobs are no longer throttled; the manifest schema adds Flows and
   loosens `events`.

`manifest.json` (0.52.0) validates against the tag's schema.

## Decision

**Pin v0.3.17, and change no behaviour in this adoption.**

- `docs/upstream/contract.md` is re-read at the tag; the "v0.3.17 preview" and "v0.3.17 on main"
  sections are folded into the pinned sections, each claim checked again at the tag.
  `schemas/plugin-manifest.v1.json` is re-vendored from it.
- **Detection stays.** The plugin still asks the host rather than assuming the pin:
  `typeof cache.delete === "function"` for deletion and for declared-digest checking (both are in
  v0.3.17, so the proxy holds at the pin), one probe for flagged members, the shape of the upsert
  answer, `bodyBase64` on the request. A host can be older than the pin, and nothing tells a plugin
  which host it runs on.
- **The v0.3.16 paths stay**: `zip-rescue.ts`, keep-warm counting every write, publish batches of 25,
  JSON-only bodies, the resolve guard of ADR-0019's addendum. They are dead on v0.3.17 and cheap to
  keep; removing them is a separate decision, to be made when no supported host lacks the fix.
- **Not adopted**: derived secrets and headers on `http.hash` (#660). Using them is a change to how
  the archive.org session is held and to which items can be hashed, and `http.hash` strips its
  headers on archive.org's redirect to a storage node, so a signed hash would have to name the node,
  as `archive-storage.ts` does for downloads.

## Consequences

- On v0.3.17: large temporaries are deleted once used (ADR-0030), flagged Hasheous members are read in
  the batch, Minerva files and streamed members are checked against the catalogue by Ether, Grout and
  Argosy can upload saves as multipart, republishing unchanged items no longer holds the writer for
  minutes, and range streams read ahead.
- **A slow resolve no longer risks the plugin being disabled** on v0.3.17. The guard that stops a
  resolve starting a host call it cannot finish stays for older hosts.
- **What this adoption leaves wrong, and does not fix** (each needs its own decision; the contract
  states the host behaviour):
  - **The re-ask rule of ADR-0032 rarely fires on v0.3.17.** `remote-streams.ts` reads "asked again
    inside four minutes" as "the stream I offered did not open". On v0.3.17 a first open that fails
    leaves the candidate list cached, so the next plays reopen it without asking the plugin, and the
    plugin is asked again only after the list expires (five minutes for a signed source, fifteen
    otherwise) — outside the window. A stream that never opens is therefore not held back, and is
    offered again when it is next asked for. Only a saved winner that later fails, or a failover with
    `client.exclude`, still produces the re-ask.
  - **The 30 s candidate open is below what two thresholds assume.** `FETCH_WHOLE_BYTES` (64 MiB,
    `intake/resolve.ts`) offers a file as a `download` first, which must arrive whole inside the
    open: at the 1.0–2.6 MB/s measured from archive.org that is 25–65 s, so the larger ones time out
    and the `range` source behind them is served instead, after 30 s lost on every such play.
    `STREAM_MEMBER_BYTES` (64 MiB) offers a digest-declared `container` member, which Ether reads
    whole through the check inside the open; part C measured 16 MiB at 27.5 s, so members much above
    that are expected to fail their open. ADR-0032's "the ceiling is the client's own timeout" no
    longer holds.
  - **A single download or remote hash is bounded at 10 minutes.** `JOB_FETCH_BYTES` (2 GiB) lets a
    job download a proved file that large, and an archive fetched to check one member (`archiveForChecking`)
    can be over 1 GB; at the measured rates anything above roughly 600 MB to 1.5 GB fails on v0.3.17
    after ten minutes, and is fetched again from the start next time. `http.hash` likewise never
    finishes a file that takes longer, so `hashRemote`'s "a 4 GB disc image costs one host-side read"
    does not hold there; it reports `unavailable` and the ladder falls through.
- **Addendum, 2026-11-22: the two bounds are now respected.** The re-ask rule is left as it is: it
  waits on #641's remaining gap (a failed first open replaying the cached list), which the maintainer
  has fixed for v0.3.18, and nothing the plugin sees tells a stream that failed from one whose saved
  winner expired. The rest is fixed in the plugin:
  - `FETCH_WHOLE_BYTES` is 16 MiB (about 16 s at 1.0 MB/s) and `STREAM_MEMBER_BYTES` 8 MiB (half the
    16 MiB that took 27.5 s), so both fit the 30 s open. A file between 16 MiB and the job cap is
    downloaded by the job, as one over 64 MiB was before.
  - `ONE_FETCH_BYTES` (768 MiB, `sources/declared.ts`) is the most one host download or remote hash
    is asked for: `prepare` passes it as the download limit instead of no limit, `JOB_FETCH_BYTES` is
    capped at it, and `hashRemote` reports `unavailable` above it without calling `http.hash`. It
    still takes a CD image at 1.35 MB/s or more. Above it the ladder falls through to what needs no
    whole read: a remote container matched by name, or a range stream.
- Not verified on a live v0.3.17 install: the fixes above were measured on preview and `main` builds
  (ADR-0027, ADR-0032), not on the tagged release.
