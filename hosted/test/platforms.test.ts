// The ported platform table.
//
// These assert the table's own invariants rather than comparing against
// `providers/platforms.py`, deliberately: ADR-0009 deletes the Python build when the
// port finishes, so a test that regenerated from it would break at the moment the port
// succeeds. What matters after that is that the committed table is internally sound and
// agrees with the other generated table — `pinned.ts`, which answers a different
// question (where a DAT is fetched from, not what the platform is).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PLATFORMS,
  displayName,
  isDiscPlatform,
  platformTaxonomy,
  resolvePlatform,
  rommSlug,
  setArchive,
  verifiable,
} from "../src/sources/platforms.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";

describe("the table's invariants", () => {
  // Ported from `scripts/check_platforms.py` when the Python build was removed. The table is
  // hand-maintained source now, so these are the checks that used to guard its generator:
  // they matter more without a generator, not less.

  it("has one row per slug", () => {
    const slugs = PLATFORMS.map((platform) => platform.slug);
    assert.equal(new Set(slugs).size, slugs.length, "two rows share a slug");
  });

  it("reaches every platform by some spelling of its own name", () => {
    // A platform no spelling resolves to is a gap a client meets as "unknown platform".
    // Measured before name-derived keys existed: 169 spellings resolved to nothing, including
    // `game boy` and `nintendo ds`.
    const unreachable: string[] = [];
    for (const platform of PLATFORMS) {
      const spellings = [platform.slug, ...platform.aliases, platform.name.toLowerCase()];
      if (!spellings.some((spelling) => resolvePlatform(spelling) !== null)) {
        unreachable.push(platform.slug);
      }
    }
    assert.deepEqual(unreachable, [], "these slugs cannot be resolved at all");
  });

  it("gives every platform a media class the rest of the build understands", () => {
    // `media` decides the serving path and whether a platform can be played at all, so an
    // empty or misspelled value is not cosmetic.
    const allowed = new Set(["cart", "cart-large", "optical", "floppy", "arcade", "digital"]);
    const bad = PLATFORMS.filter((platform) => !allowed.has(platform.media));
    assert.deepEqual(bad.map((platform) => `${platform.slug}:${platform.media}`), []);
  });

  it("gives every platform an authority, and no unknown one", () => {
    const allowed = new Set(["no-intro", "redump", "mame", "libretro", "archiveorg", "none"]);
    const bad = PLATFORMS.filter((platform) => !allowed.has(platform.dat));
    assert.deepEqual(bad.map((platform) => `${platform.slug}:${platform.dat}`), []);
  });

  it("maps an IGDB id at most once, except where IGDB itself files two together", () => {
    // Ported from `scripts/check_platforms.py`, which kept this allow-list because IGDB files
    // some systems under one entry: the C128 under the C64, CPS boards under Arcade, the Videopac
    // under the Odyssey 2. Anything else sharing an id is a copy-paste mistake: the X1 under
    // PC-8800 (IGDB 77 is the X1) and the PC Engine CD under SuperGrafx (IGDB 150) were two.
    //
    // Checked in **both** directions, which the Python checker did not do: an undeclared
    // collision fails, and so does a declaration for a share that no longer happens. The
    // second half is what stops the list rotting into a set of permissions nobody re-reads.
    const SHARED: Readonly<Record<number, readonly string[]>> = {
      15: ["c128", "c64"],
      52: ["arcade", "cps1", "cps2", "cps3"],
      71: ["vic-20", "vic20"],
      133: ["odyssey", "videopac"],
    };

    const claims = new Map<number, string[]>();
    for (const platform of PLATFORMS) {
      const id = platform.igdbId;
      if (id === null) continue;
      assert.ok(Number.isInteger(id) && id >= 0, `${platform.slug} has a bad igdbId`);
      const held = claims.get(id) ?? [];
      held.push(platform.slug);
      claims.set(id, held);
    }

    const observed = new Map<number, string[]>();
    for (const [id, slugs] of claims) if (slugs.length > 1) observed.set(id, [...slugs].sort());

    const undeclared = [...observed.keys()].filter((id) => SHARED[id] === undefined);
    assert.deepEqual(
      undeclared.map((id) => `${id}: ${observed.get(id)!.join(", ")}`),
      [],
      "these ids are claimed by more than one platform and not declared shared",
    );

    for (const [id, declared] of Object.entries(SHARED)) {
      const seen = observed.get(Number(id));
      assert.deepEqual(
        seen,
        [...declared].sort(),
        `id ${id} is declared shared by ${declared.join(", ")} but the table disagrees`,
      );
    }
  });

  it("records IGDB's taxonomy for every platform with an IGDB id, and none for one without", () => {
    const missing = PLATFORMS.filter((platform) => platform.igdbId !== null && platformTaxonomy(platform.slug) === null);
    assert.deepEqual(missing.map((platform) => `${platform.slug}:${platform.igdbId}`), []);
    const invented = PLATFORMS.filter((platform) => platform.igdbId === null && platformTaxonomy(platform.slug) !== null);
    assert.deepEqual(invented.map((platform) => platform.slug), []);
  });
});

describe("the slug a RomM client is served", () => {
  it("is Argosy's spelling where it has one, and the plugin's own otherwise", () => {
    // Argosy 3.8.0 resolves each of these (`PlatformDefinitions.kt`); it resolved none of the
    // plugin's own spellings, so their games downloaded and never launched.
    assert.equal(rommSlug("atari800"), "atari8bit");
    assert.equal(rommSlug("pc-8000"), "pc8800");
    assert.equal(rommSlug("videopac"), "odyssey2-videopac");
    assert.equal(rommSlug("sufami-turbo"), "snes-sufami-turbo");
    assert.equal(rommSlug("snes"), "snes");
  });

  it("resolves back to the platform it was served for, and is no other platform's slug", () => {
    // A client sends the slug back (`platform_slug`); two platforms served one slug would merge.
    const served = PLATFORMS.map((platform) => rommSlug(platform.slug));
    assert.equal(new Set(served).size, served.length);
    for (const platform of PLATFORMS) {
      assert.equal(resolvePlatform(rommSlug(platform.slug))?.slug, platform.slug, platform.slug);
    }
  });
});

describe("a set's playlist", () => {
  it("is left out where the platform's emulators open no .m3u, and kept elsewhere", () => {
    for (const slug of ["x1", "pc-9800-series", "tic-80"]) assert.equal(setArchive(slug, "Game").playlist, false, slug);
    assert.deepEqual(setArchive("x1", "Game"), { name: "Game", playlist: false, keptZipped: false });
    assert.equal(setArchive("amiga", "Game").playlist, true);
    assert.equal(setArchive("arcade", "Game", "game").keptZipped, true);
  });
});

describe("the platform table", () => {
  it("has every row a DAT source is pinned for", () => {
    // The two tables must describe the same platforms. A slug in one and not the other
    // is a system that can be catalogued but not served, or the reverse.
    const tabulated = new Set(PLATFORMS.map((platform) => platform.slug));
    const pinned = new Set(PINNED_PLATFORMS.map((entry) => entry.slug));
    const missingFromTable = [...pinned].filter((slug) => !tabulated.has(slug)).sort();
    const missingFromPinned = [...tabulated].filter((slug) => !pinned.has(slug)).sort();
    assert.deepEqual(missingFromTable, [], "pinned but not tabulated");
    assert.deepEqual(missingFromPinned, [], "tabulated but not pinned");
  });

  it("gives every platform at least one servable extension", () => {
    // A row with no extensions would have its candidates rejected before any check ran,
    // so the platform could never resolve anything. The Python table asserted the same.
    for (const platform of PLATFORMS) {
      assert.ok(platform.extensions.length > 0, `${platform.slug} has no extensions`);
    }
  });

  it("uses only extensions Ether can actually serve", () => {
    // Extensions are handed to a client, so a typo becomes "this platform resolves
    // nothing" rather than a parse error. Checked against the shape of a real one.
    for (const platform of PLATFORMS) {
      for (const extension of platform.extensions) {
        assert.match(extension, /^[a-z0-9]+$/, `${platform.slug}: ${extension}`);
      }
    }
  });

  it("declares a DAT authority that exists", () => {
    const known = new Set(["no-intro", "redump", "mame", "libretro", "archiveorg", "none"]);
    for (const platform of PLATFORMS) {
      assert.ok(known.has(platform.dat), `${platform.slug}: ${platform.dat}`);
    }
  });

  it("declares a media class that exists", () => {
    const known = new Set(["cart", "cart-large", "optical", "floppy", "arcade", "digital"]);
    for (const platform of PLATFORMS) {
      assert.ok(known.has(platform.media), `${platform.slug}: ${platform.media}`);
    }
  });

  it("has no duplicate slugs", () => {
    const seen = new Set<string>();
    for (const platform of PLATFORMS) {
      assert.ok(!seen.has(platform.slug), `duplicate slug ${platform.slug}`);
      seen.add(platform.slug);
    }
  });
});

describe("resolving a slug", () => {
  it("finds a platform by slug", () => {
    assert.equal(resolvePlatform("snes")?.name, "Super Nintendo");
  });

  it("finds it by alias", () => {
    // A client may name a system by any of its aliases, so the lookup has to cover them.
    assert.equal(resolvePlatform("sfc")?.slug, "snes");
  });

  it("returns null for a slug it does not know, rather than guessing", () => {
    // A guess here would resolve to the wrong system's DAT, which serves the wrong file
    // and looks like a source problem.
    assert.equal(resolvePlatform("definitely-not-a-system"), null);
    assert.equal(resolvePlatform(""), null);
    assert.equal(resolvePlatform(null), null);
  });

  it("resolves an alias to a real platform, deterministically", () => {
    // Four aliases are claimed twice, so the winner depends on declaration order. That is
    // the Python build's behaviour too, and the port must not change it — but it must be
    // stable, because an alias that varies between calls is untestable.
    for (const platform of PLATFORMS) {
      for (const alias of platform.aliases) {
        const first = resolvePlatform(alias)?.slug;
        const second = resolvePlatform(alias)?.slug;
        assert.equal(first, second, `${alias} resolved inconsistently`);
        assert.ok(first, `${alias} resolved to nothing`);
      }
    }
  });

  it("keeps the ambiguous aliases to the four that are known", () => {
    // Pinned so a *new* collision is caught here rather than as a wrong-platform bug.
    // `neogeo` is the dangerous one: AES and MVS are different boards with different
    // DATs, so a coin-flip serves the wrong set.
    const claims = new Map<string, string[]>();
    for (const platform of PLATFORMS) for (const alias of platform.aliases) claims.set(alias, [...(claims.get(alias) ?? []), platform.slug]);
    const ambiguous = new Map([...claims].filter(([, owners]) => owners.length > 1));
    assert.deepEqual([...ambiguous.keys()].sort(), ["fc", "neogeo", "pico8", "sfc"]);
    assert.deepEqual(ambiguous.get("neogeo"), ["neogeoaes", "neogeomvs"]);
    // The two that matter most are the regional names of one board, which is harmless.
    assert.deepEqual(ambiguous.get("fc"), ["nes", "famicom"]);
    assert.deepEqual(ambiguous.get("sfc"), ["snes", "sfam"]);
  });

  it("falls back to the slug for a display name", () => {
    assert.equal(displayName("snes"), "Super Nintendo");
    assert.equal(displayName("mystery"), "mystery", "a gap must be visible, not blank");
  });
});

describe("what a platform's shape implies", () => {
  it("says a cartridge is verifiable and an unhashed system is not", () => {
    assert.equal(verifiable(resolvePlatform("snes")), true);
    const unhashed = PLATFORMS.find((platform) => platform.dat === "none");
    assert.ok(unhashed, "there should be at least one platform with no authority");
    assert.equal(verifiable(unhashed), false);
  });

  it("treats nothing as verifiable when there is no platform", () => {
    assert.equal(verifiable(null), false);
  });
});

describe("a disc platform", () => {
  // The table is the one list. A hand-typed copy in the play path once missed half of these and
  // spelled GameCube by its alias, so GameCube's fallback search never ran its optical pass.
  it("is every platform the table marks optical, and only those", () => {
    for (const platform of PLATFORMS) {
      assert.equal(isDiscPlatform(platform.slug), platform.media === "optical", platform.slug);
    }
  });

  it("is found by alias and case as well as by slug", () => {
    assert.equal(isDiscPlatform("ngc"), true);
    assert.equal(isDiscPlatform("gamecube"), true);
    assert.equal(isDiscPlatform("PSX"), true);
    for (const slug of ["wii", "wiiu", "psp", "ps3", "xbox", "neo-geo-cd", "philips-cd-i"]) assert.equal(isDiscPlatform(slug), true, slug);
  });

  it("is not a cartridge platform, an unknown one or none", () => {
    assert.equal(isDiscPlatform("snes"), false);
    assert.equal(isDiscPlatform("no-such-platform"), false);
    assert.equal(isDiscPlatform(""), false);
    assert.equal(isDiscPlatform(null), false);
  });
});
