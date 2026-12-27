// En-ROMs (#53): a platform's import reads its zipped En-ROMs DAT and lists the fan translations.
//
// End to end over `MemoryHost`, as the ingest tests do: the DAT is a ZIP holding one `.dat`, read
// through the host's archive API, merged with the platform's own source, and stored.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { IndexCatalogue } from "../src/index-catalogue.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { DEFAULT_LISTED, isListed } from "../src/sources/release-kinds.ts";
import { ENROMS_COLLECTIONS, ENROMS_DISC_SLUGS, ENROMS_SLUGS, ENROMS_ZIPPED_SLUGS, enRomsDatUrl, enRomsDiscGames, enRomsOf } from "../src/sources/enroms.ts";
import type { DatRecord } from "../src/sources/dat.ts";
import { ENROMS_DISC_FILES } from "../src/sources/enroms-disc-files.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { archiveOrgKeys, signedDownload } from "../scripts/catalogue-enroms.ts";

const SNES = PINNED_PLATFORMS.find((platform) => platform.slug === "snes")!;

/** A Hasheous dump with one plain game, the shape the real dump uses, and a file per further `[name, sha1]`. */
function snesDump(more: Array<[string, string]> = []): Uint8Array {
  const entry = (name: string, file: string, crc: string, sha1: string, country: Record<string, string>) => ({
    Name: name,
    Attributes: [{ attributeName: "ROMs", Value: [{ Name: file, Size: 4096, Crc: crc, Sha1: sha1, SignatureSource: "NoIntros", Country: country }] }],
  });
  const games = [
    entry("Alpha", "Alpha (USA).sfc", "11111111", "1".repeat(40), { US: "United States" }),
    ...more.map(([name, sha1]) => entry(name, `${name}.sfc`, "99999999", sha1, { JP: "Japan" })),
  ];
  return zipBuild(games.map((game, at) => ({ name: `${game.Name} (${at + 9}).json`, data: utf8Encode(JSON.stringify(game)) })));
}

const TRANSLATED = "Beta (Japan) [T-En by Someone v1.0]";

/** A DAT `<machine>` with one rom, named `<machine>.<extension>`. */
function machine(name: string, extension: string, sha1: string): string {
  return `\t<machine name="${name}">
\t\t<description>${name}</description>
\t\t<rom name="${name}.${extension}" size="8192" crc="${sha1.slice(0, 8)}" md5="${"3".repeat(32)}" sha1="${sha1}"/>
\t</machine>
`;
}

/** An En-ROMs DAT as archive.org ships it: a ZIP holding one Logiqx `.dat`, with any `more` machines. */
function enRomsDat(more = ""): Uint8Array {
  const dat = `<?xml version="1.0" encoding="UTF-8"?>
<datafile>
\t<header><name>Nintendo - Super Famicom [T-En] Collection</name></header>
\t<machine name="${TRANSLATED}">
\t\t<description>${TRANSLATED}</description>
\t\t<rom name="${TRANSLATED}.sfc" size="8192" crc="22222222" md5="${"3".repeat(32)}" sha1="${"2".repeat(40)}"/>
\t</machine>
\t<machine name="_Nintendo Super Famicom [T-En] Docs">
\t\t<description>_Nintendo Super Famicom [T-En] Docs</description>
\t\t<rom name="Beta (Japan) [T-En by Someone v1.0].txt" size="100" crc="44444444" md5="${"5".repeat(32)}" sha1="${"4".repeat(40)}"/>
\t</machine>
\t<machine name="Gamma (Japan) [T-En by Someone v1.0] [req BS-X bios]">
\t\t<description>Gamma (Japan) [T-En by Someone v1.0] [req BS-X bios]</description>
\t\t<rom name="Gamma (Japan) [T-En by Someone v1.0] [req BS-X bios].bs" size="100" crc="66666666" md5="${"7".repeat(32)}" sha1="${"6".repeat(40)}"/>
\t</machine>
${more}</datafile>
`;
  return zipBuild([{ name: "Nintendo - Super Famicom [T-En] Collection (01-01-2024).dat", data: utf8Encode(dat) }]);
}

function snesImport(archiveAccount?: () => Promise<boolean>, dump: Uint8Array = snesDump(), dat: Uint8Array = enRomsDat()) {
  const network = {
    [SNES.url!]: { bytes: dump, contentType: "application/zip" },
    [enRomsDatUrl(enRomsOf("snes")[0]!)]: { bytes: dat, contentType: "application/zip" },
  };
  const host = new MemoryHost({ network });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, ...(archiveAccount === undefined ? {} : { archiveAccount }) });
  return { host, store, ingest };
}

describe("an En-ROMs DAT in a platform's import", () => {
  it("lists its games as translations, with the DAT's names and SHA-1s", async () => {
    const { store, ingest } = snesImport(async () => true);
    const step = await ingest.platform("snes");
    assert.equal(step.state, "ingested", step.detail);

    const games = await store.games("snes", 0, 10);
    const translated = games.find((game) => game.title === TRANSLATED);
    assert.ok(translated, `expected ${TRANSLATED} among ${games.map((game) => game.title).join(", ")}`);
    assert.equal(translated.kind, "translation");
    assert.equal(translated.parts[0]?.rom, `${TRANSLATED}.sfc`);
    assert.equal(translated.parts[0]?.sha1, "2".repeat(40));
    assert.ok(games.some((game) => game.title.startsWith("Alpha")), "the platform's own games stay");

    const hit = await store.bySha1("2".repeat(40), ["snes"]);
    assert.equal(hit?.part.rom, `${TRANSLATED}.sfc`);
  });

  it("lists only the files the platform plays: never the collection's documents", async () => {
    // The Super Famicom DAT carries a "Docs" entry of 342 readmes, and Satellaview `.bs` files.
    const { store, ingest } = snesImport(async () => true);
    await ingest.platform("snes");
    const titles = (await store.games("snes", 0, 10)).map((game) => game.title);
    assert.deepEqual(titles.filter((title) => title.includes("[T-En")), [TRANSLATED]);
  });

  it("is gone when fan translations are not listed", async () => {
    const { store, ingest } = snesImport(async () => true);
    await ingest.platform("snes");
    const withoutTranslations = new Set([...DEFAULT_LISTED].filter((kind) => kind !== "translation"));
    const listed = (await store.games("snes", 0, 10)).filter((game) => isListed(game.kind, withoutTranslations));
    assert.deepEqual(
      listed.map((game) => game.title).filter((title) => title.includes("[T-En")),
      [],
    );
    assert.ok(listed.length > 0, "the platform's own games are still listed");
  });

  it("lists every En-ROMs game as a fan translation, tagged or not, unless its name says it is worse", async () => {
    // Measured on the DATs (2026-12-17): some machines carry no `[T-En` tag at all, and a hack of a
    // translation is still a hack.
    const untagged = "Final Fantasy VI (USA) [Woolsey Uncensored Edition by Rodimus Primal v3.06] [n]";
    const hacked = "Delta (Japan) [T-En by Someone v1.0] [h]";
    const more = machine(untagged, "sfc", "8".repeat(40)) + machine(hacked, "sfc", "9".repeat(40));
    const { store, ingest } = snesImport(async () => true, snesDump(), enRomsDat(more));
    await ingest.platform("snes");
    const games = await store.games("snes", 0, 10);
    assert.equal(games.find((game) => game.title === untagged)?.kind, "translation");
    assert.equal(games.find((game) => game.title === hacked)?.kind, "hack");
  });

  it("marks the games only En-ROMs supplies, for a publish without an account to leave out (#56)", async () => {
    const { store, ingest } = snesImport(async () => true);
    await ingest.platform("snes");
    const translated = (await store.games("snes", 0, 10)).find((game) => game.title === TRANSLATED)!;
    assert.deepEqual((await store.platform("snes"))?.accountOnly, [translated.id]);
    assert.equal((await store.platform("snes"))?.withoutEnRoms, undefined, "read with an account, nothing to import again");
  });

  it("answers no lookup of a game only En-ROMs supplies without an account, and every lookup with one", async () => {
    // The index keeps every game; a platform whose record cannot be read answers its whole index, and a hash or
    // id lookup reads the index directly. None of them may offer what nothing could download.
    const { store, ingest } = snesImport(async () => true);
    await ingest.platform("snes");
    const translated = (await store.games("snes", 0, 10)).find((game) => game.title === TRANSLATED)!;
    for (const account of [false, true]) {
      const catalogue = new IndexCatalogue(store, async () => Promise.reject(new Error("kv unavailable")), null, undefined, async () => account);
      const found = (game: { title: string } | null) => (game?.title ?? null) === TRANSLATED;
      assert.equal(found(await catalogue.bySha1("2".repeat(40))), account, `by SHA-1, account ${account}`);
      assert.equal(found(await catalogue.byCrc32("22222222", 8192)), account, `by CRC-32, account ${account}`);
      assert.equal(found(await catalogue.item(translated.id)), account, `by id, account ${account}`);
      const searched = await catalogue.page({ platformSlug: "snes", search: "beta", offset: 0, limit: 10 });
      assert.equal(searched.items.some(found), account, `search, account ${account}`);
      const listed = await catalogue.page({ platformSlug: "snes", offset: 0, limit: 10 });
      assert.equal(listed.items.some(found), account, `page, account ${account}`);
      assert.equal((await catalogue.externalIds("snes")).length, account ? 2 : 1, `identifiers, account ${account}`);
      assert.ok(await catalogue.bySha1("1".repeat(40)), "the platform's own game always answers");
    }
  });

  it("does not mark a game another source lists too", async () => {
    // The dump lists the same translated file under its own name: the game has a copy without En-ROMs.
    const { store, ingest } = snesImport(async () => true, snesDump([["Beta (Japan) [T+Eng]", "2".repeat(40)]]));
    await ingest.platform("snes");
    const titles = (await store.games("snes", 0, 10)).map((game) => game.title);
    assert.ok(titles.includes("Beta (Japan) [T+Eng]") && !titles.includes(TRANSLATED), `the En-ROMs copy joins the dump's game: ${titles.join(", ")}`);
    assert.equal((await store.platform("snes"))?.accountOnly, undefined);
  });

  it("is left out, and the log says why, without an archive.org account", async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      for (const account of [async () => false, undefined]) {
        lines.length = 0;
        const { store, ingest } = snesImport(account);
        const step = await ingest.platform("snes");
        assert.equal(step.state, "ingested", step.detail);
        const titles = (await store.games("snes", 0, 10)).map((game) => game.title);
        assert.ok(!titles.includes(TRANSLATED), "no En-ROMs game without an account");
        assert.ok(titles.some((title) => title.startsWith("Alpha")), "the rest of the platform is unchanged");
        assert.ok(lines.some((line) => /En-ROMs/.test(line) && /archive\.org account/.test(line)), `expected a log line, saw ${lines.join(" | ")}`);
        // So a saved account later re-imports it (`reimportWork`).
        assert.equal((await store.platform("snes"))?.withoutEnRoms, true);
      }
    } finally {
      console.log = log;
    }
  });
});

describe("an En-ROMs disc DAT in a platform's import", () => {
  // A disc DAT files every disc under one `Discs` machine as a `<disk>` whose SHA-1 is its CHD header's
  // (measured 2026-12-17), so each is joined to its pinned file in the collection (`enroms-disc-files.ts`).
  const PSX = PINNED_PLATFORMS.find((platform) => platform.slug === "psx")!;
  const entry = enRomsOf("psx")[0]!;
  const pinned = ENROMS_DISC_FILES[entry.dat] ?? [];
  const twoDiscs = pinned.filter((file) => /\(Disc [12]\) \(Rev 1\) \[T-En by Load Word Team v1\.1\]/.test(file.name));
  const oneDisc = pinned.find((file) => file.name.startsWith("Fantastic Night Dreams - Cotton Original"))!;
  const disk = (name: string, sha1: string) => `\t\t<disk name="${name.replace(/\.chd$/, "").replace(/&/g, "&amp;")}" sha1="${sha1}"/>\n`;

  function psxImport(disks: string): { store: IndexStore; ingest: Ingest } {
    const dump = zipBuild([
      {
        name: "Plain (USA) (1).json",
        data: utf8Encode(JSON.stringify({ Name: "Plain (USA)", Attributes: [{ attributeName: "ROMs", Value: [
                { Name: "Plain (USA).cue", Size: 100, Crc: "11111111", Sha1: "1".repeat(40), SignatureSource: "Redump", Country: { US: "United States" } },
                { Name: "Plain (USA).bin", Size: 1000, Crc: "33333333", Sha1: "3".repeat(40), SignatureSource: "Redump", Country: { US: "United States" } },
              ],
            },
          ],
        }),
      ),
      },
    ]);
    const dat = `<?xml version="1.0" encoding="UTF-8"?>
<datafile>
\t<header><name>Sony - PlayStation [T-En] Collection</name></header>
\t<machine name="_Sony PlayStation [T-En] Docs">
\t\t<description>_Sony PlayStation [T-En] Docs</description>
\t\t<rom name="Fantastic Night Dreams.txt" size="100" crc="44444444" md5="${"5".repeat(32)}" sha1="${"4".repeat(40)}"/>
\t</machine>
\t<machine name="Discs">
\t\t<description>Discs</description>
${disks}\t</machine>
</datafile>
`;
    const network = {
      [PSX.url!]: { bytes: dump, contentType: "application/zip" },
      [enRomsDatUrl(entry)]: { bytes: zipBuild([{ name: "Sony - PlayStation [T-En] Collection (22-07-2024).dat", data: utf8Encode(dat) }]), contentType: "application/zip" },
    };
    const host = new MemoryHost({ network });
    const store = new IndexStore(host.kv, host);
    return { store, ingest: new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, archiveAccount: async () => true }) };
  }

  it("lists each disc game as translations of its pinned CHDs, a multi-disc game as one game of its discs", async () => {
    assert.equal(twoDiscs.length, 2, "Ace Combat 3's two discs are pinned");
    const { store, ingest } = psxImport([oneDisc, ...twoDiscs].map((file) => disk(file.name, file.chd!)).join(""));
    const step = await ingest.platform("psx");
    assert.equal(step.state, "ingested", step.detail);
    const games = await store.games("psx", 0, 10);
    const single = games.find((game) => game.parts[0]?.rom === oneDisc.name)!;
    assert.equal(single.kind, "translation");
    assert.deepEqual(single.parts.map((part) => [part.rom, part.size, part.sha1, part.crc32]), [[oneDisc.name, oneDisc.size, oneDisc.sha1, oneDisc.crc32]]);
    const multi = games.find((game) => game.parts.some((part) => part.rom === twoDiscs[0]!.name))!;
    assert.equal(multi.title, "Ace Combat 3 - Electrosphere (Japan, Asia) (Rev 1) [T-En by Load Word Team v1.1]");
    assert.deepEqual(multi.parts.map((part) => part.rom), twoDiscs.map((file) => file.name));
    assert.ok(games.some((game) => game.title === "Plain (USA)"), "the platform's own games stay");
    assert.ok(!games.some((game) => game.title === "Discs" || game.title.startsWith("_")), "neither the Discs machine nor the docs is a game");
  });

  it("leaves out a whole multi-disc game when one of its discs is not the pinned one", async () => {
    const { store, ingest } = psxImport(disk(twoDiscs[0]!.name, twoDiscs[0]!.chd!) + disk(twoDiscs[1]!.name, "f".repeat(40)));
    await ingest.platform("psx");
    assert.ok(!(await store.games("psx", 0, 10)).some((game) => game.title.startsWith("Ace Combat 3")), "half a game is no game");
  });

  it("leaves out a disc whose CHD is not the pinned one", async () => {
    const { store, ingest } = psxImport(disk(oneDisc.name, "f".repeat(40)));
    await ingest.platform("psx");
    assert.ok(!(await store.games("psx", 0, 10)).some((game) => game.parts[0]?.rom === oneDisc.name));
  });

  it("lists a 3DS translation as its .3ds, then the update beside it", async () => {
    const N3DS = PINNED_PLATFORMS.find((platform) => platform.slug === "3ds")!;
    const entry3ds = enRomsOf("3ds")[0]!;
    const game = "Monster Hunter Stories (Japan) [T-En by Dasding v1.3] [i]";
    const files = (ENROMS_DISC_FILES[entry3ds.dat] ?? []).filter((file) => file.at.startsWith(`${game}.zip/`));
    assert.equal(files.length, 2);
    const rom = (file: (typeof files)[number]) =>
      `\t\t<rom name="${file.name}" size="${file.size}" crc="${file.crc32}" md5="${"3".repeat(32)}" sha1="${file.sha1}"/>\n`;
    const dat = `<?xml version="1.0" encoding="UTF-8"?>
<datafile>
\t<header><name>Nintendo - Nintendo 3DS [T-En] Collection</name></header>
\t<machine name="${game}">
\t\t<description>${game}</description>
${[...files].sort((a, b) => (a.name < b.name ? -1 : 1)).map(rom).join("")}\t</machine>
</datafile>
`;
    const dump = zipBuild([
      { name: "Plain (USA) (1).json", data: utf8Encode(JSON.stringify({ Name: "Plain (USA)", Attributes: [{ attributeName: "ROMs", Value: [{ Name: "Plain (USA).3ds", Size: 4096, Crc: "11111111", Sha1: "1".repeat(40), SignatureSource: "NoIntros", Country: { US: "United States" } }] }] })) },
    ]);
    const host = new MemoryHost({
      network: {
        [N3DS.url!]: { bytes: dump, contentType: "application/zip" },
        [enRomsDatUrl(entry3ds)]: { bytes: zipBuild([{ name: "Nintendo - Nintendo 3DS [T-En] Collection (16-02-2024).dat", data: utf8Encode(dat) }]), contentType: "application/zip" },
      },
    });
    const store = new IndexStore(host.kv, host);
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, archiveAccount: async () => true });
    assert.equal((await ingest.platform("3ds")).state, "ingested");
    const listed = (await store.games("3ds", 0, 10)).find((each) => each.title === game)!;
    assert.equal(listed.kind, "translation");
    assert.deepEqual(listed.parts.map((part) => part.rom), ["Monster Hunter Stories (Japan).3ds", "Monster Hunter Stories (Japan) (v1.3.0) (Update) [T-En by Dasding v1.3] [i].cia"]);
  });
});

describe("a disc DAT's games (enRomsDiscGames)", () => {
  const record = (gameName: string, romName: string): DatRecord => ({ gameName, romName, size: 1, crc32: "", md5: "", sha1: "", status: "", acceptable: true });
  const files = (slug: string, records: DatRecord[]) => enRomsDiscGames(enRomsOf(slug)[0]!, records).map((each) => each.romName);

  it("reads a 3DS translation's update or DLC after its .3ds, and leaves out a game no client boots", () => {
    const stories = "Monster Hunter Stories (Japan) [T-En by Dasding v1.3] [i]";
    const slime = "Dragon Quest Heroes - Rocket Slime 3 (Japan) [T-En by Fan Translators International v1.0 RC1] [n]";
    assert.deepEqual(
      files("3ds", [
        record("_Nintendo 3DS [T-En] Docs", "_READ THIS_.txt"),
        record(stories, "Monster Hunter Stories (Japan) (v1.3.0) (Update) [T-En by Dasding v1.3] [i].cia"),
        record(stories, "Monster Hunter Stories (Japan).3ds"),
        record(slime, `${slime}.cia`),
        record(slime, "fti\\rocket_slime_3ds\\tables.bin"),
      ]),
      ["Monster Hunter Stories (Japan).3ds", "Monster Hunter Stories (Japan) (v1.3.0) (Update) [T-En by Dasding v1.3] [i].cia"],
    );
    assert.deepEqual(files("3ds", [record("Alone", "Alone (DLC).cia")]), [], "an add-on alone is no game");
  });

  it("reads a PS3 translation's ISO, then the packages beside it, leaving out its folders", () => {
    const basara = "Sengoku Basara 4 (Japan, Asia) [T-En by Sengoku Basara Team v0.85]";
    const troopers = "E.X. Troopers (Japan) [T-En by Fan Translators International v1.0.2]";
    assert.deepEqual(
      files("ps3", [
        record(basara, "BLJM-61248 Update v1.02.pkg"),
        record(basara, "BLJM-61248.iso"),
        record(basara, "DLC\\BLJM-61248 DLC Pack v2.pkg"),
        record(troopers, "BLJM-60528.iso"),
        record(troopers, "BLJM60528SAVE0\\PARAM.SFO"),
      ]),
      ["BLJM-61248.iso", "BLJM-61248 Update v1.02.pkg", "BLJM-60528.iso"],
    );
  });

  it("pins every file of PS3's sixteen games, 3DS's fifteen and Xbox's seven", () => {
    const pinnedOf = (slug: string) => ENROMS_DISC_FILES[enRomsOf(slug)[0]!.dat] ?? [];
    assert.equal(pinnedOf("ps3").filter((file) => file.name.endsWith(".iso")).length, 16);
    assert.ok(pinnedOf("ps3").some((file) => file.name === "BLJM-61322 (install this pkg).pkg"));
    assert.equal(pinnedOf("3ds").filter((file) => file.name.endsWith(".3ds")).length, 15);
    assert.equal(pinnedOf("3ds").filter((file) => file.name.endsWith(".cia")).length, 3);
    // The Wild Rings' save folder is left out: each game is its XISO alone.
    assert.equal(pinnedOf("xbox").length, 7);
    assert.ok(pinnedOf("xbox").every((file) => file.name.endsWith(".iso")));
  });
});

describe("the En-ROMs table (#57)", () => {
  /** The DAT's own platform name, without the folder, tag and date. */
  const labels = (slug: string): string[] => enRomsOf(slug).map((entry) => entry.dat.replace(/ \[T-En\].*$/, ""));

  it("attributes each cartridge DAT to the platform whose catalogue lists it", () => {
    const expected: Record<string, string[]> = {
      nes: ["Nintendo - Famicom"],
      fds: ["Nintendo - Family Computer Disk System"],
      snes: ["Nintendo - Super Famicom"],
      gb: ["Nintendo - Game Boy"],
      gbc: ["Nintendo - Game Boy Color"],
      gba: ["Nintendo - Game Boy Advance"],
      n64: ["Nintendo - Nintendo 64"],
      "64dd": ["Nintendo - Nintendo 64DD"],
      nds: ["Nintendo - Nintendo DS", "Nintendo - Nintendo DSi"],
      virtualboy: ["Nintendo - Virtual Boy"],
      "pokemon-mini": ["Nintendo - Pokemon Mini"],
      genesis: ["Sega - Mega Drive"],
      sms: ["Sega - Master System"],
      gamegear: ["Sega - Game Gear"],
      sg1000: ["Sega - SG-1000"],
      tg16: ["NEC - PC Engine"],
      wonderswan: ["Bandai - WonderSwan"],
      "wonderswan-color": ["Bandai - WonderSwan Color"],
      "neo-geo-pocket-color": ["SNK - Neo Geo Pocket Color"],
      msx: ["Microsoft - MSX", "Microsoft - MSX2", "Microsoft - MSX Turbo-R"],
      x1: ["Sharp - X1"],
      "sharp-x68000": ["Sharp - X68000"],
      "pc-8000": ["NEC - PC-8001", "NEC - PC-8801"],
      "pc-9800-series": ["NEC - PC-9801"],
    };
    for (const [slug, dats] of Object.entries(expected)) assert.deepEqual(labels(slug), dats, slug);
    assert.deepEqual(ENROMS_ZIPPED_SLUGS, Object.keys(expected).sort());
  });

  it("reads every disc platform, each checked against its clients' players", () => {
    const read = ["3do", "3ds", "dc", "neo-geo-cd", "ngc", "pc-fx", "ps2", "ps3", "psp", "psx", "saturn", "segacd", "turbografx-cd", "wii", "xbox"];
    assert.deepEqual(ENROMS_DISC_SLUGS, read);
    for (const slug of read) assert.equal(enRomsOf(slug).length, 1, slug);
    assert.ok(ENROMS_COLLECTIONS.every((entry) => entry.enabled), "no row left unread");
    assert.deepEqual(ENROMS_SLUGS, [...new Set([...ENROMS_ZIPPED_SLUGS, ...read])].sort());
  });

  it("pins every file a read disc platform lists", () => {
    for (const entry of ENROMS_COLLECTIONS.filter((each) => each.enabled && each.layout === "discs")) {
      assert.ok((ENROMS_DISC_FILES[entry.dat]?.length ?? 0) > 0, entry.dat);
    }
  });
});

describe("the catalogue build's En-ROMs download", () => {
  const KEYS = { access: "ACCESS", secret: "SECRET" };
  const DAT = "https://archive.org/download/En-ROMs/DATs/x.zip";
  const STORAGE = "https://dn000000.ca.archive.org/0/items/En-ROMs/DATs/x.zip";

  /** archive.org as verified 2026-12-17: a 302 to a storage server, which answers only a signed request. */
  function archiveOrg(seen: Array<{ url: string; auth: string | null }>): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("authorization");
      seen.push({ url, auth });
      assert.equal(init?.redirect, "manual", "redirects are followed by hand, so the login is kept");
      if (url === DAT) return new Response(null, { status: 302, headers: { location: STORAGE } });
      if (url === STORAGE) return auth === "LOW ACCESS:SECRET" ? new Response("bytes") : new Response("Item not available", { status: 403 });
      return new Response(null, { status: 404 });
    }) as typeof fetch;
  }

  it("keeps the archive.org login across the redirect to the storage server", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const bytes = await signedDownload(DAT, KEYS, archiveOrg(seen));
    assert.equal(new TextDecoder().decode(bytes), "bytes");
    assert.deepEqual(seen.map((request) => request.url), [DAT, STORAGE]);
    assert.ok(seen.every((request) => request.auth === "LOW ACCESS:SECRET"));
  });

  it("never sends the login off archive.org", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const elsewhere = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return String(input) === DAT ? new Response(null, { status: 302, headers: { location: "https://example.test/x.zip" } }) : new Response("x");
    }) as typeof fetch;
    await signedDownload(DAT, KEYS, elsewhere);
    assert.equal(seen[1]?.url, "https://example.test/x.zip");
    assert.equal(seen[1]?.auth, null);
  });

  it("reads the keys only when both are set", () => {
    assert.deepEqual(archiveOrgKeys({ IA_ACCESS: "a", IA_SECRET: "s" }), { access: "a", secret: "s" });
    assert.equal(archiveOrgKeys({ IA_ACCESS: "a" }), null);
    assert.equal(archiveOrgKeys({}), null);
  });
});

describe("the catalogue build", () => {
  it("lists En-ROMs' translations with the keys, and builds without them otherwise", async () => {
    for (const keys of [true, false]) {
      const build = new CatalogueBuild("2026-12-17T00:00:00Z");
      build.network[SNES.url!] = { bytes: snesDump() };
      build.network[enRomsDatUrl(enRomsOf("snes")[0]!)] = { bytes: enRomsDat() };
      if (keys) build.useArchiveAccount();
      await build.platform("snes");
      const titles = (await build.store.games("snes", 0, 10)).map((game) => game.title);
      assert.equal(titles.includes(TRANSLATED), keys, `keys ${keys}: ${titles.join(", ")}`);
    }
  });

  it("fails a platform whose En-ROMs DAT it could not read with the keys, rather than publish it without", async () => {
    // An install adopts the built catalogue as it is: one built short of its translations would stay short.
    const build = new CatalogueBuild("2026-12-17T00:00:00Z");
    build.network[SNES.url!] = { bytes: snesDump() };
    build.useArchiveAccount();
    const log = console.log;
    console.log = () => undefined;
    try {
      await assert.rejects(build.platform("snes"), /En-ROMs/);
    } finally {
      console.log = log;
    }
  });
});
