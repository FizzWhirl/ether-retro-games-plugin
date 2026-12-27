# ADR-0089: Adopt Ether v0.4.1, a finished release

- **Status:** Accepted
- **Date:** 2026-12-15
- **Supersedes:** [ADR-0088](0088-adopt-ether-v0.4.1-beta.4.md) as the pin
- **Ends:** [ADR-0087](0087-follow-finished-ether-releases.md)'s beta exception
- **Related:** `docs/upstream/contract.md` ("In the pin since `460655c6b`"), ether#1446

## Context

Ether v0.4.1 (`ddf83ae46`) shipped on 2026-12-15 and holds everything the beta pin did. ADR-0087 moves
the pin to it when it is finished. It also adds three things a plugin can use: settings fields shown
only when another field has a value (`visibleWhen`), settings saved only once `/ether/configure`
accepts them, and a guided-setup step that pairs a device (ether#1446).

## Decision

1. **Pin to v0.4.1** (`ddf83ae46`), built from source. `minEther` is `0.4.1` and `.github/ether-release`
   is `v0.4.1`; the manifest schema is re-vendored from the tag. From here the pin moves only with
   finished releases (ADR-0087).
2. **The 1G1R choices show only while One release per game is on** (`visibleWhen`). The Internet
   Archive fields stay visible whatever the source toggle says (owner, 2026-12-15).
3. **`/ether/configure` refuses a RetroAchievements key that is not 32 letters and digits**, and a
   non-text IGDB secret, beside what it already refused. Ether keeps the saved value when it does.
4. **The setup's pairing step is not used.** It shows a code and QR code the plugin supplies and asks
   the plugin whether the device paired; Grout and Argosy pair with codes Ether mints and a person
   approves, which no host call lets a plugin make or approve. "Connect a device" keeps linking to
   Viewers, and ether#1446 is asked for Connect apps' pairing panel inside the step.

## Consequences

- The plugin installs on Ether 0.4.1 or later, on Ether's stable channel.
- The test instance runs v0.4.1 (`~/.ether-test/builds/ddf83ae46/ether`); its data folder from before
  the swap is `~/.ether-test/romm/backups/before-ether-0.4.1`. Measured: install, a paired client's
  heartbeat, and a download redirected under `/romm` answering a 1 MiB range with 206; Ether serves the
  settings schema with the three `visibleWhen` fields. A refused edit was not tried live, so as not to
  touch the instance's saved settings.
