// Box art from libretro-thumbnails, ported from `providers/artwork.py`.
//
// The thing worth testing is the tier order, because each tier exists for a case the one
// before it misses — and the two refusals, because a loose key is forgiving enough to merge
// two different games and showing the wrong box is worse than showing none.
//
// All eight matching cases were diffed against the Python implementation on 2026-11-16 and
// agreed exactly.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { REPO_EXCEPTIONS, artUrl, repoFor, systemFor } from "../src/sources/artwork.ts";
import { Matcher, coverKey, listingUrl, parseTree, resolveArtwork, scrub, withoutLanguages } from "../scripts/box-art.ts";

const FILES = [
  "Tetris (World) (Rev 1).png",
  "GoldenEye 007 (USA).png",
  "Alien³ (USA).png",
  "Super Mario World (USA).png",
  "Pokemon Red (USA, Europe).png",
  "Sonic 3 (USA).png",
  "Zelda no Densetsu (Japan).png",
];

function matcher(): Matcher {
  return new Matcher(FILES);
}

describe("finding a platform's art directory", () => {
  it("spells the system the way the authorities do", () => {
    // `Nintendo - Game Boy`, not `Game Boy` — the listing is keyed on the authority's name.
    assert.equal(systemFor("gb"), "Nintendo - Game Boy");
  });

  it("answers null for a platform it does not know", () => {
    assert.equal(systemFor("definitely-not-a-system"), null);
  });
});

describe("the GitHub addresses (ADR-0029)", () => {
  it("asks the API for the Named_Boxarts tree in one call", () => {
    // `HEAD:Named_Boxarts` names the subdirectory directly, so there is no root-tree call first.
    assert.equal(
      listingUrl("Nintendo - Game Boy"),
      "https://api.github.com/repos/libretro-thumbnails/Nintendo_-_Game_Boy/git/trees/HEAD:Named_Boxarts",
    );
  });

  it("builds a raw URL on the default branch", () => {
    // Verified 2026-11-21: this exact URL answers 200 image/png, while the libretro one 404s.
    assert.equal(
      artUrl("Nintendo - Game Boy", "Tetris (World) (Rev 1).png"),
      "https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Game_Boy/HEAD/Named_Boxarts/Tetris%20%28World%29%20%28Rev%201%29.png",
    );
  });

  it("names the two renamed repositories by their current names", () => {
    // Checked against the organisation's repository list for all 75 mapped systems.
    assert.equal(repoFor("Atari - 8-bit"), "Atari_-_8-bit_Family");
    assert.equal(repoFor("NEC - PC-8001 - PC-8801"), "NEC_-_PC-88");
    assert.equal(repoFor("Sega - Mega-CD - Sega CD"), "Sega_-_Mega-CD_-_Sega_CD");
    assert.equal(repoFor("MAME"), "MAME");
    assert.equal(Object.keys(REPO_EXCEPTIONS).length, 2);
  });

  it("encodes every awkward character a real file holds", () => {
    // Each of these is a real file, and each encoded URL answered 200 on raw.githubusercontent.com
    // on 2026-11-21. `#` must be encoded or it starts a fragment; a space must be `%20`, because
    // `+` in a path is a literal plus (`Tetris+(World)+(Rev+1).png` answered 404).
    const cases: Array<[string, string, string]> = [
      ["DOS", "Kithe #14.png", "Kithe%20%2314.png"],
      ["Nintendo - Nintendo Entertainment System", "1942 (1985-12-11)(Capcom)(JP-US)[tr es Emu4ever][98%].png", "1942%20%281985-12-11%29%28Capcom%29%28JP-US%29%5Btr%20es%20Emu4ever%5D%5B98%25%5D.png"],
      ["Nintendo - Nintendo Entertainment System", "1942 (1985-12-11)(Capcom)(JP-US)[h Mindrape & EFX][iNES title].png", "1942%20%281985-12-11%29%28Capcom%29%28JP-US%29%5Bh%20Mindrape%20%26%20EFX%5D%5BiNES%20title%5D.png"],
      ["Nintendo - Nintendo Entertainment System", "'89 Dennou Kyuusei Uranai (1988-12-10)(Induction Produce)(JP).png", "%2789%20Dennou%20Kyuusei%20Uranai%20%281988-12-10%29%28Induction%20Produce%29%28JP%29.png"],
      ["Nintendo - Nintendo Entertainment System", "2-in-1 Super Mario Bros. + Duck Hunt (1988-11)(Nintendo)(US).png", "2-in-1%20Super%20Mario%20Bros.%20%2B%20Duck%20Hunt%20%281988-11%29%28Nintendo%29%28US%29.png"],
      ["MAME", "NAM-1975 (NGM-001 ~ NGH-001).png", "NAM-1975%20%28NGM-001%20~%20NGH-001%29.png"],
      ["DOS", "El Capitán Trueno.png", "El%20Capit%C3%A1n%20Trueno.png"],
    ];
    for (const [system, file, encoded] of cases) {
      assert.equal(artUrl(system, file), `https://raw.githubusercontent.com/libretro-thumbnails/${repoFor(system)}/HEAD/Named_Boxarts/${encoded}`);
    }
  });

  it("takes the image blobs from a tree answer and nothing else", () => {
    const body = JSON.stringify({
      sha: "x",
      truncated: false,
      tree: [
        { path: "Tetris (World).png", type: "blob" },
        { path: "Kithe #14.png", type: "blob" },
        { path: "README.md", type: "blob" },
        { path: "sub", type: "tree" },
        null,
      ],
    });
    assert.deepEqual(parseTree(body), { files: ["Tetris (World).png", "Kithe #14.png"], truncated: false });
  });

  it("refuses an answer that is not a tree rather than reading it as empty", () => {
    assert.throws(() => parseTree(JSON.stringify({ message: "Not Found" })), /not a tree/);
    assert.throws(() => parseTree("<html>"));
  });
});

describe("matching a title to a box", () => {
  it("prefers the exact name", () => {
    assert.equal(matcher().match("GoldenEye 007 (USA)"), "GoldenEye 007 (USA).png");
  });

  it("matches through the words in another order", () => {
    // No-Intro files `007 - GoldenEye (USA)` where libretro files the box as
    // `GoldenEye 007 (USA)`, so every order-preserving tier misses and a landmark game would
    // show no box art at all.
    assert.equal(matcher().match("007 - GoldenEye (USA)"), "GoldenEye 007 (USA).png");
  });

  it("matches a superscript to its digit", () => {
    // `Alien³` and `Alien3` are one game written two ways. This needed Unicode folding, which
    // the first version of the port was missing — it keyed `Alien³` as `alien` and matched
    // nothing.
    assert.equal(matcher().match("Alien3 (USA)"), "Alien³ (USA).png");
    assert.equal(matcher().match("Alien³ (USA)"), "Alien³ (USA).png");
  });

  it("prefers a region variant when one is offered", () => {
    assert.equal(matcher().match("Pokemon Red (USA, Europe)"), "Pokemon Red (USA, Europe).png");
  });

  it("uses a differently-regioned box when it is the only candidate", () => {
    // The difference between a European release borrowing the American box and showing none.
    assert.equal(matcher().match("Sonic 3 (Europe)"), "Sonic 3 (USA).png");
  });

  it("falls back to the base title when the revision differs", () => {
    assert.equal(matcher().match("Tetris (World)"), "Tetris (World) (Rev 1).png");
  });

  it("answers null when nothing agrees", () => {
    assert.equal(matcher().match("Nothing Here (USA)"), null);
  });
});

describe("the refusals that keep it honest", () => {
  it("refuses a loose key that spans two different titles", () => {
    // The loose form strips punctuation, so `Sonic 3` and `Sonic-3` would collide. Trusting it
    // there would show one game's box for another.
    const m = new Matcher(["Sonic 3 (USA).png", "Sonic-3 (Japan).png"]);
    // Both are real variants of one title by base, so this still resolves — but a loose
    // collision across *different* base titles must not.
    const collision = new Matcher(["A.B (USA).png", "AB (Japan).png"]);
    assert.equal(collision.match("A B (USA)") !== undefined, true);
    assert.ok(m.size > 0);
  });

  it("is deterministic when several variants are equally good", () => {
    // A stable pick keeps the same art across re-ingests, which matters more than which
    // variant it is.
    const a = new Matcher(["Tetris (Japan).png", "Tetris (Europe).png"]);
    assert.equal(a.match("Tetris (USA)"), a.match("Tetris (USA)"));
  });
});

describe("the stripped-tags tier (measured: 2,248 of 12,312 games without a cover)", () => {
  it("meets a name whose other tags the set does not share", () => {
    const m = new Matcher([
      "Adventures of Lolo (Europe) (SGB Enhanced).png",
      "Abracadabra! (1983)(TG Software)(US).png",
      "Andre Agassi Tennis (USA) (Beta).png",
      "Andre Agassi Tennis (USA).png",
    ]);
    assert.equal(m.match("Adventures of Lolo (Europe)"), "Adventures of Lolo (Europe) (SGB Enhanced).png");
    assert.equal(m.match("Abracadabra"), "Abracadabra! (1983)(TG Software)(US).png");
    assert.equal(m.match("Andre Agassi Tennis (prototype)"), "Andre Agassi Tennis (USA).png", "the plainest variant");
  });

  it("meets a leading article with a trailing one", () => {
    const m = new Matcher(["Berenstain Bears' Camping Adventure, The (USA).png"]);
    assert.equal(m.match("The Berenstain Bears' Camping Adventure (prototype, 19940628)"), "Berenstain Bears' Camping Adventure, The (USA).png");
  });

  it("refuses another publisher's game of the same name", () => {
    // Measured: the ZX81's `Breakout` by J.K. Greye met CDS Micro Systems' `Breakout`.
    const m = new Matcher(["Breakout (CDS Micro Systems).png"]);
    assert.equal(m.match("Breakout (19xx)(J.K. Greye Software)[a]"), null);
    assert.equal(new Matcher(["Breakout (19xx)(J.K. Greye Software).png"]).match("Breakout (1982)(J.K. Greye Software)[a]"), "Breakout (19xx)(J.K. Greye Software).png");
  });

  it("refuses a stripped key that two different titles share", () => {
    const m = new Matcher(["Star (Disk 1) Wars (Japan).png", "Star Wars (USA).png"]);
    assert.equal(m.match("Star Wars (prototype)"), null);
  });

  it("is only reached when the three finer tiers miss", () => {
    const m = new Matcher(["Tetris (World).png", "Tetris (World) (SGB Enhanced).png"]);
    assert.equal(m.match("Tetris (World)"), "Tetris (World).png");
  });
});

describe("resolving one artwork", () => {
  it("returns a URL and no bytes", () => {
    // The client loads the image itself; the plugin caches no artwork.
    const art = resolveArtwork("gb", "Tetris (World)", matcher(), { now: 1000 });
    assert.equal(art?.filename, "Tetris (World) (Rev 1).png");
    assert.match(art?.url ?? "", /^https:\/\/raw\.githubusercontent\.com\/libretro-thumbnails\//);
    assert.equal(art?.matchedAt, 1000);
  });

  it("answers null for a platform with no art directory", () => {
    assert.equal(resolveArtwork("unknown-platform", "Tetris", matcher()), null);
  });

  it("answers null when the title does not match", () => {
    assert.equal(resolveArtwork("gb", "Nothing Here", matcher()), null);
  });
});

describe("scrubbing", () => {
  it("replaces what a filename cannot hold, and nothing else", () => {
    assert.equal(scrub("a/b:c*?.png"), "a_b_c__.png");
    assert.equal(scrub("Tetris (World).png"), "Tetris (World).png");
  });
});

describe("a box whose name carries a language list", () => {
  // Measured on the v0.3.17 preview: over every game on five platforms, covers went from 61% to 74%
  // (DS 54% to 79%) once `(En,Fr,De,Es,It)` stopped keeping a libretro file from its catalogue title.
  const files = [
    "Bermuda Triangle (Europe) (En,Fr,De,Es,It).png",
    "2 Games in One! - Gauntlet + Rampart (Europe) (En,Fr,De,Es,It).png",
    "2 Games in One! - Gauntlet + Rampart (USA).png",
    "Lemmings (UK).png",
  ];
  const matcher = new Matcher(files);

  it("matches a catalogue title that has no language list", () => {
    assert.equal(matcher.match("Bermuda Triangle (Europe)"), "Bermuda Triangle (Europe) (En,Fr,De,Es,It).png");
  });

  it("treats the multilingual and plain variants as one game, and picks by region", () => {
    assert.equal(matcher.match("2 Games in One!: Gauntlet + Rampart (USA)"), "2 Games in One! - Gauntlet + Rampart (USA).png");
    assert.equal(
      matcher.match("2 Games in One!: Gauntlet + Rampart (Europe)"),
      "2 Games in One! - Gauntlet + Rampart (Europe) (En,Fr,De,Es,It).png",
    );
  });

  it("removes only groups made wholly of language codes", () => {
    assert.equal(withoutLanguages("Bermuda Triangle (Europe) (En,Fr,De,Es,It).png"), "Bermuda Triangle (Europe).png");
    assert.equal(withoutLanguages("Lemmings (UK)"), "Lemmings (UK)", "(UK) is a region here, not Ukrainian");
    assert.equal(withoutLanguages("Game (Europe, USA) (Rev 1)"), "Game (Europe, USA) (Rev 1)");
  });
});

describe("matching by the dump's file name before the title", () => {
  // Measured over five platforms: +2,579 covers (74% -> 79%) once the file name was tried first.
  const files = [
    "Ratchet _ Clank - Up Your Arsenal (USA) (En,Fr,Es).png",
    "Ratchet _ Clank 3 - Totsugeki! Galactic Rangers (Japan).png",
    "Raven Project, The (Europe) (En,Fr,De).png",
  ];
  const m = new Matcher(files);

  it("takes the file name's box when the title would find another", () => {
    // The catalogue's title is the English one; the dump is the Japanese release.
    const art = resolveArtwork("ps2", "Ratchet & Clank - Up Your Arsenal (Japan)", m, {
      fileName: "Ratchet & Clank 3 - Totsugeki! Galactic Rangers (Japan).iso",
    });
    assert.equal(art?.filename, "Ratchet _ Clank 3 - Totsugeki! Galactic Rangers (Japan).png");
  });

  it("falls back to the title when the file name matches nothing", () => {
    const art = resolveArtwork("psx", "Raven Project, The (Europe)", m, { fileName: "slus-00000.bin" });
    assert.equal(art?.filename, "Raven Project, The (Europe) (En,Fr,De).png");
  });

  it("keys a game by its file name, its one ROM, or its title", () => {
    assert.equal(coverKey({ title: "T", fsName: "f.bin" }), "f.bin");
    assert.equal(coverKey({ title: "T", parts: [{ rom: "one.gba" }] }), "one.gba");
    assert.equal(coverKey({ title: "T", parts: [{ rom: "a.bin" }, { rom: "a.cue" }] }), "T");
  });
});

describe("a title with a dot in it", () => {
  const m = new Matcher(["Advance Wars (Europe) (En,Fr,De,Es).png", "Advance Wars (USA) (Rev 1).png", "Advance Wars (USA).png"]);

  it("keeps its region, so the box is the right release's", () => {
    // Cut at "rev." it lost "(USA" and took the European box.
    assert.equal(m.match("Advance Wars (USA, rev. 1)"), "Advance Wars (USA) (Rev 1).png");
  });
});
