# ADR-0031: Sign the archive.org sources Ether streams, and route restricted items through the plugin

- **Status:** Accepted
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0031; renumber this one if it lands second.
- **Related:** `hosted/src/sources/archive-account.ts` (`signSource`, `signSources`,
  `sessionForSources`, `SIGNED_SOURCE_TTL_MS`, `SIGNED_SESSION_MAX_AGE_MS`),
  `hosted/src/sources/restricted.ts`, `hosted/src/intake/resolve.ts` (`resolveItem`, `lookupIndex`),
  `hosted/src/providers/archiveorg.ts` (`files`), [upstream/contract.md, "Data services"](../upstream/contract.md),
  [operating.md, "The Internet Archive account"](../operating.md)

## Context

The plugin signs in to the Internet Archive (xauthn login → IA-S3 keys and `logged-in-*` cookies,
kept in instance memory) and sends them on its own fetches to archive.org and its subdomains.
Measured 2026-11-21: **118 of the 234 sets** the plugin reads are limited to signed-in users
(`metadata.access-restricted-item: "true"`, collection `loggedin`), mostly disc platforms.

Two kinds of request do not go through the plugin's fetches:

- **Sources Ether fetches itself.** A `range` source, a `download` source with a `url`, and a
  `container` volume with a `url`. Read in Ether v0.3.16 (`2bc7c71d0`) and the v0.3.17 preview
  (`ebb3a14a`): `core.PlayableSource` and `core.VolumeRef` have `Headers map[string]string`
  (`internal/core/kinditem.go`), and `kindstream` expands them with `ExpandHeaders` and sets them on
  every request for that source — `openRangeSource` (and its demotion to a download, which reuses
  the first response), `openDownloadSource`, `openDirectSource`, and for a volume `openVolumeRef`
  and `ensureVolumeCached`. A container reads each **volume's** headers, not the source's. The
  client is the kind resolver's `defaultKindHTTPClient` (no `CheckRedirect`), so Go's redirect rule
  applies: `Authorization` and `Cookie` survive the hop from `archive.org/download/…` to
  `ia*.us.archive.org` and are dropped on any host that is not the first one or its subdomain.
- **`http.hash`.** Its request carries only `Accept-Encoding` and a conditional header
  (`remote_hash.go`, `computeRemoteHash`) on both versions, and `HashRequest` has no headers field.
  A restricted file answers 401, which surfaces as an error, so the tier reports "unavailable" — a
  background host read that can never succeed.

**Where a URL source reaches Ether today.** The playback route answers only from local state (a
verified blob, or an index archive the plugin downloaded), Minerva's `release` sources and ZIP-run
blobs, so none of its sources is an archive.org URL. URL sources (`range`, remote `container`) come
from `resolveItem`, which runs in the `prepare-item` job (whose answer is not returned to Ether) and in
probes and tests. Signing them is therefore what makes a URL source correct *wherever* one reaches
Ether, rather than a change to what plays today; what changes play today is item 2 below.

## Decision

1. **Every source `resolveItem` returns is signed** (`signSources`): an archive.org `url`, and every
   archive.org container volume `url`, gets `Authorization: LOW <access>:<secret>` and
   `Cookie: logged-in-user=…; logged-in-sig=…`, when an account is saved and signed in. Any other
   host, a `blobRef`, and every source without a session are untouched. `{secret:archiveOrgPassword}`
   placeholders would not do: the headers need the keys and cookies a login derives, not the
   password. A header value that contains the password, or `{secret:`, is not sent: Ether refuses a
   whole answer whose source header contains a declared secret's raw value
   (`validateNoRawSecretsInHeaders`, source headers only), and expands `{secret:…}` anywhere.
2. **Restricted items are known and routed.** `ArchiveOrgProvider.files` records, from the same
   `/metadata` read, whether the item is restricted (`access-restricted-item` true or collection
   `loggedin`) in one KV key, `archive:restricted:v1` (identifiers only, at most 4,000). The set index
   build reads every set through it, so the flag is built with the index; a listing served from the
   24-hour files cache is not re-read, so older installs learn flags as that cache turns over. Then:
   - `http.hash` is **not** asked about a restricted file; it is downloaded and verified through the
     plugin, which carries the login.
   - A restricted file whose provider digest matched is downloaded and verified when it fits the call
     (always, in the job) instead of being handed over as a `range` URL; too large, it stays a signed
     `range` source.
   - With no account saved, or a sign-in that failed, a restricted candidate is passed over with a
     reason that says it needs an Internet Archive account (or that the sign-in failed, and why). The
     playback route answers a restricted index entry the same way instead of deferring to a job that
     could only end in 401. It checks only that an account is saved — it does not sign in on a
     five-second call; the job signs in.
3. **Sessions are kept short where Ether holds them.** Every signed source carries `expiresAt` five
   minutes out (`SIGNED_SOURCE_TTL_MS`, unix seconds). And a session older than an hour is renewed
   before it is written into a source (`SIGNED_SESSION_MAX_AGE_MS`), because a source Ether opens
   fails inside Ether and the plugin never sees that 401. A failed renewal keeps the old session and
   is not retried for ten minutes.

## Consequences

- **The session keys and cookies (never the password) sit in plain text in Ether**, which the
  operator accepted:
  - the kind resolver's in-memory candidate cache: kept until `min(expiresAt, now + 15 min)`
    (`storeCandidates`, `defaultKindCandidateCacheTTL = 15 * time.Minute`), so five minutes;
  - the `plugin_resolutions` row for the item part (`SavePartResolution`: `expires_at =
    min(expiresAt, now + 15 min)`, `ResolutionCacheMaxTTL = 15 * time.Minute`), so used for five
    minutes. **The row is not deleted when it expires**: `GetPartResolution` ignores an expired row,
    and nothing sweeps by `expires_at`; it is replaced by the next resolution of that part, or deleted
    when the item is invalidated or removed. So the keys can stay in the database file beyond five
    minutes, unused.
  - Ether's own fetch keeps them in memory for as long as a stream is open.
  Whether changing the archive.org password ends keys already issued is not documented by the
  Internet Archive and has not been measured.
- A source answered with headers that went stale fails at open; Ether invalidates the cached
  resolution and resolves again, and the plugin's next answer carries the in-memory session (renewed
  if over an hour old, or after a 401 on one of its own fetches).
- `http.hash` coverage is unchanged for public items. Restricted items cost a download in the job
  instead of a host-side hash.
- Not verified live: a signed `range` or container source opened by a real Ether against a real
  restricted item, and the redirect keeping both headers. Both follow from the source read above.
