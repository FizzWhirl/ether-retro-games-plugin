// Games inside one big zip per machine (ADR-0041).
//
// What this file pins:
//
//   * archive.org's member listing of a zip is read into names and sizes, directories left out;
//   * a pack platform's search asks for TOSEC uploads, and no other platform's does;
//   * a pack platform's set of one or two archives is indexed member by member, each member named
//     `<zip>/<member>` so its URL is archive.org's extraction of it; a per-game set is never opened,
//     a failed listing keeps the pack as it was, and no other platform lists anything;
//   * a per-game archive is still preferred over a pack member of the same name;
//   * a member found in the index is downloaded from that URL and verified like any per-game archive;
//   * a signed listing is asked of `/download/…` with the account, which Ether keeps on its redirect;
//   * only the pack platforms' indexes are due for a rebuild.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CollectionIndexer, archiveUrl, looseKey, nameKey, otherFormatFolder, setQueryRevision, SET_QUERY_REVISION, type SetSource } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { PACK_PLATFORMS, inPack, memberBase, parseArchiveListing, type PackMember } from "../src/providers/packs.ts";
import { ArchiveOrgProvider, setQuery } from "../src/providers/archiveorg.ts";
import { LOGIN_URL, PASSWORD_SECRET, forgetArchiveSessions } from "../src/sources/archive-account.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { zipBuild } from "../src/testing/digest.ts";

const LISTING = readFileSync(new URL("./fixtures/tosec-listing.html", import.meta.url), "utf8");

describe("archive.org's listing of a zip", () => {
  it("reads each member's name and size, and leaves directories out", () => {
    const members = parseArchiveListing(LISTING);
    assert.deepEqual(members, [
      { name: "TOSEC.2016.11.11.Commodore.C128.AlphaBot/Commodore C128 - Applications - [D64]/30 Secs Copy C128 (1986)(-).zip", size: 44948 },
      { name: "TOSEC.2016.11.11.Commodore.C128.AlphaBot/Commodore C128 - Applications - [D64]/AceDOS128 (2010-04-07)(MIRKOSOFT).zip", size: 27274 },
      {
        name: "TOSEC.2016.11.11.Commodore.C128.AlphaBot/Commodore C128 - Applications - [D64]/Commodore 1571 Test & Demos Diskette with C128 DOS Shell (19xx)(Commodore)[b].zip",
        size: 69922,
      },
      { name: "Pics/Cover.png", size: 1234 },
    ]);
  });

  it("gives nothing for an answer that is not a listing", () => {
    assert.deepEqual(parseArchiveListing("<html><body>503 Service Unavailable</body></html>"), []);
  });

  it("keeps a no-break space, as the ZIP's own directory has it", () => {
    const row = '<tr><td><a href="x">Pack/A&nbsp;B.zip</a><td><td>x<td id="size">12</tr>';
    assert.deepEqual(parseArchiveListing(row), [{ name: "Pack/A\u00a0B.zip", size: 12 }]);
  });

  it("tells a pack member from a file in a folder", () => {
    assert.equal(inPack("pack.zip/Folder [TOSEC]/Game (1984)(Pub).zip"), true);
    assert.equal(inPack("Atari 2600/Combat (USA).zip"), false);
    assert.equal(memberBase("pack.zip/Folder [TOSEC]/Game (1984)(Pub).zip"), "Game (1984)(Pub).zip");
    assert.equal(memberBase("Atari 2600/Combat (USA).zip"), "Atari 2600/Combat (USA).zip");
  });
});

describe("the set search of a pack platform", () => {
  it("asks for TOSEC uploads, under the packs' own spelling of the machine", () => {
    assert.match(setQuery("Commodore 128"), /title:\(TOSEC\)/);
    assert.match(setQuery("Commodore 128"), /"Commodore C128"/);
    assert.match(setQuery("Videoton TVC"), /"TV-Computer"/);
    assert.match(setQuery("Enterprise 64/128"), /"Enterprise 64 and 128"/);
    assert.match(setQuery("PC-8000 / PC-8800"), /title:\(TOSEC\)/);
  });

  it("is unchanged for every other platform", () => {
    for (const label of ["Game Boy", "Super Nintendo", "Magnavox Odyssey 2 / Videopac", "Nintendo 64DD"]) {
      assert.doesNotMatch(setQuery(label), /TOSEC/, label);
    }
  });
});

const PACK = "example-zx81-tosec-pack.zip";
const FOLDER = "Sinclair ZX81 [TOSEC]/Sinclair ZX81 - Games - [P] (TOSEC-v2011-09-24_CM)";

/** A fake archive.org with one TOSEC pack item and one per-game set, logging every listing read. */
function source(options: { failListing?: boolean; members?: PackMember[] } = {}): SetSource & { listed: string[] } {
  const listed: string[] = [];
  const sets: Record<string, Array<{ name: string; size: number }>> = {
    "example-zx81-tosec-pack": [
      { name: PACK, size: 5_000_000 },
      { name: "example-zx81-tosec-pack.txt", size: 4_000 },
    ],
    "zx81-per-game": [
      { name: "Mazogs (1981)(Bug-Byte).zip", size: 9_000 },
      { name: "3D Monster Maze (1981)(New Generation).zip", size: 8_000 },
      { name: "Football Manager (1982)(Addictive).zip", size: 7_000 },
    ],
  };
  const members = options.members ?? [
    { name: `${FOLDER}/Mazogs (1981)(Bug-Byte).zip`, size: 2_100 },
    { name: `${FOLDER}/Black Crystal (1982)(Carnell).zip`, size: 5_400 },
    { name: `${FOLDER}/Readme.txt`, size: 300 },
  ];
  return {
    listed,
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      return Object.keys(sets).map((identifier) => ({ identifier, publicDate: "2012-04-23", filesCount: sets[identifier]!.length }));
    },
    async files(identifier: string) {
      const files = sets[identifier];
      if (files === undefined) throw new Error(`${identifier} answered 404`);
      return files;
    },
    async members(identifier: string, archive: string) {
      listed.push(`${identifier}/${archive}`);
      if (options.failListing === true) throw new Error("view_archive.php answered 503");
      return members;
    },
  };
}

async function build(slug: string, provider: SetSource, host = new MemoryHost()) {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  for (let call = 0; call < 5; call += 1) {
    const step = await advanceSetIndex(host, slug, { provider, blobs, label: "ZX81", deadlineAt: Number.POSITIVE_INFINITY });
    if (step.state === "complete") return { host, blobs, indexer: new CollectionIndexer(host.kv, { blobs }), summary: step.summary };
  }
  throw new Error("the build did not finish");
}

describe("a pack platform's index", () => {
  it("holds each archive of a pack under `<zip>/<member>`, and not the pack itself", async () => {
    const provider = source();
    const { indexer, blobs, summary } = await build("zx81", provider);
    assert.deepEqual(provider.listed, [`example-zx81-tosec-pack/${PACK}`], "only the small set is opened");
    const index = await indexer.load("zx81");
    const names = index!.archives.map((archive) => archive.name);
    assert.ok(names.includes(`${PACK}/${FOLDER}/Black Crystal (1982)(Carnell).zip`), names.join(" | "));
    assert.ok(!names.includes(PACK), "the pack is replaced by its members");
    assert.ok(!names.some((name) => name.endsWith("Readme.txt")), "a member that is not an archive is not a game");
    assert.match(summary, /1 pack\(s\) read member by member/);

    const found = await indexer.lookup("zx81", nameKey("Black Crystal (1982)(Carnell)"), blobs, ["Black Crystal (1982)(Carnell)"]);
    assert.equal(found?.identifier, "example-zx81-tosec-pack");
    assert.equal(
      archiveUrl(found!),
      "https://archive.org/download/example-zx81-tosec-pack/example-zx81-tosec-pack.zip/" +
        "Sinclair%20ZX81%20%5BTOSEC%5D/Sinclair%20ZX81%20-%20Games%20-%20%5BP%5D%20(TOSEC-v2011-09-24_CM)/Black%20Crystal%20(1982)(Carnell).zip",
      "archive.org's own extraction of that member",
    );
    assert.equal((await indexer.lookupLoose("zx81", looseKey("Black Crystal (Carnell)"), blobs, []))?.size, 5_400);
  });

  it("prefers a game's own archive to a pack member of the same name", async () => {
    const { indexer, blobs } = await build("zx81", source());
    const found = await indexer.lookup("zx81", nameKey("Mazogs (1981)(Bug-Byte)"), blobs, ["Mazogs (1981)(Bug-Byte)"]);
    assert.equal(found?.name, "Mazogs (1981)(Bug-Byte).zip", "the per-game set's copy, though the member is smaller");
  });

  it("takes a member of the wanted file's TOSEC format folder, never another format's", async () => {
    // Measured 2026-12-18 on ZX Spectrum's pack: TOSEC files a game under `[TZX]`, `[TAP]` and `[Z80]`,
    // each a different dump, and a name match picked the snapshot for a catalogue tape.
    const games = "Sinclair ZX Spectrum [TOSEC]/Games";
    const members = [
      { name: `${games}/[Z80]/Skateboard Joust (1989)(Silverbird Software).zip`, size: 900 },
      { name: `${games}/[TZX]/Skateboard Joust (1989)(Silverbird Software).zip`, size: 9_000 },
      { name: `${games}/[TAP]/Skateboard Joust (1989)(Silverbird Software).zip`, size: 800 },
    ];
    const { indexer, blobs } = await build("zx81", source({ members }));
    const key = looseKey("Skateboard Joust");
    assert.match((await indexer.lookupLoose("zx81", key, blobs, ["Skateboard Joust", "Skateboard Joust.tzx"]))!.name, /\/\[TZX\]\//);
    assert.equal(await indexer.lookupLoose("zx81", key, blobs, ["Skateboard Joust", "Skateboard Joust.dsk"]), null, "no member is of that format");
    assert.equal(otherFormatFolder(["Skateboard Joust"], members[0]!.name), false, "a name with no extension compares nothing");
  });

  it("finds a demo's own per-game archive though nothing in its name says it is a demo", async () => {
    // Measured 2026-12-20 on Amiga's TOSEC packs: the catalogue keeps TOSEC's `Demos` category as the
    // demo kind, and an archive named exactly as the demo's file (its extension aside) is that file's
    // own; 964 of 969 unsourced Amiga `.exe` demos and trainers were such members, refused for their kind.
    const demos = "TOSEC.2016.11.11.Commodore.Amiga.AlphaBot/Commodore Amiga - Demos - Various - [EXE]";
    const members = [
      { name: `${demos}/Crack Intro Moonstone (1991)(Crystal).zip`, size: 900 },
      { name: `${demos}/Crack Intro Moonstone (1990)(Other Group).zip`, size: 800 },
    ];
    const { indexer, blobs } = await build("zx81", source({ members }));
    const names = ["Crack Intro Moonstone", "Crack Intro Moonstone (1991)(Crystal).exe"];
    const found = await indexer.lookupLoose("zx81", looseKey("Crack Intro Moonstone"), blobs, names, false, "demo");
    assert.ok(found?.name.endsWith(`/${members[0]!.name}`), found?.name);
    const other = ["Crack Intro Moonstone", "Crack Intro Moonstone (1992)(Third).exe"];
    assert.equal(await indexer.lookupLoose("zx81", looseKey("Crack Intro Moonstone"), blobs, other, false, "demo"), null, "another demo's archive is still refused");
  });

  it("lets a disc's sheet be found in its image's folder", () => {
    const zip = "Saturn/Games/[ISO]/World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H].zip";
    assert.equal(otherFormatFolder(["World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H].cue"], zip), false);
    assert.equal(otherFormatFolder(["World Series Baseball v1.003 (1995)(Sega)(US)(Track 1 of 2)[!][SATURN81109 P1H].iso"], zip), false);
    assert.equal(otherFormatFolder(["World Series Baseball (Track 1).bin"], zip), true, "a track of another format is still refused");
  });

  it("prefers the newer pack's member when two packs hold the game", async () => {
    // Measured: archive.org's extractor refuses `example-pet-tosec-pack-2000`'s members (a doubled
    // space in its folder), so they are read by range, and the 2016 upload holds the same games.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    await indexer.build("cpet", [
      { identifier: "example-pet-tosec-pack-20100101", files: [{ name: "new.zip/PET/Bomber (19xx)(-)(de).zip", size: 3_500 }] },
      { identifier: "example-pet-tosec-pack-2000", publicDate: "2000-01-02", files: [{ name: "old.zip/PET/Bomber (19xx)(-)(de).zip", size: 3_425 }] },
    ]);
    const found = await indexer.lookup("cpet", nameKey("Bomber (19xx)(-)(de)"), blobs, ["Bomber (19xx)(-)(de)"]);
    assert.equal(found?.identifier, "example-pet-tosec-pack-20100101", "newer, though a little larger");
  });

  it("keeps the pack as it was when its listing fails", async () => {
    const { indexer } = await build("zx81", source({ failListing: true }));
    const names = (await indexer.load("zx81"))!.archives.map((archive) => archive.name);
    assert.ok(names.includes(PACK));
  });

  it("starts a listing only with a listing's time left in the slice, else leaves the pack to the next call", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const provider = source();
    const at = 1_000_000;
    const slice = { provider, blobs, label: "ZX81", now: () => at, deadlineAt: at + 5_000 };
    const first = await advanceSetIndex(host, "zx81", slice);
    assert.equal(first.state, "partial", "the per-game set was read; the pack waits");
    assert.deepEqual(provider.listed, []);
    const second = await advanceSetIndex(host, "zx81", slice);
    assert.equal(second.state, "complete", "a call's first read lists the pack whatever is left");
    assert.equal(provider.listed.length, 1);
  });

  it("reads a named pack set whatever its archive count: Myrient's Mega Drive upload of eight packs", async () => {
    const id = "sega-mega-drive-genesis-no-intro_202603";
    const zips = ["Mega Drive & Genesis [TOSEC].zip", "Sega - Mega Drive - Genesis (Aftermarket) [No-Intro].zip", "32X [TOSEC].zip"];
    const listed: string[] = [];
    const provider: SetSource = {
      async sets() {
        throw new Error("the resumable build uses setIds");
      },
      async setIds() {
        return [
          { identifier: id, publicDate: "2026-03-01", filesCount: zips.length },
          { identifier: "md-per-game", publicDate: "2020-01-01", filesCount: 3 },
        ];
      },
      async files(identifier: string) {
        return identifier === id ? zips.map((name) => ({ name, size: 9_000_000 })) : [1, 2, 3].map((n) => ({ name: `Game ${n} (USA).zip`, size: 9_000 }));
      },
      async members(identifier: string, archive: string) {
        listed.push(`${identifier}/${archive}`);
        return [{ name: `Games/[BIN]/Ristar (1995-02-16)(Sega)(EU-US)[tr ru MagicGame] from ${archive}.zip`, size: 700_000 }];
      },
    };
    const { indexer } = await build("genesis", provider);
    assert.deepEqual(listed, zips.map((zip) => `${id}/${zip}`), "every pack of the named set, and no per-game set of three");
    assert.equal((await indexer.load("genesis"))!.archives.filter((archive) => inPack(archive.name)).length, zips.length);
  });

  it("leaves Amiga's 2012 TOSEC pack unopened: the 2016 pack holds nearly all of it", async () => {
    const old = "Commodore_Amiga_TOSEC_2012_04_10";
    const listed: string[] = [];
    const provider: SetSource = {
      async sets() {
        throw new Error("the resumable build uses setIds");
      },
      async setIds() {
        return [
          { identifier: old, publicDate: "2012-04-10", filesCount: 1 },
          { identifier: "example-amiga-tosec-pack-2016", publicDate: "2016-11-11", filesCount: 1 },
        ];
      },
      async files(identifier: string) {
        return [{ name: identifier === old ? `${old}.zip` : "TOSEC.2016.11.11.Commodore.Amiga.AlphaBot.zip", size: 33_000_000_000 }];
      },
      async members(identifier: string, archive: string) {
        listed.push(`${identifier}/${archive}`);
        return [{ name: "Commodore Amiga - Games - [ADF]/Xenon 2 - Megablast (1989)(Image Works)(Disk 1 of 2).zip", size: 400_000 }];
      },
    };
    const { indexer } = await build("amiga", provider);
    assert.deepEqual(listed, ["example-amiga-tosec-pack-2016/TOSEC.2016.11.11.Commodore.Amiga.AlphaBot.zip"]);
    assert.ok((await indexer.load("amiga"))!.archives.some((archive) => archive.name === `${old}.zip`), "kept as the one archive it is");
  });

  it("lists nothing on any other platform", async () => {
    const provider = source();
    const { indexer } = await build("gb", provider);
    assert.deepEqual(provider.listed, []);
    assert.ok((await indexer.load("gb"))!.archives.some((archive) => archive.name === PACK));
  });

  it("is due for a rebuild, and no other platform's is", () => {
    for (const slug of PACK_PLATFORMS) assert.ok(setQueryRevision(slug) > SET_QUERY_REVISION, slug);
    for (const slug of ["snes", "odyssey", "virtualboy", "wonderswan-color"]) assert.equal(setQueryRevision(slug), SET_QUERY_REVISION, slug);
  });

  it("reads Nintendo DS's one No-Intro ZIP of per-game ZIPs as a pack, and rebuilds its index", () => {
    assert.ok(PACK_PLATFORMS.has("nds"));
    assert.ok(setQueryRevision("nds") > SET_QUERY_REVISION);
  });

  // The Software Library's search revision (`SET_QUERY_REVISIONS`); C64's own has moved past it since (ADR-0108).
  const LIBRARY_REVISION = 5;

  it("rebuilds the platforms that became pack platforms after the Software Library's revision", () => {
    for (const slug of ["acpc", "atari-st", "sharp-x68000", "vic-20"]) {
      assert.ok(PACK_PLATFORMS.has(slug), slug);
      assert.ok(setQueryRevision(slug) > LIBRARY_REVISION, slug);
    }
  });

  it("reads Amiga's TOSEC packs, asking for TOSEC uploads, and rebuilds its index past its Software Library's revision", () => {
    assert.ok(PACK_PLATFORMS.has("amiga"));
    assert.match(setQuery("Commodore Amiga"), /title:\(TOSEC\)/);
    assert.ok(setQueryRevision("amiga") > LIBRARY_REVISION);
  });
});

describe("a pack member found in the index", () => {
  it("is downloaded from archive.org's extraction of it and verified like any per-game archive", async () => {
    const rom = utf8Encode("Black Crystal, a ZX81 tape image");
    const part = { rom: "Black Crystal (1982)(Carnell).p", sha1: sha1Hex(rom), crc32: "00000000", size: rom.length };
    const url =
      "https://archive.org/download/example-zx81-tosec-pack/example-zx81-tosec-pack.zip/" +
      "Sinclair%20ZX81%20%5BTOSEC%5D/Sinclair%20ZX81%20-%20Games%20-%20%5BP%5D%20(TOSEC-v2011-09-24_CM)/Black%20Crystal%20(1982)(Carnell).zip";
    const host = new MemoryHost({ network: { [url]: { bytes: zipBuild([{ name: part.rom, data: rom }]), noRanges: true } } });
    await build("zx81", source(), host);

    const nothing = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Black Crystal (1982)(Carnell)",
      parts: [part],
      platformSlug: "zx81",
    });
    assert.ok(answer.sources.length > 0, answer.reasons.join(" | "));
    assert.ok(host.cached.some((request) => request.url === url), "the member's URL was downloaded");
    assert.equal(answer.sources[0]?.pattern, "download", "a digest-proven member blob");
    assert.match(answer.sources[0]?.id ?? "", /^verified:/);
  });
});

describe("a signed read inside a zip", () => {
  it("asks /download/ itself, signed: Ether keeps the account on the redirect to view_archive.php (#688)", async () => {
    forgetArchiveSessions();
    const base = "https://archive.org/download/example-atari-8-bit-tosec-pack-2000/example-atari-8-bit-tosec-pack-2000.zip";
    const host = new MemoryHost({
      respond: (request) => {
        if (request.url === LOGIN_URL) {
          return {
            status: 200,
            body: JSON.stringify({ success: true, values: { s3: { access: "AK1", secret: "SK1" }, cookies: { "logged-in-user": "u", "logged-in-sig": "s" } } }),
          };
        }
        return request.url === `${base}/` ? { status: 200, body: "<table></table>" } : undefined;
      },
    });
    host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
    host.secrets.set(PASSWORD_SECRET, "correct horse");
    await new ArchiveOrgProvider(host).members("example-atari-8-bit-tosec-pack-2000", "example-atari-8-bit-tosec-pack-2000.zip");
    const listing = host.requests.find((request) => request.url.startsWith(base));
    assert.equal(listing?.url, `${base}/`);
    assert.equal(listing?.headers?.Authorization, "LOW AK1:SK1");
    forgetArchiveSessions();
  });
});

describe("a pack whose listing is too large to fetch", () => {
  it("is listed from the ZIP's own directory, read by range", async () => {
    // Measured 2026-12-18: ZX Spectrum's TOSEC pack lists 44,528 members in 18 MB of HTML, over
    // `http.fetch`'s 10 MiB; its directory is 7.2 MB.
    const base = "https://archive.org/download/example-zx-spectrum-tosec-pack/example-zx-spectrum-tosec-pack.zip";
    const inner = zipBuild([{ name: "Skateboard Joust.tzx", data: utf8Encode("a tape") }]);
    const pack = zipBuild([
      { name: "Sinclair ZX Spectrum [TOSEC]/Games/[TZX]/Skateboard Joust (1989)(Silverbird Software).zip", data: inner },
      { name: "Sinclair ZX Spectrum [TOSEC]/Games/[Z80]/Skateboard Joust (1989)(Silverbird Software).zip", data: inner },
    ]);
    const host = new MemoryHost({
      network: { [base]: { bytes: pack } },
      respond: (request) => {
        if (request.url === `${base}/`) throw new Error("plugins: fetch body over 10 MiB");
        return undefined;
      },
    });
    const members = await new ArchiveOrgProvider(host).members("example-zx-spectrum-tosec-pack", "example-zx-spectrum-tosec-pack.zip");
    assert.deepEqual(
      members.map((member) => member.name),
      [
        "Sinclair ZX Spectrum [TOSEC]/Games/[TZX]/Skateboard Joust (1989)(Silverbird Software).zip",
        "Sinclair ZX Spectrum [TOSEC]/Games/[Z80]/Skateboard Joust (1989)(Silverbird Software).zip",
      ],
    );
    assert.equal(members[0]!.size, inner.length);
    assert.ok(host.requests.some((request) => request.url === base && request.headers?.Range !== undefined), "read by range");
  });
});
