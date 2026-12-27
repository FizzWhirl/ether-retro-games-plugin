// DAT parsing: the three dialects, the refusals, and chunked input.
//
// Fixtures are synthetic and mirror `tests/test_dat.py`, so the two
// implementations are held to the same cases. Checksums are made up: the tests
// need the shape of a DAT and the strength of the normalisation, not a real set.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DatFormatError, parseDat, parseSize, type DatRecord } from "../src/sources/dat.ts";

const CRC_A = "d1e0f5c1";
const SHA1_A = "a".repeat(40);

function xml(games: Array<[string, Array<Record<string, string>>]>, name = "Test System", version = "20260101"): string {
  const body = games
    .map(([gameName, roms]) => {
      const romTags = roms
        .map((attrs) =>
          `<rom ${Object.entries(attrs)
            .map(([key, value]) => `${key}="${value}"`)
            .join(" ")}/>`,
        )
        .join("");
      return `<game name="${gameName}"><description>${gameName}</description>${romTags}</game>`;
    })
    .join("");
  return (
    `<?xml version='1.0'?><datafile>` +
    `<header><name>${name}</name><version>${version}</version><date>2026-01-01</date></header>` +
    body +
    `</datafile>`
  );
}

async function collect(input: string | AsyncIterable<string>): Promise<{
  header: { name: string; version: string; date: string };
  records: DatRecord[];
  rejected: number;
}> {
  const records: DatRecord[] = [];
  const parse = await parseDat(input, { onRecord: (record) => records.push(record) });
  return { header: parse.header, records, rejected: parse.rejected };
}

async function* chunksOf(text: string, size: number): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}


describe("a MAME softlist's parent/clone data", () => {
  it("carries cloneof and the set name, which 1G1R groups on", async () => {
    // Measured on `gameboy.xml` at `mame0289`: 620 of 1,743 sets carry `cloneof`, and it is the
    // region grouping — `addfamj` and `addfamu` are both `cloneof="addfam"`. Discarding it left
    // 1G1R parsing titles for a relation the DAT had already stated.
    const xml = `<softwarelist name="gameboy" description="Nintendo Game Boy">
      <software name="addfam"><description>The Addams Family (Europe)</description>
        <part name="cart"><dataarea name="rom">
          <rom name="Addams Family, The (Europe).gb" size="131072" crc="aaaaaaaa" sha1="${"a".repeat(40)}"/>
        </dataarea></part></software>
      <software name="addfamu" cloneof="addfam"><description>The Addams Family (USA)</description>
        <part name="cart"><dataarea name="rom">
          <rom name="Addams Family, The (USA).gb" size="131072" crc="bbbbbbbb" sha1="${"b".repeat(40)}"/>
        </dataarea></part></software>
    </softwarelist>`;
    const records: DatRecord[] = [];
    await parseDat(xml, { onRecord: (record) => records.push(record) });
    const usa = records.find((record) => record.crc32 === "bbbbbbbb");
    const europe = records.find((record) => record.crc32 === "aaaaaaaa");
    assert.equal(europe?.setName, "addfam");
    assert.equal(europe?.cloneOf, undefined, "the parent names no parent");
    assert.equal(usa?.setName, "addfamu");
    assert.equal(usa?.cloneOf, "addfam", "and the clone points at the parent's set");
  });
});

describe("a MAME softlist's rows that are not files", () => {
  it("leaves out a nameless row with no checksum, which continues the file before it", async () => {
    // `neogeo.xml` at `mame0289`, `sengoku2`: read as a file, the row took the software's name and no
    // checksum, and the set could not be laid out as a ZIP (63 arcade sets, measured 2026-11-28).
    const xml = `<softwarelist name="neogeo" description="SNK Neo-Geo cartridges">
      <software name="sengoku2"><description>Sengoku 2 / Sengoku Denshou 2</description>
        <part name="cart" interface="neo_cart"><dataarea name="sprites" size="0x600000">
          <rom loadflag="load16_byte" name="040-c1.c1" offset="0x000000" size="0x100000" crc="faa8ea99" sha1="714575e57ea1990612f960ec42b38d2e157ad400" />
          <rom size="0x100000" offset="0x400000" loadflag="continue" />
          <rom loadflag="load16_byte" name="040-c2.c2" offset="0x000001" size="0x100000" crc="87d0ec65" sha1="23645e0cf859fb4cec3745b3846ca0ef64c689fb" />
        </dataarea></part></software>
    </softwarelist>`;
    const records: DatRecord[] = [];
    await parseDat(xml, { onRecord: (record) => records.push(record) });
    assert.deepEqual(
      records.map((record) => record.romName),
      ["040-c1.c1", "040-c2.c2"],
    );
    assert.equal(records[0]?.setName, "sengoku2");
  });
});

describe("Logiqx", () => {
  it("reads the header and one record", async () => {
    const result = await collect(
      xml([["Tetris (World)", [{ name: "Tetris (World).gb", size: "32768", crc: CRC_A, sha1: SHA1_A }]]]),
    );
    assert.equal(result.header.name, "Test System");
    assert.equal(result.header.version, "20260101");
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0]?.gameName, "Tetris (World)");
    assert.equal(result.records[0]?.romName, "Tetris (World).gb");
    assert.equal(result.records[0]?.size, 32768);
    assert.equal(result.records[0]?.crc32, CRC_A);
    assert.equal(result.records[0]?.acceptable, true);
  });

  it("yields one record per rom in a multi-rom game", async () => {
    const result = await collect(
      xml([
        [
          "Collection (World)",
          [
            { name: "One.gb", size: "1024", crc: CRC_A },
            { name: "Two.gb", size: "2048", crc: "1234abcd" },
          ],
        ],
      ]),
    );
    assert.equal(result.records.length, 2);
    assert.deepEqual(
      result.records.map((record) => record.romName),
      ["One.gb", "Two.gb"],
    );
  });

  it("keeps a rom with a checksum and no size, as unknown", async () => {
    const result = await collect(
      '<datafile><header><name>T</name><version>1</version></header>' +
        `<game name="No Size"><rom name="x.gb" crc="${CRC_A}"/></game></datafile>`,
    );
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0]?.size, null);
  });

  it("drops a rom with neither a checksum nor a size, and keeps the rest", async () => {
    const result = await collect(
      '<datafile><header><name>T</name><version>1</version></header>' +
        '<game name="Nothing"><rom name="x.gb"/></game>' +
        `<game name="Something"><rom name="y.gb" size="10"/></game></datafile>`,
    );
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0]?.gameName, "Something");
  });

  it("records a bad dump as unacceptable rather than dropping it", async () => {
    const result = await collect(
      xml([
        ["Good (World)", [{ name: "Good.gb", size: "10", crc: CRC_A }]],
        ["Bad (World)", [{ name: "Bad.gb", size: "20", crc: "1234abcd", status: "baddump" }]],
      ]),
    );
    assert.equal(result.records.length, 2);
    assert.equal(result.rejected, 1);
    assert.equal(result.records[1]?.acceptable, false);
  });

  it("decodes entities and quotes containing >", async () => {
    const result = await collect(
      '<datafile><header><name>A &amp; B</name><version>1</version></header>' +
        `<game name="A &gt; B"><rom name="A &gt; B.gb" size="1" crc="${CRC_A}"/></game></datafile>`,
    );
    assert.equal(result.header.name, "A & B");
    assert.equal(result.records[0]?.gameName, "A > B");
    assert.equal(result.records[0]?.romName, "A > B.gb");
  });

  it("parses a namespaced document", async () => {
    const result = await collect(
      '<l:datafile xmlns:l="https://example.invalid/logiqx"><l:header><l:name>NS</l:name></l:header>' +
        `<l:game name="G"><l:rom name="g.gb" size="4" crc="${CRC_A}"/></l:game></l:datafile>`,
    );
    assert.equal(result.header.name, "NS");
    assert.equal(result.records.length, 1);
  });

  it("parses identically one character at a time", async () => {
    const text = xml([["Tetris (World)", [{ name: "Tetris (World).gb", size: "32768", crc: CRC_A }]]]);
    const whole = await collect(text);
    const split = await collect(chunksOf(text, 1));
    assert.deepEqual(split.records, whole.records);
    assert.deepEqual(split.header, whole.header);
  });

  it("parses identically with awkward chunk boundaries", async () => {
    const text = xml([["G", [{ name: "g.gb", size: "1", crc: CRC_A }]]]);
    for (const size of [2, 3, 5, 7, 11, 13]) {
      const result = await collect(chunksOf(text, size));
      assert.equal(result.records.length, 1, `chunk size ${size}`);
      assert.equal(result.records[0]?.romName, "g.gb", `chunk size ${size}`);
    }
  });
});

describe("clrmamepro", () => {
  const SOS = `clrmamepro (
  name "Test System"
  version "2023.1.22"
)
game (
  name "Chrono Trigger (USA)"
  rom ( name "CHRONO TRIGGER.smc" crc 1239A386 )
)
game (
  name "Two Rom (Japan)"
  rom ( name "a.smc" crc 11111111 )
  rom ( name "b.smc" crc 22222222 size 1024 )
)
`;

  it("reads the header and every rom (with plain hex checksum and unquoted value)", async () => {
    const result = await collect(SOS);
    assert.equal(result.header.name, "Test System");
    assert.equal(result.header.version, "2023.1.22");
    assert.equal(result.records.length, 3);
    assert.deepEqual(
      result.records.map((record) => record.romName),
      ["CHRONO TRIGGER.smc", "a.smc", "b.smc"],
    );
    assert.equal(result.records[2]?.size, 1024);
  });

  it("parses identically when the text is split mid-quote", async () => {
    for (const size of [1, 3, 7, 17]) {
      const result = await collect(chunksOf(SOS, size));
      assert.equal(result.records.length, 3, `chunk size ${size}`);
      assert.equal(result.records[0]?.gameName, "Chrono Trigger (USA)", `chunk size ${size}`);
    }
  });

  it("refuses nesting deep enough to be binary", async () => {
    const deep = "clrmamepro (" + "filler (".repeat(200) + ")".repeat(200);
    await assert.rejects(() => collect(deep), (error: unknown) => {
      assert.ok(error instanceof DatFormatError);
      assert.match(error.message, /nesting/);
      return true;
    });
  });
});

describe("MAME software list", () => {
  it("is detected through a long licence comment", async () => {
    const padding = "x".repeat(6000);
    const text = `<?xml version="1.0"?>
<!DOCTYPE softwarelist SYSTEM "softwarelist.dtd">
<!--
${padding}
-->
<softwarelist name="a5200" description="Atari 5200">
  <software name="aep"><description>A.E. (prototype)</description>
    <part name="cart"><dataarea name="rom" size="16384">
      <rom name="aep.bin" size="16384" crc="35484751" sha1="${"a".repeat(40)}"/>
    </dataarea></part>
  </software>
</softwarelist>`;
    const result = await collect(text);
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0]?.gameName, "A.E. (prototype)");
    assert.equal(result.records[0]?.romName, "aep.bin");
  });

  it("leaves out a disk, whose SHA-1 is a CHD's and not any file's", async () => {
    // Measured live: a disc game's catalogue hash was the CHD's, so its real `.bin` could never match.
    const text = `<softwarelist name="x" description="X">
      <software name="disc"><description>Disc Game</description>
        <part name="cd"><diskarea name="cdrom"><disk sha1="${"b".repeat(40)}"/></diskarea></part>
      </software>
      <software name="cart"><description>Cart Game</description>
        <part name="cart"><dataarea name="rom" size="4"><rom name="cart.bin" size="4" crc="01020304" sha1="${"c".repeat(40)}"/></dataarea></part>
      </software></softwarelist>`;
    const result = await collect(text);
    assert.deepEqual(result.records.map((record) => record.romName), ["cart.bin"]);
  });
});

describe("refusals", () => {
  it("names a ZIP rather than parsing its bytes as text", async () => {
    await assert.rejects(() => collect("PK\u0003\u0004rest of the archive"), (error: unknown) => {
      assert.ok(error instanceof DatFormatError);
      assert.match(error.message, /ZIP/);
      return true;
    });
  });

  it("names gzip", async () => {
    await assert.rejects(() => collect("\u001f\u008b\u0008rest"), (error: unknown) => {
      assert.ok(error instanceof DatFormatError);
      assert.match(error.message, /gzip/);
      return true;
    });
  });

  it("names an HTML error page instead of reporting zero records", async () => {
    await assert.rejects(() => collect("<!DOCTYPE html><html><body>Not Found</body></html>"), (error: unknown) => {
      assert.ok(error instanceof DatFormatError);
      assert.match(error.message, /HTML/);
      return true;
    });
  });

  it("refuses a document that parses to nothing", async () => {
    await assert.rejects(
      () => collect("<datafile><header><name>T</name></header></datafile>"),
      (error: unknown) => {
        assert.ok(error instanceof DatFormatError);
        assert.match(error.message, /no records/);
        return true;
      },
    );
  });
});

describe("size normalisation", () => {
  it("reads decimal, hex, and refuses everything else", () => {
    assert.equal(parseSize("32768"), 32768);
    assert.equal(parseSize("0x100000"), 0x100000);
    assert.equal(parseSize(""), null);
    assert.equal(parseSize("1mb"), null);
    assert.equal(parseSize("-1"), null);
  });
});
