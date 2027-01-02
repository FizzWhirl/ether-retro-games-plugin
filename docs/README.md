# Docs

**New here?** Read [status.md](status.md) first: what works today, what has not been seen live, and
what to do next. Then [architecture.md](architecture.md) for how it fits together.

## Reference — how it works now

Kept current with the code: a change to what one describes updates it in the same commit.

| Read this | When you want to know |
| --- | --- |
| [architecture.md](architecture.md) | How the plugin is built: layers, routes, the catalogue lifecycle, the play path, state, time budgets |
| [client-landscape.md](client-landscape.md) | What Argosy and Grout each do with a listing and a download, by case, with the client file each fact was read in |
| [status.md](status.md) | Where the project stands: what is measured working, what is only tested, what waits on Ether, what to do next |
| [unseen-live.md](unseen-live.md) | What is built and tested but not yet seen on a real install, an entry a change with its measurements; search it, it is long |
| [sources.md](sources.md) | Where games and files come from: DATs and platforms, grouping, 1G1R, metadata, Internet Archive, r-Roms, NoPayStation, Minerva, your indexers, verification and trust |
| [romm-api.md](romm-api.md) | What a RomM client can call, and what it gets back: routes, ids, payload, downloads, saves, firmware |
| [source-plugin.md](source-plugin.md) | The source plugin for the Marketplace version: installing it, what downloads with it, and how another author's can answer |
| [operating.md](operating.md) | Installing and running it: requirements, settings, the first run, jobs, limits, updating, troubleshooting |

## Decisions

[adr/](adr/) — why things are the way they are, numbered in order. A later ADR supersedes or amends
an earlier one and names it at the top; an accepted one gains only a dated addendum. The ones that
describe the plugin as it is now:

| Area | ADR |
| --- | --- |
| Ether's integrations: the metadata services as switchable cards | [0079](adr/0079-metadata-services-as-integrations.md), [0081](adr/0081-metadata-built-into-the-catalogue.md) (a card only for what an install contacts) |
| Metadata built into the catalogue, one file a platform | [0081](adr/0081-metadata-built-into-the-catalogue.md) |
| Grout and Argosy run against the plugin in CI, and its replies against RomM's | [0080](adr/0080-client-compat-ci.md), [0086](adr/0086-releases-adopted-by-pull-request.md) (a new Ether, RomM, Grout or Argosy release opens a pull request Claude Code works on) |
| The Ether pin, and following its head | [0087](adr/0087-follow-finished-ether-releases.md) (finished releases only; betas on the test instance), [0045](adr/0045-follow-ether-head.md), [0122](adr/0122-adopt-ether-v0.4.2.md) (v0.4.2, finished, the pin), [0106](adr/0106-adopt-ether-v0.4.2-beta.8.md) (v0.4.2-beta.8, a one-off beta for ether#1618 and #1446), [0089](adr/0089-adopt-ether-v0.4.1.md) (v0.4.1, finished: `visibleWhen`, settings saved once accepted), [0088](adr/0088-adopt-ether-v0.4.1-beta.4.md) (v0.4.1-beta.4, a beta: downloads under `/romm`), [0084](adr/0084-adopt-ether-v0.4.1-beta.1.md) (v0.4.1-beta.1, a beta: the public heartbeat and an 8-character code, so pairing lands), [0082](adr/0082-adopt-ether-v0.4.0.md) (v0.4.0: accepted digests, device pairing, guided setup), [0078](adr/0078-adopt-ether-v0.3.35.md) (v0.3.35: a range source that declares digests streams past 16 MiB), [0072](adr/0072-adopt-ether-d4e67b45d.md) (`d4e67b45d`: range streams ask six connections), [0065](adr/0065-the-download-limit-is-the-owners.md) (the download limit is the owner's), [0063](adr/0063-follow-integration-0326.md) (`40492b79c`: the cache size is the owner's), [0054](adr/0054-downloads-wait-for-the-file.md) (`7b3f6b64b`: downloads wait), [0055](adr/0055-adopt-what-the-pin-already-holds.md) (saves and states served from durable storage), [0056](adr/0056-one-pool-for-saves-and-states.md) (one pool for saves and states, no size limit of the plugin's own), [0052](adr/0052-follow-integration-0324.md) (`integration/0324`: uploads hashed by Ether, saves and states to 24 MiB), [0051](adr/0051-adopt-ether-v0.3.23.md) (v0.3.23: durable saves and states, the debrid policy), [0048](adr/0048-follow-integration-0323.md) (six download connections) |
| What an upgrade keeps from v1 | [0112](adr/0112-what-an-upgrade-keeps-from-v1.md) |
| How long a failed copy is left alone | [0119](adr/0119-a-failure-that-may-pass-waits-and-grows.md) (a busy server is tried again soon, a wrong file is not) |
| When a source changes under the catalogue | [0116](adr/0116-a-platform-that-got-worse-is-held.md), [0117](adr/0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md) |
| When a page the plugin reads changes | [0123](adr/0123-claude-code-looks-at-drift-once.md) (Claude Code looks once, and once only) |
| Which version of the clone lists 1G1R reads | [0124](adr/0124-the-catalogue-names-the-clone-lists-commit.md) (a commit the weekly catalogue build tries and then names) |
| A computer's files that are not games | [0125](adr/0125-a-computers-dump-is-judged-for-what-is-not-a-game.md) (the Commodore 64's, judged by the catalogue build) |
| One title by several publishers, and which form is listed | [0126](adr/0126-a-computers-releases-are-told-apart-by-publisher.md) (home computers only) |
| Who merges an automatic pull request, and when a release is asked for | [0127](adr/0127-automatic-pull-requests-merge-themselves.md) (a second Claude Code and fixed rules; the owner approves releases) |
| The Marketplace version and the source plugin | [0128](adr/0128-a-marketplace-version-and-a-source-plugin.md) (three packages from one source; the library asks source plugins by checksum) |
| How a save, state, device or collection is stored | [0118](adr/0118-a-record-is-one-key.md) |
| A slot keeps its earlier saves; screenshots are durable | [0113](adr/0113-a-slot-keeps-its-earlier-saves.md) |
| State and screenshot limits follow the owner's storage; each person's RetroAchievements player | [0114](adr/0114-limits-follow-the-owners-storage.md) |
| Minerva's lists read in a job's own time and monthly; packs counted as copies; Build asks about updates and DLC | [0115](adr/0115-minervas-lists-in-a-jobs-own-time.md) |
| One build, hosted only | [0009](adr/0009-hosted-only.md) |
| How large a game may be | [0057](adr/0057-fetch-a-game-up-to-ethers-ceiling.md) (a job fetches up to Ether's 8 GiB) |
| What a game lists to download | [0058](adr/0058-one-file-a-game.md) (one file; a multi-file game's is its ZIP) |
| A disc from a trusted set | [0059](adr/0059-a-discs-own-archive-served-whole.md) (its own ZIP served whole, before the built one) |
| A disc the catalogue holds part of | [0060](adr/0060-complete-a-disc-from-its-trusted-archive.md) (its missing tracks from its own trusted ZIP) |
| BIOS files | [0061](adr/0061-a-bios-file-fetched-when-asked-for.md) (one file fetched when asked for, no pack) |
| Multi-disc games in Argosy | [0062](adr/0062-a-disc-an-entry-for-argosy.md) (one entry a disc, linked as siblings; Grout keeps one ZIP) |
| What Argosy's sync filters read | [0102](adr/0102-a-games-kind-told-in-its-tags.md) (a game's kind of release told in its tags, groups split at commas, every region a title names) |
| A game's `name` | [0103](adr/0103-romms-name-for-an-identified-game.md) (RomM's bare name for a game with an IGDB id, the full title otherwise and for Grout; groups Argosy misreads served in the other brackets) |
| Sources: indexers, expanders, providers | [0014](adr/0014-indexers-and-providers.md) |
| Your Usenet and torrent indexers | [0044](adr/0044-usenet-and-indexers-as-a-source.md), [0047](adr/0047-every-indexer-on-every-platform.md), [0051](adr/0051-adopt-ether-v0.3.23.md) (uncached torrents) |
| What may be served: checksum, trust, speed | [0006](adr/0006-verify-with-published-digest.md), [0032](adr/0032-stream-what-a-published-digest-proves.md), [0049](adr/0049-trust-r-roms-sets-by-name.md) (r-Roms sets by name), [0050](adr/0050-quickest-load-first.md) (quickest load), [0070](adr/0070-the-listing-names-the-quicker-copy.md) (a game served as the quicker archive is listed as it), [0110](adr/0110-check-trusted-sets-before-reading-name-buckets.md) (check trusted sets before reading name buckets on a listing), [0071](adr/0071-the-debrids-copy-of-the-listed-archive.md) (the debrid's copy of the listed archive; a game only Minerva holds, at its torrent's size), [0069](adr/0069-the-quicker-copy-is-the-same-file.md) (superseded: the quicker copy only when it is the listed file), [0067](adr/0067-the-fastest-first-download.md) (the fastest first download: a small game streams, the job fetches before searching), [0066](adr/0066-a-file-fetched-two-ways-is-ordered-not-raced.md) (superseded: a small file fetched whole before it is streamed), [0111](adr/0111-a-sets-pack-files-read-together.md) (a set's files in one pack are read together), [0107](adr/0107-a-packs-member-served-at-once.md) (a pack's member served at once on its directory's CRC-32 and size, Ether checking its SHA-1), [0121](adr/0121-no-archive-org-file-on-its-name-alone.md) (no archive.org file on its name alone), [0010](adr/0010-stream-unverified-as-last-resort.md) (superseded for archive.org: an unverified file as the last resort) |
| The catalogue and its index | [0018](adr/0018-disc-platforms-from-redump-records.md), [0021](adr/0021-dump-read-and-convert-formats.md), [0024](adr/0024-index-in-the-blob-cache.md), [0039](adr/0039-cartridge-catalogues-from-no-intro.md), [0041](adr/0041-games-inside-tosec-packs.md), [0075](adr/0075-one-catalogue-from-every-provider.md) (one catalogue from every provider), [0076](adr/0076-the-catalogue-built-once-and-downloaded.md) (built once in CI with every kind, downloaded by each install), [0077](adr/0077-the-software-library-as-copies.md) (the Software Library's items as copies, read in that build), [0095](adr/0095-minerva-page-sha1s-read-in-the-catalogue-build.md) (Minerva's page SHA-1s, read in that build), [0096](adr/0096-dos-from-the-total-dos-collection.md) (DOS from the Total DOS Collection's file list, each game its ZIP), [0098](adr/0098-zip-member-crcs-not-indexed.md) (a ZIP's member CRC-32s are not read into the set index: measured at one ranged read a ZIP), [0099](adr/0099-arcade-from-finalburn-neo.md) (arcade from FinalBurn Neo's full non-merged set, each game its ZIP), [0100](adr/0100-a-packs-loose-members-by-crc32.md) (a pack's loose members are copies by their CRC-32 and size, read out of the pack by range), [0108](adr/0108-multi-system-dat-zips-read-as-packs.md) (multi-system DAT ZIPs read as packs per platform; MAME software lists by short name), [0109](adr/0109-packed-buckets-without-names.md) (packed buckets keep a member's CRC-32 and size apart from its name; C64 reads every TOSEC DAT), [0101](adr/0101-retroachievements-patches-applied-at-play.md) (RetroAchievements' hacks and translations, listed from the build and patched from their base at play), [0105](adr/0105-romhacking-net-patches-made-by-a-scan.md) (Romhacking.net's hacks and translations, made and hashed by a scan, patched again at play) |
| What the cache keeps, and when | [0028](adr/0028-temporaries-namespace.md) (the index kept warm last), [0073](adr/0073-a-lost-platform-is-unlisted-everywhere.md) (a lost platform is unlisted everywhere, and the delete list waits for it), [0030](adr/0030-delete-temporaries-on-v0.3.17.md) (temporaries deleted once used), [0068](adr/0068-a-play-does-not-wait-for-the-keep-warm.md) (a play does not wait for the keep-warm) |
| Games of several files, updates and DLC | [0016](adr/0016-multi-file-sets-as-stored-zip.md), [0042](adr/0042-updates-and-dlc-as-extras.md) |
| Background work | [0017](adr/0017-one-long-job-call-at-a-time.md), [0022](adr/0022-parallel-build-with-maintenance.md), [0023](adr/0023-set-index-built-by-build-and-resumable.md) |
| The owner's platform choice | [0097](adr/0097-platforms-stored-as-the-ones-left-out.md) (stored as the platforms left out, so a platform added later is kept) |
| Clients and auth | [0083](adr/0083-pair-through-ether.md) (an Ether token, paired through Ether; supersedes 0001), [0085](adr/0085-saves-are-each-viewers-own.md) (saves, states, sync marks and collections are each viewer's own; `user_id` is the viewer's), [0001](adr/0001-adapter-authentication-strategy.md), [0026](adr/0026-argosy-compatibility.md), [0074](adr/0074-a-game-changes-when-its-platform-does.md) (a game changes when its platform is imported or published: Argosy's changes pass), [0053](adr/0053-wait-out-a-slow-download.md), [0054](adr/0054-downloads-wait-for-the-file.md) (a slow download is held open by Ether) |
| The Internet Archive account | [0031](adr/0031-sign-sources-ether-streams.md) (sources Ether fetches carry it), [0104](adr/0104-archive-sign-in-sized-to-its-call.md) (the sign-in sized to its call and retried in seconds; a refusal while it fails marks nothing restricted) |

## Upstream Ether

[upstream/](upstream/) — the change requests filed against Ether, one per file.

## Audits

[audits/](audits/) — the 2026-11-18 [full audit](audits/2026-11-18-full-audit.md) and
[architecture review](audits/2026-11-18-architecture-review.md), with what was done about each finding;
and the 2026-11-28 research note on [hiding a long download](audits/2026-11-28-hiding-a-long-download.md)
from Grout and Argosy; the 2026-12-05 investigation of
[maintenance slices that overrun](audits/2026-12-05-maintenance-overruns.md) and starve imports;
the 2026-12-08 studies of Ether's [plugin integrations](audits/2026-12-08-plugin-integrations.md) and
of [Ether's Games plugin](audits/2026-12-08-ether-games-plugin.md); and the 2026-12-09
[DAT sources study](audits/2026-12-09-dat-sources.md), which measures every provider's real games and
recommends one merged catalogue per platform.

## Archive

[archive/](archive/) — every earlier narrative doc, frozen on 2026-11-19: plans, phases,
measurements (time to play, archive search yield, debrid and Usenet, metadata sources), and the
history of the Ether contract version by version. Kept for its measurements and reasoning; it
describes the project as it was, including the deleted Python sidecar.

The vocabulary is in [GLOSSARY.md](../GLOSSARY.md). Agent instructions are in [AGENTS.md](../AGENTS.md)
and [agents/](agents/).
