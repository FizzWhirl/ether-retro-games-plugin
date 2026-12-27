// What the catalogue build makes of its RAPatches scan (`scripts/rapatches-scan.ts`, ADR-0101): which
// ZIP member makes which RetroAchievements hash, and the patches each platform lists.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { folderOf, gameOfPath, matchMembers, patchPath, raPatchesFromScan, zipPatches, type RaPatchScan, type ScanHash } from "../scripts/rapatches-scan.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { bpsPatch } from "../src/testing/patches.ts";

const hash = (name: string, extra: Partial<ScanHash> = {}): ScanHash => ({ name, md5: "38bb405ba6c6714697b48fb0ad15a2a1", labels: ["nointro", "rapatches"], path: "SNES/Translation/Spanish/228-SMW-SpanishTranslation.zip", ...extra });
const footer = { format: "bps" as const, sourceSize: 524288, sourceCrc32: "b19ed489", targetSize: 524288, targetCrc32: "4f2bb52c" };

describe("the RAPatches scan", () => {
  it("reads a PatchUrl as RetroAchievements writes it, either branch form", () => {
    assert.equal(patchPath("https://github.com/RetroAchievements/RAPatches/raw/main/SNES/Hacks/Super%20Mario%20World/2921-the.zip"), "SNES/Hacks/Super Mario World/2921-the.zip");
    assert.equal(patchPath("https://github.com/RetroAchievements/RAPatches/raw/refs/heads/main/SNES/Translation/Portuguese/228-SMW-Portuguese.zip"), "SNES/Translation/Portuguese/228-SMW-Portuguese.zip");
    assert.equal(patchPath("https://example.com/x.zip"), null);
    assert.equal(patchPath(null), null);
  });

  it("names a ZIP's game and its platform and kind by where it sits", () => {
    assert.equal(gameOfPath("SNES/Hacks/Super Mario World/2921-the.zip"), 2921);
    assert.equal(gameOfPath("SNES/Hacks/x/the.zip"), null);
    assert.deepEqual(folderOf("SNES/Hacks/Super Mario World/2921-the.zip"), { slug: "snes", kind: "hack" });
    assert.deepEqual(folderOf("MD/Translation/English/1-x.zip"), { slug: "genesis", kind: "translation" });
    assert.equal(folderOf("SNES/MSU-1/228-SMW-MSU1.zip"), null);
    assert.equal(folderOf("SNES/Subset/1-x.zip"), null);
    assert.equal(folderOf("NES/Hacks/1-x.zip"), null);
  });

  it("matches members to hashes by name, a version tag aside, and leaves out what cannot be told apart", () => {
    const members = [{ name: "Super Mario World (USA) (Es) (v1.0) (Logarithmika Magus).bps" }, { name: "Super Mario World (USA) (Es) (v1.0) (Wave).bps" }];
    const wave = hash("Super Mario World (USA) (Es) (Wave).sfc");
    const magus = hash("Super Mario World (USA) (Es) (Logarithmika Magus).sfc");
    assert.deepEqual(matchMembers(members, [wave, magus]), [[wave, members[1]], [magus, members[0]]]);
    assert.deepEqual(matchMembers(members, [hash("Something else.sfc")]), []);
    // One member, one hash: whatever the names.
    assert.deepEqual(matchMembers([members[0]!], [wave]), [[wave, members[0]]]);
  });

  it("lists each matched member of a linked ZIP, never a hash marked msu1", () => {
    const path = "SNES/Translation/Spanish/228-SMW-SpanishTranslation.zip";
    const scan: RaPatchScan = {
      commit: "343c58e720ee2968c45586ebeed831002912570a",
      paths: { [path]: "blob1", "SNES/Hacks/X/5-x.zip": "blob2" },
      games: {
        "228": { at: "", hashes: [hash("Super Mario World (USA) (Es) (Wave).sfc", { md5: "D3F9BD5C50C0273A58E8ADF1F2E93487" })] },
        "5": { at: "", hashes: [hash("X.sfc", { path: "SNES/Hacks/X/5-x.zip", labels: ["msu1"] })] },
      },
      zips: { blob1: { members: [{ name: "Super Mario World (USA) (Es) (v1.0) (Wave).bps", ...footer }] }, blob2: { members: [{ name: "X.bps", ...footer }] } },
    };
    assert.deepEqual(raPatchesFromScan(scan), {
      snes: [{ path, member: "Super Mario World (USA) (Es) (v1.0) (Wave).bps", kind: "translation", game: 228, name: "Super Mario World (USA) (Es) (Wave)", md5: "d3f9bd5c50c0273a58e8adf1f2e93487", ...footer }],
    });
  });

  it("keeps a version that ends a name with no extension", () => {
    const path = "GBA/Hacks/X/7-x.zip";
    const scan: RaPatchScan = {
      commit: "343c58e720ee2968c45586ebeed831002912570a",
      paths: { [path]: "blob" },
      games: { "7": { at: "", hashes: [hash("Some Hack v1.2", { path })] } },
      zips: { blob: { members: [{ name: "some hack.ups", ...footer }] } },
    };
    assert.equal(raPatchesFromScan(scan).gba?.[0]?.name, "Some Hack v1.2");
  });

  it("reads each BPS and UPS member's footer out of a ZIP, and nothing else", () => {
    const source = new Uint8Array(64).fill(1);
    const target = new Uint8Array(80).fill(2);
    const zip = zipBuild([
      { name: "readme.txt", data: new TextEncoder().encode("hello") },
      { name: "hack.BPS", data: bpsPatch(source, target) },
      { name: "old.ips", data: new TextEncoder().encode("PATCHxxxEOF") },
    ]);
    assert.deepEqual(zipPatches(zip), [{ name: "hack.BPS", format: "bps", sourceSize: 64, sourceCrc32: crc32(source), targetSize: 80, targetCrc32: crc32(target) }]);
  });
});
