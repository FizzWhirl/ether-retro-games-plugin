// RetroAchievements' patched games (ADR-0101): the records an import adds, the recipes the build
// publishes, and a job making the file from its base and the patch, checked against the footer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkVerified, proofKey, rememberVerified, type Part } from "../src/intake/resolve.ts";
import { mayBePatched, preparePatched } from "../src/intake/patched.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { crc32 } from "../src/sources/crc32.ts";
import type { DatRecord } from "../src/sources/dat.ts";
import { patchFooter } from "../src/sources/patch.ts";
import { raPatchFile, raPatchRecipes, raPatchRecords, raPatchUrl, type RaPatch, type RaPatchFile } from "../src/sources/rapatches.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { sha1, zipBuild } from "../src/testing/digest.ts";
import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bpsPatch } from "../src/testing/patches.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { INGEST_FORMAT } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";

const COMMIT = "343c58e720ee2968c45586ebeed831002912570a";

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
const HACK = (() => {
  const out = new Uint8Array(6000);
  out.set(BASE);
  out.set(bytesOf(2000, 2), 3000);
  return out;
})();
const PATCH = bpsPatch(BASE, HACK);
const FOOTER = patchFooter(PATCH)!;
const PATH = "SNES/Hacks/Super Mario World/2921-the.zip";
const MEMBER = "SMW - 'the (underway).bps";

const RA_PATCH: RaPatch = {
  path: PATH,
  member: MEMBER,
  kind: "hack",
  game: 2921,
  name: "SMW - 'the (underway)",
  md5: "FBE56EEBEC5F8FF98124B676409A068F",
  ...FOOTER,
};

function record(gameName: string, romName: string, bytes: Uint8Array, extra: Partial<DatRecord> = {}): DatRecord {
  return { gameName, romName, size: bytes.length, crc32: crc32(bytes), md5: "", sha1: sha1(bytes), status: "", acceptable: true, ...extra };
}

describe("raPatchRecords", () => {
  it("adds a game of the patch's kind, named as RetroAchievements names it, with its base's extension", () => {
    const records = [record("Super Mario World (USA)", "Super Mario World (USA).sfc", BASE)];
    assert.deepEqual(raPatchRecords([RA_PATCH], records), [
      {
        gameName: "SMW - 'the (underway)",
        romName: "SMW - 'the (underway).sfc",
        size: HACK.length,
        crc32: crc32(HACK),
        md5: "fbe56eebec5f8ff98124b676409a068f",
        sha1: "",
        status: "",
        acceptable: true,
        authority: "rapatches",
        kind: "hack",
      },
    ]);
  });

  it("adds nothing for a patch whose base is not a plain game here, or whose file is already listed", () => {
    assert.deepEqual(raPatchRecords([RA_PATCH], [record("Other", "Other.sfc", bytesOf(4096, 9))]), []);
    assert.deepEqual(raPatchRecords([RA_PATCH], [record("SMW [h]", "SMW [h].sfc", BASE, { kind: "hack" })]), []);
    const both = [record("Super Mario World (USA)", "a.sfc", BASE), record("Already", "b.sfc", HACK)];
    assert.deepEqual(raPatchRecords([RA_PATCH], both), []);
    // Two patches making the same bytes are one game.
    assert.equal(raPatchRecords([RA_PATCH, { ...RA_PATCH, member: "copy.bps" }], [record("Super Mario World (USA)", "a.sfc", BASE)]).length, 1);
  });
});

const GAMES: StoredGame[] = [
  { id: 1, title: "Super Mario World (USA)", parts: [{ rom: "Super Mario World (USA).sfc", size: BASE.length, sha1: sha1(BASE), crc32: crc32(BASE), region: "USA", revision: "" }] },
  { id: 2, title: "SMW - 'the (underway)", kind: "hack", parts: [{ rom: "SMW - 'the (underway).sfc", size: HACK.length, sha1: "", crc32: crc32(HACK), region: "", revision: "" }] },
];

describe("raPatchRecipes", () => {
  it("names the base by its stored file and the patch by its path and member", () => {
    assert.deepEqual(raPatchRecipes([RA_PATCH], GAMES), [
      {
        crc32: crc32(HACK),
        size: HACK.length,
        md5: "fbe56eebec5f8ff98124b676409a068f",
        game: 2921,
        base: { title: "Super Mario World (USA)", rom: "Super Mario World (USA).sfc", sha1: sha1(BASE), crc32: crc32(BASE), size: BASE.length },
        path: PATH,
        member: MEMBER,
      },
    ]);
  });

  it("names none for a patched file the platform does not list", () => {
    assert.deepEqual(raPatchRecipes([RA_PATCH], [GAMES[0]!]), []);
  });

  it("reads back from the published file, dropping an entry of the wrong shape", () => {
    const recipes = raPatchRecipes([RA_PATCH], GAMES);
    const text = JSON.stringify({ commit: COMMIT, patches: [...recipes, { crc32: "zz", size: 1 }] });
    assert.deepEqual(raPatchFile(text), { commit: COMMIT, patches: recipes });
    assert.throws(() => raPatchFile(JSON.stringify({ commit: "main", patches: [] })), /not a RetroAchievements patch list/);
  });

  it("pins the patch at the commit read, each path segment escaped", () => {
    assert.equal(raPatchUrl(COMMIT, PATH), `https://raw.githubusercontent.com/RetroAchievements/RAPatches/${COMMIT}/SNES/Hacks/Super%20Mario%20World/2921-the.zip`);
  });
});

describe("preparePatched", () => {
  const part: Part = { rom: "SMW - 'the (underway).sfc", sha1: "", crc32: crc32(HACK), size: HACK.length, kind: "hack" };
  const file: RaPatchFile = { commit: COMMIT, patches: raPatchRecipes([RA_PATCH], GAMES) };
  const recipes = async (): Promise<RaPatchFile> => file;
  const withPatch = (patch = PATCH) =>
    new MemoryHost({ network: { [raPatchUrl(COMMIT, PATH)]: { bytes: zipBuild([{ name: "readme.txt", data: new TextEncoder().encode("hi") }, { name: MEMBER, data: patch }]) } } });

  it("is only for a SHA-less hack or translation on a platform with patches", () => {
    assert.equal(mayBePatched("snes", part), true);
    assert.equal(mayBePatched("nes", part), false);
    assert.equal(mayBePatched("snes", { ...part, kind: undefined }), false);
    assert.equal(mayBePatched("snes", { ...part, sha1: sha1(HACK) }), false);
  });

  it("fetches the base, patches it, checks the footer's CRC-32 and remembers the file as verified", async () => {
    const host = withPatch();
    const asked: string[] = [];
    const note = await preparePatched(
      host,
      part,
      "snes",
      async (base, title) => {
        asked.push(`${title}|${base.rom}`);
        const blob = await new BlobStore(host, LIBRARY_KEY).put(base.rom, BASE);
        await rememberVerified(host.kv, base.sha1, { blob, size: BASE.length, at: "" });
        return { note: "verified", found: true };
      },
      recipes,
    );
    assert.equal(note?.found, true, note?.note);
    assert.match(note!.note, /patched from Super Mario World \(USA\)\.sfc/);
    assert.deepEqual(asked, ["Super Mario World (USA)|Super Mario World (USA).sfc"]);
    const kept = (await checkVerified(host, proofKey(part))).blob;
    assert.ok(kept !== null);
    assert.equal(sha1(await new BlobStore(host, LIBRARY_KEY).read(kept.blob)), sha1(HACK));
  });

  it("uses a base already verified without fetching it", async () => {
    const host = withPatch();
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", BASE);
    await rememberVerified(host.kv, sha1(BASE), { blob, size: BASE.length, at: "" });
    const note = await preparePatched(host, part, "snes", async () => assert.fail("the base was fetched again"), recipes);
    assert.equal(note?.found, true);
  });

  it("keeps nothing when the result is not the catalogue's file", async () => {
    const other = HACK.slice();
    other[5000] = other[5000]! ^ 1;
    const host = withPatch(bpsPatch(BASE, other));
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", BASE);
    await rememberVerified(host.kv, sha1(BASE), { blob, size: BASE.length, at: "" });
    const note = await preparePatched(host, part, "snes", async () => ({ note: "", found: false }), recipes);
    assert.equal(note?.found, false);
    assert.match(note!.note, /CRC-32 is/);
    assert.equal((await checkVerified(host, proofKey(part))).blob, null);
  });

  it("says why when the base cannot be had, and answers null for a file no patch makes", async () => {
    const host = withPatch();
    const missing = await preparePatched(host, part, "snes", async () => ({ note: "no source holds it", found: false }), recipes);
    assert.deepEqual(missing, { note: "SMW - 'the (underway).sfc: its base Super Mario World (USA).sfc could not be had (no source holds it)", found: false });
    assert.equal(await preparePatched(host, { ...part, crc32: "00000000" }, "snes", async () => assert.fail(), recipes), null);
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
    build.useRaPatches(COMMIT, { snes: [RA_PATCH, { ...RA_PATCH, sourceCrc32: "12345678", targetCrc32: "87654321", member: "other base.bps" }] });
    return { build, files: await build.platform("snes") };
  }

  it("lists a patch whose base the platform holds as a hack, and publishes how to make it", async () => {
    const { build, files } = await built();
    const games = await build.store.games("snes", 0, 10);
    const hack = games.find((game) => game.kind === "hack");
    assert.deepEqual(hack?.parts.map((part) => [part.rom, part.sha1, part.crc32, part.size]), [["SMW - 'the (underway).sfc", "", crc32(HACK), HACK.length]]);
    assert.equal(games.length, 2, "the patch with no base here is not listed");
    const text = new TextDecoder().decode(files["snes.rapatches.json"]);
    assert.deepEqual(raPatchFile(text), { commit: COMMIT, patches: raPatchRecipes([RA_PATCH], games) });
    assert.equal(build.index.platforms.snes?.rapatches?.files, 1);
  });

  it("is read back by a job from the published catalogue, and made", async () => {
    const { build, files } = await built();
    const base = prebuiltBase(INGEST_FORMAT);
    clearPrebuiltIndex();
    const network: Record<string, { bytes: Uint8Array }> = {
      [raPatchUrl(COMMIT, PATH)]: { bytes: zipBuild([{ name: MEMBER, data: PATCH }]) },
    };
    Object.assign(network, asReleased(base, { ...files, ...build.indexFile() }));
    const host = new MemoryHost({ network });
    const blob = await new BlobStore(host, LIBRARY_KEY).put("base", BASE);
    await rememberVerified(host.kv, sha1(BASE), { blob, size: BASE.length, at: "" });
    const part: Part = { rom: "SMW - 'the (underway).sfc", sha1: "", crc32: crc32(HACK), size: HACK.length, kind: "hack" };
    const note = await preparePatched(host, part, "snes", async () => ({ note: "", found: false }));
    assert.equal(note?.found, true, note?.note);
    clearPrebuiltIndex();
  });
});
