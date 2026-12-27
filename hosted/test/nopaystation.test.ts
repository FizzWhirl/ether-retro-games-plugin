// NoPayStation's PlayStation 3 catalogue: parsing, the package a file names, and a game's licence
// (ADR-0090). The PSN games built from it are in `psn.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NoPayStationProvider } from "../src/providers/nopaystation.ts";
import { MAX_CATALOGUE_BYTES, catalogueBody, licenceContentId, packageName, parseCatalogue, parseSize, rapBytes } from "../src/sources/psn.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { ADD_ONS_TSV, TSV } from "./nps-fixture.ts";

function provider(body = TSV): { nps: NoPayStationProvider; fetches: () => number } {
  const host = new MemoryHost();
  let fetches = 0;
  host.http.fetch = async (request) => {
    fetches += 1;
    return { status: 200, headers: {}, body: request.url.includes("PS3_DLCS") ? ADD_ONS_TSV : body };
  };
  return { nps: new NoPayStationProvider(host), fetches: () => fetches };
}

describe("parsing the catalogue", () => {
  it("keeps only rows with a package, named by the last part of the link", () => {
    const rows = parseCatalogue(TSV);
    assert.deepEqual(rows.map((row) => row.packageName), ["AbCdEf.pkg", "Free.pkg", "abc.pkg"]);
    assert.equal(packageName("http://host/a/b/c.pkg?query#x"), "c.pkg");
  });

  it("reads the licence key, a free game, and a key the catalogue lacks", () => {
    const [paid, free, lacking] = parseCatalogue(TSV);
    assert.equal(paid?.rap, "1763B2473C1553028847437992400021");
    assert.equal(paid?.rapRequired, true);
    assert.equal(free?.rap, null);
    assert.equal(free?.rapRequired, false);
    assert.equal(lacking?.rap, null);
    assert.equal(lacking?.rapRequired, true);
  });

  it("reads every spelling of a game that needs no licence", () => {
    // Measured 2026-12-16: 659 rows say NOT REQUIRED, 4 digital manuals NOT NEEDED, a trial N/A.
    for (const spelling of ["NOT REQUIRED", "NOT NEEDED", "N/A", "not needed"]) {
      const body = TSV.split("\r\n")[0] + "\r\nNPEB00002\tEU\tManual\thttp://zeus.dl.playstation.net/m.pkg\t" + spelling + "\tEP0001-NPEB00002_00-MANUAL0000000000\t\t\t20000000\t\r\n";
      assert.equal(parseCatalogue(body)[0]?.rapRequired, false, spelling);
    }
  });

  it("reads a size only when the unit makes it unambiguous", () => {
    assert.equal(parseSize("134156736"), 134_156_736);
    assert.equal(parseSize("4.7"), Math.trunc(4.7 * 1024 ** 3));
    assert.equal(parseSize("512M"), 512 * 1024 ** 2);
    assert.equal(parseSize("4"), null);
    assert.equal(parseSize(""), null);
  });

  it("refuses a body with no header, an error answer, and one too large to hold", () => {
    assert.throws(() => parseCatalogue(""), /no header/);
    assert.throws(() => parseCatalogue("<html>\n<body>Just a moment...</body></html>"), /not a catalogue/);
    assert.throws(() => catalogueBody({ status: 503, body: "" }, "u"), /answered 503/);
    assert.throws(() => catalogueBody({ status: 200, body: "x".repeat(MAX_CATALOGUE_BYTES + 1) }, "u"), /refusing/);
  });
});

describe("a licence", () => {
  it("is the key's 16 bytes, whose SHA-1 is No-Intro's record of the .rap", () => {
    const bytes = rapBytes("1763B2473C1553028847437992400021");
    assert.equal(bytes.length, 16);
    assert.equal(bytes[0], 0x17);
    assert.equal(bytes[15], 0x21);
    assert.equal(sha1Hex(bytes), sha1Hex(Uint8Array.from(Buffer.from("1763B2473C1553028847437992400021", "hex"))));
  });

  it("is named by its content id", () => {
    assert.equal(licenceContentId("UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap"), "UP0102-NPUB30024_00-1942JOINTSTRIKE0");
    assert.equal(licenceContentId("game.pkg"), null);
  });

  it("is given for a content id the catalogue has a key for, and not otherwise", async () => {
    const { nps } = provider();
    assert.deepEqual(await nps.licence("UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap"), rapBytes("1763B2473C1553028847437992400021"));
    assert.equal(await nps.licence("EP0001-NPEB00001_00-FREEGAME00000000.rap"), null);
    assert.equal(await nps.licence("UP0000-BLUS30001_00-BIGADV0000000000.rap"), null);
  });
});

describe("a trial's unlock", () => {
  it("is found in the add-ons catalogue, package and licence", async () => {
    const { nps } = provider();
    const [found] = await nps.candidates("Free Game (Europe) (PSN)", "Unlock.pkg");
    assert.equal(found?.url, "http://ares.dl.playstation.net/cdn/EP0001/NPEB00001_00/Unlock.pkg");
    assert.deepEqual(await nps.licence("EP0001-NPEB00001_00-FREEGAMEFULL0000.rap"), rapBytes("AF521789F9BA4E167962F953BFA04100"));
  });

  it("costs no add-ons read when the games catalogue names the file", async () => {
    const { nps, fetches } = provider();
    await nps.candidates("", "AbCdEf.pkg");
    await nps.licence("UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap");
    assert.equal(fetches(), 1);
  });
});

describe("the package a file names", () => {
  it("is found by its file name, with the catalogue's size and no digest", async () => {
    const { nps } = provider();
    const [found, ...rest] = await nps.candidates("1942 - Joint Strike (USA) (PSN)", "AbCdEf.pkg");
    assert.equal(rest.length, 0);
    assert.equal(found?.url, "http://zeus.dl.playstation.net/cdn/UP0102/NPUB30024_00/AbCdEf.pkg");
    assert.equal(found?.size, 134_156_736);
    assert.equal(found?.sha1, "", "the host hashes it against the record");
  });

  it("is nothing for a disc image or a title alone: a package never matches a disc", async () => {
    const { nps, fetches } = provider();
    assert.deepEqual(await nps.candidates("1942 - Joint Strike", "1942 - Joint Strike (USA).iso"), []);
    assert.equal(fetches(), 0, "a file that is not a package costs nothing");
    assert.deepEqual(await nps.candidates("1942", "Other.pkg"), []);
  });

  it("reads the catalogue once inside its time to live", async () => {
    const { nps, fetches } = provider();
    await nps.candidates("", "AbCdEf.pkg");
    await nps.candidates("", "Free.pkg");
    await nps.licence("UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap");
    assert.equal(fetches(), 1);
  });

  it("covers PlayStation 3 alone", () => {
    const { nps } = provider();
    assert.equal(nps.covers("ps3"), true);
    for (const slug of ["psx", "psp", "snes"]) assert.equal(nps.covers(slug), false, slug);
  });
});
