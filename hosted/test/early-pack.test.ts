// A pack's loose member served on the first play, on its directory's evidence (ADR-0107).
//
// What this file pins, adversarially:
//
//   * served early only when the pack's directory CRC-32 AND size are the catalogue's and the member's
//     own name (`memberBase`) is confidently the game's, whether or not r-Roms names the pack: same name with
//     another CRC-32, the same CRC-32 at another size, a renamed member, a folder named like the game
//     and an executable name are each refused;
//   * the source names the member by its exact path and declares the catalogue's SHA-1, CRC-32 and size,
//     so Ether refuses anything else before serving it (its check replayed here on the pack's bytes);
//   * of two packs holding the same bytes, the first that passes every rule is chosen;
//   * a set is served early only when every file is;
//   * a member listed in an evicted index is not offered;
//   * a member the job reads and finds not to be the file (a forged CRC-32 collision) is remembered and
//     never offered again, and the play falls back to the next pack.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CollectionIndexer, type PackedEntry, type SetSource } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import type { PackMember } from "../src/providers/packs.ts";
import { answerFromLocal, resolveItem, verifiedKey, type ResolveResponse } from "../src/intake/resolve.ts";
import { EARLY_PACK_MAX_BYTES, badPackMembers, choosePackMember, choosePackSet, earlyPackSource } from "../src/intake/early-pack.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { refusedAsExecutable } from "../src/sources/executable.ts";
import { RROMS_POINTER_KEY } from "../src/sources/rroms.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import type { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const SLUG = "nes";
const TITLE = "Backgammon (Europe)";
const ROM_NAME = "Backgammon (Europe).nes";
const ZIP = "NES.zip";
const STORED = `Backgammon (Europe)/${ROM_NAME}`;

function partOf(bytes: Uint8Array, rom = ROM_NAME) {
  return { rom, sha1: sha1Hex(bytes), crc32: crc32(bytes), size: bytes.length };
}

const ROM = utf8Encode("Backgammon, a cartridge in miniature, for the early-pack tests");
const PART = partOf(ROM);

function entry(identifier: string, member: string, over: Partial<PackedEntry> = {}): PackedEntry {
  return { identifier, name: `${ZIP}/${member}`, size: PART.size, crc32: PART.crc32, published: "2024-01-01", ...over };
}

const CATALOGUE = { title: TITLE, platformSlug: SLUG };
const NONE: ReadonlySet<string> = new Set();

describe("choosing a pack member to serve at once", () => {
  it("serves a trusted pack's member whose directory CRC-32, size and name are the catalogue's, by its exact path", () => {
    const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", STORED)], { bad: NONE });
    assert.ok(!("refused" in choice), JSON.stringify(choice));
    assert.equal(choice.zip, ZIP);
    assert.equal(choice.member, STORED);
  });

  it("refuses the same name with another CRC-32", () => {
    const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", STORED, { crc32: "0badf00d" })], { bad: NONE });
    assert.ok("refused" in choice);
  });

  it("refuses the same CRC-32 at another size", () => {
    const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", STORED, { size: PART.size + 1 })], { bad: NONE });
    assert.ok("refused" in choice);
  });

  it("refuses a renamed member, whatever its CRC-32 and size", () => {
    for (const renamed of ["Backgammon (USA)/Backgammon (USA).nes", "Backgammon (Europe)/vp_48.nes", "Other Game (Europe).nes", "Backgammon (Europe) (Beta).nes", "Backgammon (Europe) [b].nes"]) {
      const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", renamed)], { bad: NONE });
      assert.ok("refused" in choice, renamed);
    }
  });

  it("judges the member's own name, never its folders: a folder named like the game holds no game by that name", () => {
    for (const path of ["Backgammon (Europe).nes/readme.nes", "Backgammon (Europe)/data.bin", "Backgammon (Europe).zip/x.nes"]) {
      const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", path)], { bad: NONE });
      assert.ok("refused" in choice, path);
    }
    // The same base name in two folders: the index holds the one with the CRC-32, named by its whole path.
    const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", `Good/${ROM_NAME}`)], { bad: NONE });
    assert.ok(!("refused" in choice));
    assert.equal(choice.member, `Good/${ROM_NAME}`, "never the bare base name, which Ether could match in another folder");
  });

  it("serves a pack r-Roms does not name, on the same evidence, and refuses a member of a pack that is not a ZIP", () => {
    const choice = choosePackMember(CATALOGUE, PART, [entry("someone-elses-pack", STORED)], { bad: NONE });
    assert.ok(!("refused" in choice), JSON.stringify(choice));
    const sevenZip: PackedEntry = { ...entry("trusted-pack", STORED), name: `NES.7z/${STORED}` };
    assert.ok("refused" in choosePackMember(CATALOGUE, PART, [sevenZip], { bad: NONE }));
  });

  it("chooses, of two packs with conflicting members, the first that passes every rule", () => {
    const entries = [
      entry("someone-elses-pack", STORED, { crc32: "0badf00d" }),
      entry("trusted-pack", "Backgammon (USA).nes"),
      entry("trusted-pack", `Bad/${ROM_NAME}`),
      entry("trusted-pack-b", `Good/${ROM_NAME}`),
    ];
    const choice = choosePackMember(CATALOGUE, PART, entries, { bad: new Set([`trusted-pack/${ZIP}/Bad/${ROM_NAME}`]) });
    assert.ok(!("refused" in choice), JSON.stringify(choice));
    assert.equal(choice.entry.identifier, "trusted-pack-b");
    assert.equal(choice.member, `Good/${ROM_NAME}`);
  });

  it("serves nothing early when the catalogue lacks a CRC-32, a size or a SHA-1", () => {
    const one = [entry("trusted-pack", STORED)];
    assert.ok("refused" in choosePackMember(CATALOGUE, { ...PART, crc32: "" }, one, { bad: NONE }));
    assert.ok("refused" in choosePackMember(CATALOGUE, { ...PART, size: null }, one, { bad: NONE }));
    assert.ok("refused" in choosePackMember(CATALOGUE, { ...PART, sha1: "" }, one, { bad: NONE }));
  });

  it("refuses an executable name, and a member larger than Ether checks inside an open", () => {
    const dos = { title: "Backgammon (1990)", platformSlug: "dos" };
    const exe = { ...PART, rom: "BACKGAM.EXE" };
    assert.ok("refused" in choosePackMember(dos, exe, [entry("trusted-pack", "Backgammon (1990)/BACKGAM.EXE")], { bad: NONE }));
    const big = { ...PART, size: EARLY_PACK_MAX_BYTES + 1 };
    assert.ok("refused" in choosePackMember(CATALOGUE, big, [entry("trusted-pack", STORED, { size: big.size })], { bad: NONE }));
  });

  it("serves a set only when every file is held, never some of them", () => {
    const one = partOf(utf8Encode("side one"), "Backgammon (Europe) (Disk 1).nes");
    const two = partOf(utf8Encode("side two"), "Backgammon (Europe) (Disk 2).nes");
    const entriesOf = (good: boolean) => (part: { rom: string; crc32: string; size: number | null }) =>
      part === two && !good ? [entry("trusted-pack", part.rom, { crc32: "0badf00d", size: part.size! })] : [entry("trusted-pack", part.rom, { crc32: part.crc32, size: part.size! })];
    const facts = () => ({ bad: NONE });
    const bothDiscs = { title: "Backgammon (Europe) (Disk 1)", platformSlug: SLUG };
    const fine = choosePackSet(bothDiscs, [one], entriesOf(true), facts);
    assert.ok(Array.isArray(fine));
    const partial = choosePackSet(bothDiscs, [one, two], entriesOf(false), facts);
    assert.ok(!Array.isArray(partial) && "refused" in partial, "one bad part refuses the set");
  });

  it("declares the catalogue's SHA-1, CRC-32 and size on a container that names the exact member", () => {
    const choice = choosePackMember(CATALOGUE, PART, [entry("trusted-pack", STORED)], { bad: NONE });
    assert.ok(!("refused" in choice));
    const source = earlyPackSource(PART, choice, "application/octet-stream");
    assert.equal(source.pattern, "container");
    assert.equal(source.container?.member, STORED);
    assert.equal(source.container?.volumes[0]?.url, `https://archive.org/download/trusted-pack/${ZIP}`);
    assert.deepEqual(source.sha1s, [PART.sha1]);
    assert.deepEqual(source.crc32s, [PART.crc32.padStart(8, "0")]);
    assert.equal(source.size, PART.size);
    assert.equal(refusedAsExecutable(source), false);
  });
});

// ---------------------------------------------------------------------------------------------------
// Through a play, against a built index

/**
 * A fake archive.org: each set one pack ZIP, listed with the CRC-32s its directory claims. A set named in
 * `games` holds that one per-game ZIP instead, which lists nothing to open.
 */
function source(packs: Record<string, PackMember[]>, games: Record<string, string> = {}): SetSource {
  return {
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      return [...Object.keys(packs), ...Object.keys(games)].map((identifier) => ({ identifier, publicDate: "2024-01-01", filesCount: 1 }));
    },
    async files(identifier: string) {
      return [{ name: games[identifier] ?? ZIP, size: 1_000 }];
    },
    async members(identifier: string) {
      return packs[identifier] ?? [];
    },
  };
}

async function build(host: MemoryHost, packs: Record<string, PackMember[]>, trusted: readonly string[], games: Record<string, string> = {}): Promise<void> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const index = { at: Date.now(), sets: trusted.map((id) => ({ slug: SLUG, host: "archive_org", id, label: id, page: "Nintendo/nes" })), unreadable: [] };
  await host.kv.put(RROMS_POINTER_KEY, await blobs.put("rroms-index.json", utf8Encode(JSON.stringify(index))));
  for (let call = 0; call < 6; call += 1) {
    const step = await advanceSetIndex(host, SLUG, { provider: source(packs, games), blobs, label: "NES", deadlineAt: Number.POSITIVE_INFINITY });
    if (step.state === "complete") return;
  }
  throw new Error("the build did not finish");
}

const zipUrl = (identifier: string) => `https://archive.org/download/${identifier}/${ZIP}`;

async function play(host: MemoryHost, part: typeof PART, now = new Date()): Promise<ResolveResponse> {
  return await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), { title: TITLE, parts: [part], platformSlug: SLUG }, { budgetMs: 5_000, now: () => now });
}

const NOTHING = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;

/**
 * Bytes of `like`'s length whose CRC-32 is `like`'s and whose SHA-1 is not: the last four bytes chosen so
 * (CRC-32 is affine, so four bytes reach any value). The one thing a directory's CRC-32 cannot tell apart.
 */
function crcCollision(like: Uint8Array): Uint8Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const top = new Map<number, number>();
  for (let n = 0; n < 256; n += 1) top.set(table[n]! >>> 24, n);
  const forged = like.slice();
  forged[0] = forged[0]! ^ 0xff;
  let reg = 0xffffffff;
  for (let i = 0; i < forged.length - 4; i += 1) reg = table[(reg ^ forged[i]!) & 0xff]! ^ (reg >>> 8);
  let back = (Number.parseInt(crc32(like), 16) ^ 0xffffffff) >>> 0;
  const indices: number[] = [];
  for (let k = 3; k >= 0; k -= 1) {
    const index = top.get(back >>> 24)!;
    indices[k] = index;
    back = ((back ^ table[index]!) << 8) >>> 0;
  }
  for (let k = 0; k < 4; k += 1) {
    forged[forged.length - 4 + k] = (reg ^ indices[k]!) & 0xff;
    reg = table[indices[k]!]! ^ (reg >>> 8);
  }
  return forged;
}

describe("a play of a game a trusted pack holds", () => {
  it("is answered at once out of the pack, with nothing fetched", async () => {
    const host = new MemoryHost({ network: { [zipUrl("trusted-pack")]: { bytes: zipBuild([{ name: STORED, data: ROM }]) } } });
    await build(host, { "trusted-pack": [{ name: STORED, size: PART.size, crc32: PART.crc32 }] }, ["trusted-pack"]);
    const before = host.requests.length;
    const answer = await play(host, PART);
    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.id, `pack:${PART.sha1}`);
    assert.equal(answer.sources[0]?.container?.member, STORED);
    assert.equal(host.requests.length, before, "the play itself fetched nothing");
  });

  it("is answered at once from a pack r-Roms does not name", async () => {
    const host = new MemoryHost({ network: { [zipUrl("someone-elses-pack")]: { bytes: zipBuild([{ name: STORED, data: ROM }]) } } });
    await build(host, { "someone-elses-pack": [{ name: STORED, size: PART.size, crc32: PART.crc32 }] }, []);
    const answer = await play(host, PART);
    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.id, `pack:${PART.sha1}`);
    assert.match(answer.sources[0]?.container?.volumes[0]?.url ?? "", /\/someone-elses-pack\//);
  });

  it("is still pending for the job when the member's name is not the game's", async () => {
    const renamed = "Backgammon (USA)/Backgammon (USA).nes";
    const host = new MemoryHost({ network: { [zipUrl("someone-elses-pack")]: { bytes: zipBuild([{ name: renamed, data: ROM }]) } } });
    await build(host, { "someone-elses-pack": [{ name: renamed, size: PART.size, crc32: PART.crc32 }] }, []);
    const answer = await play(host, PART);
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.pending !== undefined, answer.reasons.join(" | "));
  });

  it("offers nothing from a member listed in an evicted index", async () => {
    const rom = utf8Encode("Backgammon, the copy whose index the cache let go");
    const part = partOf(rom);
    const host = new MemoryHost({ network: { [zipUrl("trusted-pack")]: { bytes: zipBuild([{ name: STORED, data: rom }]) } } });
    await build(host, { "trusted-pack": [{ name: STORED, size: part.size, crc32: part.crc32 }] }, ["trusted-pack"]);
    const packed = await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).lookupPackedAll(SLUG, part.crc32, part.size, new BlobStore(host, LIBRARY_KEY));
    assert.equal(packed.length, 1, "indexed before the eviction");
    const pointer = await host.kv.get(RROMS_POINTER_KEY);
    host.evict((ref) => ref === pointer);
    const answer = await play(host, part);
    assert.ok(!answer.sources.some((each) => each.id.startsWith("pack:")), JSON.stringify(answer));
  });

  it("declares what makes Ether refuse a member with the directory's CRC-32 and size but another SHA-1", async () => {
    const forged = crcCollision(ROM);
    const host = new MemoryHost({ network: { [zipUrl("someone-elses-pack")]: { bytes: zipBuild([{ name: STORED, data: forged }]) } } });
    await build(host, { "someone-elses-pack": [{ name: STORED, size: PART.size, crc32: PART.crc32 }] }, []);
    const answer = await play(host, PART);
    const source = answer.sources[0];
    assert.equal(source?.id, `pack:${PART.sha1}`, "offered: the directory cannot tell the two apart");
    // Ether's rule on a container member (`checkMemberSize`, then `applyDigests` before serving): the size,
    // then every declared kind must match the bytes read.
    const etherServes = (bytes: Uint8Array): boolean =>
      bytes.length === source!.size && (source!.sha1s ?? []).includes(sha1Hex(bytes)) && (source!.crc32s ?? []).includes(crc32(bytes).padStart(8, "0"));
    assert.equal(etherServes(forged), false, "the pack's actual member is refused");
    assert.equal(etherServes(ROM), true, "the catalogue's file would pass");
    assert.ok((source!.sha1s ?? []).length > 0 && source!.size === PART.size, "never offered without a SHA-1 and a size declared");
  });

  it("never offers again a member the job found not to be the file, and falls back to the next copy", async () => {
    const forged = crcCollision(ROM);
    assert.equal(crc32(forged), PART.crc32, "the same CRC-32");
    assert.equal(forged.length, ROM.length, "and size");
    assert.notEqual(sha1Hex(forged), PART.sha1, "but another file");
    const GAME_ZIP = "Backgammon (Europe).zip";
    const host = new MemoryHost({
      network: {
        [zipUrl("trusted-pack")]: { bytes: zipBuild([{ name: STORED, data: forged }]) },
        [`https://archive.org/download/per-game-set/${encodeURIComponent(GAME_ZIP)}`]: { bytes: zipBuild([{ name: ROM_NAME, data: ROM }]) },
      },
    });
    await build(host, { "trusted-pack": [{ name: STORED, size: PART.size, crc32: PART.crc32 }] }, ["trusted-pack"], { "per-game-set": GAME_ZIP });

    const first = await play(host, PART);
    assert.equal(first.sources[0]?.id, `pack:${PART.sha1}`, first.reasons.join(" | "));
    assert.match(first.sources[0]?.container?.volumes[0]?.url ?? "", /\/trusted-pack\//, "offered on its directory's evidence");

    // Ether refuses it (its SHA-1 is not the catalogue's); the play asks again, and the job reads the
    // member, finds it is not the file, and verifies the per-game set's copy instead.
    const job = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), NOTHING, { title: TITLE, parts: [PART], platformSlug: SLUG });
    assert.match(job.sources[0]?.id ?? "", /^verified:/, job.reasons.join(" | "));
    assert.deepEqual([...(await badPackMembers(host.kv, PART.sha1))], [`trusted-pack/${ZIP}/${STORED}`], "remembered for good");

    // Long after any hold, with the verified copy gone, the member is never offered again.
    await host.kv.delete(verifiedKey(PART.sha1));
    const later = await play(host, PART, new Date(Date.now() + 30 * 24 * 3_600_000));
    assert.ok(!later.sources.some((each) => each.id.startsWith("pack:")), JSON.stringify(later));
    const again = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), NOTHING, { title: TITLE, parts: [PART], platformSlug: SLUG });
    assert.match(again.sources[0]?.id ?? "", /^verified:/, "nor read by the job again, which serves the other copy");
  });
});
