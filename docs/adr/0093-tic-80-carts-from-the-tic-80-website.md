# ADR-0093: TIC-80 carts come from the TIC-80 website

- **Status:** Accepted
- **Date:** 2026-12-18
- **Related:** `hosted/src/providers/tic80.ts`, [ADR-0014](0014-indexers-and-providers.md),
  [ADR-0090](0090-psn-games-on-playstation-3.md) (the other source that reads a published list)

## Context

The catalogue's 1,122 TIC-80 games come from libretro's TIC-80 DAT (`sources/pinned.ts`), and no
TIC-80 game had a source: archive.org holds no TIC-80 set, and no other source lists the carts. The
DAT itself is a list of the carts on tic80.com. Each game names its cart's download,
`https://tic80.com/cart/<md5>/cart.tic`, and its rom's name, size, MD5 and CRC-32. It gives no SHA-1.

Measured 2026-12-18 on 20 carts sampled from the DAT: 16 answered with the DAT's size and CRC-32,
three answered 404, and one answered other bytes. Each took 0.3 to 1.2 s. The website answers a range
request with 206.

## Decision

**A TIC-80 provider** (`tic80`, a source switch on by default in Settings › Sources, as NoPayStation's
is) reads the same pinned DAT the catalogue was built from. It reads it once and again after 12 hours:
374 KB from `raw.githubusercontent.com`, a host the manifest already names. For a `.tic` file it finds
the cart whose CRC-32 and size are the catalogue file's, and offers its download as a verified
candidate carrying those digests. The resolver downloads it and checks it like any other file, so a
cart that is gone or different is refused. No other platform's play reads the DAT. `tic80.com` is
added to `permissions.network`.

**Not by MD5 kept in the catalogue.** The download's address is the cart's MD5, and keeping MD5 on a
stored part (a new import format) was the other way to find it. That way also needs the MD5 carried
through every path that builds a resolve request, from the RomM routes to the jobs. The DAT already
pairs each CRC-32 with its download, so the provider reads the address there, and the catalogue is
unchanged.

## Consequences

- About 80 % of TIC-80 games get a source, if the sample holds. A cart that has left the website has
  none; nothing else holds it.
- An install contacts `tic80.com` when a TIC-80 game is played. The source switch turns this off.
- Nothing here assumes new Ether behaviour: the provider uses `http.fetch` and an ordinary verified
  download, both already in `docs/upstream/contract.md`.
