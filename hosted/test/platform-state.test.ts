// The maintenance decisions as a table: one platform's state in, the work it needs out.
//
// These are the rules `maintain` used to compute inline in every phase. Pinned here as pure
// functions, so a change to one is a changed row rather than a behaviour discovered on a live install.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkWork,
  importWork,
  indexWork,
  publishWork,
  reimportWork,
  type PlatformState,
  type Wanted,
} from "../src/intake/platform-state.ts";
import { INGEST_FORMAT, formatWanted } from "../src/sources/ingest.ts";
import { ENROMS_DISC_SLUGS, ENROMS_ZIPPED_SLUGS } from "../src/sources/enroms.ts";
import { MINERVA_PAGE_SETS } from "../src/sources/minerva-digests.ts";
import { RA_PATCH_PLATFORMS } from "../src/sources/rapatches.ts";
import { RHDN_PLATFORMS } from "../src/sources/romhacking.ts";
import { publishedSelection } from "../src/intake/publish.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-19T12:00:00Z");

const WANTED: Wanted = {
  now: NOW,
  shape: "shape-2",
  selection: "1g1r:on",
  archiveAccount: true,
  art: "art-2",
  format: 1,
  dumps: true,
  failedRetryMs: HOUR,
  freshnessMs: DAY,
  indexRefreshMs: 7 * DAY,
};

const SOURCE = "https://example.test/gb.xml";

/** An imported, published, current platform; each row changes one thing. */
function current(change: Partial<PlatformState> = {}): PlatformState {
  return {
    slug: "gb",
    heavy: false,
    ingest: { state: "ingested", at: NOW - DAY },
    meta: { builtAt: "B1", format: 1, sourceUrl: SOURCE },
    publish: { builtAt: "B1", shape: "shape-2", selection: "1g1r:on", art: "art-2", cloneList: "" },
    cloneList: "",
    checkedAt: NOW - HOUR,
    indexBuiltAt: NOW - DAY,
    ...change,
  };
}

describe("publishing an imported platform again", () => {
  const rows: Array<[string, Partial<PlatformState>, ReturnType<typeof publishWork>]> = [
    ["nothing changed", {}, null],
    ["the index was rewritten after the last publish", { meta: { builtAt: "B2", format: 1, sourceUrl: SOURCE } }, { rebuilt: true, shape: false, selection: false, art: false, cloneList: false }],
    ["it was never published", { publish: null }, { rebuilt: true, shape: false, selection: false, art: false, cloneList: false }],
    ["this build writes a different field set", { publish: { builtAt: "B1", shape: "shape-1", selection: "1g1r:on", art: "art-2", cloneList: "" } }, { rebuilt: false, shape: true, selection: false, art: false, cloneList: false }],
    ["the operator changed 1G1R", { publish: { builtAt: "B1", shape: "shape-2", selection: "1g1r:off", art: "art-2", cloneList: "" } }, { rebuilt: false, shape: false, selection: true, art: false, cloneList: false }],
    // ADR-0029: every cover URL moved while ids, titles and `builtAt` stayed put.
    ["the covers were built for another image source", { publish: { builtAt: "B1", shape: "shape-2", selection: "1g1r:on", art: "art-1", cloneList: "" } }, { rebuilt: false, shape: false, selection: false, art: true, cloneList: false }],
    ["the covers came from a fallback listing", { publish: { builtAt: "B1", shape: "shape-2", selection: "1g1r:on", art: "", cloneList: "" } }, { rebuilt: false, shape: false, selection: false, art: true, cloneList: false }],
    ["a record from before shape, selection and art existed", { publish: { builtAt: "B1", shape: null, selection: null, art: null, cloneList: "" } }, { rebuilt: false, shape: true, selection: true, art: true, cloneList: false }],
    // Measured live: Game Boy's list arrived and the platform never published again.
    ["a curated clone list arrived since the last publish", { cloneList: "blob:list" }, { rebuilt: false, shape: false, selection: false, art: false, cloneList: true }],
    ["not imported yet", { ingest: { state: "pending", at: null } }, null],
    ["imported, but the stored index is gone", { meta: null }, null],
  ];
  for (const [name, change, expected] of rows) {
    it(name, () => assert.deepEqual(publishWork(current(change), WANTED), expected));
  }

  // #56: a platform with games only En-ROMs supplies is published without them while no archive.org
  // account is saved, and again with them once one is.
  const enRoms = (selection: string): PlatformState =>
    current({ meta: { builtAt: "B1", format: 1, sourceUrl: SOURCE, accountOnly: true }, publish: { builtAt: "B1", shape: "shape-2", selection, art: "art-2", cloneList: "" } });
  const selectionOnly = { rebuilt: false, shape: false, selection: true, art: false, cloneList: false };
  it("an archive.org account was saved since it was published without En-ROMs' games", () =>
    assert.deepEqual(publishWork(enRoms(publishedSelection("1g1r:on", true)), { ...WANTED, archiveAccount: true }), selectionOnly));
  it("the account was removed since it was published with them", () =>
    assert.deepEqual(publishWork(enRoms("1g1r:on"), { ...WANTED, archiveAccount: false }), selectionOnly));
  it("a clone list arrived with 1G1R off, which reads none", () => {
    const off = current({ cloneList: "blob:list", publish: { builtAt: "B1", shape: "shape-2", selection: "off:x", art: "art-2", cloneList: "" } });
    assert.equal(publishWork(off, { ...WANTED, selection: "off:x" }), null);
  });
  it("still no account", () => assert.equal(publishWork(enRoms(publishedSelection("1g1r:on", true)), { ...WANTED, archiveAccount: false }), null));
  it("no account, on a platform with no such games", () => assert.equal(publishWork(current(), { ...WANTED, archiveAccount: false }), null));
});

describe("importing a platform for the first time", () => {
  const rows: Array<[string, Partial<PlatformState>, Partial<Wanted>, ReturnType<typeof importWork>]> = [
    ["already imported", {}, {}, null],
    ["never tried", { ingest: { state: "pending", at: null } }, {}, "import"],
    ["half-read dump", { ingest: { state: "partial", at: NOW - HOUR } }, {}, "import"],
    ["failed inside the retry window", { ingest: { state: "failed", at: NOW - HOUR / 2 } }, {}, "wait"],
    ["failed long enough ago to retry", { ingest: { state: "failed", at: NOW - 2 * HOUR } }, {}, "import"],
    ["a dump this call may not start", { heavy: true, ingest: { state: "pending", at: null } }, { dumps: false }, "defer"],
    ["a dump already started continues even so", { heavy: true, ingest: { state: "partial", at: null } }, { dumps: false }, "import"],
  ];
  for (const [name, change, wanted, expected] of rows) {
    it(name, () => assert.equal(importWork(current(change), { ...WANTED, ...wanted }), expected));
  }
});

describe("re-importing for a newer import format", () => {
  it("leaves a platform built by this format alone", () => assert.equal(reimportWork(current(), WANTED), null));
  it("re-imports one built by an older format", () =>
    assert.equal(reimportWork(current({ meta: { builtAt: "B1", format: 0, sourceUrl: SOURCE } }), WANTED), "reimport"));
  it("defers an old dump this call may not start", () =>
    assert.equal(reimportWork(current({ heavy: true, meta: { builtAt: "B1", format: 0, sourceUrl: SOURCE } }), { ...WANTED, dumps: false }), "defer"));
  it("ignores a platform that is not imported", () =>
    assert.equal(reimportWork(current({ ingest: { state: "pending", at: null }, meta: { builtAt: "B1", format: 0, sourceUrl: SOURCE } }), WANTED), null));
  it("re-imports one whose pin now names another source", () =>
    assert.equal(reimportWork(current(), WANTED, "https://example.test/gb.zip"), "reimport"));
  it("leaves one whose pin still names its source", () => assert.equal(reimportWork(current(), WANTED, SOURCE), null));
  it("re-imports every platform for a format whose change reached them all", () => {
    // Format 17 (junk left out of every reader) reached every platform, so the formats before it that
    // reached only some no longer decide anything: each platform wants the newest.
    const wanted = { ...WANTED, format: INGEST_FORMAT };
    // 36 (a game's releases each a game, one form of a floppy program) reached the platforms whose build
    // changed; each older format below is what the others still want.
    const releases = new Set(["3do", "3ds", "acpc", "amiga", "arduboy", "atari-st", "atari800", "c128", "c64", "dc", "enterprise", "mac", "nds", "neo-geo-cd", "ngc", "pc-8000", "pc-fx", "philips-cd-i", "ps2", "ps3", "psp", "psx", "saturn", "segacd", "sharp-x68000", "supervision", "turbografx-cd", "vic-20", "wii", "wiiu", "xbox"]);
    // 38 (the Minerva files whose page SHA-1 the build read) only the platforms whose pages it reads.
    const pages = new Set(Object.keys(MINERVA_PAGE_SETS).filter((slug) => slug !== "arcade"));
    // 41 (RetroAchievements' patched games) only the platforms whose patches the build reads, and those
    // whose import changed for sheets alone, numbered names and files named twice.
    const patched = new Set([...Object.keys(RA_PATCH_PLATFORMS), "3do", "3ds", "amiga", "c64", "dc", "nds", "philips-cd-i", "psp", "saturn", "segacd", "turbografx-cd", "wiiu"]);
    // 42 (bootlegs are pirate copies, a tag naming a hack a hack) only the platforms holding one.
    const bootlegs = new Set(["arcade", "turbografx-cd", "atari2600", "gba", "genesis", "snes", "vectrex"]);
    // 43 and 44 (Romhacking.net's patched games, and their names) only the platforms whose results the build reads.
    const romhacking = new Set(RHDN_PLATFORMS);
    // 45 (no two files of a game share a name) only the platforms where catalogue-44 held such a game.
    const repeated = new Set(["amiga", "arduboy", "atari-st", "c64", "dc", "enterprise", "mac", "philips-cd-i", "ps2", "ps3", "psp", "tic-80", "wii", "zxs"]);
    const was = (slug: string, format: number, message?: string): void =>
      assert.equal(
        formatWanted(slug),
        repeated.has(slug) ? 45 : romhacking.has(slug) ? 44 : bootlegs.has(slug) ? 42 : patched.has(slug) ? 41 : pages.has(slug) ? 38 : releases.has(slug) ? 36 : format,
        message ?? slug,
      );
    const at16 = (slug: string) => current({ slug, meta: { builtAt: "B1", format: 16, sourceUrl: SOURCE } });
    assert.equal(reimportWork(at16("gb"), wanted, SOURCE), "reimport");
    assert.equal(reimportWork(at16("ps2"), wanted, SOURCE), "reimport");
    // Format 26 (PSN games) reached every platform; 27 (PSN trials' unlocks) only PlayStation 3, 28
    // (En-ROMs' fan translations) only the platforms with an En-ROMs collection ZIP (#57), 29 (a
    // translation borrows its original's metadata) only the platforms where one did when it was measured.
    for (const slug of ["famicom", "sfam", "supergrafx", "atari2600"]) was(slug, 26, slug);
    // 37 (a set's short name in its search line) and 40 (FinalBurn Neo's sets) only arcade, and 42 since.
    assert.equal(formatWanted("arcade"), 42);
    // The En-ROMs table's own test spells the slugs out (`enroms.test.ts`).
    const tosecDiscs = ["3do", "amiga", "dc", "neo-geo-cd", "pc-fx", "philips-cd-i", "ps2", "psx", "saturn", "segacd", "turbografx-cd"];
    const cartridgeForms = ["lynx", "atari7800", "n64"];
    const cartridgesOnly = ["genesis", "jaguar", "sega32", "snes", "gamegear", "videopac"];
    const later = [...cartridgeForms, ...cartridgesOnly];
    for (const slug of [...ENROMS_ZIPPED_SLUGS].filter((slug) => slug !== "nds" && !later.includes(slug))) was(slug, 29, slug);
    for (const slug of ["atari-st", "atari800", "c64", "vic-20"]) was(slug, 29, slug);
    // 30 (En-ROMs' disc translations) reaches only the disc platforms read (`enroms.test.ts` lists them).
    for (const slug of ENROMS_DISC_SLUGS.filter((slug) => !["ps3", "3ds", "xbox", "psp", ...tosecDiscs].includes(slug))) was(slug, 30, slug);
    // 32 (PlayStation 3's and Xbox's translations, a 3DS translation's update or DLC) only those three.
    was("ps3", 32);
    was("3ds", 32);
    was("xbox", 32);
    // 31 (one form of a cartridge a merged DAT lists twice) only the platforms where catalogue-30 held one.
    for (const slug of cartridgeForms) was(slug, 31, slug);
    // 33 (a TOSEC disc's sheet and image kept apart) only the platforms whose import it changed.
    for (const slug of tosecDiscs) was(slug, 33, slug);
    // 34 (cartridges only on a cartridge platform, a cart named twice in case, Videopac's own carts).
    for (const slug of cartridgesOnly) was(slug, 34, slug);
    // 35 (no Download Play beacon, no PSP update, DLC or theme as a game) only NDS and PSP.
    was("nds", 35);
    was("psp", 35);
    // 39 (a catalogue read from an archive.org item's file list) only DOS.
    assert.equal(formatWanted("dos"), 39);
    for (const slug of ["3do", "saturn"]) assert.equal(formatWanted(slug), 41, slug);
    // 42 (bootlegs are pirate copies, a tag naming a hack a hack) only the platforms holding one.
    for (const slug of ["arcade", "turbografx-cd", "vectrex"]) assert.equal(formatWanted(slug), 42, slug);
    // 43 and 44 (Romhacking.net's patched games, and their names) only the cartridge platforms its scan ties bases to.
    for (const slug of ["nes", "snes", "gb", "gbc", "gba", "genesis", "sms", "gamegear", "n64", "atari2600"]) assert.equal(formatWanted(slug), 44, slug);
    for (const slug of repeated) assert.equal(formatWanted(slug), 45, slug);
    assert.equal(INGEST_FORMAT, 45);
  });
  it("leaves one whose source was never recorded", () =>
    assert.equal(reimportWork(current({ meta: { builtAt: "B1", format: 1, sourceUrl: "" } }), WANTED, SOURCE), null));
  it("re-imports one built without En-ROMs for want of an account, once an account is saved", () => {
    // Imported without an account it holds no En-ROMs game at all, so a publish has nothing to add.
    const without = current({ meta: { builtAt: "B1", format: 1, sourceUrl: SOURCE, withoutEnRoms: true } });
    assert.equal(reimportWork(without, { ...WANTED, archiveAccount: true }, SOURCE), "reimport");
    assert.equal(reimportWork(without, { ...WANTED, archiveAccount: false }, SOURCE), null);
    assert.equal(reimportWork(current(), { ...WANTED, archiveAccount: true }, SOURCE), null);
    // A built catalogue adopted again would be the same one.
    const adopted = current({ meta: { builtAt: "B1", format: 1, sourceUrl: SOURCE, withoutEnRoms: true, prebuilt: true } });
    assert.equal(reimportWork(adopted, { ...WANTED, archiveAccount: true }, SOURCE), null);
  });
});

describe("checking whether the source moved", () => {
  it("skips a source found current within a day", () => assert.equal(checkWork(current(), WANTED), "fresh"));
  it("checks one found current more than a day ago", () => assert.equal(checkWork(current({ checkedAt: NOW - 2 * DAY }), WANTED), "check"));
  it("checks one never checked", () => assert.equal(checkWork(current({ checkedAt: null }), WANTED), "check"));
  it("ignores a platform that is not imported", () => assert.equal(checkWork(current({ ingest: { state: "failed", at: null } }), WANTED), null));
});

describe("building the set index", () => {
  it("leaves a recent index alone", () => assert.equal(indexWork(current(), WANTED), null));
  it("rebuilds one older than a week", () => assert.equal(indexWork(current({ indexBuiltAt: NOW - 8 * DAY }), WANTED), "rebuild"));
  it("builds one for a published platform that has none", () => assert.equal(indexWork(current({ indexBuiltAt: null }), WANTED), "build"));
  it("does not start costing metadata reads for an unpublished platform", () =>
    assert.equal(indexWork(current({ indexBuiltAt: null, publish: null }), WANTED), null));
  it("decides nothing when the index age was not read", () => {
    const { indexBuiltAt: _omitted, ...withoutIndex } = current();
    assert.equal(indexWork(withoutIndex, WANTED), null);
  });
});
