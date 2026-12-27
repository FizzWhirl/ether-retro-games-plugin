# ADR-0122: Adopt Ether v0.4.2, a finished release

- **Status:** Accepted
- **Date:** 2026-12-27
- **Supersedes:** [ADR-0106](0106-adopt-ether-v0.4.2-beta.8.md) as the pin
- **Ends:** [ADR-0087](0087-follow-finished-ether-releases.md)'s second beta exception (its decision 2a)
- **Related:** `docs/upstream/contract.md` ("In the pin since `8f573d029`")

## Context

Ether v0.4.2 (`651eb9587`) shipped on 2026-12-27 and holds everything the beta pin did. ADR-0087 and
ADR-0106 move the pin to it. It also fixes two faults this plugin reported (ether#1766, #1770, both about
ZIPs) and one it worked around (ether#1882), and it changes one rule that broke downloads here: Ether reads
"3D" or "TAB" after a year in a file's name as 3D video, and leaves such a copy out of a play unless the
plugin's reply allows it.

## Decision

1. **Pin to v0.4.2** (`651eb9587`). `minEther` is `0.4.2` and `.github/ether-release` is `v0.4.2`; the
   manifest schema is re-vendored from the tag. From here the pin moves only with finished releases.
2. **Every resolve reply says `allowStereo: true`** (`wireReply`, `routes/kinds.ts`). No game is 3D video.
   Of 130,949 file names in the library 25 are read as one: games by Tab Books or 3D Realms, or made with
   3D Construction Kit. Without the flag such a game answered `no_source` when its copy was streamed.
3. **The second try from one server is deleted** (`fromOneServer`, `sources/blob.ts`): Ether accepts a range
   from another mirror with the same strong ETag and length.
4. **A `zstd` ZIP member is read like any other**, in the guest's one-entry ZIP too (`ZIP_METHODS`,
   `sources/ranged-zip.ts`).
5. **Not adopted:** artwork tickets (`frontend.artURL`), hidden items, `facetValues`, a source's subtitles.
   Nothing the plugin does needs them.

## Consequences

- The plugin installs on Ether 0.4.2 or later, on Ether's stable channel.
- The release's checksums match its files, so the conformance kit runs in local CI again.
- A copy Ether already held for a game from before the update has no flag, so such a game can still be
  refused for up to 15 minutes after it, until Ether asks again.
- The test instance runs v0.4.2 (`~/.ether-test/builds/v0.4.2/ether`); its data folder from before the swap
  is `~/.ether-test/romm/backups/before-ether-0.4.2`. What was measured is in
  [unseen-live.md](../unseen-live.md).
- Still open in Ether: a first publish slowed by one-item writes (ether#2032), and setup links to other
  sites opening in the same tab (ether#2034).
