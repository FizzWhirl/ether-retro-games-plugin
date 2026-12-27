# ADR-0094: PICO-8 carts come from PICOwesome on archive.org

- **Status:** Accepted
- **Date:** 2026-12-18
- **Related:** `hosted/src/providers/picowesome.ts`, [ADR-0091](0091-en-roms-fan-translations.md) (the
  other provider loaded with Internet Archive), [ADR-0093](0093-tic-80-carts-from-the-tic-80-website.md)

## Context

The catalogue's 3,073 PICO-8 games come from libretro's PICO-8 DAT, whose header says it is "sourced
from PICOwesome v1.5". Each game is one of that collection's carts, a `.p8.png` (a cart image), listed
under its name without the `.png`. No PICO-8 game had a source.

archive.org holds the collection as one 3.9 GB ZIP in the item `picowesome-v-1.5-apr-12-2024`. The
carts sit in genre folders (`pico8/[Puzzle]/Wordguess.p8.png`) beside 3,142 manuals and screenshots.
The set index never reads it, because a pack is read only for its archive members and these carts
are not archives.

Measured 2026-12-18:
- The ZIP lists in 1.8 s, with 3,141 cart names.
- Every one of the DAT's 3,073 games has a member of its name with `.png` added, and of its size.
- 10 sampled members, fetched from archive.org's extractor, all had the DAT's CRC-32.

## Decision

**A PICOwesome provider** lists the ZIP and keeps the list for 12 hours. For a `.p8` file it offers the
member of that name with `.png` added, from archive.org's extraction of it. The resolver downloads the
cart (tens of KB) and checks it against the catalogue, so a cart that differs is refused and never
served. Any other file asks nothing.

It is loaded with Internet Archive and turned off by Internet Archive's switch, as En-ROMs is. It is
the same host, and an install contacts nothing new. Like En-ROMs, it is asked before archive.org's
search, since it names its file exactly.

## Consequences

- Every PICO-8 game has a source.
- A client gets the cart's own name, `X.p8.png` (`clientFileName`), where the catalogue keeps the DAT's
  `X.p8`. Checked 2026-12-18 at the client pins:
  - Argosy (v3.6.0-beta.5) offers its built-in Retro8 core, RetroArch, PicPic and PICO-8 for Android.
  - Retro8's `retro_load_game` and FAKE-08's `Cart::Cart` tell a PNG cart by its first four bytes.
  - PICO-8 for Android runs PICO-8 itself with `-run <path>`. PICO-8 names its text carts `.p8` and its
    image carts `.p8.png`, and its source is closed, so `.p8.png` is the name it is sure to read as an
    image.
  - Grout puts the file in each firmware's PICO-8 folder, where the same emulators run.
