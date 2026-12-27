# Security policy

## Supported versions

Only the latest release is supported: fixes ship as a new version, not as patches to old ones.

## Reporting a vulnerability

Please report privately through GitHub's
[private vulnerability reporting](https://github.com/FizzWhirl/ether-retro-games-plugin/security/advisories/new),
not a public issue. Include the plugin and Ether versions, what an attacker can do, and how to
reproduce it. You should get a first reply within a week.

## What is in scope

- The RomM API the plugin serves. Apart from the public heartbeat and the pairing paths, every request
  needs an Ether token that a signed-in person approved
  ([ADR-0083](docs/adr/0083-pair-through-ether.md)). Anything that answers without one, shows one person
  another's saves, or reaches beyond the RomM routes is in scope.
- Handling of the optional Internet Archive password and the session keys it is exchanged for
  ([docs/operating.md](docs/operating.md#settings)): they must only ever be sent to archive.org.
- Uploaded saves and states, and any file a client can make the plugin read or write.
- Network requests to hosts outside `permissions.network` in `manifest.json`.

Issues in Ether itself belong to [Ether](https://github.com/braedonsaunders/ether/security).
