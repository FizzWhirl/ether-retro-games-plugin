// What the Romhacking.net scan reads (`scripts/romhacking-scan.ts`, ADR-0105): the database dump's
// rows, the base checksums a row's free text names, the tie to a catalogue base, the form a patch was
// made for, and which patch of an archive makes the row's file.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  basesByTitle,
  basesOf,
  candidatesOf,
  formsFor,
  headerlessOf,
  inesHeaders,
  makeFrom,
  olderForms,
  rhdnPatchesFromScan,
  romInfo,
  sqlRows,
  tieBase,
  type Base,
  type RhdnCandidate,
  type RhdnScan,
  type RhdnScanResult,
} from "../scripts/romhacking-scan.ts";
import type { KnownEntry } from "../src/sources/ranged-zip.ts";
import { rhdnTitle, type RhdnRow } from "../src/sources/romhacking.ts";
import { bpsPatch, ipsOf, ppfOf, vcdiffOf } from "../src/testing/patches.ts";

function bytesOf(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const SQL = `
INSERT INTO \`gamedata\` (\`gamekey\`, \`gametitle\`, \`publisher\`) VALUES
(719, 'Dragon Warrior', 'Enix'),
(720, 'Kirby&#039;s Ghost Trap', NULL);

INSERT INTO \`language\` (\`id\`, \`name\`, \`abbrev\`) VALUES
(12, 'English', 'EN');

INSERT INTO \`Hacks\` (\`hackkey\`, \`consolekey\`, \`gamekey\`, \`hacktitle\`, \`filename\`, \`version\`, \`nofile\`, \`patchhint\`, \`rominfo\`) VALUES
(1, 1, 719, 'Dragoon X Omega - Gold Edition', '[1]dxo20.zip', '2.0f', 0, 1, 'Dragon Warrior (U) (PRG0) [!].nes - GOODNES 3.14\\r\\nCRC32: CAAF5C6B\\r\\nSHA-1: 6A50CE57097332393E0E8751924FD56456EF083C'),
(2, 9, 720, 'It\\'s a, (test)', '[2]x.zip', '', 1, 1, 'SHA-1: 6A50CE57097332393E0E8751924FD56456EF083C'),
(3, 9, 720, 'No checksum', '[3]y.zip', '', 0, 1, 'just words');
INSERT INTO \`transdata\` (\`transkey\`, \`consolekey\`, \`gamekey\`, \`patchver\`, \`patchfile\`, \`language\`, \`nofile\`, \`patchhint\`, \`rominfo\`) VALUES
(609, 9, 720, '1.0', '[609]tbe99.zip', 12, 0, 4, 'Database match: Kirby\\'s Ghost Trap (Europe)\\r\\nFile SHA-1: 477F2B2FC9F5E0A6A5B2C6F3C0A1E2D3C4B5A697\\r\\nFile CRC32: FA958B6E\\r\\nROM SHA-1: 546BB9E5A1C2D3E4F5061728394A5B6C7D8E9F00\\r\\nROM CRC32: 3A3F8639');
`;

const ENTRY: KnownEntry = { name: "translations/snes/patches/[609]tbe99.zip", localOffset: 10, compressedSize: 20, size: 30, crc32: "01020304", method: 8 };

describe("the database dump", () => {
  it("reads a table's rows by column, quotes, escapes and NULL included", () => {
    const rows = sqlRows(SQL, "Hacks");
    assert.equal(rows.length, 3);
    assert.equal(rows[0]?.hacktitle, "Dragoon X Omega - Gold Edition");
    assert.equal(rows[1]?.hacktitle, "It's a, (test)");
    assert.equal(sqlRows(SQL, "gamedata")[1]?.publisher, null);
    assert.match(rows[0]?.rominfo ?? "", /\r\nCRC32: CAAF5C6B\r\n/);
  });

  it("reads the checksums a rominfo names, labelled or not", () => {
    assert.deepEqual(romInfo("File SHA-1: 477F2B2FC9F5E0A6A5B2C6F3C0A1E2D3C4B5A697\r\nFile CRC32: FA958B6E\r\nROM SHA-1: 546bb9e5a1c2d3e4f5061728394a5b6c7d8e9f00\r\nROM CRC32: 3A3F8639"), {
      fileSha1: "477f2b2fc9f5e0a6a5b2c6f3c0a1e2d3c4b5a697",
      romSha1: "546bb9e5a1c2d3e4f5061728394a5b6c7d8e9f00",
      otherSha1: [],
      crc32: ["fa958b6e", "3a3f8639"],
    });
    assert.deepEqual(romInfo("ROM Name: x.smc\r\nCRC32:\tB19ED489\r\nSHA1: \t553cf42f35acf63028a369608742bb5b913c103f"), {
      fileSha1: null,
      romSha1: null,
      otherSha1: ["553cf42f35acf63028a369608742bb5b913c103f"],
      crc32: ["b19ed489"],
    });
  });

  it("lists each hack and translation with a patch file and a checksum, with its archive's entry", () => {
    const entries = new Map([["translations/[609]tbe99.zip", ENTRY]]);
    const candidates = candidatesOf(SQL, entries);
    assert.deepEqual(
      candidates.map((one) => [one.id, one.title, one.version, one.language, one.path, one.hint, one.entry]),
      [
        ["hack:1", "Dragoon X Omega - Gold Edition", "2.0f", "", "hacks/[1]dxo20.zip", 1, null],
        ["translation:609", "Kirby's Ghost Trap", "1.0", "EN", "translations/[609]tbe99.zip", 4, ENTRY],
      ],
    );
  });
});

const NES_BASE: Base = { slug: "nes", title: "Dragon Warrior (USA)", rom: "Dragon Warrior (USA).nes", sha1: "6a50ce57097332393e0e8751924fd56456ef083c", crc32: "caaf5c6b", size: 81936 };
const SNES_BASE: Base = { slug: "snes", title: "Kirby's Ghost Trap (Europe)", rom: "Kirby's Ghost Trap (Europe).sfc", sha1: "546bb9e5a1c2d3e4f5061728394a5b6c7d8e9f00", crc32: "3a3f8639", size: 1048576 };

describe("the tie to a catalogue base", () => {
  const game = (base: Base, kind?: string) => ({ title: base.title, ...(kind === undefined ? {} : { kind }), parts: [{ rom: base.rom, sha1: base.sha1, crc32: base.crc32, size: base.size }] });
  const bases = basesOf([
    ["nes", [game(NES_BASE), game({ ...NES_BASE, sha1: "f".repeat(40), crc32: "00000001" }, "hack")]],
    ["snes", [game(SNES_BASE)]],
  ]);

  it("ties by the file's SHA-1, the ROM's, then any other the text names", () => {
    assert.deepEqual(tieBase(romInfo("SHA-1: 6A50CE57097332393E0E8751924FD56456EF083C"), bases), { base: NES_BASE, matched: "other" });
    const both = romInfo("File SHA-1: 477F2B2FC9F5E0A6A5B2C6F3C0A1E2D3C4B5A697\nROM SHA-1: 546BB9E5A1C2D3E4F5061728394A5B6C7D8E9F00");
    assert.deepEqual(tieBase(both, bases), { base: SNES_BASE, matched: "rom" });
  });

  it("ties by a CRC-32 only one base has, to a game of any kind, a plain game's file first", () => {
    assert.deepEqual(tieBase(romInfo("CRC32: CAAF5C6B"), bases), { base: NES_BASE, matched: "crc32" });
    assert.equal(tieBase(romInfo("CRC32: 00000001"), bases)?.base.sha1, "f".repeat(40));
    assert.equal(tieBase(romInfo("nothing"), bases), null);
    const shared = basesOf([["nes", [game({ ...NES_BASE, title: "Pirate" }, "pirate"), game(NES_BASE)]]]);
    assert.equal(tieBase(romInfo(`SHA-1: ${NES_BASE.sha1}`), shared)?.base.title, NES_BASE.title);
  });

  it("ties by another source's SHA-1 of the file, and an NES file's headerless checksums", () => {
    const withAlt = { title: NES_BASE.title, parts: [{ rom: NES_BASE.rom, sha1: NES_BASE.sha1, crc32: NES_BASE.crc32, size: NES_BASE.size, altSha1: ["a".repeat(40)] }] };
    const headerless = new Map([["nes", [{ stem: NES_BASE.rom.replace(/\.nes$/, ""), sha1: "b".repeat(40), crc32: "0badf00d" }]]]);
    const these = basesOf([["nes", [withAlt]]], headerless);
    assert.deepEqual(tieBase(romInfo(`SHA-1: ${"a".repeat(40)}`), these), { base: NES_BASE, matched: "alt" });
    assert.deepEqual(tieBase(romInfo(`SHA-1: ${"b".repeat(40)}`), these), { base: NES_BASE, matched: "headerless" });
    assert.deepEqual(tieBase(romInfo("CRC32: 0BADF00D"), these), { base: NES_BASE, matched: "headerless" });
    // The ROM's headerless SHA-1 beside the file's other one: the file had a header.
    assert.deepEqual(tieBase(romInfo(`File SHA-1: ${"c".repeat(40)}\nROM SHA-1: ${"b".repeat(40)}`), these), { base: NES_BASE, matched: "headerless-rom" });
  });

  it("reads the headerless files No-Intro's NES DAT lists", () => {
    const dat = `game (\n\tname "Dragon Warrior (USA)"\n\trom ( name "Dragon Warrior (USA).nes" size 81936 crc B5896125 md5 04ECD6BF8FC486C60C16C0A15C3DDB83 sha1 A794907CDFC17C6056320AC2810461976C5D3403 )\n)\ngame (\n\tname "Dragon Warrior (USA)"\n\trom ( name "Dragon Warrior (USA).unh" size 81920 crc 3B3F88F0 md5 E8382F82570BC616B0BCC02C843C1B79 sha1 73F9B88DEF80756EF29C5AA1A724C3112E5918C1 )\n)\n`;
    assert.deepEqual(headerlessOf(dat), [{ stem: "Dragon Warrior (USA)", crc32: "3b3f88f0", sha1: "73f9b88def80756ef29c5aa1a724c3112e5918c1" }]);
  });

  it("writes No-Intro's NES 2.0 header as an older dump's iNES 1.0 one", () => {
    const header = Uint8Array.from([0x4e, 0x45, 0x53, 0x1a, 0x02, 0x01, 0x01, 0x08, 0, 0, 0, 0, 0x02, 0, 0, 0x01]);
    const written = inesHeaders(header).map((one) => [...one]);
    assert.deepEqual(written[0], [0x4e, 0x45, 0x53, 0x1a, 0x02, 0x01, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.ok(written.some((one) => one[12] === 0x02 && one[7] === 0));
  });

  it("says which form to patch the base in, from patchhints and the checksums", () => {
    const plain = { header: 0, swap: false };
    const headered = { header: 512, swap: false };
    const none = romInfo("");
    // SNES: a header when the hint says so, or when the dumped file was not the ROM; the other form second.
    assert.deepEqual(formsFor(3, SNES_BASE, "other", none), [headered, plain]);
    assert.deepEqual(formsFor(4, SNES_BASE, "other", none), [plain, headered]);
    const differed = romInfo("File SHA-1: 477F2B2FC9F5E0A6A5B2C6F3C0A1E2D3C4B5A697\nROM SHA-1: 546BB9E5A1C2D3E4F5061728394A5B6C7D8E9F00");
    assert.deepEqual(formsFor(1, SNES_BASE, "rom", differed), [headered, plain]);
    assert.deepEqual(formsFor(1, SNES_BASE, "other", none), [plain, headered]);
    // N64's byte-swapped files.
    assert.deepEqual(formsFor(7, { ...NES_BASE, slug: "n64" }, "other", none), [{ header: 0, swap: true }]);
    assert.equal(typeof formsFor(7, NES_BASE, "other", none), "string");
    // Elsewhere a header the catalogue's file lacks cannot be made up.
    assert.match(formsFor(1, { ...NES_BASE, slug: "fds" }, "rom", differed) as string, /header the catalogue's lacks/);
    assert.deepEqual(formsFor(1, { ...NES_BASE, slug: "gb" }, "file", differed), [plain]);
    // NES: the catalogue's file with its iNES header, or without it for a headerless patch.
    const stripped = { header: -16, swap: false };
    assert.deepEqual(formsFor(1, NES_BASE, "file", differed), [plain, stripped]);
    assert.deepEqual(formsFor(1, NES_BASE, "alt", none), [plain, stripped]);
    assert.deepEqual(formsFor(1, NES_BASE, "headerless", none), [stripped, plain]);
    assert.deepEqual(formsFor(1, NES_BASE, "headerless-rom", differed), [plain, stripped]);
    assert.deepEqual(formsFor(4, NES_BASE, "file", none), [stripped, plain]);
    // What is left out.
    assert.match(formsFor(10, NES_BASE, "file", none) as string, /disc/);
    assert.match(formsFor(12, NES_BASE, "file", none) as string, /own patcher/);
    assert.match(formsFor(5, SNES_BASE, "file", none) as string, /interleaved/);
    assert.match(formsFor(9, { ...NES_BASE, slug: "genesis" }, "file", none) as string, /SMD/);
    assert.match(formsFor(1, { ...NES_BASE, size: 64 * 1024 * 1024 }, "file", none) as string, /over 32 MiB/);
  });
});

describe("which patch makes the file", () => {
  const base = bytesOf(2048, 1);
  const plain = { header: 0, swap: false };
  const headered = { header: 512, swap: false };
  const ips = ipsOf([{ offset: 10, bytes: Uint8Array.from([1, 2, 3]) }]);
  const expected = (() => {
    const out = base.slice();
    out.set([1, 2, 3], 10);
    return out;
  })();

  it("applies the only patch, IPS in the first form", () => {
    const [made, ...more] = makeFrom([{ name: "readme.txt", bytes: new TextEncoder().encode("hi") }, { name: "x/hack.ips", bytes: ips }], base, [plain, headered]);
    assert.equal(more.length, 0);
    assert.equal(made!.member, "x/hack.ips");
    assert.equal(made!.format, "ips");
    assert.deepEqual(made!.form, plain);
    assert.deepEqual(made!.bytes, expected);
  });

  it("holds a BPS patch to its footer, taking the form whose source it names", () => {
    const target = bytesOf(2560, 2);
    const headeredBase = new Uint8Array(512 + base.length);
    headeredBase.set(base, 512);
    const [made] = makeFrom([{ name: "hack.bps", bytes: bpsPatch(headeredBase, target) }], base, [plain, headered]);
    assert.deepEqual(made!.form, headered);
    assert.deepEqual(made!.bytes, target.subarray(512));
    assert.throws(() => makeFrom([{ name: "hack.bps", bytes: bpsPatch(bytesOf(100, 5), target) }], base, [plain]), /made for another base/);
  });

  it("applies an xdelta patch, held to its windows' Adler-32, and a PPF patch", () => {
    const window = { segment: { from: "source" as const, position: 0, length: base.length }, ops: [{ copy: 10, mode: 0, addr: 0 }, { add: Uint8Array.from([1, 2, 3]) }, { copy: base.length - 13, mode: 0, addr: 13 }], target: expected, adler: true };
    const [xdelta] = makeFrom([{ name: "hack.xdelta", bytes: vcdiffOf([window]) }], base, [headered, plain]);
    assert.equal(xdelta!.format, "xdelta");
    assert.deepEqual(xdelta!.form, plain);
    assert.deepEqual(xdelta!.bytes, expected);
    const [ppf] = makeFrom([{ name: "hack.ppf", bytes: ppfOf(3, [{ offset: 10, bytes: Uint8Array.from([1, 2, 3]) }]) }], base, [plain]);
    assert.deepEqual(ppf!.bytes, expected);
  });

  it("applies an NES patch to the ROM without its iNES header, and puts the header back", () => {
    const nes = new Uint8Array([0x4e, 0x45, 0x53, 0x1a, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...base]);
    const [made] = makeFrom([{ name: "hack.ips", bytes: ips }], nes, [{ header: -16, swap: false }, plain]);
    assert.deepEqual(made!.bytes, new Uint8Array([...nes.subarray(0, 16), ...expected]));
  });

  it("takes one result when several patches make it, and the one whose name says the form's header when they differ", () => {
    const same = makeFrom([{ name: "b.ips", bytes: ips }, { name: "a.ips", bytes: ips }], base, [plain]);
    assert.deepEqual(same.map((one) => one.member), ["a.ips"]);
    const other = ipsOf([{ offset: 20, bytes: Uint8Array.from([7]) }]);
    const named = makeFrom([{ name: "Hack (Headerless).ips", bytes: ips }, { name: "Hack (Headered).ips", bytes: other }], base, [plain]);
    assert.deepEqual(named.map((one) => one.member), ["Hack (Headerless).ips"]);
    // On NES the catalogue's file keeps its iNES header: the headered patch is the plain form's.
    const nesNamed = makeFrom([{ name: "Hack (Headerless).ips", bytes: ips }, { name: "Hack (Headered).ips", bytes: other }], base, [plain, { header: -16, swap: false }]);
    assert.deepEqual(nesNamed.map((one) => one.member), ["Hack (Headered).ips"]);
  });

  it("takes the main patch beside its small optional extras", () => {
    const main = ipsOf([{ offset: 100, bytes: bytesOf(400, 9) }]);
    const extra = ipsOf([{ offset: 20, bytes: Uint8Array.from([7]) }]);
    const made = makeFrom([{ name: "Extra - Unbreakable Sword.ips", bytes: extra }, { name: "Translation 1.0.ips", bytes: main }], base, [plain]);
    assert.deepEqual(made.map((one) => one.member), ["Translation 1.0.ips"]);
  });

  it("lists each variant of an archive as its own, but not parts of a sequence, add-ons or another region's", () => {
    const hard = ipsOf([{ offset: 100, bytes: bytesOf(40, 9) }]);
    const easy = ipsOf([{ offset: 100, bytes: bytesOf(40, 10) }]);
    const bugfix = ipsOf([{ offset: 300, bytes: bytesOf(40, 11) }]);
    const variants = makeFrom([{ name: "Hack (Hard).ips", bytes: hard }, { name: "Hack (Easy).ips", bytes: easy }, { name: "Bugfix.ips", bytes: bugfix }], base, [plain], "Game (Japan)");
    assert.deepEqual(variants.map((one) => one.member), ["Hack (Easy).ips", "Hack (Hard).ips"]);
    assert.throws(() => makeFrom([{ name: "part 1.ips", bytes: hard }, { name: "part 2.ips", bytes: easy }], base, [plain]), /2 patches making different files, parts of a sequence/);
    const regions = makeFrom([{ name: "Hack (U).ips", bytes: hard }, { name: "Hack (J).ips", bytes: easy }, { name: "Hack (J) Easy.ips", bytes: bugfix }], base, [plain], "Game (Japan)");
    assert.deepEqual(regions.map((one) => one.member), ["Hack (J) Easy.ips", "Hack (J).ips"]);
    assert.throws(() => makeFrom([{ name: "Hack (U).ips", bytes: hard }, { name: "Hack (E).ips", bytes: easy }], base, [plain], "Game (Japan)"), /add-ons or for other bases/);
    // Named for the other form, or for another revision of the game; an option under an underscored name.
    const third = ipsOf([{ offset: 100, bytes: bytesOf(40, 12) }]);
    const forms = makeFrom([{ name: "SFC - A - header.ips", bytes: hard }, { name: "SFC - A - no header.ips", bytes: easy }, { name: "SFC - B - no header.ips", bytes: third }], base, [plain], "Game (Japan)");
    assert.deepEqual(forms.map((one) => one.member), ["SFC - A - no header.ips", "SFC - B - no header.ips"]);
    const revisions = makeFrom([{ name: "cv-prg0.ips", bytes: hard }, { name: "cv-prg1.ips", bytes: easy }, { name: "x/ff5_optional_rename.ips", bytes: third }], base, [plain], "Castlevania (USA) (Rev 1)");
    assert.deepEqual(revisions.map((one) => one.member), ["cv-prg1.ips"]);
  });

  it("takes more than a dozen variants for options to combine, not games", () => {
    const options = Array.from({ length: 13 }, (_, at) => ({ name: `Enemy HP ${at * 25} Percent.ips`, bytes: ipsOf([{ offset: 100, bytes: bytesOf(40, 100 + at) }]) }));
    assert.throws(() => makeFrom(options, base, [plain]), /13 patches making different files, options to combine/);
  });

  it("says why when there is no patch it reads", () => {
    assert.throws(() => makeFrom([{ name: "readme.txt", bytes: new TextEncoder().encode("x") }], base, [plain]), /no patch in its archive/);
    assert.throws(() => makeFrom([{ name: "hack.aps", bytes: new TextEncoder().encode("APS10abc") }], base, [plain]), /another format \(APS\)/);
    assert.throws(() => makeFrom([{ name: "hack.xdelta", bytes: vcdiffOf([], { indicator: 1, extra: [2] }) }], base, [plain]), /secondary compression/);
  });
});

describe("the scan's results", () => {
  it("names each made file as the build lists it", () => {
    const base = "Final Fantasy V (Japan)";
    const one = (id: string, row: RhdnRow, member = "x.ips", variant = false) => rhdnTitle({ id, kind: id.startsWith("hack") ? "hack" : "translation", row, member, variant }, base);
    assert.equal(one("translation:353", { title: "Final Fantasy V", version: "1.1", language: "EN" }), "Final Fantasy V (Japan) (En) (v1.1) (RHDN 353)");
    assert.equal(one("hack:1", { title: "Dragoon X Omega", version: "v2.0f", language: "" }), "Dragoon X Omega (v2.0f) (RHDN 1)");
    assert.equal(one("hack:2", { title: "", version: "", language: "" }), "Final Fantasy V (Japan) (RHDN 2)");
    assert.equal(one("hack:3", { title: "Hack", version: "", language: "" }, "dir/Hack (Hard)_mode.ips", true), "Hack (Hack Hard mode) (RHDN 3)");
  });

  it("are grouped by the platform holding their base, failures left out, each with its row and whether it is a variant", () => {
    const candidate = { id: "hack:1", kind: "hack", title: "Hack", version: "2", language: "" } as RhdnCandidate;
    const made = { id: "hack:1", kind: "hack", slug: "nes", title: "Hack (v2) (RHDN 1)", member: "a.ips" } as unknown as RhdnScanResult;
    const scan: RhdnScan = { zipSha1: "a", sqlSha1: "b", candidates: [candidate], results: { [`hack:1:${"a".repeat(40)}`]: made, [`hack:1:${"b".repeat(40)}#a.ips`]: made, "hack:2:y": { error: "no patch in its archive" } } };
    const { title: _title, ...rest } = made as RhdnScanResult;
    const row = { title: "Hack", version: "2", language: "" };
    assert.deepEqual(rhdnPatchesFromScan(scan), { nes: [{ ...rest, row, variant: false }, { ...rest, row, variant: true }] });
  });
});

describe("a row of no catalogue file, tied by its game's title", () => {
  const entry = (folder: string) => ({ name: `hacks/${folder}/patches/[1]x.zip` }) as KnownEntry;
  const games: Array<[string, Array<{ title: string; parts: Array<{ rom: string; sha1: string; crc32: string; size: number }> }>]> = [
    [
      "snes",
      [
        { title: "Legend of Zelda, The - A Link to the Past (USA)", parts: [{ rom: "z.sfc", sha1: "a".repeat(40), crc32: "0000000a", size: 1048576 }] },
        { title: "Zelda no Densetsu (Japan)", parts: [{ rom: "zj.sfc", sha1: "b".repeat(40), crc32: "0000000b", size: 1048576 }] },
      ],
    ],
  ];
  const bases = basesOf(games);

  it("finds the files of its No-Intro match, else of its title without tags, on its folder's platforms", () => {
    assert.deepEqual(basesByTitle({ entry: entry("snes"), game: "", match: "Zelda no Densetsu (Japan)" }, games, bases).map((base) => base.sha1), ["b".repeat(40)]);
    assert.deepEqual(basesByTitle({ entry: entry("snes"), game: "The Legend of Zelda - A Link to the Past", match: "" }, games, bases).map((base) => base.sha1), ["a".repeat(40)]);
    assert.deepEqual(basesByTitle({ entry: entry("psx"), game: "The Legend of Zelda - A Link to the Past", match: "" }, games, bases), []);
  });

  it("puts a file in each form an older dump took, and says which a job cannot make", () => {
    const snes = olderForms("snes", bytesOf(4096, 2));
    assert.deepEqual(snes.map((one) => one.form), [{ header: 0, swap: false }, { header: 512, swap: false }]);
    const n64 = olderForms("n64", bytesOf(4096, 3));
    assert.equal(n64.length, 3);
    assert.match(String(n64[2]?.form), /little-endian/);
    const md = olderForms("genesis", bytesOf(32768, 4));
    assert.deepEqual(md[1]?.form, { header: 0, swap: false, layout: "smd" });
    const nes = bytesOf(16 + 16384, 5);
    nes.set([0x4e, 0x45, 0x53, 0x1a, 1, 0, 0, 0x08, 1, 2, 3, 4, 5, 6, 7, 8]);
    const forms = olderForms("nes", nes);
    assert.deepEqual(forms[1]?.form, { header: -16, swap: false });
    assert.ok(forms.slice(2).every((one) => typeof one.form === "string"));
  });
});
