# ADR-0106: Adopt Ether v0.4.2-beta.8, a one-off beta pin

- **Status:** Superseded as the pin by [ADR-0122](0122-adopt-ether-v0.4.2.md) (2026-12-27); decisions 3 to 5 stand
- **Date:** 2026-12-20
- **Supersedes:** [ADR-0089](0089-adopt-ether-v0.4.1.md) as the pin
- **Excepts:** [ADR-0087](0087-follow-finished-ether-releases.md), once, until v0.4.2 ships
- **Related:** `docs/upstream/contract.md` ("In the pin since `ddf83ae46`"),
  [ether#1618](https://github.com/braedonsaunders/ether/issues/1618),
  [ether#1446](https://github.com/braedonsaunders/ether/issues/1446),
  [ADR-0091](0091-en-roms-fan-translations.md) (its amendment of 2026-12-18),
  [ADR-0092](0092-one-file-of-a-large-zip-by-range.md)

## Context

ADR-0087 moves the pin only with finished Ether releases. Ether v0.4.2-beta.7 released two things this
plugin asked for, and beta.8 (`8f573d029`, tagged 2026-12-19) is the newest beta holding them:

- **ether#1618, one member of a remote ZIP.** `http.fetchToCache` takes a `member`: the host reads the
  ZIP's directory by range, then only that member's bytes on up to six connections, inflates a deflated
  one and checks its CRC-32 (`fetchCacheZIPMember`, `internal/plugins/host_data_zip_fetch.go:103`;
  `HTTPFetchToCache`, `host_data.go:329-337`). An explicit `Range` may now run on several connections too.
- **ether#1446, pairing inside the guided setup.** A step may declare `pairing: {adapter}` naming the
  plugin's adapter with pairing paths (`SetupPairing`, `internal/plugins/contract.go:1421`; validated in
  `setup.go:137-160`). The setup then draws Connect apps' own pairing panel: choose a viewer, approve the
  code the device shows or make a one-time code; the step passes once Ether holds the pairing
  (`CompleteAdapterSetupPairing`, `setup_pairing.go:176`; `SetupAdapterPairing` in
  `web/src/pages/libraries/SetupWizard.tsx`).

The owner asked on 2026-12-20 to adopt both now, rather than wait for v0.4.2.

## Decision

1. **Pin to v0.4.2-beta.8** (`8f573d029`), built from source. `minEther` is `0.4.2-beta.8` (an older
   Ether refuses the `pairing: {adapter}` step at install) and `.github/ether-release` is
   `v0.4.2-beta.8`; the manifest schema is re-vendored from the tag.
2. **A one-off exception to ADR-0087.** When the finished v0.4.2 ships, the pin, `minEther` and
   `.github/ether-release` move to it, and the plugin follows finished releases again. The work here
   is kept; only the version names change, plus whatever v0.4.2 changes after beta.8.
3. **A ZIP's member is taken alone by the host.**
   - An En-ROMs disc held in a ZIP (a per-game ZIP, or the PC-FX, 3DO or Neo Geo CD collection ZIP of
     288 MB to 1.76 GB) is its own bytes, checked by its pinned CRC-32 and size (`enRomsHoldingZip`
     names the member; `verifyZipMember`). The whole ZIP is no longer downloaded for it, and disc 2 is
     no longer had from disc 1's ZIP: each disc costs its own size.
   - A file of a large indexed ZIP, or a pack's loose member (ADR-0092, ADR-0100), is taken alone
     whatever its size; before, only a member under 32 MiB compressed was, through a one-entry ZIP the
     guest wrote, and a disc's track downloaded its whole ZIP.
   - A pack member archive.org's extractor refuses, and an En-ROMs member under a non-ASCII name, are
     taken alone by the host once the guest has read the directory for the stored spelling.
   - **Kept:** the guest's one-entry ZIP, for a member whose stored name is not UTF-8. Ether matches a
     member by Go's `zip.File.Name`, the raw bytes, which no JSON string can spell. And Romhacking.net's
     known entries (ADR-0105) stay read by the guest from their offsets, since the host would read that
     ZIP's 11 MB directory on every play.
4. **"Connect a device" is Ether's pairing panel** (`pairing: {adapter: "romm"}`). The step no longer
   links to Viewers, and the plugin's `/ether/v1/setup/device/test` route is deleted: Ether refuses a
   pairing step with a test, `waitFor` or link.
5. **A play drops the sources Ether refuses as executables.** From v0.4.2-beta.1 Ether's kind resolver
   refuses any source whose file name ends in `.exe`, `.com`, `.bat`, `.cmd`, `.msi`, `.jar` and a few
   more (`executableKindSource`, `internal/plugins/adapters/kindresolver.go:4649`; the name from
   `playableSourceRelease`, `:4680`): DOS and Windows games, Cave Story, Enterprise `.com` files and every
   J2ME game. Only a `download` of the plugin's verified blob, which has no file name, passes. So a play
   leaves those out, and an answer left with nothing waits for the job's verified download, or is
   refused when the file is over the owner's download limit (`sources/executable.ts`,
   `withoutExecutables`). There is no opt-out; asking Ether for one is left to the owner.

## Consequences

- The plugin installs on Ether 0.4.2-beta.8 or later; an owner on Ether's stable channel cannot install
  it until v0.4.2 ships.
- The test instance runs beta.8 (`~/.ether-test/builds/8f573d029/ether`); its data folder from before the
  swap is `~/.ether-test/romm/backups/before-ether-0.4.2-beta.8`. The first start migrated the database
  one way and finishes the rest in the background. **Measured** (2026-12-20) with the installed 0.60.179:
  the plugin loaded healthy with its settings unchanged; `/romm/api/heartbeat`, `/romm/api/platforms`
  and `/romm/api/roms` answered 200 to a paired client (103,100 games); a Game Boy game's download
  redirected under `/romm` and answered a 64 KiB range with 206. Ether's own conformance kit at beta.8
  passes the package. The new code (members, the pairing step, the executable filter) is not yet seen
  on the instance: the owner installs after merging.
- **Ether's release checksums for beta.8 do not match its assets** (2026-12-20): `checksums.txt` was
  uploaded 50 minutes after the archives, and the `darwin_universal` and `linux_amd64` archives' SHA-256
  are GitHub's recorded asset digests, not the file's lines. `scripts/ether-check.sh` therefore refuses
  the download, so CI's and local CI's kit step fails until Ether fixes the file or the pin moves to
  v0.4.2. The kit was run here with the beta.8 binary built from source.
- An update now stops the plugin's running jobs (`stopped_for_plugin_update`) and runs a schedule
  that was in flight right after it (`action_jobs.go:1068`, `install.go:1083`), so `maintain` resumes
  at once after an install instead of at its next tick. Nothing to change.
- A download through the RomM app is now a play in Ether's Activity and History (ether#1505,
  `frontendadapter/media.go:221`); `frontend.reportPlayback` and a `deviceName` on `streamURL` exist and
  are not used yet.
