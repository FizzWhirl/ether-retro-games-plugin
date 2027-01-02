// A trusted set's copy (ADR-0049): a set r-Roms names is served on a confident name match, without the
// catalogue's checksum. Measured case: every GameCube set archive.org holds is RVZ, so a game's
// `(USA).zip` holds `(USA).rvz` while the catalogue lists `(USA, Canada).iso` by its ISO SHA-1.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { downloadUrl } from "../src/providers/archiveorg.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, sha1, zipBuild } from "../src/testing/digest.ts";
import { bodyOf } from "./body.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer, DIGEST_BUCKETS, LOOKUP_BUCKETS, archiveUrl, clearParsedBuckets } from "../src/providers/collections.ts";
import { answerFromLocal, prepare } from "../src/intake/resolve.ts";
import { QUICKER_TRUSTED_RATIO } from "../src/intake/listed-decision.ts";
import { decideCopy, decisionFor, listedArchives, listedCopySource, prepareListedCopy } from "../src/intake/listed-copy.ts";
import { QUICKER_SOURCE } from "../src/sources/ticket-scope.ts";
import { SHARDS, knownAbsent, noteAbsent } from "../src/sources/remote-streams.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import type { Game } from "../src/catalogue.ts";
import { sameTier } from "../src/intake/play.ts";
import { confidentArchive, confidentMatch, rememberTrusted, trustedArchive, trustedMatch } from "../src/sources/trusted.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { rommClient, type ResolveAnswer } from "../src/testing/romm-client.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { XISO_RETRY_MS, checkIndexedXisos } from "../src/intake/xiso-checks.ts";
import { noteRestriction } from "../src/sources/restricted.ts";

const WIND_WAKER = { title: "Legend of Zelda, The - The Wind Waker (USA)", rom: "Legend of Zelda, The - The Wind Waker (USA, Canada).iso", platformSlug: "ngc" };

describe("a confident match", () => {
  it("takes another name for the same release, in a format the platform plays", () => {
    assert.equal(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA).rvz"), null);
    assert.equal(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA, Canada).iso"), null);
    assert.equal(confidentArchive(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA).zip"), null);
  });

  it("takes an NKit image of the release, which Dolphin boots, and still compares its region", () => {
    assert.equal(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA).nkit.iso"), null);
    assert.equal(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA).nkit.rvz"), null);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (Europe).nkit.rvz") ?? "", /Europe/);
    const wii = { title: "Xenoblade Chronicles (Europe)", rom: "Xenoblade Chronicles (Europe) (En,Fr,De,Es,It).iso", platformSlug: "wii" };
    assert.equal(confidentMatch(wii, "Xenoblade Chronicles (Europe) (En,Fr,De,Es,It).nkit.iso"), null);
  });

  it("takes a 3DS game as a .cxi, which Azahar plays (#46)", () => {
    const game = { title: "Pilotwings Resort", rom: "Pilotwings Resort (USA).3ds", platformSlug: "3ds" };
    assert.equal(confidentMatch(game, "Pilotwings Resort (USA).cxi"), null);
  });

  it("refuses another region, revision, disc, title or kind of release", () => {
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (Korea).rvz") ?? "", /Korea/);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (Europe) (En,Fr,De,Es,It).rvz") ?? "", /Europe/);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA) (Rev 1).rvz") ?? "", /Rev 1/i);
    assert.notEqual(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA) (Beta).rvz"), null, "a beta is another release");
    assert.notEqual(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA) (Demo).rvz"), null);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - Twilight Princess (USA).rvz") ?? "", /not the same title/);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker.rvz") ?? "", /names no region/);
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker (USA).nfo") ?? "", /does not play/);
    const discOne = { title: "Tales of Symphonia (USA) (Disc 1)", rom: "Tales of Symphonia (USA) (Disc 1).iso", platformSlug: "ngc" };
    assert.match(confidentMatch(discOne, "Tales of Symphonia (USA) (Disc 2).rvz") ?? "", /another disc/);
    assert.equal(confidentMatch(discOne, "Tales of Symphonia (USA) (Disc 1).rvz"), null);
  });

  it("narrows by a region the wider rule reads only when both names give one", () => {
    // Measured on the test instance's set indexes: reading `(Scandinavia)` and `(Latin America)` as
    // regions refused these copies, held before, as naming no region.
    const buzz = { title: "Buzz! The Hollywood Quiz", rom: "Buzz! The Hollywood Quiz (Scandinavia) (Sv,No,Da).iso", platformSlug: "ps2" };
    assert.equal(confidentArchive(buzz, "Buzz! The Hollywood Quiz.7z"), null);
    const fatalFrame = { title: "Fatal Frame", rom: "Fatal Frame (Latin America).iso", platformSlug: "xbox" };
    assert.equal(confidentArchive(fatalFrame, "Fatal Frame [!].7z"), null);
    assert.match(confidentArchive(fatalFrame, "Fatal Frame (USA).7z") ?? "", /USA/, "both name one, and they differ");
    // A main region still refuses a copy naming none, and a copy naming one where the catalogue names none.
    assert.match(confidentMatch(WIND_WAKER, "Legend of Zelda, The - The Wind Waker.rvz") ?? "", /names no region/);
    const plain = { title: "Thaurus", rom: "Thaurus.adf", platformSlug: "amiga" };
    assert.match(confidentMatch(plain, "Thaurus (Europe).adf") ?? "", /Europe/);
  });

  it("refuses a known-bad, hacked or translated copy of the release, which is served unchecked", () => {
    const smb = { title: "Super Mario Bros. (World)", rom: "Super Mario Bros. (World).nes", platformSlug: "nes" };
    assert.match(confidentMatch(smb, "Super Mario Bros. (World) [b].nes") ?? "", /bad dump/);
    assert.match(confidentMatch(smb, "Super Mario Bros. (World) [h1].nes") ?? "", /hack/);
    assert.match(confidentMatch(smb, "Super Mario Bros. (World) [T+Fre].nes") ?? "", /translation/);
    assert.equal(confidentMatch(smb, "Super Mario Bros. (World) [!].nes"), null, "a verified copy is the release");
    const translated = { title: "Mother (Japan) [T+Eng]", rom: "Mother (Japan) [T+Eng].nes", platformSlug: "nes" };
    assert.equal(confidentMatch(translated, "Mother (Japan) [T+Eng].nes"), null, "a translation listed as such is its own copy");
  });

  it("takes a name without the language list No-Intro has since added, and refuses another list", () => {
    // NES Galaxian had no source: its set holds `Galaxian (Japan).zip`, No-Intro now names it `(En)`.
    const galaxian = { title: "Galaxian (Japan) (En)", rom: "Galaxian (Japan) (En).nes", platformSlug: "nes" };
    assert.equal(confidentArchive(galaxian, "Galaxian (Japan).zip"), null);
    assert.equal(confidentArchive({ ...galaxian, title: "Galaxian (Japan) (En) (Rev 1)" }, "Galaxian (Japan) (Rev 1).zip"), null);
    assert.equal(confidentArchive({ ...galaxian, title: "Galaxian (Japan) (En) (Rev 1)" }, "Galaxian (Japan).zip") === null, false);
    const desert = { title: "Desert Strike (Europe) (En,Fr,De,Es)", rom: "Desert Strike (Europe) (En,Fr,De,Es).gg", platformSlug: "gamegear" };
    assert.match(confidentArchive(desert, "Desert Strike (Europe) (Fr,De).zip") ?? "", /Fr, De, not En/);
  });

  it("refuses the untranslated release for a fan translation (#57)", () => {
    const translated = { title: "Mother (Japan) [T-En by Someone v1.0]", rom: "Mother (Japan) [T-En by Someone v1.0].nes", platformSlug: "nes" };
    assert.notEqual(confidentMatch(translated, "Mother (Japan).nes"), null);
    assert.notEqual(confidentArchive(translated, "Mother (Japan).zip"), null);
  });
});

describe("a TOSEC name against a catalogue of another convention", () => {
  // libretro's ZX Spectrum DAT names a game `Title (Publisher)` and its tape `Title.tzx`; TOSEC names the
  // same tape `Title (Year)(Publisher)`. Read whole, the year and publisher made every TOSEC copy another title.
  const tenthFrame = { title: "10th Frame (US Gold Ltd)", rom: "10th Frame.tzx", platformSlug: "zxs" };

  it("takes the same title from the same publisher, however each spells it", () => {
    assert.equal(confidentArchive(tenthFrame, "10th Frame (1986)(U.S. Gold).zip"), null);
    assert.equal(confidentMatch(tenthFrame, "10th Frame (1986)(U.S. Gold)[a].tzx"), null);
    const day = { title: "1985 - The Day After (Mastertronic Ltd)", rom: "1985.tzx", platformSlug: "zxs" };
    assert.equal(confidentArchive(day, "1985 - The Day After (1985)(Mastertronic).zip"), null);
    assert.equal(confidentArchive({ title: "Robocop (Ocean Software Ltd)", rom: "Robocop.tzx", platformSlug: "zxs" }, "Robocop (1988)(Ocean - Imagine).zip"), null);
  });

  it("refuses another publisher's game of the same title", () => {
    const ccs = { title: "180 (CCS)", rom: "180 (CCS).tzx", platformSlug: "zxs" };
    assert.match(confidentArchive(ccs, "180 (1983)(Mikro-Gen).zip") ?? "", /Mikro-Gen/);
    assert.match(confidentArchive({ title: "1984 (Incentive Software Ltd)", rom: "1984.tzx", platformSlug: "zxs" }, "1984 (1983)(Other Games).zip") ?? "", /Other Games/);
  });

  it("judges a re-release's tape by the publisher its own file names", () => {
    const currys = { title: "1994 - Ten Years After (Visions Software Factory Ltd)", rom: "1994 - Ten Years After (Currys).tzx", platformSlug: "zxs" };
    assert.equal(confidentArchive(currys, "1994 - Ten Years After (1983)(Currys)[re-release].zip"), null);
    assert.match(confidentArchive(currys, "1994 - Ten Years After (1983)(Visions Software Factory).zip") ?? "", /Visions/);
  });

  it("still refuses a cracked or trained copy, and a region the catalogue does not name", () => {
    assert.match(confidentMatch(tenthFrame, "10th Frame (1986)(U.S. Gold)[cr Someone].tzx") ?? "", /crack/);
    assert.match(confidentMatch(tenthFrame, "10th Frame (1986)(U.S. Gold)(US).tzx") ?? "", /USA/);
  });

  it("takes a No-Intro game's TOSEC copy only with its region", () => {
    const tetris = { title: "Tetris (USA)", rom: "Tetris (USA).nes", platformSlug: "nes" };
    assert.equal(confidentMatch(tetris, "Tetris (1989)(Nintendo)(US).nes"), null);
    assert.match(confidentMatch(tetris, "Tetris (1989)(Nintendo).nes") ?? "", /names no region/);
    assert.match(confidentMatch(tetris, "Tetris v1.1 (1989)(Nintendo)(US).nes") ?? "", /v1\.1/);
    // TOSEC's country codes are its regions: MSX's `(Japan)` cart is TOSEC's `(JP)`, and `(EU)` is another release.
    const bomber = { title: "Bomber Man Special (Japan)", rom: "bomber man special (japan).rom", platformSlug: "msx" };
    assert.equal(confidentArchive(bomber, "Bomber Man Special (1986)(Hudson Soft)(JP).zip"), null);
    assert.match(confidentArchive(bomber, "Bomber Man Special (1986)(Hudson Soft)(EU).zip") ?? "", /Europe/);
    assert.match(confidentArchive(bomber, "Bomber Man Special (1986)(Hudson Soft)(JP-EU).zip") ?? "", /Europe/);
  });

  it("leaves a TOSEC-named catalogue comparing whole names, year and publisher included", () => {
    const pirate = { title: "Pirate Treasure (Alpha)", rom: "Pirate Treasure (1986)(Alpha Software).d64", platformSlug: "c64" };
    assert.equal(confidentMatch(pirate, "Pirate Treasure (1986)(Alpha Software).d64"), null);
    assert.match(confidentMatch(pirate, "Pirate Treasure (1987)(Kixx).d64") ?? "", /not the same title/);
  });
});

describe("a trusted set's copy", () => {
  const RVZ = utf8Encode("RVZ\u0001 a compressed image that is not the catalogue's ISO");
  const ARCHIVE = { identifier: "GameCube-Redump-Set", name: "Legend of Zelda, The - The Wind Waker (USA).zip" };
  const PART = { rom: WIND_WAKER.rom, sha1: "6b5f06c10d50ebb4099cded88217eb71e5bfbb4a", crc32: "ad21c2ba", size: 1_459_978_240 };
  const REQUEST = { title: WIND_WAKER.title, parts: [PART], platformSlug: "ngc" };

  async function setup(trusted: boolean, proven?: { size: number }, limits?: { archiveMemberBytes: number }) {
    const zip = zipBuild([{ name: "Legend of Zelda, The - The Wind Waker (USA).rvz", data: RVZ }]);
    const url = archiveUrl({ ...ARCHIVE, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const host = new MemoryHost({ network: { [url]: { bytes: zip } }, ...(limits === undefined ? {} : { limits }) });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    // The index's sizes are what is compared: a trusted RVZ zip well under the proven ISO.
    const archiveSize = proven === undefined ? zip.length : Math.floor(proven.size / 3);
    await indexSets(host, "ngc", [
      { identifier: ARCHIVE.identifier, files: [{ name: ARCHIVE.name, size: archiveSize }] },
      ...(proven === undefined ? [] : [{ identifier: "loose-isos", files: [{ name: WIND_WAKER.rom, size: proven.size, sha1: PART.sha1 }] }]),
    ]);
    if (trusted) await trustSets(host, [{ slug: "ngc", id: ARCHIVE.identifier }]);
    return { host, blobs, zip };
  }

  it("is not refused for the catalogue's size: its file may be a smaller format (ADR-0065)", async () => {
    // The catalogue's ISO is 1.36 GiB and a file out of an archive may be 1 GiB here. The trusted
    // copy is an RVZ far smaller than that, so only a copy that must be the ISO itself is refused.
    const limits = { archiveMemberBytes: 1024 ** 3 };
    const trusted = await setup(true, undefined, limits);
    const job = await prepare(trusted.host, trusted.blobs, [], REQUEST, {});
    assert.ok(job.sources[0], JSON.stringify(job.reasons));

    const untrusted = await setup(false, undefined, limits);
    const refused = await prepare(untrusted.host, untrusted.blobs, [], REQUEST, {});
    assert.equal(refused.sources.length, 0);
    assert.match(refused.reasons.join(" | "), /holds a file of 1\.36 GiB, more than a job may take out of an archive \(1\.00 GiB/);
  });

  it("serves the whole archive when its file is another format, so the client unpacks the real name", async () => {
    const { host, blobs, zip } = await setup(true);
    const job = await prepare(host, blobs, [], REQUEST, {});
    const source = job.sources[0];
    assert.ok(source, JSON.stringify(job.reasons));
    assert.equal(source.mime, "application/zip");
    assert.equal(source.size, zip.length);
    assert.equal(source.sha1s, undefined, "no checksum declared: Ether would refuse the right copy");
    assert.match(source.label ?? "", /trusted (?:r-Roms )?set/);
    const play = await answerFromLocal(host, blobs, REQUEST, { budgetMs: 5_000 });
    assert.equal(play.sources[0]?.blobRef, source.blobRef, "the next play answers from what the job chose");
  });

  it("is chosen over a much larger checksum-proven file on the same host, the quicker load (ADR-0050)", async () => {
    // Restored by ADR-0070, which supersedes ADR-0069. ADR-0069 had this test expect the proven ISO,
    // because the listing named the ISO. The owner kept ADR-0050's choice instead and changed the
    // listing: a game whose trusted archive is the quicker load is now listed as that archive
    // ("the listing names what is served", below). Run with streams on, so the quicker choice in
    // `streamFromDigest` is what passes the proven ISO by.
    const { host, blobs } = await setup(true, { size: 512 * 1024 * 1024 });
    const proven = await new CollectionIndexer(host.kv, { blobs }).lookupDigest("ngc", PART.sha1, blobs);
    assert.equal(proven?.identifier, "loose-isos", "the index holds the proven ISO by its checksum");
    const job = await prepare(host, blobs, [], REQUEST, { streams: true });
    assert.match(job.sources[0]?.label ?? "", /trusted (?:r-Roms )?set/, JSON.stringify(job.reasons));
    assert.equal(host.cached.some((request) => request.url.includes("loose-isos")), false, "the 1 GB ISO is never downloaded");
  });

  it("is listed whole only as a ZIP: a trusted 7z is not, since Grout would keep it packed", async () => {
    const host = new MemoryHost();
    await indexSets(host, "ngc", [{ identifier: ARCHIVE.identifier, files: [{ name: ARCHIVE.name.replace(/\.zip$/, ".7z"), size: 100 }] }]);
    await trustSets(host, [{ slug: "ngc", id: ARCHIVE.identifier }]);
    assert.equal((await decideCopy(host, { platformSlug: "ngc", title: WIND_WAKER.title, part: PART })).kind, "unproven");
  });

  it("is not served from a set r-Roms does not name", async () => {
    const { host, blobs } = await setup(false);
    const job = await prepare(host, blobs, [], REQUEST, {});
    assert.equal(job.sources.length, 0);
  });

  it("is chosen when an untrusted set holds an archive of the same name, as smaller or the same size", async () => {
    // Measured 2026-12-18 on PlayStation 2: the name lookup weighs names and sizes, not trust, and chose
    // an untrusted set's archive for 8,657 games a trusted Redump set holds under the same name.
    for (const size of [100, 101]) {
      const host = new MemoryHost();
      await indexSets(host, "ngc", [
        { identifier: "an-untrusted-set", files: [{ name: ARCHIVE.name, size: 100 }] },
        { identifier: ARCHIVE.identifier, files: [{ name: ARCHIVE.name, size }] },
      ]);
      await trustSets(host, [{ slug: "ngc", id: ARCHIVE.identifier }]);
      const decided = await decideCopy(host, { platformSlug: "ngc", title: WIND_WAKER.title, part: PART });
      assert.equal(decided.kind, "quicker", `trusted at ${size}`);
      assert.equal(decided.kind === "quicker" ? decided.archive.identifier : "", ARCHIVE.identifier, `trusted at ${size}`);
    }
  });
});

describe("a trusted TOSEC copy of a game named another way waits for its checksum", () => {
  // TOSEC and No-Intro dumps of one game can differ, so a TOSEC-named copy matched to a No-Intro game by
  // title and region is a source (holdings, 1G1R, the job), but served only once its checksum is the
  // catalogue's (ADR-0049, amended 2026-12-20). Each convention against its own is served as before.
  const DUMP = utf8Encode("the catalogue's dump of the cartridge ".repeat(20));
  const OTHER = utf8Encode("another dump of the same cartridge ".repeat(20));
  const SET = "an-r-roms-set";
  const NO_INTRO = { title: "Tetris (USA)", rom: "Tetris (USA).nes", platformSlug: "nes" };
  const TOSEC = { title: "Pirate Treasure (Alpha)", rom: "Pirate Treasure (1986)(Alpha Software).d64", platformSlug: "c64" };

  async function setup(game: { title: string; rom: string; platformSlug: string }, archive: string, member: string, data: Uint8Array) {
    const zip = zipBuild([{ name: member, data }]);
    const url = archiveUrl({ identifier: SET, name: archive, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
    await indexSets(host, game.platformSlug, [{ identifier: SET, files: [{ name: archive, size: zip.length }] }]);
    await trustSets(host, [{ slug: game.platformSlug, id: SET }]);
    const part = { rom: game.rom, sha1: sha1(DUMP), crc32: crc32(DUMP), size: DUMP.length };
    return { host, blobs: new BlobStore(host, LIBRARY_KEY), request: { title: game.title, parts: [part], platformSlug: game.platformSlug } };
  }

  beforeEach(() => mock.method(console, "log", () => undefined));
  afterEach(() => mock.restoreAll());

  it("is the same game by name, but not one served unchecked", () => {
    const tosec = "Tetris (1989)(Nintendo)(US).nes";
    assert.equal(confidentMatch(NO_INTRO, tosec), null, "a source by name");
    assert.match(trustedMatch(NO_INTRO, tosec) ?? "", /TOSEC/);
    assert.match(trustedArchive(NO_INTRO, "Tetris (1989)(Nintendo)(US).zip") ?? "", /TOSEC/);
    assert.equal(trustedMatch(NO_INTRO, "Tetris (USA).nes"), null);
    assert.equal(trustedMatch(TOSEC, "Pirate Treasure (1986)(Alpha Software).d64"), null);
    // A refusal of the name itself reads as it did.
    assert.match(trustedMatch(NO_INTRO, "Tetris (1989)(Nintendo).nes") ?? "", /names no region/);
  });

  it("a TOSEC copy of a No-Intro game: pending for a play, then served by the job only on its checksum", async () => {
    const archive = "Tetris (1989)(Nintendo)(US).zip";
    const member = "Tetris (1989)(Nintendo)(US).nes";
    const right = await setup(NO_INTRO, archive, member, DUMP);
    // A play either waits for the job or streams the member with the catalogue's checksum for Ether to check.
    const play = await answerFromLocal(right.host, right.blobs, right.request, { budgetMs: 5_000 });
    assert.ok(play.pending !== undefined || play.sources.length > 0, JSON.stringify(play));
    for (const offered of play.sources) assert.deepEqual(offered.sha1s, [sha1(DUMP)], `${offered.id} declares the checksum Ether checks`);
    const job = await prepare(right.host, right.blobs, [], right.request, {});
    const source = job.sources[0];
    assert.ok(source, JSON.stringify(job.reasons));
    assert.doesNotMatch(source.label ?? "", /trusted/, "verified by its checksum, not trusted by name");
    assert.equal(source.size, DUMP.length);

    const wrong = await setup(NO_INTRO, archive, member, OTHER);
    const refused = await prepare(wrong.host, wrong.blobs, [], wrong.request, {});
    assert.equal(refused.sources.length, 0, JSON.stringify(refused.sources));
  });

  it("a TOSEC copy of a TOSEC-named game is served by name, as before", async () => {
    const name = "Pirate Treasure (1986)(Alpha Software)";
    const { host, blobs, request } = await setup(TOSEC, `${name}.zip`, `${name}.d64`, OTHER);
    const job = await prepare(host, blobs, [], request, {});
    assert.match(job.sources[0]?.label ?? "", /trusted (?:r-Roms )?set/, JSON.stringify(job.reasons));
  });

  it("a No-Intro copy of a No-Intro game is served by name, as before", async () => {
    const { host, blobs, request } = await setup(NO_INTRO, "Tetris (USA).zip", "Tetris (USA).nes", OTHER);
    const job = await prepare(host, blobs, [], request, {});
    assert.match(job.sources[0]?.label ?? "", /trusted (?:r-Roms )?set/, JSON.stringify(job.reasons));
  });

  it("is never listed as the quicker copy in place of the proven file", async () => {
    const part = { rom: NO_INTRO.rom, sha1: sha1(DUMP), crc32: crc32(DUMP), size: 1_000_000 };
    const decided = async (archive: string) => {
      const host = new MemoryHost();
      await indexSets(host, "nes", [
        { identifier: SET, files: [{ name: archive, size: 1_000 }] },
        { identifier: "loose-roms", files: [{ name: NO_INTRO.rom, size: part.size, sha1: part.sha1 }] },
      ]);
      await trustSets(host, [{ slug: "nes", id: SET }]);
      return (await decideCopy(host, { platformSlug: "nes", title: NO_INTRO.title, part })).kind;
    };
    assert.equal(await decided("Tetris (USA).zip"), "quicker", "a No-Intro archive, as before");
    assert.equal(await decided("Tetris (1989)(Nintendo)(US).zip"), "proven");
  });
});

describe("a TOSEC-ISO folder set's archive is judged by its own name", () => {
  // r-Roms' TOSEC-ISO items hold a folder per system (`Saturn/Games/[ISO]/…`), and the index keeps each
  // archive under its path. Read whole, the path was part of the title, so no such archive was ever
  // trusted (ADR-0049, amended 2026-12-20). Its name inside the platform's own folder is what is judged.
  const SATURN_TOSEC = { title: "World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H]", platformSlug: "saturn" };
  const BASE = "World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H]";
  const IN_FOLDER = `Saturn/Games/[ISO]/${BASE}.zip`;
  const tosec = (rom: string) => ({ ...SATURN_TOSEC, rom });
  const REDUMP = { title: "World Series Baseball (USA)", rom: "World Series Baseball (USA) (Track 1).bin", platformSlug: "saturn" };

  it("is trusted against a TOSEC-named game, for every part of the disc", () => {
    for (const rom of [`${BASE}.cue`, `${BASE}.iso`, `${BASE}.wav`]) {
      assert.equal(confidentArchive(tosec(rom), IN_FOLDER), null, rom);
      assert.equal(trustedArchive(tosec(rom), IN_FOLDER), null, rom);
    }
    // The same as the archive without its folder.
    assert.equal(trustedArchive(tosec(`${BASE}.cue`), `${BASE}.zip`), null);
  });

  it("against a Redump-named game counts as a source but waits for its checksum (the TOSEC rule)", () => {
    const named = { title: "World Series Baseball (USA)", rom: "World Series Baseball (USA).cue", platformSlug: "saturn" };
    const archive = "Saturn/Games/[ISO]/World Series Baseball (1995)(Sega)(US).zip";
    assert.equal(confidentArchive(named, archive), null);
    assert.match(trustedArchive(named, archive) ?? "", /TOSEC/);
    assert.notEqual(trustedArchive(REDUMP, archive), null);
  });

  it("is judged only inside the platform's own TOSEC-ISO folder", () => {
    const rom = `${BASE}.cue`;
    // Another system's folder of the same item: never this platform's copy.
    assert.notEqual(trustedArchive(tosec(rom), `Mega-CD & Sega CD/CD/Games/[ISO]/${BASE}.zip`), null);
    // A folder that is not a TOSEC-ISO system folder reads as before.
    assert.notEqual(trustedArchive(tosec(rom), `Sega Saturn/Games/[ISO]/${BASE}.zip`), null);
    assert.notEqual(trustedArchive(tosec(rom), `Saturn-extra/Games/[ISO]/${BASE}.zip`), null);
    // A file inside the folder whose own name is not TOSEC's keeps its path: its folder may be what names it.
    assert.notEqual(trustedArchive(REDUMP, "Saturn/Hacks/World Series Baseball (USA).zip"), null);
  });

  it("is refused for another disc, another release or another game", () => {
    const disc = (n: number) => `Tenchi Muyou! Ryououki FX (1996)(NEC Interchannel)(JP)(Disc ${n} of 2)[FXNIC601]`;
    const game = { title: "Tenchi Muyou! Ryououki FX (Japan)", rom: `${disc(1)}.ccd`, platformSlug: "pc-fx" };
    assert.equal(trustedArchive(game, `PC-FX/Games/[IMG]/${disc(1)}.zip`), null, "the TOSEC rom names the game");
    assert.notEqual(trustedArchive(game, `PC-FX/Games/[IMG]/${disc(2)}.zip`), null, "another disc's archive");
    assert.notEqual(trustedArchive(tosec(`${BASE}.cue`), "Saturn/Games/[ISO]/World Series Baseball v1.003 (1995)(Sega)(JP)[!].zip"), null);
    assert.match(trustedArchive(tosec(`${BASE}.cue`), "Saturn/Games/[ISO]/World Series Baseball II v1.000 (1996)(Sega)(US)[!].zip") ?? "", /not the same title/);
  });

  const PSP_BASE = "Go!Explore (2008)(Sony)(EU)[UCET-00860]";
  const PSP_GAME = { title: PSP_BASE, rom: `${PSP_BASE}.iso`, platformSlug: "psp" };
  const PSP_FOLDER = `PlayStation Portable/Applications/[ISO]/${PSP_BASE}.zip`;
  const SET = "example-tosec-iso-sony";

  it("serves a one-file game by name from the job, and lists it as the trusted archive", async () => {
    const IMAGE = utf8Encode("the set's own image of the disc ".repeat(30));
    const zip = zipBuild([{ name: `${PSP_BASE}.iso`, data: IMAGE }]);
    const url = archiveUrl({ identifier: SET, name: PSP_FOLDER, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
    mock.method(console, "log", () => undefined);
    await indexSets(host, "psp", [{ identifier: SET, files: [{ name: PSP_FOLDER, size: zip.length }] }]);
    await trustSets(host, [{ slug: "psp", id: SET }]);
    // The catalogue's checksum is another dump's: only trust by name can serve it.
    const other = utf8Encode("the catalogue's dump of the disc");
    const part = { rom: PSP_GAME.rom, sha1: sha1(other), crc32: crc32(other), size: IMAGE.length };
    const job = await prepare(host, new BlobStore(host, LIBRARY_KEY), [], { title: PSP_GAME.title, platformSlug: "psp", parts: [part] }, {});
    assert.match(job.sources[0]?.label ?? "", /trusted (?:r-Roms )?set/, JSON.stringify(job.reasons));
    assert.equal((await decideCopy(host, { platformSlug: "psp", title: PSP_GAME.title, part })).kind, "quicker");
    mock.restoreAll();
  });

  it("is never the listed copy of a game named another way", async () => {
    const host = new MemoryHost();
    const part = { rom: "Go! Explore (Europe).iso", sha1: "0".repeat(40), crc32: "00000000", size: 1_000_000 };
    await indexSets(host, "psp", [{ identifier: SET, files: [{ name: "PlayStation Portable/Applications/[ISO]/Go! Explore (2008)(Sony)(EU).zip", size: 1_000 }] }]);
    await trustSets(host, [{ slug: "psp", id: SET }]);
    assert.notEqual((await decideCopy(host, { platformSlug: "psp", title: "Go! Explore (Europe)", part })).kind, "quicker");
  });
});

describe("a trusted set's archive in its system's set folder is judged by its own name", () => {
  // A set may keep its archives under the folder No-Intro and Redump name the system by (`Sega - Saturn/`,
  // even `Sega - Saturn/Sega - Saturn/`), and read whole the path was part of the title, so such a set was
  // never trusted (ADR-0049, amended 2026-12-20). Its name inside the platform's own set folder is judged.
  const REDUMP = (rom: string) => ({ title: "World Series Baseball (USA)", rom, platformSlug: "saturn" });
  const ARCHIVE = "World Series Baseball (USA).zip";

  it("is trusted against a Redump-named game, for every part of the disc", () => {
    for (const folder of ["Sega - Saturn/", "Sega - Saturn/Sega - Saturn/"]) {
      for (const rom of ["World Series Baseball (USA).cue", "World Series Baseball (USA) (Track 1).bin", "World Series Baseball (USA) (Track 2).bin"]) {
        assert.equal(confidentArchive(REDUMP(rom), `${folder}${ARCHIVE}`), null, `${folder} ${rom}`);
        assert.equal(trustedArchive(REDUMP(rom), `${folder}${ARCHIVE}`), null, `${folder} ${rom}`);
      }
    }
  });

  it("is never another system's folder, even one whose name begins the same", () => {
    const rom = "World Series Baseball (USA).cue";
    for (const folder of ["Sega - Dreamcast/", "Sega - Mega-CD & Sega CD/", "Sega - Saturn/Sega - Dreamcast/", "Sega - Dreamcast/Sega - Saturn/"]) {
      assert.notEqual(trustedArchive(REDUMP(rom), `${folder}${ARCHIVE}`), null, folder);
      assert.notEqual(confidentArchive(REDUMP(rom), `${folder}${ARCHIVE}`), null, folder);
    }
    const psp = { title: "Go! Explore (Europe)", rom: "Go! Explore (Europe).iso", platformSlug: "psp" };
    assert.equal(trustedArchive(psp, "Sony - PlayStation Portable/Go! Explore (Europe).zip"), null);
    assert.notEqual(trustedArchive(psp, "Sony - PlayStation/Go! Explore (Europe).zip"), null);
    const psx = { title: "Dead or Alive (USA)", rom: "Dead or Alive (USA).cue", platformSlug: "psx" };
    assert.equal(trustedArchive(psx, "Sony - PlayStation/Dead or Alive (USA).zip"), null);
    assert.notEqual(trustedArchive(psx, "Sony - PlayStation Portable/Dead or Alive (USA).zip"), null);
    assert.notEqual(trustedArchive(psx, "Sony - PlayStation 2/Dead or Alive (USA).zip"), null);
  });

  it("is never a look-alike or unrelated folder, whose words may be what names the file", () => {
    const rom = "World Series Baseball (USA).cue";
    for (const folder of ["Sega - Saturn (Hacks)/", "Sega - Saturn - Translations/", "Not Sega - Saturn/", "sega - saturn/", "Sega Saturn/", "Sega - Saturn/Hacks/", "Hacks/Sega - Saturn/", "roms/", "Saturn/Hacks/"]) {
      assert.notEqual(trustedArchive(REDUMP(rom), `${folder}${ARCHIVE}`), null, folder);
    }
  });

  it("is refused for another disc of the game, part by part", () => {
    const game = { title: "Panzer Dragoon Saga (USA)", rom: "Panzer Dragoon Saga (USA) (Disc 1).cue", platformSlug: "saturn" };
    assert.equal(trustedArchive(game, "Sega - Saturn/Panzer Dragoon Saga (USA) (Disc 1).zip"), null);
    assert.match(trustedArchive(game, "Sega - Saturn/Panzer Dragoon Saga (USA) (Disc 2).zip") ?? "", /another disc/);
  });

  it("keeps the TOSEC rule: a TOSEC copy in the folder of a Redump-named game waits for its checksum", () => {
    const archive = "Sega - Saturn/World Series Baseball (1995)(Sega)(US).zip";
    assert.equal(confidentArchive(REDUMP("World Series Baseball (USA).cue"), archive), null);
    assert.match(trustedArchive(REDUMP("World Series Baseball (USA).cue"), archive) ?? "", /TOSEC/);
  });

  const PSP_SET = "example-psp-redump";
  const PSP_NAME = "Sony - PlayStation Portable/Go! Explore (Europe).zip";

  it("serves a one-file game by name from the job, and lists it as the trusted archive", async () => {
    const IMAGE = utf8Encode("the set's own image of the disc ".repeat(30));
    const zip = zipBuild([{ name: "Go! Explore (Europe).iso", data: IMAGE }]);
    const url = archiveUrl({ identifier: PSP_SET, name: PSP_NAME, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
    mock.method(console, "log", () => undefined);
    await indexSets(host, "psp", [{ identifier: PSP_SET, files: [{ name: PSP_NAME, size: zip.length }] }]);
    await trustSets(host, [{ slug: "psp", id: PSP_SET }]);
    const other = utf8Encode("the catalogue's dump of the disc");
    const part = { rom: "Go! Explore (Europe).iso", sha1: sha1(other), crc32: crc32(other), size: IMAGE.length };
    const job = await prepare(host, new BlobStore(host, LIBRARY_KEY), [], { title: "Go! Explore (Europe)", platformSlug: "psp", parts: [part] }, {});
    assert.match(job.sources[0]?.label ?? "", /trusted (?:r-Roms )?set/, JSON.stringify(job.reasons));
    assert.equal((await decideCopy(host, { platformSlug: "psp", title: "Go! Explore (Europe)", part })).kind, "quicker");
    mock.restoreAll();
  });

  it("is never the listed copy from another system's folder of the same item", async () => {
    const host = new MemoryHost();
    const part = { rom: "Go! Explore (Europe).iso", sha1: "0".repeat(40), crc32: "00000000", size: 1_000_000 };
    await indexSets(host, "psp", [{ identifier: PSP_SET, files: [{ name: "Sony - PlayStation/Go! Explore (Europe).zip", size: 1_000 }] }]);
    await trustSets(host, [{ slug: "psp", id: PSP_SET }]);
    assert.notEqual((await decideCopy(host, { platformSlug: "psp", title: "Go! Explore (Europe)", part })).kind, "quicker");
  });
});

describe("the listing names what is served (#4, ADR-0070)", () => {
  // Measured 2026-12-01: a GameCube game was listed as its 1,459,978,240-byte
  // ISO while a trusted set's 198,714,354-byte zip of an RVZ was served, because it was the quicker load
  // (ADR-0050). Argosy refuses a disc smaller than it was told; Grout saves a one-file game under its
  // `fs_name`. The choice stands; the listing now names the zip, and its download is that zip, whole.
  // These drive the RomM listing and content routes, then the resolve and job routes as Ether does.
  const ISO = utf8Encode("the catalogue's ISO, checksum-proven on archive.org ".repeat(80));
  const RVZ = utf8Encode("RVZ\u0001 the same game in another format");
  const TITLE = "Duel Masters - Nettou! Battle Arena (Japan)";
  const ROM = `${TITLE}.iso`;
  const ZIP_NAME = `${TITLE}.zip`;
  const SET = "example-gamecube-set";
  const PART = { rom: ROM, sha1: sha1(ISO), crc32: crc32(ISO), size: ISO.length };
  const GAME_ID = 4242;
  const GAME = {
    id: GAME_ID,
    platformSlug: "ngc",
    title: TITLE,
    fsName: ROM,
    region: "Japan",
    revision: "",
    parts: [{ romName: ROM, size: ISO.length, crc32: PART.crc32, md5: "", sha1: PART.sha1 }],
  } as Game;
  const body = { item: { title: TITLE, hints: { platformSlug: "ngc", parts: [PART] } }, partIndex: 0 };
  const zipUrlOf = (zip: Uint8Array) => archiveUrl({ identifier: SET, name: ZIP_NAME, size: zip.length } as Parameters<typeof archiveUrl>[0]);

  async function host(member: { name: string; data: Uint8Array }, options: { trusted?: boolean; archiveSize?: number; proven?: boolean } = {}): Promise<{ memory: MemoryHost; zip: Uint8Array }> {
    const zip = zipBuild([member]);
    const proven = options.proven !== false;
    const memory = new MemoryHost({ network: { [zipUrlOf(zip)]: { bytes: zip }, ...(proven ? { [downloadUrl("loose-isos", ROM)]: { bytes: ISO } } : {}) } });
    await indexSets(memory, "ngc", [
      { identifier: SET, files: [{ name: ZIP_NAME, size: options.archiveSize ?? zip.length }] },
      ...(proven ? [{ identifier: "loose-isos", files: [{ name: ROM, size: ISO.length, sha1: PART.sha1 }] }] : []),
    ]);
    if (options.trusted !== false) await trustSets(memory, [{ slug: "ngc", id: SET }]);
    configure({ host: memory, catalogue: new InMemoryCatalogue([GAME]) });
    return { memory, zip };
  }

  /** The set noted as limited to signed-in users, as a `/metadata` read notes it. */
  async function restricted(made: Promise<{ memory: MemoryHost; zip: Uint8Array }>): Promise<{ memory: MemoryHost; zip: Uint8Array }> {
    const ready = await made;
    await noteRestriction(ready.memory.kv, SET, true);
    return ready;
  }

  // A RomM client and Ether around this one game (`src/testing/romm-client.ts`).
  const client = rommClient("ngc");
  const G = { id: GAME_ID, title: TITLE, part: PART };
  const get = client.get;
  const listed = async () => await client.listed(G);
  type Answer = ResolveAnswer;
  const resolve = async (scoped: object): Promise<Answer> => await client.resolve(G, scoped);
  const job = async (scoped: object) => await client.job(G, scoped);
  /** The download a client starts from the listing, through its job when pending. */
  async function downloaded(memory: MemoryHost, name: string): Promise<{ bytes: Uint8Array | null; answer: Answer; status: number }> {
    const got = await client.downloaded(memory, G, name);
    if (got.ran !== undefined) assert.equal(got.ran.done, true, JSON.stringify(got.ran));
    return got;
  }

  beforeEach(() => mock.method(console, "log", () => undefined));
  afterEach(() => mock.restoreAll());

  it("lists a game with a quicker trusted copy as that archive, and its download is exactly those bytes", async () => {
    const { memory, zip } = await host({ name: `${TITLE}.rvz`, data: RVZ });
    assert.ok(zip.length <= ISO.length * QUICKER_TRUSTED_RATIO, "the trusted zip is the quicker load");
    const entry = await listed();
    assert.equal(entry.fs_name, ZIP_NAME);
    assert.equal(entry.fs_name_no_ext, TITLE);
    assert.equal(entry.fs_size_bytes, zip.length);
    assert.equal(entry.size, zip.length);
    assert.equal(entry.has_multiple_files, false);
    assert.equal(entry.files.length, 1);
    assert.equal(entry.files[0].file_name, ZIP_NAME);
    assert.equal(entry.files[0].full_path, `roms/ngc/${ZIP_NAME}`);
    assert.equal(entry.files[0].file_size_bytes, zip.length);
    assert.equal(entry.files[0].sha1_hash, null, "the catalogue's checksum is the ISO's, not the zip's");
    const detail = bodyOf(await get(`/api/roms/${GAME_ID}`)) as Record<string, any>;
    assert.equal(detail.fs_name, ZIP_NAME, "the detail route lists the same");
    assert.equal(detail.fs_size_bytes, zip.length);

    assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(ROM)}`)).status, 404, "the ISO's name is not this listing's download");
    const fileRoute = await get(`/api/roms/${entry.files[0].id}/files/content/${encodeURIComponent(ZIP_NAME)}`);
    assert.equal(fileRoute.status, 302, fileRoute.body as string);
    // The ticket says the size the listing did, so a copy of another size cannot answer it.
    const source = `${QUICKER_SOURCE}:${zip.length}`;
    assert.equal(memory.tickets.slice(-1)[0]?.source, source);

    const got = await downloaded(memory, ZIP_NAME);
    assert.equal(memory.tickets.slice(-1)[0]?.source, source);
    assert.equal(got.answer.sources.length, 1, JSON.stringify(got.answer));
    assert.equal(got.answer.sources[0]!.id, source, "Ether opens only the ticket's source");
    assert.equal(got.answer.sources[0]!.size, entry.fs_size_bytes);
    assert.equal(got.answer.sources[0]!.mime, "application/zip");
    assert.deepEqual(got.bytes, zip, "the whole archive, as listed");
    assert.equal(memory.cached.some((request) => request.url.includes("loose-isos")), false, "the larger proven ISO is never downloaded");
  });

  it("serves the whole archive even when its member is the catalogue's own file, so the bytes match the listing", async () => {
    const { memory, zip } = await host({ name: ROM, data: ISO });
    const entry = await listed();
    assert.equal(entry.fs_name, ZIP_NAME);
    assert.equal(entry.fs_size_bytes, zip.length);
    const got = await downloaded(memory, ZIP_NAME);
    assert.deepEqual(got.bytes, zip, "not the ISO extracted from it");
  });

  it("lists and serves the proven file once the archive is read without the game, and its ticket says so", async () => {
    // Another region's RVZ: the archive's name matched, its member does not.
    const { memory, zip } = await host({ name: "Duel Masters - Nettou! Battle Arena (Korea).rvz", data: RVZ });
    assert.equal((await listed()).fs_name, ZIP_NAME, "listed as the archive before it is read");
    // A client that synced then asks for the archive; the job reads it and finds another game.
    const stale = await downloaded(memory, ZIP_NAME);
    assert.equal(stale.answer.sources.length, 0, JSON.stringify(stale.answer));
    assert.match(stale.answer.reasons?.join(" ") ?? "", /listed as its own file again/);
    assert.equal(await knownAbsent(memory.kv, PART.sha1, zipUrlOf(zip)), true, "noted absent");

    const entry = await listed();
    assert.equal(entry.fs_name, ROM);
    assert.equal(entry.fs_size_bytes, ISO.length);
    assert.equal(entry.files[0].sha1_hash, PART.sha1);
    assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(ZIP_NAME)}`)).status, 404, "the archive's name is gone with it");
    const got = await downloaded(memory, ROM);
    assert.equal(memory.tickets.slice(-1)[0]?.source, undefined, "the game's own ticket");
    for (const source of got.answer.sources) assert.equal(source.size, ISO.length, `${source.id} (${source.label}) is the listed ISO`);
    assert.ok(got.answer.sources.length > 0, JSON.stringify(got.answer));
  });

  /** What the listing says against what its download serves: the same name's bytes, at the listed size. */
  async function agree(memory: MemoryHost): Promise<{ entry: Record<string, any>; got: Awaited<ReturnType<typeof downloaded>> }> {
    const entry = await listed();
    const got = await downloaded(memory, entry.fs_name);
    assert.ok(got.answer.sources.length > 0, JSON.stringify(got.answer));
    for (const source of got.answer.sources) assert.equal(source.size, entry.fs_size_bytes, `${entry.fs_name}: ${source.id} (${source.label}) is the listed size`);
    assert.equal(got.bytes?.length, entry.fs_size_bytes, `${entry.fs_name}: the bytes served are the listed size`);
    return { entry, got };
  }

  it("keeps the archive listed and served after Ether's own player has read it (#4, seen on 0.60.15)", async () => {
    // Seen 2026-12-01 on 0.60.15: the game's own (unscoped) job read the trusted zip, found no member
    // with the ISO's checksum, noted it absent and served it as a trusted copy (`trusted:v1`). The
    // absent note made the listing name the ISO again, while every download of that ISO was answered
    // by the remembered zip: 198,714,354 bytes under a 1,459,978,240-byte listing.
    const { memory, zip } = await host({ name: `${TITLE}.rvz`, data: RVZ });
    const played = await job({});
    assert.equal(played.done, true, JSON.stringify(played));
    const { entry, got } = await agree(memory);
    assert.equal(await knownAbsent(memory.kv, PART.sha1, zipUrlOf(zip)), false, "the archive holds the game: it is not noted absent");
    assert.equal(entry.fs_name, ZIP_NAME);
    assert.deepEqual(got.bytes, zip);
    assert.equal(memory.cached.filter((request) => request.url === zipUrlOf(zip)).length, 1, "the player's copy is the download's: fetched once");
    assert.equal(memory.cached.some((request) => request.url.includes("loose-isos")), false);
  });

  it("does not serve a remembered trusted copy the decision passes by under the proven file's listing", async () => {
    // A trusted copy remembered (`trusted:v1`) while the decision lists the proven ISO: its archive was
    // read and is not this game, or it is no longer the quicker load. The ISO's download was answered
    // by the remembered zip before; it is the ISO now, and so is the game's own resolve.
    const shapes: Array<{ name: string; options?: { archiveSize: number }; absent: boolean }> = [
      { name: "noted absent", absent: true },
      { name: "near tie", options: { archiveSize: Math.ceil(ISO.length * 0.9) }, absent: false },
    ];
    for (const shape of shapes) {
      const { memory, zip } = await host({ name: `${TITLE}.rvz`, data: RVZ }, shape.options);
      const blob = await new BlobStore(memory, LIBRARY_KEY).put(ZIP_NAME, zip);
      await rememberTrusted(memory, PART.sha1, { blob, size: zip.length, name: ZIP_NAME, mime: "application/zip", origin: `${SET}/${ZIP_NAME} (${TITLE}.rvz inside)`, at: new Date().toISOString() });
      if (shape.absent) await noteAbsent(memory.kv, PART.sha1, zipUrlOf(zip));
      const { entry, got } = await agree(memory);
      assert.equal(entry.fs_name, ROM, shape.name);
      assert.deepEqual(got.bytes, ISO, `${shape.name}: the proven ISO, not the remembered zip`);
    }
  });

  it("serves a remembered trusted copy with no proven file only where the listing names its archive (#5)", async () => {
    // Changed by #5. This test expected the remembered zip to answer the game's own resolve whenever
    // there was no proven file, while the listing still named the ISO: the 198 MB zip under a 1.46 GB
    // listing. Now, with r-Roms naming the set, the listing names the zip and the copy answers; with
    // no set r-Roms names, the listing names the ISO and a copy in another format is not served under it.
    for (const trusted of [true, false]) {
      const { memory, zip } = await host({ name: `${TITLE}.rvz`, data: RVZ }, { proven: false, trusted });
      const blob = await new BlobStore(memory, LIBRARY_KEY).put(ZIP_NAME, zip);
      await rememberTrusted(memory, PART.sha1, { blob, size: zip.length, name: ZIP_NAME, mime: "application/zip", origin: `${SET}/${ZIP_NAME} (${TITLE}.rvz inside)`, at: new Date().toISOString() });
      assert.equal((await listed()).fs_name, trusted ? ZIP_NAME : ROM);
      const answer = await resolve({});
      if (trusted) assert.equal(answer.sources[0]?.blobRef, blob, JSON.stringify(answer));
      else assert.equal(answer.sources.some((source) => source.blobRef === blob), false, JSON.stringify(answer));
    }
  });

  it("lists a game with no checksum-proven file as its trusted archive, and its download is exactly those bytes (#5)", async () => {
    // Issue #5: with no proven file, the trusted set's zip was served while the listing named the ISO.
    for (const member of [{ name: `${TITLE}.rvz`, data: RVZ, shape: "another format" }, { name: ROM, data: ISO, shape: "the catalogue's own format" }]) {
      const { memory, zip } = await host(member, { proven: false });
      const entry = await listed();
      assert.equal(entry.fs_name, ZIP_NAME, member.shape);
      assert.equal(entry.fs_size_bytes, zip.length, member.shape);
      assert.equal(entry.files[0].file_name, ZIP_NAME);
      assert.equal(entry.files[0].file_size_bytes, zip.length);
      assert.equal(entry.files[0].sha1_hash, null);
      assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(ROM)}`)).status, 404, `${member.shape}: the ISO's name is not this listing's download`);
      const got = await downloaded(memory, ZIP_NAME);
      assert.equal(memory.tickets.slice(-1)[0]?.source, `${QUICKER_SOURCE}:${zip.length}`);
      assert.equal(got.answer.sources.length, 1, JSON.stringify(got.answer));
      assert.equal(got.answer.sources[0]!.size, entry.fs_size_bytes);
      assert.deepEqual(got.bytes, zip, `${member.shape}: the whole archive, as listed`);
      assert.match(got.answer.reasons?.join(" ") ?? "", /no checksum-proven file/);
    }
  });

  it("lists the trusted ZIP to Grout as a folder set it unpacks, and its download by `fs_name` is the ZIP", async () => {
    // Grout keeps a one-file game's ZIP packed unless `UnzipDownloads` is on, and Dolphin opens no ZIP;
    // a game with `has_multiple_files` it always unpacks (2026-12-18).
    const { memory, zip } = await host({ name: `${TITLE}.rvz`, data: RVZ }, { proven: false });
    const grout = rommClient("ngc", "Go-http-client/1.1");
    const entry = await grout.listed(G);
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.fs_name, TITLE);
    assert.equal(entry.fs_name_no_ext, TITLE);
    assert.equal(entry.fs_size_bytes, zip.length);
    assert.equal(entry.files[0].file_name, ZIP_NAME);
    const got = await grout.downloaded(memory, G, TITLE);
    assert.equal(got.status, 302);
    assert.deepEqual(got.bytes, zip, "the whole archive, which Grout unpacks");
    assert.equal((await listed()).has_multiple_files, false, "Argosy is still listed the one archive");
  });

  it("lists the catalogue's file once the archive is read without the game, and refuses it with the reason (#5)", async () => {
    const { memory, zip } = await host({ name: "Duel Masters - Nettou! Battle Arena (Korea).rvz", data: RVZ }, { proven: false });
    assert.equal((await listed()).fs_name, ZIP_NAME, "listed as the archive before it is read");
    const stale = await downloaded(memory, ZIP_NAME);
    assert.equal(stale.answer.sources.length, 0, JSON.stringify(stale.answer));
    assert.match(stale.answer.reasons?.join(" ") ?? "", /listed as its own file again/);
    assert.equal(await knownAbsent(memory.kv, PART.sha1, zipUrlOf(zip)), true, "noted absent");
    const entry = await listed();
    assert.equal(entry.fs_name, ROM);
    assert.equal(entry.fs_size_bytes, ISO.length);
    // No proven file and no archive holding the game: nothing is served under the ISO's name.
    const answer = await resolve({});
    assert.equal(answer.sources.length, 0, JSON.stringify(answer));
    assert.match(answer.reasons?.join(" ") ?? "", /it was read and is not this game/);
  });

  it("does not serve a trusted archive whole under a listing that names the catalogue's file (#5)", async () => {
    // A cartridge platform is listed as its catalogue's file (its sets' archives hold that file, by
    // checksum, almost always). A trusted zip whose one confident member is another of the platform's
    // formats would be served whole: another name and size than the listing's, so it is not served.
    const CART = utf8Encode("a Mega Drive image in raw form ".repeat(20));
    const title = "Sonic Example (USA)";
    const rom = `${title}.md`;
    const zip = zipBuild([{ name: `${title}.bin`, data: CART }]);
    const url = archiveUrl({ identifier: "genesis-set", name: `${title}.zip`, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const memory = new MemoryHost({ network: { [url]: { bytes: zip } } });
    const blobs = new BlobStore(memory, LIBRARY_KEY);
    await indexSets(memory, "genesis", [{ identifier: "genesis-set", files: [{ name: `${title}.zip`, size: zip.length }] }]);
    await trustSets(memory, [{ slug: "genesis", id: "genesis-set" }]);
    const part = { rom, sha1: "1".repeat(40), crc32: "00000000", size: CART.length + 7 };
    const job = await prepare(memory, blobs, [], { title, parts: [part], platformSlug: "genesis" }, {});
    assert.equal(job.sources.length, 0, JSON.stringify(job));
    assert.match(job.reasons.join(" "), /not served under a listing that names/);
    assert.equal(await knownAbsent(memory.kv, part.sha1, url), false, "it holds the game: not noted absent");
  });

  it("is decided by one function for the listing and the resolve, so the two agree", async () => {
    // Four shapes: the quicker trusted zip; that zip noted absent; a set r-Roms does not name; a zip
    // too near the ISO's size. The listing names the archive exactly when the resolve's job reads it
    // in place of the proven ISO.
    const cases: Array<{ name: string; setup: () => Promise<{ memory: MemoryHost; zip: Uint8Array }>; quicker: boolean; proven?: boolean }> = [
      { name: "quicker", setup: () => host({ name: `${TITLE}.rvz`, data: RVZ }), quicker: true },
      {
        name: "noted absent",
        setup: async () => {
          const made = await host({ name: `${TITLE}.rvz`, data: RVZ });
          await noteAbsent(made.memory.kv, PART.sha1, zipUrlOf(made.zip));
          return made;
        },
        quicker: false,
      },
      { name: "untrusted set", setup: () => host({ name: `${TITLE}.rvz`, data: RVZ }, { trusted: false }), quicker: false },
      { name: "near tie", setup: () => host({ name: `${TITLE}.rvz`, data: RVZ }, { archiveSize: Math.ceil(ISO.length * 0.9) }), quicker: false },
      // #5: no checksum-proven file at all. The archive is listed exactly when it is a trusted set's.
      { name: "no proven file", setup: () => host({ name: `${TITLE}.rvz`, data: RVZ }, { proven: false }), quicker: true, proven: false },
      { name: "no proven file, untrusted set", setup: () => host({ name: `${TITLE}.rvz`, data: RVZ }, { proven: false, trusted: false }), quicker: false, proven: false },
      // An item only signed-in users may download, and no account saved: a job would fetch into a 401.
      { name: "restricted set, no account", setup: () => restricted(host({ name: `${TITLE}.rvz`, data: RVZ })), quicker: false },
      { name: "no proven file, restricted set, no account", setup: () => restricted(host({ name: `${TITLE}.rvz`, data: RVZ }, { proven: false })), quicker: false, proven: false },
    ];
    for (const shape of cases) {
      const { memory, zip } = await shape.setup();
      const decided = await decideCopy(memory, { platformSlug: "ngc", title: TITLE, part: PART });
      assert.equal(decided.kind === "quicker", shape.quicker, shape.name);
      const entry = await listed();
      assert.equal(entry.fs_name, shape.quicker ? ZIP_NAME : ROM, `${shape.name}: listed`);
      // The game's own (unscoped) resolve and job, as Ether's own player asks: the same decision.
      const ran = await job({});
      assert.equal(ran.done, true, `${shape.name}: ${JSON.stringify(ran)}`);
      const readZip = memory.cached.some((request) => request.url === zipUrlOf(zip));
      const readIso = memory.cached.some((request) => request.url.includes("loose-isos"));
      assert.equal(readIso, !shape.quicker && shape.proven !== false, `${shape.name}: the proven ISO is fetched exactly when the archive is not listed`);
      if (shape.quicker) assert.equal(readZip, true, `${shape.name}: the listed archive is what the job reads`);
      // What a client then downloads under the listed name is the listed size, or nothing at all.
      const got = await downloaded(memory, entry.fs_name);
      for (const source of got.answer.sources) assert.equal(source.size, entry.fs_size_bytes, `${shape.name}: ${source.id} is the listed size`);
      if (got.bytes !== null) assert.equal(got.bytes.length, entry.fs_size_bytes, `${shape.name}: the bytes served are the listed size`);
      if (shape.quicker || shape.proven !== false) assert.ok(got.bytes !== null, `${shape.name}: ${JSON.stringify(got.answer)}`);
    }
  });

  it("is decided once a call, and a play out of time is pending while the listing still names the archive (ADR-0070)", async () => {
    const { memory } = await host({ name: `${TITLE}.rvz`, data: RVZ });
    const game = { platformSlug: "ngc", title: TITLE, part: PART };
    const once = decisionFor(memory, game);
    assert.equal(once(), once(), "every tier of one call shares one decision");
    const decided = await once();
    assert.ok(decided !== "out-of-time" && decided.kind === "quicker", JSON.stringify(decided));

    // A play's decision stops at its deadline rather than overrun it.
    assert.equal(await decisionFor(memory, game, () => false)(), "out-of-time");
    // The listing has no deadline: it always names the archive its download serves.
    assert.equal((await listed()).fs_name, ZIP_NAME);

    // Ether's player with too little time left: pending, never the catalogue's file under the listing.
    const short = bodyOf(await dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      headers: { "X-Ether-Deadline": new Date(Date.now() + 300).toISOString() },
      body,
    })) as Answer;
    assert.equal(short.pending, true, JSON.stringify(short));
    assert.equal(short.sources.length, 0, JSON.stringify(short));
  });

  it("never sends a source's origin to Ether, on a play or on a scoped ticket", async () => {
    await host({ name: `${TITLE}.rvz`, data: RVZ });
    for (const scoped of [{}, { source: QUICKER_SOURCE }]) {
      let answer = await resolve(scoped);
      if ("source" in scoped) {
        assert.equal(answer.pending, true, JSON.stringify(answer));
        assert.equal((answer as { label?: string }).label, `Downloading ${ZIP_NAME}, the listed copy of ${TITLE}`, "its job is named (#974)");
      }
      if (answer.pending === true || answer.sources.length === 0) {
        assert.equal((await job(scoped)).done, true);
        answer = await resolve(scoped);
      }
      assert.ok(answer.sources.length > 0, JSON.stringify(answer));
      for (const source of answer.sources) assert.equal("origin" in source, false, `${JSON.stringify(scoped)}: ${source.id}`);
    }
  });

  it("costs a listing of games with no proven file no host call per game either (#5)", async () => {
    const memory = new MemoryHost();
    const games = Array.from({ length: 120 }, (_, n) => {
      const title = `Game ${String(n).padStart(3, "0")} (Japan)`;
      return { id: 2000 + n, platformSlug: "ngc", title, parts: [{ romName: `${title}.iso`, sha1: sha1(utf8Encode(`iso ${n}`)), size: 1_000_000 }] };
    });
    await indexSets(memory, "ngc", [{ identifier: SET, files: games.map((game) => ({ name: `${game.title}.zip`, size: 100 })) }]);
    await trustSets(memory, [{ slug: "ngc", id: SET }]);
    const reads = { kv: 0, cache: 0 };
    const kvGet = memory.kv.get.bind(memory.kv);
    const cacheOpen = memory.cache.open.bind(memory.cache);
    mock.method(memory.kv, "get", (key: string) => (reads.kv++, kvGet(key)));
    mock.method(memory.cache, "open", (ref: string) => (reads.cache++, cacheOpen(ref)));
    const listedNow = await listedArchives(memory, games);
    assert.equal(listedNow.size, games.length, "every game is listed as its trusted archive");
    assert.ok(reads.kv <= 2 + SHARDS, `${reads.kv} KV reads for ${games.length} games`);
    assert.ok(reads.cache <= DIGEST_BUCKETS + LOOKUP_BUCKETS + 1, `${reads.cache} blob reads for ${games.length} games`);
  });

  it("costs a listing no host call per game: each platform-wide read once a page", async () => {
    // 120 games of one platform, each with a proven loose ISO and a quicker trusted zip.
    const memory = new MemoryHost();
    const games = Array.from({ length: 120 }, (_, n) => {
      const title = `Game ${String(n).padStart(3, "0")} (Japan)`;
      const data = utf8Encode(`iso ${n} `.repeat(500));
      return { id: 1000 + n, platformSlug: "ngc", title, parts: [{ romName: `${title}.iso`, sha1: sha1(data), size: data.length }] };
    });
    await indexSets(memory, "ngc", [
      { identifier: SET, files: games.map((game) => ({ name: `${game.title}.zip`, size: 100 })) },
      { identifier: "loose-isos", files: games.map((game) => ({ name: game.parts[0]!.romName, size: game.parts[0]!.size, sha1: game.parts[0]!.sha1 })) },
    ]);
    await trustSets(memory, [{ slug: "ngc", id: SET }]);
    const reads = { kv: 0, cache: 0 };
    const kvGet = memory.kv.get.bind(memory.kv);
    const cacheOpen = memory.cache.open.bind(memory.cache);
    mock.method(memory.kv, "get", (key: string) => (reads.kv++, kvGet(key)));
    mock.method(memory.cache, "open", (ref: string) => (reads.cache++, cacheOpen(ref)));
    const listedNow = await listedArchives(memory, games);
    assert.equal(listedNow.size, games.length, "every game is listed as its archive");
    // Bounded by the platform, not the page: the lookup record, the r-Roms pointer and the absent
    // records' shards from KV; the digest buckets, the name buckets and the r-Roms index as blobs.
    assert.ok(reads.kv <= 2 + SHARDS, `${reads.kv} KV reads for ${games.length} games`);
    assert.ok(reads.cache <= DIGEST_BUCKETS + LOOKUP_BUCKETS + 1, `${reads.cache} blob reads for ${games.length} games`);
  });
});

describe("one tier for every accepted copy", () => {
  it("puts a trusted copy beside the checksum copies, so Ether orders them by measured speed", () => {
    const sha1 = "a".repeat(40);
    const sources = [
      { id: "usenet:r1", origin: "usenet" as const, pattern: "release" as const, mime: "application/octet-stream", sha1s: [sha1] },
      { id: "trusted:" + sha1, origin: "trusted" as const, pattern: "download" as const, mime: "application/zip" },
      { id: "minerva:abc:Game.zip:trusted:whole", origin: "trusted" as const, pattern: "release" as const, mime: "application/zip" },
      // Named like a trusted copy, but its origin says otherwise: the id is not read.
      { id: "stream:trusted-looking", origin: "stream" as const, pattern: "range" as const, mime: "application/octet-stream" },
    ];
    const tiered = sameTier(sources, sha1) as Array<{ id: string; tier?: number }>;
    assert.deepEqual(tiered.map((source) => [source.id, source.tier]), [
      ["usenet:r1", 0],
      ["trusted:" + sha1, 0],
      ["minerva:abc:Game.zip:trusted:whole", 0],
      ["stream:trusted-looking", undefined],
    ]);
  });
});

describe("an Xbox game a trusted set holds as a ZIP of its image", () => {
  // Argosy keeps an Xbox game's one-file ZIP packed and hands it to hakuX, which opens a disc image
  // only (`NEVER_WHOLE_ARCHIVE`). Seen on the test instance (2026-12-18): a prototype listed as its
  // 102,956,160-byte ZIP, one member, the 178,716,672-byte ISO.
  const ISO = utf8Encode("MICROSOFT*XBOX*MEDIA an Xbox disc image ".repeat(64));
  const TITLE = "LEGO Super Soccer Adventure (Europe)";
  const ROM = `${TITLE} (Proto).iso`;
  const ZIP_NAME = `${TITLE} (Proto).zip`;
  const SET = "example_xbox_l";
  const PART = { rom: ROM, sha1: sha1(ISO), crc32: crc32(ISO), size: ISO.length };

  async function xboxHost(): Promise<{ memory: MemoryHost; blobs: BlobStore }> {
    const zip = zipBuild([{ name: ROM, data: ISO }]);
    const url = archiveUrl({ identifier: SET, name: ZIP_NAME, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const memory = new MemoryHost({ network: { [url]: { bytes: zip } } });
    await indexSets(memory, "xbox", [{ identifier: SET, files: [{ name: ZIP_NAME, size: zip.length }] }]);
    await trustSets(memory, [{ slug: "xbox", id: SET }]);
    return { memory, blobs: new BlobStore(memory, LIBRARY_KEY) };
  }

  it("is listed as its image, not the ZIP a GameCube game would be", async () => {
    const { memory } = await xboxHost();
    assert.equal((await decideCopy(memory, { platformSlug: "xbox", title: TITLE, part: PART })).kind, "unproven");
    const listed = await listedArchives(memory, [{ id: 1, platformSlug: "xbox", title: TITLE, parts: [{ romName: ROM, sha1: PART.sha1 }] }]);
    assert.equal(listed.size, 0, "no archive is named for it");
  });

  it("is served as that image, taken out of the trusted ZIP by its checksum", async () => {
    const { memory, blobs } = await xboxHost();
    const job = await prepare(memory, blobs, [], { title: TITLE, parts: [PART], platformSlug: "xbox" }, {});
    const source = job.sources[0];
    assert.ok(source, JSON.stringify(job.reasons));
    assert.equal(source.size, ISO.length, "the image, not the ZIP");
    assert.notEqual(source.mime, "application/zip");
  });
});

describe("an Xbox game one of the owner's XISO sets holds (ADR-0070, amended 2026-12-18)", () => {
  // Measured 2026-12-18: the four XISO sets hold 931 of the 2,743 one-file Xbox games confidently by
  // name, at about a third of the trusted ZIPs' size; hakuX opens an XISO as it opens a full image.
  const TITLE = "Gun Valkyrie (USA) (En,Ja)";
  const ROM = `${TITLE}.iso`;
  const ISO = utf8Encode("a whole Redump Xbox image ".repeat(4096));
  const PART = { rom: ROM, sha1: sha1(ISO), crc32: crc32(ISO), size: 7_825_162_240 };
  const XISO_SET = "metal-gear-solid-2-substance-usa";
  const GAME = { platformSlug: "xbox", title: TITLE, part: PART };

  /** A small XISO: the volume descriptor at sector 32, a root directory naming default.xbe, and its certificate. */
  function xiso(regions: number): Uint8Array {
    const bytes = new Uint8Array(0x14000);
    const view = new DataView(bytes.buffer);
    const put = (at: number, text: string): void => bytes.set(utf8Encode(text), at);
    put(0x10000, "MICROSOFT*XBOX*MEDIA");
    view.setUint32(0x10000 + 20, 33, true);
    view.setUint32(0x10000 + 24, 2048, true);
    put(0x10000 + 0x7ec, "MICROSOFT*XBOX*MEDIA");
    bytes.fill(0xff, 0x10800, 0x11000);
    view.setUint16(0x10800, 0, true);
    view.setUint16(0x10802, 0, true);
    view.setUint32(0x10804, 34, true);
    view.setUint32(0x10808, 0x1000, true);
    bytes[0x1080c] = 0x20;
    bytes[0x1080d] = 11;
    put(0x1080e, "default.xbe");
    put(0x11000, "XBEH");
    view.setUint32(0x11000 + 0x104, 0x10000, true);
    view.setUint32(0x11000 + 0x118, 0x10200, true);
    view.setUint32(0x11200 + 8, 0x53450004, true);
    "GunValkyrie".split("").forEach((char, at) => view.setUint16(0x11200 + 0x0c + at * 2, char.charCodeAt(0), true));
    view.setUint32(0x11200 + 0xa0, regions, true);
    return bytes;
  }

  async function xboxHost(image: Uint8Array): Promise<{ memory: MemoryHost; url: string }> {
    const zipName = `${TITLE}.zip`;
    const zip = zipBuild([{ name: ROM, data: ISO }]);
    const zipUrl = archiveUrl({ identifier: "example_xbox_g", name: zipName, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const url = archiveUrl({ identifier: XISO_SET, name: ROM, size: image.length } as Parameters<typeof archiveUrl>[0]);
    const memory = new MemoryHost({ network: { [zipUrl]: { bytes: zip }, [url]: { bytes: image } } });
    await indexSets(memory, "xbox", [
      { identifier: "example_xbox_g", files: [{ name: zipName, size: zip.length }] },
      { identifier: XISO_SET, files: [{ name: ROM, size: image.length, sha1: sha1(image) }] },
    ]);
    await trustSets(memory, [{ slug: "xbox", id: "example_xbox_g" }]);
    return { memory, url };
  }

  it("is listed as the XISO, not the ZIP and not the 7.83 GB image", async () => {
    const image = xiso(1);
    const { memory } = await xboxHost(image);
    assert.equal((await decideCopy(memory, GAME)).kind, "quicker");
    const named = await listedArchives(memory, [{ id: 1, platformSlug: "xbox", title: TITLE, parts: [{ romName: ROM, sha1: PART.sha1 }] }]);
    assert.deepEqual(named.get(1), { name: ROM, size: image.length });
  });

  it("is never another release's XISO", async () => {
    const { memory } = await xboxHost(xiso(4));
    const europe = { ...PART, rom: "Gun Valkyrie (Europe) (En,Fr,De,Es,It).iso" };
    assert.equal((await decideCopy(memory, { platformSlug: "xbox", title: "Gun Valkyrie (Europe) (En,Fr,De,Es,It)", part: europe })).kind, "unproven");
  });

  it("is read by range, fetched, checked by its set's SHA-1 and served as listed", async () => {
    const image = xiso(1);
    const { memory } = await xboxHost(image);
    const { ready, note } = await prepareListedCopy(memory, GAME);
    assert.equal(ready, true);
    assert.match(note, /served whole as listed/);
    const answer = (await listedCopySource(memory, GAME)) as { sources: Array<{ size: number; mime: string; label: string }> };
    assert.equal(answer.sources[0]?.size, image.length);
    assert.equal(answer.sources[0]?.mime, "application/octet-stream");
    assert.match(answer.sources[0]?.label ?? "", /XISO set/);
  });

  // Live, 2026-12-18: an Xbox game was listed as a 61 MB XISO whose root
  // holds a dashboard update and no default.xbe; the header was read only when the game was downloaded.
  it("is not listed once maintenance has read its header and found no Xbox game, and is read once", async () => {
    const image = xiso(1);
    image.set(utf8Encode("dashupd.xbe"), 0x1080e);
    const { memory, url } = await xboxHost(image);
    assert.equal((await decideCopy(memory, GAME)).kind, "quicker", "listed by name before its header is read");
    let reads = 0;
    const fetch = memory.http.fetch.bind(memory.http);
    memory.http.fetch = (request) => {
      if (request.url === url) reads += 1;
      return fetch(request);
    };
    const run = await checkIndexedXisos(memory, Date.now() + 60_000);
    assert.equal(run?.checked, 1);
    assert.match(run?.refused[0] ?? "", /no default\.xbe/);
    assert.equal((await decideCopy(memory, GAME)).kind, "unproven", "listed as its own image");
    const before = reads;
    assert.equal(await checkIndexedXisos(memory, Date.now() + 60_000), null, "nothing left to read");
    assert.equal(reads, before);
  });

  // Read 2026-12-18: `Blinx - The Time Sweeper (USA)` in one of the sets is a PAL build.
  it("is not listed once maintenance has read a header of another region than its name's", async () => {
    const { memory } = await xboxHost(xiso(4));
    assert.equal((await decideCopy(memory, GAME)).kind, "quicker", "listed by name before its header is read");
    const run = await checkIndexedXisos(memory, Date.now() + 60_000);
    assert.equal(run?.checked, 1);
    assert.match(run?.refused[0] ?? "", /for the rest of the world, not usa/);
    assert.equal((await decideCopy(memory, GAME)).kind, "unproven", "listed as its own image");
  });

  it("is listed as before once maintenance has read a good header", async () => {
    const image = xiso(1);
    const { memory } = await xboxHost(image);
    const run = await checkIndexedXisos(memory, Date.now() + 60_000);
    assert.deepEqual(run, { checked: 1, refused: [], left: 0 });
    assert.equal((await decideCopy(memory, GAME)).kind, "quicker");
  });

  it("is not asked for again until hours after a call that could read no header", async () => {
    const { memory } = await xboxHost(xiso(1));
    const fetch = memory.http.fetch.bind(memory.http);
    let reads = 0;
    memory.http.fetch = async (request) => {
      reads += 1;
      return { ...(await fetch(request)), status: 503 };
    };
    const at = Date.now();
    assert.equal((await checkIndexedXisos(memory, at + 60_000, () => at))?.checked, 0);
    const before = reads;
    assert.equal(await checkIndexedXisos(memory, at + 60_000, () => at + XISO_RETRY_MS - 1), null);
    assert.equal(reads, before);
    memory.http.fetch = fetch;
    assert.equal((await checkIndexedXisos(memory, at + XISO_RETRY_MS + 60_000, () => at + XISO_RETRY_MS))?.checked, 1);
  });

  it("in an item for signed-in users is not read without an account", async () => {
    const { memory } = await xboxHost(xiso(1));
    await noteRestriction(memory.kv, XISO_SET, true);
    assert.equal(await checkIndexedXisos(memory, Date.now() + 60_000), null);
    await noteRestriction(memory.kv, XISO_SET, false);
    assert.equal((await checkIndexedXisos(memory, Date.now() + 60_000))?.checked, 1);
  });

  it("whose header names another region is passed by before its download, and the image listed again", async () => {
    const { memory, url } = await xboxHost(xiso(4));
    const { ready, note } = await prepareListedCopy(memory, GAME);
    assert.equal(ready, false);
    assert.match(note, /for the rest of the world, not usa; noted absent/);
    assert.equal(await knownAbsent(memory.kv, PART.sha1, url), true);
    assert.equal((await decideCopy(memory, GAME)).kind, "unproven");
  });
});

describe("a proven copy on a platform with no trusted sets", () => {
  const PART = { rom: "Turrican (1990)(Rainbow Arts).adf", sha1: "0123456789abcdef0123456789abcdef01234567", size: 901_120 };
  const GAME = { platformSlug: "amiga", title: "Turrican (1990)(Rainbow Arts)", part: PART };

  async function setup(trusted: boolean) {
    const host = new MemoryHost();
    await indexSets(host, "amiga", [
      { identifier: "amiga-loose", files: [{ name: PART.rom, size: PART.size, sha1: PART.sha1 }] },
      { identifier: "amiga-trusted-zips", files: [{ name: "Turrican (1990)(Rainbow Arts).zip", size: 300_000 }] },
    ]);
    await trustSets(host, trusted ? [{ slug: "amiga", id: "amiga-trusted-zips" }] : [{ slug: "ngc", id: "GameCube-Redump-Set" }]);
    const lookup = JSON.parse((await host.kv.get("collections:lookup:v1:amiga"))!) as { refs: string[] };
    const nameRefs = new Set(lookup.refs.filter(Boolean));
    assert.ok(nameRefs.size > 0, "the fixture has name-bucket blobs");
    clearParsedBuckets();
    const openedNameRefs: string[] = [];
    const origOpen = host.cache.open.bind(host.cache);
    host.cache.open = async (ref: string) => {
      if (nameRefs.has(ref)) openedNameRefs.push(ref);
      return await origOpen(ref);
    };
    return { host, openedNameRefs };
  }

  it("returns the proven copy without reading any name-bucket blob", async () => {
    const { host, openedNameRefs } = await setup(false);
    const decision = await decideCopy(host, GAME);
    assert.equal(decision.kind, "proven");
    assert.deepEqual(openedNameRefs, [], "no name-bucket blob should be read when no set is trusted");
  });

  it("still reads the name bucket and chooses a quicker trusted ZIP when the platform has one", async () => {
    const { host, openedNameRefs } = await setup(true);
    const decision = await decideCopy(host, GAME);
    assert.equal(decision.kind, "quicker");
    assert.ok(openedNameRefs.length > 0, "the name bucket must be read to find the trusted ZIP");
  });
});
