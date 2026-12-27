# ADR-0080: Grout and Argosy run against the plugin in CI

- **Status:** Accepted
- **Date:** 2026-12-11
- **Related:** `compat/README.md`, `.github/workflows/compat.yml`, `docs/client-landscape.md`,
  `docs/romm-api.md`

## Context

The plugin's RomM API was checked by its own tests, written from reading the clients' source, and by
hand on devices. A client release that starts calling something new (Argosy 3.6's physical-game pass
paged the whole library) was found only when a device misbehaved, and nothing compared the plugin's
replies with what a real RomM answers.

## Decision

1. **Each client's own code, not a model of it.** Grout's `romm` package and download planner run as
   Go tests placed inside its packages; Argosy's Retrofit interface and Moshi models compile on a plain
   JVM with the same codegen, so a field Moshi requires and the plugin leaves out fails the build the
   way it fails a device. Nothing of either client is copied here; CI checks them out at pinned refs
   (`compat/clients.json`).
2. **The real handler, on a small published library.** `hosted/scripts/serve-fixture.ts` imports two
   softlist platforms through the ordinary ingest and publisher onto a memory host and serves
   `/romm/*` over HTTP, with Ether's media route faked. It strips client credentials as Ether's adapter
   does.
3. **RomM parity by shape.** `compat/parity.ts` reads the routes both clients use from the plugin and
   from `rommapp/romm` at `ROMM_VERSION`, and reports a path RomM fills that the plugin omits, nulls or
   types differently. Known differences live in a baseline, so only a new one fails.
4. **New releases are run daily.** The latest Grout release and the latest Argosy release, betas
   included, run against the plugin; a release newer than the pin opens one `client-release` issue
   with the result and an adoption checklist. (Since [ADR-0086](0086-releases-adopted-by-pull-request.md),
   a pull request moving the pins, and RomM's latest release is checked too.)

## Consequences

- A client release that breaks against the plugin is an issue the day it ships, not a device report.
- The fixture library is small; behaviour that depends on scale or on a real Ether (playback,
  resolution of copies, Ether's auth) stays with the test instance.
- Argosy's interface file must keep compiling without Android. If it ever imports Android types, the
  check moves to its models alone.
