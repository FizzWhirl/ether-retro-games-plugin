# Upstream: what this plugin has asked Ether for

*Checked against [braedonsaunders/ether](https://github.com/braedonsaunders/ether) on 2026-12-01, for #1331, #1358 and #1371 on 2026-12-12, for #1387 and #1413 on 2026-12-13, every open row on 2026-12-15, and every open row again at v0.4.2 on 2026-12-27.
The plugin is **pinned to v0.4.2** (`651eb9587`, 2026-12-27; [ADR-0122](../adr/0122-adopt-ether-v0.4.2.md)).
What Ether provides at the pin is in [contract.md](contract.md); this page is the history of what was
asked.*

A filed request's text is kept here, one file each, as it was filed. Its first lines say when and
where it was filed and checked. A request is public: it states what Ether did, the commit and the
measurements, and nothing about the owner, their network or where they are.

## Open

| Issue | Request | Why | Meanwhile |
| --- | --- | --- | --- |
| [#2034](https://github.com/braedonsaunders/ether/issues/2034) | [80](80-setup-links-open-in-the-same-tab.md) A setup step's links to other sites open in a new tab | The Internet Archive, Twitch and RetroAchievements links in our setup replace the console, and what was typed in the step is lost | None: a plugin cannot set it |
| [#2032](https://github.com/braedonsaunders/ether/issues/2032) | [79](79-upsert-chunks-shrink-to-one-item.md) `kinds.upsert` keeps a chunk of new items from shrinking to one to three | A transaction of several new items has a fixed cost that fills Ether's 25 ms target, so the size falls to the dearest one and a first publish takes at least twice as long as it needs to | Eight items a call, exactly Ether's first chunk (`UPSERT_BATCH_ITEMS`, ADR-0027's amendment of 2026-12-25). |
| [#851](https://github.com/braedonsaunders/ether/issues/851) (second half) | [55](55-fetch-to-cache-parallel-ranges.md) One download from several mirrors | Two hosts with the same file could share a download | Closed with the `connections` half released; mirrors not built. Not refiled |

## Released in v0.4.2 — adopted ([ADR-0122](../adr/0122-adopt-ether-v0.4.2.md))

| Issue | Request | What landed |
| --- | --- | --- |
| [#1882](https://github.com/braedonsaunders/ether/issues/1882) | [78](78-zip-member-other-mirror.md) Accept a ZIP range from another mirror with the same ETag | A range from another address is accepted with the same strong ETag and length. The plugin's second try from one server is deleted |
| [#1770](https://github.com/braedonsaunders/ether/issues/1770) | [77](77-remote-zip-reader-readat.md) `remoteZIPReader.ReadAt` drops bytes when `bytes.Buffer.ReadFrom` reallocates | Fixed as asked |
| [#1766](https://github.com/braedonsaunders/ether/issues/1766) | [76](76-zstd-zip-members.md) Support `zstd` (method 93) ZIP members | Read everywhere a ZIP member is |

## Released in v0.4.2-beta.7 — adopted with beta.8 ([ADR-0106](../adr/0106-adopt-ether-v0.4.2-beta.8.md))

| Issue | Request | What landed |
| --- | --- | --- |
| [#1618](https://github.com/braedonsaunders/ether/issues/1618) | [75](75-one-member-of-a-remote-zip.md) One deflated member of a large remote ZIP without the whole ZIP | `http.fetchToCache` with `member`: the directory and the member's bytes only, on six connections, inflated and CRC-checked by the host. An En-ROMs disc in a ZIP is its own bytes, not the whole ZIP of up to 1.76 GB (deleted: the whole-ZIP download and its reuse for the next disc), and a file of a large indexed ZIP or a pack is taken alone whatever its size (deleted: the 32 MiB cap but for names that are not UTF-8) |
| [#1446](https://github.com/braedonsaunders/ether/issues/1446) | (filed 2026-12-13, not drafted here) No way to pair a device inside a plugin's setup step | `pairing: {adapter}`: Connect apps' panel inside the step, passed once Ether holds the pairing. "Connect a device" uses it (deleted: the link to Viewers and the plugin's device test) |

## Released in v0.4.1-beta.2 — adopted with beta.4 ([ADR-0088](../adr/0088-adopt-ether-v0.4.1-beta.4.md))

| Issue | Request | What landed |
| --- | --- | --- |
| [#1413](https://github.com/braedonsaunders/ether/issues/1413) | (filed 2026-12-12, not drafted here) An adapter's media tickets at `/ether/v1/kind-media/` fall behind the owner's sign-in in the hosting guide's reverse-proxy example | Tickets served under the adapter's own mount, `/romm/.ether-media/<ticket>`, and the media path listed among the guide's direct routes (contract, "In the pin since `696c0ba7d`"). Closed 2026-12-13. A proxy needs only `/romm` |

## Released in v0.4.1-beta.1 — adopted ([ADR-0084](../adr/0084-adopt-ether-v0.4.1-beta.1.md))

| Issue | Request | What landed |
| --- | --- | --- |
| [#1387](https://github.com/braedonsaunders/ether/issues/1387) | [74](74-adapter-public-heartbeat.md) A pairing client's first GET is refused, and an adapter's one-time code has a fixed length | `frontendAdapters[].publicPaths` (an uncredentialed GET relayed under `/.public` with no viewer and every host call refused) and `pairingCodeLength` (6 to 10) for Connect apps' codes (contract, "In the pin since `0065701b6`"). Closed 2026-12-12. The adapter declares `/api/heartbeat` and 8; pairing (#24) landed with it |

## Released in v0.4.0 — adopted ([ADR-0082](../adr/0082-adopt-ether-v0.4.0.md))

| Issue | Request | What landed |
| --- | --- | --- |
| [#1331](https://github.com/braedonsaunders/ether/issues/1331) | [72](72-a-source-with-several-accepted-digests.md) A playable source can accept only one digest of each kind | `sha256s`, `sha1s`, `crc32s`, up to 64 each, each kind checked on its own (contract, "In the pin since `54a8106a7`"). Used by the digest ticket of #21 |
| [#1358](https://github.com/braedonsaunders/ether/issues/1358) | Guided setup cannot hold a whole first run (filed for the Stash plugin; this plugin's first run has the same need) | Steps with a title, a one-paragraph body, field help, an action with its job, `waitFor`, `optional`, a console link and an app sign-in; offered after install. An app sign-in step fails while the adapter is off, and its address is the console request's |
| [#1371](https://github.com/braedonsaunders/ether/issues/1371) | [73](73-adapter-device-pairing.md) A client that signs in by pairing cannot reach a token adapter | `pairingPaths` on a token adapter, `frontend.quickConnect.initiate/poll` and `frontend.exchangeCode`, approved by a signed-in person on Connect apps. Adopted with #1387 at v0.4.1-beta.1: the adapter is `ether_token` |

## Released in v0.3.29 — adopted at `d4e67b45d` ([ADR-0072](../adr/0072-adopt-ether-d4e67b45d.md))

| Issue | Request | Why | Meanwhile |
| --- | --- | --- | --- |
| [#1018](https://github.com/braedonsaunders/ether/issues/1018) | [69](69-range-stream-window-and-fresh-connections.md) A `range` source with `connections` is no faster than one connection | Windows stop at 4 MiB and each piece opens a new connection through the redirect: 1.5 MB/s where one plain connection reaches 3.6 | Fixed: connections reused, windows overlapped. Measured 2026-12-04: 1.5 to 1.9 MB/s where one connection gave 0.93 |
| [#1024](https://github.com/braedonsaunders/ether/issues/1024) | [70](70-fetch-to-cache-ranges-redirect-and-small-files.md) `http.fetchToCache` with `connections` drops its first GET and sends every range through the redirect, even for a small file | Each of six ranges pays a redirect and two new handshakes, and a 16 MiB file is split six ways: 12.4 s against 16.6 s on one GET | Fixed: the first GET kept, ranges to the final URL, parts of at least 4 MiB |
| [#1025](https://github.com/braedonsaunders/ether/issues/1025) | `usenet_check` and Usenet playback failures apply to a whole NZB | One short file of a multi-file NZB cost every item that NZB | Fixed: per file. Nothing to change here |
| [#1069](https://github.com/braedonsaunders/ether/issues/1069) (on `main`, v0.3.30 notes) | A frontend adapter's media ticket has no mid-stream fail-over | One missing article ended a play | Fixed for tickets with no `wait` and no strict `source`; this plugin's downloads carry `wait`, so keep their original byte contract |

## Released in v0.3.28 — adopted

| Issue | Request | What landed |
| --- | --- | --- |
| [#946](https://github.com/braedonsaunders/ether/issues/946) | [67](67-range-connections-break-on-another-replica.md) A `range` source with `connections` fails when a range is answered from another replica | Another replica is accepted on a matching strong ETag, range and size; a failed read is logged. Range sources ask six connections again ([ADR-0064](../adr/0064-adopt-ether-v0.3.28.md)); the stream holds but is no faster |
| [#947](https://github.com/braedonsaunders/ether/issues/947) | [68](68-redirect-recorded-as-route-failure.md) A frontend adapter's redirect is recorded as a route failure | A valid redirect and a 304 are not failures |

## On `integration/0324` (for v0.3.25) — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#882](https://github.com/braedonsaunders/ether/issues/882) | [60](60-serve-durable-blobs.md) An adapter reply cannot serve the plugin's own durable blob | Saves, states and thumbnails are served by their durable ref, with no copy through the plugin; the plugin's own size limit is gone ([ADR-0055](../adr/0055-adopt-what-the-pin-already-holds.md), [ADR-0056](../adr/0056-one-pool-for-saves-and-states.md)) |
| [#885](https://github.com/braedonsaunders/ether/issues/885) | [61](61-catalogue-source-icon.md) A kind's `library.icon` is never used; Integrations ignores `ether.icon` for a plugin's catalogue | The manifest's `logo` workaround is removed; the cards take `ether.icon` (ADR-0055) |
| [#884](https://github.com/braedonsaunders/ether/issues/884) | [62](62-hide-library-releases.md) An adapter-only plugin library shows Tabs and Releases settings no app uses | Nothing here: Ether hides them for this `adapterOnly` library |
| [#855](https://github.com/braedonsaunders/ether/issues/855) | [57](57-ranges-from-another-replica.md) A range answered by another replica of the same file falls back to one connection | Nothing here: downloads already ask for six connections. Not measured again |
| [#887](https://github.com/braedonsaunders/ether/issues/887) | [63](63-adapter-download-wait.md) An adapter download answers 503 after 18 s, and a client that does not retry cannot wait | Every download ticket carries `wait: {maxSeconds}` from the owner's `downloadWaitMinutes` (default 30), so Ether holds the request until the file is ready ([ADR-0054](../adr/0054-downloads-wait-for-the-file.md)). Merged the day it was filed (`de9c35575`) |
| [#896](https://github.com/braedonsaunders/ether/issues/896) | [66](66-range-stream-parallel-read-ahead.md) A `range` source is read over one connection | Landed as `connections` on a `range` source (up to the origin budget); a range stream uses it, still about half a job's download ([ADR-0067](../adr/0067-the-fastest-first-download.md)). Moved here from Open on 2026-12-15 |
| [#894](https://github.com/braedonsaunders/ether/issues/894) | [65](65-shared-cache-cap-and-fetch-ceiling.md) The shared plugin-library cache is fixed at 10 GiB and one download at 8 GiB | Landed as the owner's Cache › Libraries space and file-size limits, sharing the media cache budget. Moved here from Open on 2026-12-15 |
| [#891](https://github.com/braedonsaunders/ether/issues/891) | [64](64-durable-quota.md) Durable storage is a fixed 1 GiB per plugin | Landed as a per-plugin bytes and file quota in the plugin's Limits (default 1 GiB), reported by `cache.usage({durable: true})`. Moved here from Open on 2026-12-15 |
| [#870](https://github.com/braedonsaunders/ether/issues/870) | [59](59-upload-digests.md) A staged upload carries no digest but SHA-256 | Ether hashes each upload while staging it; the plugin records its MD5 and never reads the file, so uploads of any size take under a second. Saves and states rise from 12 to 24 MiB, now bounded by the download ([ADR-0052](../adr/0052-follow-integration-0324.md)) |

## Released in v0.3.23 — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#856](https://github.com/braedonsaunders/ether/issues/856) | [58](58-adapter-uploads-over-1-mib.md) Adapter request bodies are capped at 1 MiB, and a plugin has no durable blob store | Saves and states are durable blobs uploaded on declared upload routes, up to 12 MiB each (bounded by hashing their MD5 in time), not 1 MiB in KV ([ADR-0051](../adr/0051-adopt-ether-v0.3.23.md)) |
| [#853](https://github.com/braedonsaunders/ether/issues/853) | [56](56-plugin-cannot-see-cached-only.md) A resolver cannot see the owner's "Cached torrents only" | With uncached downloads allowed, a seeded torrent that lists the file is offered last for the debrid to fetch; a torrents-only reply carries `pending` beside its sources (ADR-0051) |

## Released in v0.3.19–v0.3.23 (`integration/0323`) — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#851](https://github.com/braedonsaunders/ether/issues/851) | [55](55-fetch-to-cache-parallel-ranges.md) `fetchToCache` downloads over one connection | Job downloads ask for six connections (`FETCH_CONNECTIONS`, [ADR-0048](../adr/0048-follow-integration-0323.md)): 3.2–5.0 MB/s from archive.org against 0.58 |
| [#770](https://github.com/braedonsaunders/ether/issues/770) | [54](54-partial-download-sweep-makes-no-room.md) A resumable download never makes room in a near-full cache | Large PSP discs finish ([ADR-0045](../adr/0045-follow-ether-head.md)) |
| [#730](https://github.com/braedonsaunders/ether/issues/730) | [53](53-fetch-to-cache-ten-minute-cap.md) `fetchToCache` cannot run longer than 10 minutes | Downloads run to the job's deadline and resume ([ADR-0043](../adr/0043-adopt-ether-v0.3.20.md)) |

## Drafts — not filed

| Draft | Request | Why | Meanwhile |
| --- | --- | --- | --- |
| (none yet) | A way for a games plugin to have a source opened whose file is an executable (`.exe`, `.com`, `.jar`): a manifest opt-out, or a kind whose items are programs | Since v0.4.2-beta.1 Ether refuses every such source by its file name or label (`executableKindSource`, contract "In the pin since `ddf83ae46`"): DOS and Windows games, Enterprise `.com` files and every J2ME game | A play drops those sources and waits for the job's verified blob, which has no file name (ADR-0106, decision 5); a file over the download limit is refused. Not filed: the owner decides |
| [71](71-scoped-fallback-and-failed-source.md) | A scoped stream link's `fallback` that keeps its scope, several sources for one scope, or a failed-source notice | `fallback: true` opens the game's saved unscoped resolution first, so a failed listed-archive download could be answered with the catalogue's file under the archive's name; without it the plugin only guesses a failed debrid open from a quick re-ask | The guess, read only within the runtime that made the offer ([ADR-0071](../adr/0071-the-debrids-copy-of-the-listed-archive.md) amendment of 2026-12-02) |
| [47](47-adapter-websocket.md) | A frontend adapter cannot accept a WebSocket | Argosy (at RomM 5.4+) keeps a socket.io connection to `/ws/socket.io` on the `/devices` namespace for remote-install nudges, and retries it about once a minute for as long as it runs; it stops only on a `CONNECT_ERROR` sent over an open socket | Nothing the plugin can do short of reporting a version below 5.4.0, which would also change the release Grout's Match RomM update channel offers. The socket only carries remote-install nudges, which the plugin does not implement; turning off Argosy's "Allow remote installs" closes it ([romm-api.md](../romm-api.md#argosy)) |

## Released in v0.3.18 — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#641](https://github.com/braedonsaunders/ether/issues/641) | [40](40-failed-candidates-not-logged.md) A source that fails to open is not reported when a later one opens | The two remaining gaps: a failure on the plugin's own answer drops Ether's cached candidate list, so the next play asks the plugin again, and a missing named member counts as that wrong answer. ADR-0032's re-ask rule fires again for those failures ([ADR-0040](../adr/0040-adopt-ether-v0.3.18.md)) |
| [#667](https://github.com/braedonsaunders/ether/issues/667), [#709](https://github.com/braedonsaunders/ether/issues/709) | [46](46-torbox-zips-large-torrents.md), [52](52-read-inside-debrid-zip.md) TorBox zips a torrent of more than 100 files, and a release cannot read its file from inside the debrid's zip | Ether adds with `allow_zip=false`, reads the named file inside a zip-only torrent, and lists its files in `release_files` (a 1,193-file N64 set, measured). Large Minerva sets TorBox holds play from it: 32–64 MB N64 games in 4–8 s |
| [#688](https://github.com/braedonsaunders/ether/issues/688) | [48](48-plugin-fetch-drops-credentials-on-subdomain-redirect.md) A plugin fetch drops credentials on a redirect to a subdomain | Credentials follow a redirect to a strict same-site subdomain, so a signed `/download/…` reaches the storage node signed. `archive-storage.ts` was deleted with the pin |
| [#699](https://github.com/braedonsaunders/ether/issues/699) | [49](49-guest-strings-never-freed.md) Every string passed into or out of a hosted JS plugin is never freed in the guest | Freed, the patch proposed. The binary reads and revision keys stay because they are cheaper on the pin too; the revision backfill was deleted |
| [#703](https://github.com/braedonsaunders/ether/issues/703) | [50](50-concurrent-host-fetches.md) A hosted plugin cannot make two network calls at once | `http.fetchMany`: archive.org `/metadata` reads six at a time in preparation and the set-index build ([ADR-0037](../adr/0037-prepare-for-ether-v0.3.18.md)) |
| [#708](https://github.com/braedonsaunders/ether/issues/708) | [51](51-plugin-release-sources-always-cached-only.md) A plugin's release source is always cached-only | Release sources follow the owner's "Cached torrents only": with it off, an uncached Minerva torrent is queued and the play answers 503 `preparing` when nothing else opened. Nothing to change |

## Released in v0.3.17 — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#631](https://github.com/braedonsaunders/ether/issues/631) | [38](38-cache-eviction-by-value.md) A plugin cannot delete a cache blob | `cache.delete`: large temporaries are deleted once used, and keep-warm counts only what stays ([ADR-0030](../adr/0030-delete-temporaries-on-v0.3.17.md)) |
| [#632](https://github.com/braedonsaunders/ether/issues/632) | [39](39-refused-member-names-cannot-be-read.md) A member whose name has a backslash can be listed but never read, even by index | Flagged members are read in the batch like any other; the read-around for v0.3.16 (`zip-rescue.ts`) was deleted with the pin to v0.3.18 |
| [#642](https://github.com/braedonsaunders/ether/issues/642) | [41](41-release-sources-cannot-be-verified.md) A release source's bytes cannot be checked against a known digest | Minerva files and streamed members declare the catalogue's `sha1`/`crc32`/`size`, and Ether refuses a different dump ([ADR-0010](../adr/0010-stream-unverified-as-last-resort.md) second addendum, [ADR-0032](../adr/0032-stream-what-a-published-digest-proves.md)) |
| [#645](https://github.com/braedonsaunders/ether/issues/645) | [42](42-non-json-adapter-body-crashes-runtime.md) A non-JSON body to a hosted adapter is counted as a plugin crash | Grout and Argosy upload saves as multipart (`bodyBase64`, `contentType`); an unencodable body is a 415, not a crash |
| [#646](https://github.com/braedonsaunders/ether/issues/646) | [43](43-unchanged-upsert-holds-writer.md) Upserting unchanged items holds the SQLite writer for minutes | Unchanged items are skipped by Ether; the publish batch adapts between 25 and 200 from the answer's counts ([ADR-0027](../adr/0027-publish-only-what-changed.md) amendment) |
| [#660](https://github.com/braedonsaunders/ether/issues/660) | [44](44-hash-cannot-send-headers.md) `http.hash` cannot send request headers, and a plugin cannot store a derived credential as a secret | Both exist; neither is used yet ([ADR-0033](../adr/0033-adopt-ether-v0.3.17.md)). `http.hash` strips its headers on archive.org's redirect to a storage node, so a signed hash would have to name the node |
| [#666](https://github.com/braedonsaunders/ether/issues/666) | [45](45-range-sources-read-ahead.md) A `range` source makes one upstream request per 32 KiB read | Range streams run at about a third to two thirds of direct speed instead of 40 KB/s; a small file is streamed by range, a larger proved one downloaded by the job (ADR-0032, last addendum; ADR-0067) |

## Released in v0.3.16 — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#620](https://github.com/braedonsaunders/ether/issues/620) | [37](37-instance-wait-counts-as-crash.md) An instance wait counts as a crash and cancels every job | A busy plugin answers 503 instead of being restarted; background calls leave an instance for viewers; the manifest asks for four instances. The long-work lease now only decides order ([ADR-0019](../adr/0019-adopt-ether-v0.3.16.md)) |
| [#607](https://github.com/braedonsaunders/ether/issues/607), [#608](https://github.com/braedonsaunders/ether/issues/608), [#621](https://github.com/braedonsaunders/ether/issues/621) | Publishing pages through every existing item; a filter list aggregates every row; search in a new plugin library walks every item | Faster publishing, filters and search; nothing to change. Filed outside this record, so no text is kept here |
| [#615](https://github.com/braedonsaunders/ether/issues/615) | A frontend adapter cannot apply its library's Rules | `kinds.visible` and `kinds.browse` exist; the RomM routes do not use them yet. Filed outside this record |

## Released in v0.3.15 — adopted

| Issue | Request | What it changed here |
| --- | --- | --- |
| [#572](https://github.com/braedonsaunders/ether/issues/572) | [29](29-viewer-deadline-vs-unit-budget.md) A viewer resolve is told 5 s and killed after 1 | Nothing to change: `budgetFor` already believes the reported limits, so a resolve gets 5 s and downloads up to 2.5 MiB inline |
| [#573](https://github.com/braedonsaunders/ether/issues/573) | [30](30-kindstream-non-zip-members.md) A client cannot stream a 7z/RAR member | A verified member can be served as a container volume again instead of a second blob copy; a new `archive_unstreamable` (422) error |
| [#574](https://github.com/braedonsaunders/ether/issues/574) | [31](31-release-non-video-file-selection.md) A release can only select video files | **Minerva can play ROMs**: it already names the file (`release.file`) |
| [#575](https://github.com/braedonsaunders/ether/issues/575) | [32](32-plugin-test-success-message.md) A passing Test's message is discarded | The Test button shows what `/ether/test` reports; nothing to change |
| [#576](https://github.com/braedonsaunders/ether/issues/576) | [33](33-multi-file-item-resolution.md) A multi-file item cannot be resolved | Ether resolves per part (`partIndex`) from our existing `hints.parts`. The resolver must answer one part instead of refusing the item, and the RomM content route can mint a URL for the exact file asked for (`streamURL(itemRef, partIndex)`) |
| [#579](https://github.com/braedonsaunders/ether/issues/579) | An `ether_token` adapter has no way to get a token | Remote (non-LAN) clients become possible: Connect apps issues a per-viewer token for the adapter. Needs a decision on auth (ADR-0001) |
| [#580](https://github.com/braedonsaunders/ether/issues/580) | A resolve still pending after 25 s reaches the client as 409 `no_source` | A first play that outlasts the wait answers **503 `preparing` with `Retry-After`**, using our `retryInMs`; nothing to change |
| [#581](https://github.com/braedonsaunders/ether/issues/581) | Quality profiles cannot rank a content kind's candidates | `indexer_search` candidates carry a score; ADR-0014 does not use indexer search, so nothing to change |
| [#582](https://github.com/braedonsaunders/ether/issues/582) | The 2,000,000 item cap cannot be raised | A `maxItems` runtime limit the owner controls; the catalogue is far below it |
| [#583](https://github.com/braedonsaunders/ether/issues/583) | `indexer_search` refuses an empty query | Category-only recent-release searches; unused here |
| [#584](https://github.com/braedonsaunders/ether/issues/584) | A plugin cannot reach an operator-chosen host | `permissions.network: ["operator"]` with owner-approved hosts; would allow operator-supplied sources without naming them in the manifest |
| [#589](https://github.com/braedonsaunders/ether/issues/589) | [34](34-scheduled-call-cannot-start-a-job.md) A scheduled call cannot start a background job | The first build runs continuously as a job, with progress and cancel, instead of 4-minute slices that also stall Ether's scheduler |
| [#590](https://github.com/braedonsaunders/ether/issues/590) | [35](35-resolver-job-refused-silently.md) A Play cannot start its preparation while two jobs run, and nothing says why | Plays during a manual build get prepared, or are told why not |
| [#591](https://github.com/braedonsaunders/ether/issues/591) | [36](36-kv-usage-not-visible.md) A plugin cannot see its KV usage | Saves refuse early with a true figure instead of a guessed 32 MiB budget |

## Released

| Issue | Request | Released in |
| --- | --- | --- |
| [#545](https://github.com/braedonsaunders/ether/issues/545), [#546](https://github.com/braedonsaunders/ether/issues/546), [#548](https://github.com/braedonsaunders/ether/issues/548), [#550](https://github.com/braedonsaunders/ether/issues/550), [#552](https://github.com/braedonsaunders/ether/issues/552), [#555](https://github.com/braedonsaunders/ether/issues/555), [#556](https://github.com/braedonsaunders/ether/issues/556) | [22](22-archive-directory-estimate.md) directory estimate, [23](23-default-unit-budget-is-one-second.md) grant before first call, [24](24-archive-member-digests.md) member digests, [25](25-media-route-error-codes.md) media error codes, [26](26-archive-batch-read.md) batch archive read, [27](27-facet-value-ordering.md) facet order, [28](28-native-text-decode.md) native text decode | v0.3.14 |
| [#520](https://github.com/braedonsaunders/ether/issues/520), [#521](https://github.com/braedonsaunders/ether/issues/521), [#525](https://github.com/braedonsaunders/ether/issues/525), [#530](https://github.com/braedonsaunders/ether/issues/530), [#533](https://github.com/braedonsaunders/ether/issues/533), [#534](https://github.com/braedonsaunders/ether/issues/534), [#541](https://github.com/braedonsaunders/ether/issues/541), [#542](https://github.com/braedonsaunders/ether/issues/542) | [13](13-none-lan-adapter-auth.md) `none_lan` adapter, [14](14-plugin-facet-rule-conditions.md) rules on plugin facets, [15](15-install-time-hook.md) first scheduled run, [16](16-archive-open-reparses-directory.md) directory cache, [17](17-async-resolve-contract.md) pending resolve, [18](18-host-side-hashing.md) `http.hash`, [20](20-hosted-adapter-cannot-serve-bytes.md) adapter blob responses, [21](21-adapter-unmounts-on-upgrade.md) remount on upgrade | v0.3.13 |
| [#502](https://github.com/braedonsaunders/ether/issues/502) | 7z and RAR in the archive service | v0.3.12 |
| [#474](https://github.com/braedonsaunders/ether/issues/474)–[#479](https://github.com/braedonsaunders/ether/issues/479) | [07](07-multicall-jobs.md)–[12](12-release-source-non-video.md) jobs, fetch-to-cache, runtime limits, archive read, source query fields, non-video releases | v0.3.11 |
| [#447](https://github.com/braedonsaunders/ether/issues/447)–[#452](https://github.com/braedonsaunders/ether/issues/452) | [01](01-folder-digests.md)–[06](06-refresh-manifest-schema.md) folder digests, file source, library rules, envelope facets, unavailable items, manifest schema | v0.3.10 |
| [#536](https://github.com/braedonsaunders/ether/issues/536) | [19](19-unsafe-member-name-refuses-archive.md) one unsafe member name refuses a ZIP | closed as a duplicate |

Everything above the drafts that is marked released is adopted unless its table says otherwise, and
the plugin keeps no workaround for a host older than the pin (`AGENTS.md`).
