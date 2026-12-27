// En-ROMs as a source (#55, ADR-0091): a translated game's file, served from the per-game ZIP inside
// its platform's collection ZIP and checked against the DAT's SHA-1. archive.org is mocked by URL.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { checkVerified, resolveItem } from "../src/intake/resolve.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { EnRomsProvider } from "../src/providers/enroms.ts";
import { loadProviders, orderProviders } from "../src/providers/registry.ts";
import { LOGIN_URL, PASSWORD_SECRET, forgetArchiveSessions } from "../src/sources/archive-account.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { sha1, zipBuild } from "../src/testing/digest.ts";
import { MemoryHost, type FakeAnswer } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

const MACHINE = "3x3 Eyes - Juuma Houkan (Japan) [T-En by Atomizer_Zero v1.01]";
const ROM = utf8Encode("a translated cartridge, in miniature");
const PART = { rom: `${MACHINE}.sfc`, sha1: sha1(ROM), crc32: "", size: ROM.length };
/** The real collection holds one ZIP per DAT machine, named `<machine>.zip`, holding its roms. */
const GAME_ZIP_URL =
  "https://archive.org/download/En-ROMs/En-ROMs/" +
  encodeURIComponent("Nintendo - Super Famicom [T-En] Collection (25-07-2024).zip") +
  "/" +
  encodeURIComponent(`${MACHINE}.zip`);

/** archive.org: a login, and the collection's per-game ZIP only to a signed request. */
function archive(zip: Uint8Array): { answer: (request: HostFetchRequest) => FakeAnswer | undefined; fetched: string[] } {
  const fetched: string[] = [];
  return {
    fetched,
    answer: (request) => {
      if (request.url === LOGIN_URL) {
        return {
          status: 200,
          body: JSON.stringify({ success: true, values: { s3: { access: "AK", secret: "SK" }, cookies: { "logged-in-user": "u", "logged-in-sig": "s" } } }),
        };
      }
      fetched.push(request.url);
      if (request.url !== GAME_ZIP_URL) return undefined;
      return (request.headers?.Authorization ?? "").startsWith("LOW AK") ? { status: 200, body: zip } : { status: 401, body: "unauthorized" };
    },
  };
}

function signedInHost(zip: Uint8Array): { host: MemoryHost; fetched: string[] } {
  const fake = archive(zip);
  const host = new MemoryHost({ respond: fake.answer });
  host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
  host.secrets.set(PASSWORD_SECRET, "correct horse");
  return { host, fetched: fake.fetched };
}

beforeEach(() => {
  forgetArchiveSessions();
  mock.method(console, "log", () => undefined);
});

afterEach(() => {
  mock.restoreAll();
});

describe("a translated SNES game from En-ROMs", () => {
  it("is downloaded signed from its ZIP in the collection and verified", async () => {
    const zip = zipBuild([
      { name: PART.rom, data: ROM },
      { name: `${MACHINE}.txt`, data: utf8Encode("readme") },
    ]);
    const { host } = signedInHost(zip);
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider()], {
      title: "3x3 Eyes",
      parts: [PART],
      platformSlug: "snes",
    });
    const source = answer.sources[0];
    assert.ok(source !== undefined, answer.reasons.join(" | "));
    assert.equal(source.origin, "verified");
    assert.match(source.label ?? "", /En-ROMs/);
  });

  it("is refused when the copy's SHA-1 is not the DAT's", async () => {
    const { host } = signedInHost(zipBuild([{ name: PART.rom, data: utf8Encode("another dump of the same game") }]));
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider()], {
      title: "3x3 Eyes",
      parts: [PART],
      platformSlug: "snes",
    });
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => reason.includes(`En-ROMs/${MACHINE}.zip`)), answer.reasons.join(" | "));
  });

  it("is passed over without an account, saying an account is needed, and nothing is fetched", async () => {
    const fake = archive(zipBuild([{ name: PART.rom, data: ROM }]));
    const host = new MemoryHost({ respond: fake.answer });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider()], {
      title: "3x3 Eyes",
      parts: [PART],
      platformSlug: "snes",
    });
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => /no Internet Archive account is saved/.test(reason)), answer.reasons.join(" | "));
    assert.deepEqual(fake.fetched, []);
  });
});

describe("a game whose name in the collection is not UTF-8", () => {
  // Measured 2026-12-17: three Super Famicom machines (an accented translator's name) are stored in the collection
  // ZIP under a CP437 or Latin-1 name with no UTF-8 flag, and archive.org's extractor answers 503 for
  // them under every spelling. The collection ZIP itself answers ranged requests (206), signed.
  const NAMED = "Dragon Quest I & II (Japan) [T-En by Rod Mérida v1.0]";
  const ROM_BYTES = utf8Encode("a translated Dragon Quest, in miniature");
  const NAMED_PART = { rom: `${NAMED}.sfc`, sha1: sha1(ROM_BYTES), crc32: "", size: ROM_BYTES.length };
  const COLLECTION_URL =
    "https://archive.org/download/En-ROMs/En-ROMs/" + encodeURIComponent("Nintendo - Super Famicom [T-En] Collection (25-07-2024).zip");
  /** `<machine>.zip` in CP437, as the collection stores it: "é" is 0x82. */
  const cp437 = (text: string): Uint8Array => Uint8Array.from([...text].map((char) => (char === "é" ? 0x82 : char.charCodeAt(0))));

  function collectionHost(): { host: MemoryHost; ranges: string[] } {
    const game = zipBuild([{ name: NAMED_PART.rom, data: ROM_BYTES }]);
    const collection = zipBuild([
      { name: `${MACHINE}.zip`, data: zipBuild([{ name: PART.rom, data: ROM }]) },
      { name: `${NAMED}.zip`, rawName: cp437(`${NAMED}.zip`), data: game },
    ]);
    const ranges: string[] = [];
    const host = new MemoryHost({
      respond: (request) => {
        if (request.url === LOGIN_URL) {
          return {
            status: 200,
            body: JSON.stringify({ success: true, values: { s3: { access: "AK", secret: "SK" }, cookies: { "logged-in-user": "u", "logged-in-sig": "s" } } }),
          };
        }
        if (!(request.headers?.Authorization ?? "").startsWith("LOW AK")) return { status: 401, body: "unauthorized" };
        if (request.url.startsWith(`${COLLECTION_URL}/`)) return { status: 503, body: "Service Unavailable" };
        if (request.url !== COLLECTION_URL) return undefined;
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers?.Range ?? "");
        if (range === null) return { status: 200, body: collection };
        const start = range[1] === "" ? Math.max(0, collection.length - Number(range[2])) : Number(range[1]);
        const end = range[1] === "" || range[2] === "" ? collection.length - 1 : Math.min(Number(range[2]), collection.length - 1);
        ranges.push(`${start}-${end}`);
        return { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${collection.length}` }, body: collection.subarray(start, end + 1) };
      },
    });
    host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
    host.secrets.set(PASSWORD_SECRET, "correct horse");
    return { host, ranges };
  }

  it("is read from the collection ZIP by range, and verified", async () => {
    const { host, ranges } = collectionHost();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider()], {
      title: NAMED,
      parts: [NAMED_PART],
      platformSlug: "snes",
    });
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0].origin, "verified");
    assert.ok(ranges.length > 0, "the collection was read by range, not whole");
  });

  it("is refused when the copy's SHA-1 is not the DAT's", async () => {
    const { host } = collectionHost();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider()], {
      title: NAMED,
      parts: [{ ...NAMED_PART, sha1: "f".repeat(40) }],
      platformSlug: "snes",
    });
    assert.equal(answer.sources.length, 0);
  });
});

describe("a translated game's download job", () => {
  it("prepares the file from En-ROMs, which offers only an archive", async () => {
    const { host } = signedInHost(zipBuild([{ name: PART.rom, data: ROM }]));
    configure({ host });
    const body = { item: { title: "3x3 Eyes", hints: { platformSlug: "snes", parts: [PART] } }, partIndex: 0 };
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body })) as { progress?: string };
    assert.notEqual((await checkVerified(host, PART.sha1)).blob, null, job.progress);
    // The job's progress names where the bytes came from, which is how an owner tells this source served them.
    assert.match(job.progress ?? "", /: verified from En-ROMs\//, JSON.stringify(job));
  });
});

describe("the En-ROMs source", () => {
  it("answers on a platform with an enabled collection only", async () => {
    const enroms = new EnRomsProvider();
    assert.equal((await enroms.wrappers("x", { wanted: PART.rom, platformSlug: "snes" }))[0]?.url, GAME_ZIP_URL);
    assert.deepEqual(await enroms.wrappers("x", { wanted: "Some Game (Japan) [T-En by X].cue", platformSlug: "psx" }), []);
    assert.deepEqual(await enroms.wrappers("x", { wanted: PART.rom }), []);
    assert.equal(enroms.covers("snes"), true);
    assert.equal(enroms.covers("nes"), true);
    assert.equal(enroms.covers("psx"), true, "a disc platform's files are offered by their pinned checksums");
    assert.equal(enroms.covers("xbox360"), false);
  });

  it("names the ZIP by the machine, which has no space before the extension", async () => {
    const machine = "Super Mario RPG - Legend of the Seven Stars (USA) [T-En by LiThL vLH] [FastROM hack by kandowontu v1.1]";
    const [found] = await new EnRomsProvider().wrappers("x", { wanted: `${machine} .sfc`, platformSlug: "snes" });
    assert.equal(found?.name, `${machine}.zip`);
  });

  // #57, measured on the DATs: an MSX machine adds `(Cartridge)` or `(Floppy)` to its files' names, a
  // floppy game's disks carry `(Disk 1)`, and an X68000 game keeps its untranslated disks untagged. The
  // game's title is the machine's name (`groupGames`), so the ZIP is named by it first.
  const COLLECTION = (name: string) => encodeURIComponent(`${name}.zip`);

  it("names the ZIP by the game's title when the DAT's machine is not the file's name", async () => {
    const machine = "Illusion City (Japan) [T-En by A&L Software v0.5] [i] (Floppy)";
    const found = await new EnRomsProvider().wrappers(machine, { wanted: "Illusion City (Japan) (Disk 1) [T-En by A&L Software v0.5].dsk", platformSlug: "msx" });
    assert.equal(found[0]?.name, `${machine}.zip`);
    // The platform's three DATs are tried in turn: nothing stored says which one listed the game.
    assert.deepEqual(
      found.filter((candidate) => candidate.name === `${machine}.zip`).map((candidate) => decodeURIComponent(candidate.url.split("/").slice(-2)[0]!)),
      ["Microsoft - MSX [T-En] Collection (01-07-2024).zip", "Microsoft - MSX2 [T-En] Collection (01-07-2024).zip", "Microsoft - MSX Turbo-R [T-En] Collection (03-07-2021).zip"],
    );
    assert.ok(found.some((candidate) => candidate.url.includes(COLLECTION("Microsoft - MSX Turbo-R [T-En] Collection (03-07-2021)"))));
  });

  it("names the ZIP of a game whose name carries no translation tag", async () => {
    // Measured on the Super Famicom DAT (2026-12-17): some En-ROMs machines have no `[T-En` tag, and
    // the import lists them as translations all the same, so nothing in the name tells them apart.
    // (A file the collection does not hold costs one refused request: archive.org answers a 503.)
    const machine = "Final Fantasy VI (USA) [Woolsey Uncensored Edition by Rodimus Primal v3.06] [n]";
    const found = await new EnRomsProvider().wrappers(machine, { wanted: `${machine}.sfc`, platformSlug: "snes" });
    assert.deepEqual(found.map((candidate) => candidate.name), [`${machine}.zip`]);
  });

  it("answers a file whose DAT name opens the tag with a parenthesis", async () => {
    // Measured on the Famicom and Mega Drive DATs (#57): two machines write `(T-En by …`.
    const machine = "Devil Boy - Trap of Hell (Japan) (T-En by Me_Dave v1.1] [Add by Me_Dave v1.2) [i] [n]";
    const [found] = await new EnRomsProvider().wrappers(machine, { wanted: `${machine}.nes`, platformSlug: "nes" });
    assert.equal(found?.name, `${machine}.zip`);
  });

  it("answers an untranslated disk of a translated game", async () => {
    const machine = "Lagoon (Japan) [T-En by NLeseul v0.9b]";
    const [found] = await new EnRomsProvider().wrappers(machine, { wanted: "Lagoon (Japan) (Disk 1).xdf", platformSlug: "sharp-x68000" });
    assert.equal(found?.name, `${machine}.zip`);
  });

  it("is loaded with Internet Archive and asked before its search, and not without it", () => {
    const host = new MemoryHost();
    const keys = (enabled: string[]): string[] => orderProviders(loadProviders(host, { enabled }).providers).map((provider) => provider.key);
    assert.deepEqual(keys(["archive_org", "nopaystation"]), ["enroms", "picowesome", "archive_org", "nopaystation"]);
    assert.deepEqual(keys(["nopaystation"]), ["nopaystation"]);
  });
});

describe("a translated disc game from En-ROMs", () => {
  // A disc collection is a folder of per-game ZIPs of CHDs (PlayStation) or of loose files (PS2),
  // measured 2026-12-17; each file is pinned with its own checksums (`enroms-disc-files.ts`). A ZIP's
  // member is taken out alone by the host (ether#1618, `fetchToCache` with `member`), never the whole
  // ZIP: for PC-FX, 3DO and Neo Geo CD that ZIP is the collection's, 288 MB to 1.76 GB (ADR-0106).
  const DISC = "Aconcagua (Japan) (Disc 1) [T-En by Hilltop v1.0]";
  const GAME_ZIP = "Aconcagua (Japan) [T-En by Hilltop v1.0].zip";
  const CHD = utf8Encode("MComprHD, a translated disc in miniature");
  const FILE = { name: `${DISC}.chd`, at: `${GAME_ZIP}/${DISC}.chd`, size: CHD.length, crc32: "", sha1: sha1(CHD), chd: "c".repeat(40) };
  const DISC_PART = { rom: FILE.name, sha1: FILE.sha1, crc32: "", size: CHD.length };
  const FOLDER = "https://archive.org/download/En-ROMs/En-ROMs/";
  const ZIP_URL = FOLDER + encodeURIComponent("Sony - PlayStation [T-En] Collection") + "/" + encodeURIComponent(GAME_ZIP);
  const PS2 = "Kidou Senshi Gundam (Japan) [T-En by Kouryuu v1.0].chd";
  const PS2_CHD = utf8Encode("MComprHD, a translated PS2 disc");
  const PS2_FILE = { name: PS2, at: "", size: PS2_CHD.length, crc32: "", sha1: sha1(PS2_CHD), chd: "d".repeat(40) };
  const PS2_URL = FOLDER + encodeURIComponent("Sony - PlayStation 2 [T-En] Collection") + "/" + encodeURIComponent(PS2);
  const files = { "Sony - PlayStation [T-En] Collection (22-07-2024).zip": [FILE], "Sony - PlayStation 2 [T-En] Collection (25-07-2024).zip": [PS2_FILE] };

  function discHost(served: Record<string, Uint8Array>): { host: MemoryHost; fetched: string[] } {
    const fetched: string[] = [];
    const host = new MemoryHost({
      respond: (request) => {
        if (request.url === LOGIN_URL) {
          return {
            status: 200,
            body: JSON.stringify({ success: true, values: { s3: { access: "AK", secret: "SK" }, cookies: { "logged-in-user": "u", "logged-in-sig": "s" } } }),
          };
        }
        fetched.push(request.url);
        const bytes = served[request.url];
        if (bytes === undefined) return undefined;
        return (request.headers?.Authorization ?? "").startsWith("LOW AK") ? { status: 200, body: bytes } : { status: 401, body: "unauthorized" };
      },
    });
    host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
    host.secrets.set(PASSWORD_SECRET, "correct horse");
    return { host, fetched };
  }

  it("is taken alone out of its game's ZIP, signed, and verified by the pinned SHA-1", async () => {
    const { host, fetched } = discHost({ [ZIP_URL]: zipBuild([{ name: FILE.name, data: CHD }, { name: "Disc 2.chd", data: utf8Encode("the other disc") }]) });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider({ discFiles: files })], {
      title: "Aconcagua (Japan) [T-En by Hilltop v1.0]",
      parts: [DISC_PART],
      platformSlug: "psx",
    });
    assert.equal(answer.sources[0]?.origin, "verified", answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.size, CHD.length, "the disc's own bytes, not the ZIP");
    assert.deepEqual(fetched, [ZIP_URL]);
    assert.deepEqual(host.cached.map((request) => [request.url, request.member, request.connections]), [[ZIP_URL, FILE.name, 6]]);
    assert.equal(answer.archive, undefined, "a later disc is not looked for in a whole ZIP");
  });

  it("is not taken from the whole ZIP when its member is not there", async () => {
    const { host } = discHost({ [ZIP_URL]: zipBuild([{ name: "Renamed.chd", data: CHD }]) });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider({ discFiles: files })], {
      title: "Aconcagua (Japan) [T-En by Hilltop v1.0]",
      parts: [DISC_PART],
      platformSlug: "psx",
    });
    assert.ok(!answer.sources.some((source) => source.origin === "verified"), JSON.stringify(answer.sources));
    assert.ok(host.cached.every((request) => request.member !== undefined), "never the whole ZIP");
    assert.ok(answer.reasons.some((reason) => reason.includes("ZIP member not found")), answer.reasons.join(" | "));
  });

  it("is not verified when the copy in the ZIP is not the pinned file", async () => {
    const { host } = discHost({ [ZIP_URL]: zipBuild([{ name: FILE.name, data: utf8Encode("MComprHD, another disc") }]) });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider({ discFiles: files })], {
      title: "Aconcagua (Japan) [T-En by Hilltop v1.0]",
      parts: [DISC_PART],
      platformSlug: "psx",
    });
    assert.ok(!answer.sources.some((source) => source.origin === "verified"), JSON.stringify(answer.sources));
    assert.ok(answer.reasons.some((reason) => reason.includes(FILE.name) && reason.includes("not the catalogued file")), answer.reasons.join(" | "));
  });

  it("is taken from the collection ZIP when that holds it (PC-FX's `Discs/`)", async () => {
    const PCFX = "Farland Story FX (Japan) [T-En by Djlpap R2].chd";
    const bytes = utf8Encode("MComprHD, a PC-FX disc");
    const dat = "NEC - PC-FX [T-En] Collection (26-10-2021).zip";
    const collection = FOLDER + encodeURIComponent(dat);
    const { host, fetched } = discHost({ [collection]: zipBuild([{ name: `Discs/${PCFX}`, data: bytes }]) });
    const crc = (await import("node:zlib")).crc32(bytes).toString(16).padStart(8, "0");
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider({ discFiles: { [dat]: [{ name: PCFX, at: `Discs/${PCFX}`, size: bytes.length, crc32: crc, sha1: sha1(bytes), chd: "e".repeat(40) }] } })], {
      title: "Farland Story FX (Japan) [T-En by Djlpap R2]",
      parts: [{ rom: PCFX, sha1: sha1(bytes), crc32: crc, size: bytes.length }],
      platformSlug: "pc-fx",
    });
    assert.equal(answer.sources[0]?.origin, "verified", answer.reasons.join(" | "));
    assert.deepEqual(fetched, [collection]);
    assert.deepEqual(host.cached.map((request) => request.member), [`Discs/${PCFX}`]);
  });

  it("is remembered once verified, though a CHD in a ZIP is pinned with no SHA-1 of its own", async () => {
    // Pinned by range, a ZIP's CHD has its directory's CRC-32 and size and no SHA-1: the copy the job
    // proved must still be found again, or every request downloads it anew and a client waits forever.
    const crc = (await import("node:zlib")).crc32(CHD).toString(16).padStart(8, "0");
    const file = { ...FILE, crc32: crc, sha1: "" };
    const part = { rom: FILE.name, sha1: "", crc32: crc, size: CHD.length };
    const { host, fetched } = discHost({ [ZIP_URL]: zipBuild([{ name: FILE.name, data: CHD }]) });
    const provider = new EnRomsProvider({ discFiles: { "Sony - PlayStation [T-En] Collection (22-07-2024).zip": [file] } });
    const request = { title: "Aconcagua (Japan) [T-En by Hilltop v1.0]", parts: [part], platformSlug: "psx" };
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const first = await resolveItem(host, blobs, [provider], request);
    assert.equal(first.sources[0]?.origin, "verified", first.reasons.join(" | "));
    const again = await resolveItem(host, blobs, [provider], request);
    assert.equal(again.archive, undefined, `answered from the proved copy, not looked for again: ${again.reasons.join(" | ")}`);
    assert.equal(again.sources[0]?.origin, "verified", again.reasons.join(" | "));
    assert.deepEqual(fetched, [ZIP_URL], "the second request answers from the proved copy");
  });

  it("is downloaded alone when the collection holds it loose", async () => {
    const { host, fetched } = discHost({ [PS2_URL]: PS2_CHD });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new EnRomsProvider({ discFiles: files })], {
      title: "Kidou Senshi Gundam (Japan) [T-En by Kouryuu v1.0]",
      parts: [{ rom: PS2, sha1: PS2_FILE.sha1, crc32: "", size: PS2_CHD.length }],
      platformSlug: "ps2",
    });
    const source = answer.sources[0];
    assert.ok(source !== undefined, answer.reasons.join(" | "));
    assert.equal(source.origin, "verified");
    assert.deepEqual(fetched, [PS2_URL]);
  });

  it("offers nothing for a file no disc collection pins", async () => {
    const provider = new EnRomsProvider({ discFiles: files });
    assert.equal(await provider.verified("Rayman", { sha1: "a".repeat(40) }, {}), null);
  });
});
