// Romhacking.net's patched games (ADR-0105): the records an import adds from the scan's results, the
// recipes the build publishes, the base's form a patch was made for, and a job making the file at play
// from the patch archive read by range out of the big ZIP, checked against the scan's checksums.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_REGIONS, oneGameOneRom } from "../src/intake/one-game-one-rom.ts";
import { mayBePatched, preparePatched } from "../src/intake/patched.ts";
import { checkVerified, proofKey, rememberVerified, type Part } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import type { DatRecord } from "../src/sources/dat.ts";
import { INGEST_FORMAT } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import type { KnownEntry } from "../src/sources/ranged-zip.ts";
import {
  RHDN_ZIP,
  fromPatchForm,
  rhdnRecipes,
  rhdnRecords,
  rhdnTitle,
  rhdnUrl,
  romhackingFile,
  toPatchForm,
  type RhdnFile,
  type RhdnPatch,
} from "../src/sources/romhacking.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { md5, sha1, zipBuild, zipDirectory } from "../src/testing/digest.ts";
import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { ipsOf, vcdiffOf } from "../src/testing/patches.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";

function bytesOf(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const BASE = bytesOf(4096, 1);
/** An IPS patch made for the base with a 512-byte copier header before it, as many SNES patches are. */
const PATCH = ipsOf([
  { offset: 512 + 100, bytes: Uint8Array.from([1, 2, 3, 4]) },
  { offset: 512 + 4096, bytes: Uint8Array.from([9, 9]) },
]);
const HACK = (() => {
  const out = new Uint8Array(4098);
  out.set(BASE);
  out.set([1, 2, 3, 4], 100);
  out.set([9, 9], 4096);
  return out;
})();
const ARCHIVE_PATH = "hacks/snes/patches/[609]smwhack.zip";
const MEMBER = "smwhack/Hack (headered).ips";
/** The patch's own archive, and the big ZIP holding it among others. */
const PATCH_ARCHIVE = zipBuild([
  { name: "smwhack/readme.txt", data: utf8Encode("hi") },
  { name: MEMBER, data: PATCH },
]);
const BIG = zipBuild([
  { name: "hacks/snes/patches/[1]other.zip", data: bytesOf(3000, 7), method: "store" },
  { name: ARCHIVE_PATH, data: PATCH_ARCHIVE },
]);
const ENTRY: KnownEntry = (() => {
  const record = zipDirectory(BIG).find((each) => each.name === ARCHIVE_PATH)!;
  return {
    name: ARCHIVE_PATH,
    localOffset: record.localOffset,
    compressedSize: record.compressedSize,
    size: record.uncompressedSize,
    crc32: record.crc.toString(16).padStart(8, "0"),
    method: record.method,
  };
})();
const ZIP_SHA1 = "c0d642c1d54713db47c10500ebdaf5fcd79e1082";
const TITLE = "Super Mario World - The Hack (v1.0) (RHDN 609)";

const RESULT: RhdnPatch = {
  id: "hack:609",
  kind: "hack",
  slug: "snes",
  row: { title: "Super Mario World - The Hack", version: "1.0", language: "" },
  variant: false,
  entry: ENTRY,
  member: MEMBER,
  format: "ips",
  header: 512,
  swap: false,
  base: { sha1: sha1(BASE), crc32: crc32(BASE), size: BASE.length },
  target: { sha1: sha1(HACK), crc32: crc32(HACK), md5: md5(HACK), size: HACK.length },
};

function record(gameName: string, romName: string, bytes: Uint8Array, extra: Partial<DatRecord> = {}): DatRecord {
  return { gameName, romName, size: bytes.length, crc32: crc32(bytes), md5: "", sha1: sha1(bytes), status: "", acceptable: true, ...extra };
}

describe("the base's form", () => {
  it("is given a copier header of zero bytes, and the result has it taken off", () => {
    const form = { header: 512, swap: false };
    const headered = toPatchForm(BASE, form);
    assert.equal(headered.length, 512 + BASE.length);
    assert.deepEqual([...headered.subarray(0, 512)], new Array(512).fill(0));
    assert.deepEqual(fromPatchForm(headered, form, BASE), BASE);
  });

  it("is byte-swapped for an N64 patch made for a .v64, and swapped back", () => {
    const form = { header: 0, swap: true };
    assert.deepEqual([...toPatchForm(Uint8Array.from([1, 2, 3, 4]), form)], [2, 1, 4, 3]);
    assert.deepEqual(fromPatchForm(toPatchForm(BASE, form), form, BASE), BASE);
    assert.throws(() => toPatchForm(Uint8Array.from([1, 2, 3]), form), /even number/);
  });

  it("has its iNES header taken off for a headerless NES patch, and the base's put back on the result", () => {
    const form = { header: -16, swap: false };
    const nes = new Uint8Array([0x4e, 0x45, 0x53, 0x1a, 2, 1, 1, 8, 0, 0, 0, 0, 2, 0, 0, 1, ...BASE]);
    assert.deepEqual(toPatchForm(nes, form), BASE);
    const patched = BASE.slice();
    patched[5] = 0xff;
    assert.deepEqual(fromPatchForm(patched, form, nes), new Uint8Array([...nes.subarray(0, 16), ...patched]));
  });

  it("is laid out as a Super Magic Drive file for an SMD patch, and laid back", () => {
    const form = { header: 0, swap: false, layout: "smd" as const };
    const md = bytesOf(32768, 3);
    const smd = toPatchForm(md, form);
    assert.equal(smd.length, 512 + md.length);
    assert.deepEqual([smd[0], smd[8], smd[9]], [2, 0xaa, 0xbb]);
    // Each 16 KiB block: its odd bytes, then its even ones.
    assert.equal(smd[512], md[1]);
    assert.equal(smd[512 + 8192], md[0]);
    assert.deepEqual(fromPatchForm(smd, form, md), md);
    assert.throws(() => toPatchForm(bytesOf(1000, 1), form), /whole 16 KiB blocks/);
  });

  it("is the base itself for a plain patch", () => {
    assert.equal(toPatchForm(BASE, { header: 0, swap: false }), BASE);
  });
});

describe("rhdnRecords", () => {
  it("adds a game of the result's kind, by the scan's checksums, named by the scan, with its base's extension", () => {
    assert.deepEqual(rhdnRecords([RESULT], [record("Super Mario World (USA)", "Super Mario World (USA).sfc", BASE)]), [
      {
        gameName: TITLE,
        romName: `${TITLE}.sfc`,
        size: HACK.length,
        crc32: crc32(HACK),
        md5: md5(HACK),
        sha1: sha1(HACK),
        status: "",
        acceptable: true,
        authority: "romhacking",
        kind: "hack",
      },
    ]);
  });

  it("takes a base of any kind the platform holds, a plain game's file first", () => {
    const [added] = rhdnRecords([RESULT], [record("SMW (Pirate)", "SMW (Pirate).smc", BASE, { kind: "pirate" })]);
    assert.equal(added?.romName, `${TITLE}.smc`);
    const [plain] = rhdnRecords([RESULT], [record("SMW (Pirate)", "SMW (Pirate).smc", BASE, { kind: "pirate" }), record("SMW", "SMW.sfc", BASE)]);
    assert.equal(plain?.romName, `${TITLE}.sfc`);
  });

  it("adds nothing for a result whose base is not here, or whose file is already listed", () => {
    assert.deepEqual(rhdnRecords([RESULT], [record("Other", "Other.sfc", bytesOf(4096, 9))]), []);
    assert.deepEqual(rhdnRecords([RESULT], [record("Base", "a.sfc", BASE), record("Already", "b.sfc", HACK, { kind: "hack" })]), []);
    assert.equal(rhdnRecords([RESULT, { ...RESULT, id: "hack:610" }], [record("Base", "a.sfc", BASE)]).length, 1);
    // RetroAchievements' game of the same file, listed by its CRC-32 and size alone.
    assert.deepEqual(rhdnRecords([RESULT], [record("Base", "a.sfc", BASE), record("RA's", "c.sfc", HACK, { sha1: "", kind: "hack" })]), []);
  });

  it("lists a hack of a hack after the result it is made from, whichever comes first", () => {
    const second: RhdnPatch = { ...RESULT, id: "hack:700", row: { title: "SMW Hack 2", version: "", language: "" }, base: RESULT.target, target: { sha1: "d".repeat(40), crc32: "0000000d", md5: "e".repeat(32), size: 10 } };
    const added = rhdnRecords([second, RESULT], [record("Super Mario World (USA)", "Super Mario World (USA).sfc", BASE)]);
    assert.deepEqual(added.map((one) => one.gameName), [TITLE, "SMW Hack 2 (RHDN 700)"]);
    assert.equal(added[1]?.romName, "SMW Hack 2 (RHDN 700).sfc");
  });

  it("keeps a file name free of path separators", () => {
    const [added] = rhdnRecords([{ ...RESULT, row: { title: "AC/DC: Hack", version: "", language: "" } }], [record("Base", "a.sfc", BASE)]);
    assert.equal(added?.romName, "AC-DC- Hack (RHDN 609).sfc");
  });
});

describe("a Romhacking.net game's name", () => {
  const translation = (member: string, variant = true): Pick<RhdnPatch, "id" | "kind" | "row" | "member" | "variant"> => ({
    id: "translation:6661",
    kind: "translation",
    row: { title: "Magic Madness", version: "1.0", language: "EN" },
    member,
    variant,
  });
  const base = "Magic Madness (Asia) (En) (Extract) (Pirate)";

  it("is its base's title in the row's language, the base's own language tags dropped", () => {
    assert.equal(rhdnTitle(translation("x.ips", false), "Final Fantasy V (Japan)"), "Final Fantasy V (Japan) (En) (v1.0) (RHDN 6661)");
    assert.equal(rhdnTitle(translation("x.ips", false), "Foo (Europe) (Fr,De)"), "Foo (Europe) (En) (v1.0) (RHDN 6661)");
    assert.equal(rhdnTitle({ ...translation("x.ips", false), row: { title: "", version: "", language: "" } }, "Foo (Europe) (Fr,De)"), "Foo (Europe) (Fr,De) (RHDN 6661)");
  });

  it("takes a variant's language and version from its own patch's name, else the row's", () => {
    assert.equal(rhdnTitle(translation("Magic Madness (Magician) (Unl T+Fr).ips"), base), "Magic Madness (Asia) (Extract) (Pirate) (Fr) (v1.0) (Magic Madness Magician Unl T+Fr) (RHDN 6661)");
    assert.equal(rhdnTitle(translation("Magic Madness (Magician) (Unl T+Eng).ips"), base), "Magic Madness (Asia) (Extract) (Pirate) (En) (v1.0) (Magic Madness Magician Unl T+Eng) (RHDN 6661)");
    assert.equal(rhdnTitle(translation("RI/RainbowIslands-v1.1.ips"), base), "Magic Madness (Asia) (Extract) (Pirate) (En) (v1.1) (RainbowIslands-v1.1) (RHDN 6661)");
    // Two versions named (the base's and the patch's): neither is taken.
    assert.equal(rhdnTitle(translation("Tetris (W) (V1.0) [!] Lines v1.2.ips"), base), "Magic Madness (Asia) (Extract) (Pirate) (En) (v1.0) (Tetris W V1.0 ! Lines v1.2) (RHDN 6661)");
  });

  it("gives a hack's variant the language its patch names", () => {
    const hack = { id: "hack:9", kind: "hack" as const, row: { title: "SMB3 - The Forgotten Worlds", version: "", language: "" }, variant: true };
    assert.equal(rhdnTitle({ ...hack, member: "SMB3 - The Forgotten Worlds (French).ips" }, "Super Mario Bros. 3 (USA)"), "SMB3 - The Forgotten Worlds (Fr) (SMB3 - The Forgotten Worlds French) (RHDN 9)");
    assert.equal(rhdnTitle({ ...hack, member: "Hard Mode.ips" }, "Super Mario Bros. 3 (USA)"), "SMB3 - The Forgotten Worlds (Hard Mode) (RHDN 9)");
  });

  it("lets 1G1R keep the variant in the owner's language", () => {
    const names = ["Magic Madness (Magician) (Unl T+Fr).ips", "Magic Madness (Magician) (Unl T+Eng).ips"].map((member, at) => ({ id: at + 1, title: rhdnTitle(translation(member), base) }));
    assert.equal(oneGameOneRom(names, { enabled: true, regions: DEFAULT_REGIONS, languages: [] })[0]?.id, 2);
    assert.equal(oneGameOneRom(names, { enabled: true, regions: DEFAULT_REGIONS, languages: ["Fr"] })[0]?.id, 1);
  });
});

const GAMES: StoredGame[] = [
  { id: 1, title: "Super Mario World (USA)", parts: [{ rom: "Super Mario World (USA).sfc", size: BASE.length, sha1: sha1(BASE), crc32: crc32(BASE), region: "USA", revision: "" }] },
  { id: 2, title: TITLE, kind: "hack", parts: [{ rom: `${TITLE}.sfc`, size: HACK.length, sha1: sha1(HACK), crc32: crc32(HACK), region: "", revision: "" }] },
];

describe("rhdnRecipes", () => {
  it("names the base by its stored file and the patch by its entry, member and form", () => {
    assert.deepEqual(rhdnRecipes([RESULT], GAMES), [
      {
        id: "hack:609",
        crc32: crc32(HACK),
        sha1: sha1(HACK),
        size: HACK.length,
        base: { title: "Super Mario World (USA)", rom: "Super Mario World (USA).sfc", sha1: sha1(BASE), crc32: crc32(BASE), size: BASE.length },
        entry: ENTRY,
        member: MEMBER,
        format: "ips",
        header: 512,
        swap: false,
      },
    ]);
    assert.deepEqual(rhdnRecipes([RESULT], [GAMES[0]!]), []);
    // A base 1G1R would not list, of a kind, is named all the same.
    const bad: StoredGame = { ...GAMES[0]!, title: "Super Mario World (USA) [b]", kind: "bad" };
    assert.equal(rhdnRecipes([RESULT], [bad, GAMES[1]!])[0]?.base.title, "Super Mario World (USA) [b]");
  });

  it("reads back an xdelta or PPF patch and a headerless NES form", () => {
    const recipes = rhdnRecipes([RESULT], GAMES).map((recipe) => ({ ...recipe, format: "xdelta" as const, header: -16 }));
    assert.deepEqual(romhackingFile(JSON.stringify({ zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: recipes })).patches, recipes);
  });

  it("reads back from the published file, dropping an entry of the wrong shape", () => {
    const recipes = rhdnRecipes([RESULT], GAMES);
    const text = JSON.stringify({ zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: [...recipes, { ...recipes[0], header: 7 }, { crc32: "zz" }] });
    assert.deepEqual(romhackingFile(text), { zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: recipes });
    assert.throws(() => romhackingFile(JSON.stringify({ zip: RHDN_ZIP, zipSha1: "x", patches: [] })), /not a Romhacking.net patch list/);
  });
});

describe("preparePatched, for a Romhacking.net file", () => {
  const part: Part = { rom: `${TITLE}.sfc`, sha1: sha1(HACK), crc32: crc32(HACK), size: HACK.length, kind: "hack" };
  const file: RhdnFile = { zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: rhdnRecipes([RESULT], GAMES) };
  const none = async (): Promise<null> => null;
  const rhdn = async (): Promise<RhdnFile> => file;
  const withZip = (): MemoryHost => new MemoryHost({ network: { [rhdnUrl(RHDN_ZIP)]: { bytes: BIG } } });
  const withBase = async (host: MemoryHost): Promise<void> => {
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", BASE);
    await rememberVerified(host.kv, sha1(BASE), { blob, size: BASE.length, at: "" });
  };

  it("is for a hack or translation named as Romhacking.net's are, on a platform it ties bases to", () => {
    assert.equal(mayBePatched("snes", part), true);
    assert.equal(mayBePatched("nes", part), true);
    assert.equal(mayBePatched("psx", part), false);
    assert.equal(mayBePatched("snes", { ...part, rom: "Super Mario World (USA) [T-En].sfc" }), false);
    assert.equal(mayBePatched("snes", { ...part, kind: undefined }), false);
  });

  it("reads the patch archive by range where the scan found it, patches the headered base and keeps the file", async () => {
    const host = withZip();
    await withBase(host);
    const note = await preparePatched(host, part, "snes", async () => assert.fail("the base was fetched again"), none, rhdn);
    assert.equal(note?.found, true, note?.note);
    assert.match(note!.note, /patched from Super Mario World \(USA\)\.sfc with Romhacking\.net's smwhack\/Hack \(headered\)\.ips/);
    const kept = (await checkVerified(host, proofKey(part))).blob;
    assert.ok(kept !== null);
    assert.equal(sha1(await new BlobStore(host, LIBRARY_KEY).read(kept.blob)), sha1(HACK));
  });

  it("applies an xdelta patch made for a headerless NES file, the base's iNES header put back on", async () => {
    const nes = new Uint8Array([0x4e, 0x45, 0x53, 0x1a, 2, 1, 1, 8, 0, 0, 0, 0, 2, 0, 0, 1, ...BASE]);
    const body = BASE.slice();
    body.set([7, 7, 7], 200);
    const made = new Uint8Array([...nes.subarray(0, 16), ...body]);
    const xdelta = vcdiffOf([
      {
        segment: { from: "source", position: 0, length: BASE.length },
        ops: [{ copy: 200, mode: 0, addr: 0 }, { add: Uint8Array.from([7, 7, 7]) }, { copy: BASE.length - 203, mode: 0, addr: 203 }],
        target: body,
        adler: true,
      },
    ]);
    const path = "translations/nes/patches/[5]x.zip";
    const big = zipBuild([{ name: path, data: zipBuild([{ name: "x.xdelta", data: xdelta }]) }]);
    const record = zipDirectory(big)[0]!;
    const entry: KnownEntry = { name: path, localOffset: record.localOffset, compressedSize: record.compressedSize, size: record.uncompressedSize, crc32: record.crc.toString(16).padStart(8, "0"), method: record.method };
    const host = new MemoryHost({ network: { [rhdnUrl(RHDN_ZIP)]: { bytes: big } } });
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", nes);
    await rememberVerified(host.kv, sha1(nes), { blob, size: nes.length, at: "" });
    const nesPart: Part = { rom: "Game (En) (RHDN 5).nes", sha1: sha1(made), crc32: crc32(made), size: made.length, kind: "translation" };
    const nesFile: RhdnFile = {
      zip: RHDN_ZIP,
      zipSha1: ZIP_SHA1,
      patches: [{ id: "translation:5", crc32: crc32(made), sha1: sha1(made), size: made.length, base: { title: "Game (Japan)", rom: "Game (Japan).nes", sha1: sha1(nes), crc32: crc32(nes), size: nes.length }, entry, member: "x.xdelta", format: "xdelta", header: -16, swap: false }],
    };
    const note = await preparePatched(host, nesPart, "nes", async () => assert.fail(), none, async () => nesFile);
    assert.equal(note?.found, true, note?.note);
  });

  it("makes a hack of a hack from its base hack, made first the same way", async () => {
    const HACK2 = HACK.slice();
    HACK2.set([5, 5], 300);
    const path2 = "hacks/snes/patches/[700]second.zip";
    const big = zipBuild([
      { name: ARCHIVE_PATH, data: PATCH_ARCHIVE },
      { name: path2, data: zipBuild([{ name: "second.ips", data: ipsOf([{ offset: 300, bytes: Uint8Array.from([5, 5]) }]) }]) },
    ]);
    const entryOf = (name: string): KnownEntry => {
      const found = zipDirectory(big).find((each) => each.name === name)!;
      return { name, localOffset: found.localOffset, compressedSize: found.compressedSize, size: found.uncompressedSize, crc32: found.crc.toString(16).padStart(8, "0"), method: found.method };
    };
    const SECOND: RhdnPatch = { ...RESULT, id: "hack:700", row: { title: "SMW Hack 2", version: "", language: "" }, entry: entryOf(path2), member: "second.ips", header: 0, base: RESULT.target, target: { sha1: sha1(HACK2), crc32: crc32(HACK2), md5: md5(HACK2), size: HACK2.length } };
    const games: StoredGame[] = [
      { ...GAMES[0]! },
      { ...GAMES[1]! },
      { id: 3, title: "SMW Hack 2 (RHDN 700)", kind: "hack", parts: [{ rom: "SMW Hack 2 (RHDN 700).sfc", size: HACK2.length, sha1: sha1(HACK2), crc32: crc32(HACK2), region: "", revision: "" }] },
    ];
    const chained: RhdnFile = { zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: rhdnRecipes([{ ...RESULT, entry: entryOf(ARCHIVE_PATH) }, SECOND], games) };
    assert.equal(chained.patches.find((one) => one.id === "hack:700")?.base.kind, "hack");
    const host = new MemoryHost({ network: { [rhdnUrl(RHDN_ZIP)]: { bytes: big } } });
    await withBase(host);
    // The job's own fetch of a file: a patched one is made by preparePatched again.
    const prepare = async (base: Part): Promise<{ note: string; found: boolean }> => (await preparePatched(host, base, "snes", async () => assert.fail("the first base was fetched again"), none, async () => chained)) ?? { note: "no recipe", found: false };
    const part2: Part = { rom: "SMW Hack 2 (RHDN 700).sfc", sha1: sha1(HACK2), crc32: crc32(HACK2), size: HACK2.length, kind: "hack" };
    const note = await preparePatched(host, part2, "snes", prepare, none, async () => chained);
    assert.equal(note?.found, true, note?.note);
  });

  it("reads a patch archive the big ZIP stores uncompressed, as most of its ZIPs are", async () => {
    const stored = zipBuild([{ name: ARCHIVE_PATH, data: PATCH_ARCHIVE, method: "store" }]);
    const record = zipDirectory(stored)[0]!;
    const entry: KnownEntry = { ...ENTRY, localOffset: record.localOffset, compressedSize: record.compressedSize, method: 0 };
    const host = new MemoryHost({ network: { [rhdnUrl(RHDN_ZIP)]: { bytes: stored } } });
    await withBase(host);
    const storedFile: RhdnFile = { ...file, patches: [{ ...file.patches[0]!, entry }] };
    const note = await preparePatched(host, part, "snes", async () => assert.fail(), none, async () => storedFile);
    assert.equal(note?.found, true, note?.note);
  });

  it("fetches the base as any file when it is not kept", async () => {
    const host = withZip();
    const asked: string[] = [];
    const note = await preparePatched(
      host,
      part,
      "snes",
      async (base, title) => {
        asked.push(`${title}|${base.rom}|${base.sha1}`);
        await withBase(host);
        return { note: "verified", found: true };
      },
      none,
      rhdn,
    );
    assert.equal(note?.found, true, note?.note);
    assert.deepEqual(asked, [`Super Mario World (USA)|Super Mario World (USA).sfc|${sha1(BASE)}`]);
  });

  it("keeps nothing when the result is not the scan's", async () => {
    const host = withZip();
    await withBase(host);
    const wrong: RhdnFile = { ...file, patches: [{ ...file.patches[0]!, header: 0 }] };
    const note = await preparePatched(host, part, "snes", async () => ({ note: "", found: false }), none, async () => wrong);
    assert.equal(note?.found, false);
    assert.equal((await checkVerified(host, proofKey(part))).blob, null);
  });

  it("answers null for a file no recipe makes, so the job looks for it as for any other", async () => {
    assert.equal(await preparePatched(withZip(), { ...part, sha1: sha1(BASE) }, "snes", async () => assert.fail(), none, rhdn), null);
  });
});

describe("the catalogue build", () => {
  const snes = PINNED_PLATFORMS.find((platform) => platform.slug === "snes")!;
  const dump = zipBuild([
    {
      name: "Super Mario World (USA).json",
      data: utf8Encode(
        JSON.stringify({
          Name: "Super Mario World (USA)",
          Attributes: [{ attributeName: "ROMs", Value: [{ Name: "Super Mario World (USA).sfc", Size: BASE.length, Crc: crc32(BASE), Sha1: sha1(BASE), SignatureSource: "NoIntros" }] }],
          Metadata: [],
        }),
      ),
    },
  ]);

  async function built(): Promise<{ build: CatalogueBuild; files: Record<string, Uint8Array> }> {
    const build = new CatalogueBuild("2026-12-19T00:00:00Z");
    Object.assign(build.network, {
      [snes.url!]: { bytes: dump },
      ...Object.fromEntries((snes.also ?? []).map((further) => [further.url, { bytes: utf8Encode("") }])),
    });
    const elsewhere: RhdnPatch = { ...RESULT, id: "hack:7", base: { sha1: sha1(bytesOf(10, 3)), crc32: "12345678", size: 10 }, target: { ...RESULT.target, sha1: sha1(bytesOf(11, 4)) } };
    build.useRomhacking(RHDN_ZIP, ZIP_SHA1, { snes: [RESULT, elsewhere] });
    return { build, files: await build.platform("snes") };
  }

  it("lists a result whose base the platform holds as a hack, with its checksums, and publishes how to make it", async () => {
    const { build, files } = await built();
    const games = await build.store.games("snes", 0, 10);
    const hack = games.find((game) => game.kind === "hack");
    assert.deepEqual(hack?.parts.map((each) => [each.rom, each.sha1, each.crc32, each.size]), [[`${TITLE}.sfc`, sha1(HACK), crc32(HACK), HACK.length]]);
    assert.equal(games.length, 2, "the result with no base here is not listed");
    const text = new TextDecoder().decode(files["snes.romhacking.json"]);
    assert.deepEqual(romhackingFile(text), { zip: RHDN_ZIP, zipSha1: ZIP_SHA1, patches: rhdnRecipes([RESULT], games) });
    assert.equal(build.index.platforms.snes?.romhacking?.files, 1);
  });

  it("is read back by a job from the published catalogue, and made", async () => {
    const { build, files } = await built();
    const base = prebuiltBase(INGEST_FORMAT);
    clearPrebuiltIndex();
    const network: Record<string, { bytes: Uint8Array }> = { [rhdnUrl(RHDN_ZIP)]: { bytes: BIG } };
    Object.assign(network, asReleased(base, { ...files, ...build.indexFile() }));
    const host = new MemoryHost({ network });
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", BASE);
    await rememberVerified(host.kv, sha1(BASE), { blob, size: BASE.length, at: "" });
    const part: Part = { rom: `${TITLE}.sfc`, sha1: sha1(HACK), crc32: crc32(HACK), size: HACK.length, kind: "hack" };
    const note = await preparePatched(host, part, "snes", async () => ({ note: "", found: false }));
    assert.equal(note?.found, true, note?.note);
    clearPrebuiltIndex();
  });
});
