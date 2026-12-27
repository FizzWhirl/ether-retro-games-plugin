// The faster conversion, grouping, packing and publishing code must answer exactly as before.
//
// Each function rewritten for speed is run beside its original (`test/reference/before-speed.ts`)
// on the same generated inputs, and the two answers must be equal — bytes for the encoders, names
// and order for the converters. The inputs are seeded, so a failure reproduces, and they are made
// of the awkward pieces real dumps have: regions, disc and side markers, hash tails, accents and
// CJK, lone surrogates, duplicate files, nested and unbalanced parentheses, ZIP64-sized files, and
// XML cut into chunks at every awkward place.
//
// The whole-pipeline proof was run on real dumps (3DO, 3DS, PS3, Amiga: records, games, ids, KV and
// item payloads identical); see `docs/sources.md`. This file keeps each piece honest afterwards.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as before from "./reference/before-speed.ts";
import { bestSource, disambiguate, isDigitalOnly, type RomSignature } from "../src/sources/hasheous.ts";
import * as beforePublish from "./reference/before-publish-speed.ts";
import {
  bareTitle,
  languagesIn,
  looseTitle,
  parentheticals,
  parseQualifiers,
  partOrder,
  regionsIn,
  titleForms,
  tokenTitle,
} from "../src/sources/titles.ts";
import { ITEM_SHAPE, gameItem, itemHash } from "../src/intake/items.ts";
import { artUrl } from "../src/sources/artwork.ts";
import { Matcher, coverKey, resolveArtwork, withoutLanguages } from "../scripts/box-art.ts";
import { indexEntries, locate } from "../scripts/launchbox-xml.ts";
import { identityKey, platformId } from "../src/sources/ids.ts";
import { packRecords } from "../src/packed.ts";
import { packGames, unpackGames } from "../src/sources/games-codec.ts";
import { base64Encode, utf8Length } from "../src/sources/bytes.ts";
import { playlistFiles, setLayout, setLayoutSizes, setParts, type SetFile } from "../src/sources/zip-layout.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { XmlScanner, type XmlEvent } from "../src/sources/reader.ts";

/** A small seeded generator (mulberry32), so every run sees the same inputs. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]!;
}

function hex(next: () => number, digits: number): string {
  let out = "";
  for (let i = 0; i < digits; i += 1) out += "0123456789abcdef"[Math.floor(next() * 16)];
  return out;
}

const WORDS = ["Tetris", "Pokémon", "Alien³", "Zelda", "Captain Quazar", "ドラゴン", "Ōkami", "A-mazing", "Spider-Man", "007"];
const QUALIFIERS = ["", " (USA)", " (Europe)", " (Japan)", " (Rev 1)", " (USA, Europe)", " (Disc 1)", " (Disc 2)", " (Disk 1 of 2)", " (Side B)", " (v1.1)", " (En,Fr)", " (Unl)", " [f47b167f]", " (Proto) (Beta)", " ((nested)", " (unclosed", ")(", " (Track 2)"];
const EXTENSIONS = [".bin", ".cue", ".iso", ".3ds", ".zip", ".pkg", ".PKG", ".rap", ".edat", ".pbp", ".chd", ".m3u", ".gdi", ".adf", "", ".tar.gz", "."];
const REGIONS = ["", "", "United States", "Worldwide", "Japan", "Europe", "Great Britain", "Unknown"];
const SOURCES = ["NoIntros", "Redump", "TOSEC", "MAMERedump", "ScreenScraper", ""];

function title(next: () => number): string {
  let name = pick(next, WORDS);
  if (next() < 0.3) name += ` ${pick(next, WORDS)}`;
  const count = Math.floor(next() * 3);
  for (let i = 0; i < count; i += 1) name += pick(next, QUALIFIERS);
  if (next() < 0.05) name += "\ud800"; // a lone surrogate
  return name;
}

/** One game's signatures, as `convertDump` hands them to `disambiguate`: one shared game name. */
function signatures(next: () => number): RomSignature[] {
  const gameName = title(next);
  const files = 1 + Math.floor(next() * (next() < 0.1 ? 12 : 4));
  const out: RomSignature[] = [];
  for (let i = 0; i < files; i += 1) {
    const repeat = out.length > 0 && next() < 0.25;
    const stem =
      repeat ? out[Math.floor(next() * out.length)]!.romName.replace(/\.[^.]+$/, "")
      : next() < 0.5 ? `${gameName}${pick(next, ["", " (Disc 1)", " (Disc 2)", " (Rev 1)", " (Europe)", " Track 1"])}`
      : `${next() < 0.2 ? "dir/" : next() < 0.1 ? "dir\\" : ""}${title(next)}`;
    out.push({
      gameName,
      romName: `${stem}${repeat && next() < 0.5 ? ".bin" : pick(next, EXTENSIONS)}`,
      size: next() < 0.1 ? -1 : Math.floor(next() * 1e6),
      crc32: next() < 0.2 ? "" : hex(next, 8),
      md5: "",
      sha1: next() < 0.2 ? "" : hex(next, 40),
      sha256: "",
      source: pick(next, SOURCES),
      region: pick(next, REGIONS),
    });
  }
  return out;
}

describe("conversion answers as before", () => {
  it("disambiguate names and drops the same records, in the same order", () => {
    const next = random(1);
    // A game of several releases is now split by release (`releaseStem`), which the reference never
    // did: those rounds are left out, and most rounds still compare.
    let compared = 0;
    for (let round = 0; round < 3000; round += 1) {
      const records = signatures(next);
      const now = disambiguate(records);
      if (now.some((entry) => entry.split)) continue;
      compared += 1;
      assert.deepEqual(now, before.disambiguate(records), JSON.stringify(records));
    }
    assert.ok(compared > 2000, `${compared} rounds compared`);
  });

  it("disambiguate answers as before when a call mixes game names", () => {
    const next = random(2);
    let compared = 0;
    for (let round = 0; round < 500; round += 1) {
      const records = [...signatures(next), ...signatures(next)];
      const now = disambiguate(records);
      if (now.some((entry) => entry.split)) continue;
      compared += 1;
      assert.deepEqual(now, before.disambiguate(records));
    }
    assert.ok(compared > 300, `${compared} rounds compared`);
  });

  it("bestSource and isDigitalOnly", () => {
    const next = random(3);
    for (let round = 0; round < 2000; round += 1) {
      const records = signatures(next);
      assert.equal(bestSource(records), before.bestSource(records));
      for (const record of records) assert.equal(isDigitalOnly(record), before.isDigitalOnly(record), record.romName);
    }
    for (const romName of ["a.pkg", "A.PKG", "x.pkg.bak", "pkg", ".pkg", "a.Edat", "aKkg", "dir/a.pbp", "a.rap\n"]) {
      const record = { romName } as RomSignature;
      assert.equal(isDigitalOnly(record), before.isDigitalOnly(record), romName);
    }
  });
});

describe("grouping and ids answer as before", () => {
  it("parseQualifiers, and the groups it reads", () => {
    const next = random(4);
    for (let round = 0; round < 5000; round += 1) {
      const name = title(next) + (next() < 0.2 ? pick(next, ["(", ")", "()", "(a(b)c)", "((USA))"]) : "");
      assert.deepEqual(parseQualifiers(name), before.parseQualifiers(name), name);
      assert.deepEqual(parentheticals(name), [...name.matchAll(/\(([^()]*)\)/g)].map((match) => match[1]), name);
    }
  });

  it("partOrder", () => {
    const next = random(5);
    for (let round = 0; round < 2000; round += 1) {
      const shared = title(next);
      const names = Array.from({ length: 1 + Math.floor(next() * 6) }, () => (next() < 0.5 ? shared : title(next)));
      assert.deepEqual(partOrder(names), before.partOrder(names), JSON.stringify(names));
    }
  });

  it("platformId and identityKey, for any code unit", () => {
    const next = random(6);
    for (let round = 0; round < 3000; round += 1) {
      let text = `3ds|${title(next)}`;
      if (next() < 0.2) text += String.fromCharCode(Math.floor(next() * 0x10000));
      assert.equal(platformId(text), before.platformId(text), text);
      assert.equal(identityKey(text), before.identityKey(text), text);
    }
  });
});

/** A stored game with the fields a real import fills, and some it rarely does. */
function storedGame(next: () => number, id: number): StoredGame {
  const name = title(next);
  const parts = Array.from({ length: 1 + Math.floor(next() * 5) }, () => ({
    rom: next() < 0.3 ? name.toLowerCase() : `${title(next)}${pick(next, EXTENSIONS)}`,
    size: next() < 0.1 ? null : Math.floor(next() * 2 ** (next() < 0.1 ? 40 : 24)),
    sha1: next() < 0.1 ? "" : next() < 0.05 ? "not-a-digest" : next() < 0.05 ? hex(next, 40).toUpperCase() : hex(next, 40),
    crc32: next() < 0.4 ? "" : next() < 0.05 ? "12345" : hex(next, 8),
    region: pick(next, ["", "USA", "Europe", "Japan", "Österreich"]),
    revision: pick(next, ["", "", "Rev 1", "v1.1"]),
    ...(next() < 0.2 ? { status: pick(next, ["verified", "baddump", "\u0001odd"]) } : {}),
  }));
  return {
    id,
    title: name,
    parts,
    ...(next() < 0.2 ? { cloneOf: title(next) } : {}),
    ...(next() < 0.2 ? { setName: title(next) } : {}),
    ...(next() < 0.2 ? { status: "good" } : {}),
    ...(next() < 0.2 ? { kind: pick(next, ["hack", "bad", "translation"] as const) } : {}),
  };
}

describe("packing answers as before", () => {
  // The layout gained each game's kind in format 23 (`gp3:`, ADR-0076), so its bytes are no longer the
  // reference's; what was written still reads back as it was.
  it("packGames writes games that read back", () => {
    const next = random(7);
    for (let round = 0; round < 300; round += 1) {
      const games = Array.from({ length: Math.floor(next() * 40) }, (_, index) => storedGame(next, Math.floor(next() * 2 ** 31) + index));
      if (round % 10 === 0 && games.length > 0) games[0]!.title += "\u0001"; // a text holding the batch separator
      const packed = packGames(games);
      assert.deepEqual(unpackGames(packed), JSON.parse(JSON.stringify(games)).map((game: StoredGame) => ({
        ...game,
        // A lone surrogate is written as U+FFFD, before and after.
        title: new TextDecoder().decode(new TextEncoder().encode(game.title)),
        ...(game.cloneOf !== undefined ? { cloneOf: new TextDecoder().decode(new TextEncoder().encode(game.cloneOf)) } : {}),
        ...(game.setName !== undefined ? { setName: new TextDecoder().decode(new TextEncoder().encode(game.setName)) } : {}),
        parts: game.parts.map((part) => ({ ...part, rom: new TextDecoder().decode(new TextEncoder().encode(part.rom)) })),
      })));
    }
  });

  it("packRecords writes the same tables", () => {
    const next = random(8);
    for (let round = 0; round < 200; round += 1) {
      const records = Array.from({ length: Math.floor(next() * 300) }, () => ({
        sha1: next() < 0.1 ? "" : next() < 0.1 ? hex(next, 40).toUpperCase() : hex(next, 40),
        crc32: next() < 0.3 ? "" : hex(next, 8),
        size: next() < 0.1 ? null : Math.floor(next() * 1e9),
      }));
      // Duplicates, which keep their first record.
      if (records.length > 2) records.push({ ...records[0]! }, { ...records[1]!, size: 7 });
      assert.deepEqual(packRecords(records), before.packRecords(records));
    }
  });

  it("base64Encode, at every padding", () => {
    const next = random(9);
    for (let length = 0; length < 40_000; length += 1 + Math.floor(next() * 997)) {
      const bytes = Uint8Array.from({ length }, () => Math.floor(next() * 256));
      assert.equal(base64Encode(bytes), before.base64Encode(bytes));
      assert.equal(base64Encode(bytes), Buffer.from(bytes).toString("base64"));
    }
  });

  it("utf8Length is the encoded length", () => {
    for (const text of ["", "abc", "Pokémon", "ドラゴン", "\ud800", "a😀b", "\u0000\u007f\u0080"]) {
      assert.equal(utf8Length(text), new TextEncoder().encode(text).length, text);
    }
  });
});

describe("publishing answers as before", () => {
  /** A multi-file set, sometimes with files too large for 32-bit fields. */
  function set(next: () => number): { name: string; files: SetFile[] } {
    const name = title(next);
    const count = next() < 0.02 ? 300 + Math.floor(next() * 300) : 1 + Math.floor(next() * 8);
    const files = Array.from({ length: count }, (_, at) => ({
      rom: `${name}${pick(next, ["", " (Disc 1)", " (Disc 2)", " (Disk B)", ` (CD ${at})`])}${pick(next, [".bin", ".cue", ".iso", ".m3u", ".gdi", ".wav", ".mp3", ""])}`,
      sha1: next() < 0.2 ? "" : hex(next, 40),
      crc32: next() < 0.05 ? "" : hex(next, 8),
      size: next() < 0.05 ? 0 : next() < 0.1 ? 2 ** 32 + Math.floor(next() * 2 ** 33) : 1 + Math.floor(next() * 2 ** 30),
    }));
    return { name, files };
  }

  it("setParts lays out the same parts", () => {
    const next = random(10);
    for (let round = 0; round < 1500; round += 1) {
      const { name, files } = set(next);
      assert.deepEqual(setParts(name, files), before.setParts(name, files), name);
    }
  });

  it("setLayoutSizes are the lengths setLayout writes", () => {
    const next = random(11);
    for (let round = 0; round < 1000; round += 1) {
      const { name, files } = set(next);
      const entries = files.map((file) => ({ name: file.rom, size: file.size, crc32: file.crc32 }));
      const layout = setLayout(name, entries);
      const sizes = setLayoutSizes(name, entries);
      assert.deepEqual(
        sizes,
        layout === null ? null : layout.segments.map((segment) =>
          segment.kind === "bytes" ? { kind: "bytes", size: segment.bytes.length } : segment),
        name,
      );
    }
  });

  it("playlistFiles", () => {
    const next = random(12);
    for (let round = 0; round < 1500; round += 1) {
      const names = set(next).files.map((file) => file.rom);
      assert.deepEqual(playlistFiles(names), before.playlistFiles(names));
    }
  });
});

describe("the XML reader answers as before", () => {
  /** A softlist-shaped document with the constructs the scanner has to step over. */
  function document(next: () => number): string {
    const parts = ['<?xml version="1.0"?>', "<!DOCTYPE softwarelist SYSTEM \"softwarelist.dtd\">", "<!-- a licence comment -->", '<softwarelist name="nes">'];
    for (let game = 0; game < 30; game += 1) {
      const quoted = pick(next, ['"A &gt; B"', "'it''s'", '"x > y"', "'say \"hi\"'", '"Pok&#233;mon"', '"plain"']);
      parts.push(`<software name=${quoted} cloneof="p${game}">`);
      parts.push(`<description>${pick(next, ["Tetris", "A &amp; B", "Zelda <3", "ドラゴン"]).replace("<3", "&lt;3")}</description>`);
      if (next() < 0.3) parts.push("<!-- note > with markup <b> -->");
      parts.push(`<rom name="${title(next).replace(/[<&"]/g, "")}.bin" size="${Math.floor(next() * 1e6)}" crc="${hex(next, 8)}" sha1="${hex(next, 40)}"/>`);
      parts.push(next() < 0.5 ? "</software>" : "</software >");
    }
    parts.push("</softwarelist>");
    return parts.join(next() < 0.5 ? "\n" : "");
  }

  function events(Scanner: new (on: (event: XmlEvent) => void) => { push(chunk: string): void; finish(): void }, chunks: string[]): XmlEvent[] {
    const out: XmlEvent[] = [];
    const scanner = new Scanner((event) => out.push(event));
    for (const chunk of chunks) scanner.push(chunk);
    scanner.finish();
    return out;
  }

  it("emits the same events, however the document is cut", () => {
    const next = random(13);
    for (let round = 0; round < 200; round += 1) {
      const text = document(next);
      const chunks: string[] = [];
      for (let at = 0; at < text.length; ) {
        const size = 1 + Math.floor(next() * (next() < 0.5 ? 8 : 400));
        chunks.push(text.slice(at, at + size));
        at += size;
      }
      // Text is emitted as it arrives, so it splits where a chunk does — before and after alike.
      assert.deepEqual(events(XmlScanner, chunks), events(before.XmlScanner, chunks));
      assert.deepEqual(events(XmlScanner, [text]), events(before.XmlScanner, [text]));
    }
  });

  it("fails on the same malformed documents", () => {
    for (const text of ['<a name="unclosed>', "<!-- open", "<?pi", "<!DOCTYPE x [", "< >", "<a b='c'"]) {
      const old = (() => { try { return events(before.XmlScanner, [text]); } catch (error) { return String(error); } })();
      const now = (() => { try { return events(XmlScanner, [text]); } catch (error) { return String(error); } })();
      assert.deepEqual(now, old, text);
    }
  });
});

describe("publish preparation answers as before", () => {
  /** A catalogue or libretro name: a title with region, language and revision groups as No-Intro writes them. */
  function releaseName(next: () => number): string {
    let name = title(next);
    if (next() < 0.5) name += pick(next, [" (USA)", " (Europe)", " (Japan)", " (Europe, USA)", " (UK)", " (Korea)"]);
    if (next() < 0.4) name += pick(next, [" (En,Fr,De,Es,It)", " (En,Fr)", " (Ja)", " (En, De)", " (En,Xx)", " (Es,It) (En)"]);
    if (next() < 0.15) name += pick(next, [" (Rev 1)", " (Rev A)", " (v1.1)", " (Beta)", " (Proto)", " (Set 1)"]);
    if (next() < 0.05) name += " [0a1b2c3d]";
    if (next() < 0.1) name = name.replace(/ /g, pick(next, ["  ", " ", "\t"]));
    if (next() < 0.05) name = name.toLowerCase();
    if (next() < 0.05) name = name.replace(/:/g, "_");
    return name;
  }

  /** A game as the store holds it, sometimes a multi-file set. */
  function game(next: () => number, id: number): StoredGame {
    const name = releaseName(next);
    const count = next() < 0.3 ? 2 + Math.floor(next() * 8) : 1;
    return {
      id,
      title: name,
      parts: Array.from({ length: count }, (_, at) => ({
        rom: `${name}${count > 1 ? ` (Disc ${at + 1})` : ""}${pick(next, [".3ds", ".bin", ".cue", ".iso", ".zip", ""])}`,
        size: next() < 0.05 ? null : 1 + Math.floor(next() * 2 ** 30),
        sha1: hex(next, 40),
        crc32: next() < 0.05 ? "" : hex(next, 8).toUpperCase(),
        region: pick(next, ["", "USA", "Europe", " Japan ", "Unknown", "unknown", "USA", "Europe"]),
        revision: "",
      })),
    };
  }

  it("itemHash tells a changed item from an unchanged one (a new function since record v2)", () => {
    // No longer cyrb53 proper (one lane a character, `absorb`), so it is checked for what change
    // detection needs rather than against the old output.
    const next = random(20);
    const shapes = [ITEM_SHAPE, `${ITEM_SHAPE},extra`, ""];
    const seen = new Set<string>();
    for (let round = 0; round < 600; round += 1) {
      const stored = game(next, 1000 + round);
      const summary = next() < 0.7 ? `${title(next)} `.repeat(Math.floor(next() * 80)) : undefined;
      const cover = next() < 0.5 ? `https://x/${round}.png` : undefined;
      const item = gameItem(pick(next, ["3ds", "gb", "psx", "amiga"]), stored, round, {}, cover, summary);
      const shape = shapes[round % shapes.length]!;
      const hash = itemHash(item, shape);
      assert.equal(itemHash(item, shape), hash, "deterministic, with the remembered prefix");
      assert.equal(itemHash({ ...item, index: round + 7 }, shape), hash, "the position is left out");
      assert.notEqual(itemHash({ ...item, title: `${item.title}!` }, shape), hash, "a title change shows");
      assert.notEqual(itemHash(item, `${shape}+`), hash, "a shape change shows");
      seen.add(`${hash}|${shape}`);
    }
    assert.ok(seen.size > 590, "and different items rarely share one");
  });

  it("gameItem picks the same majority region", () => {
    const next = random(21);
    for (let round = 0; round < 1500; round += 1) {
      const stored = game(next, round);
      assert.equal(gameItem("gb", stored, 0).fields?.region, beforePublish.majorityRegion(stored.parts), stored.title);
    }
  });

  it("regionsIn, languagesIn and the title keys", () => {
    const next = random(22);
    for (let round = 0; round < 3000; round += 1) {
      const name = next() < 0.8 ? releaseName(next) : `${releaseName(next)}${pick(next, [".png", ".zip", ".3ds", "."])}`;
      assert.deepEqual(regionsIn(name), beforePublish.regionsIn(name), name);
      assert.deepEqual(languagesIn(name), beforePublish.languagesIn(name), name);
      assert.equal(bareTitle(name), beforePublish.bareTitle(name), name);
      assert.equal(looseTitle(name), beforePublish.looseTitle(name), name);
      assert.deepEqual(tokenTitle(name), beforePublish.tokenTitle(name), name);
    }
  });

  it("the cover matcher picks the same box, at the same URL, wherever the old one found one", () => {
    const next = random(23);
    for (let round = 0; round < 20; round += 1) {
      const games = Array.from({ length: 150 }, (_, at) => game(next, at));
      // A listing made of the same titles spelled the ways libretro spells them, plus strangers.
      const listing: string[] = [];
      for (const stored of games) {
        const roll = next();
        if (roll < 0.3) listing.push(`${stored.title}.png`);
        else if (roll < 0.5) listing.push(`${withoutLanguages(stored.title)}.png`);
        else if (roll < 0.6) listing.push(`${bareTitle(stored.title)} (USA).png`, `${bareTitle(stored.title)} (Japan).png`);
        else if (roll < 0.7) listing.push(`${releaseName(next)}.png`);
        else if (roll < 0.75) listing.push(`${stored.title.replace(/ /g, "")}.png`);
      }
      const now = new Matcher(listing);
      const old = new beforePublish.Matcher(listing);
      for (const stored of games) {
        const key = coverKey(stored);
        const fileName = key !== stored.title ? key : undefined;
        const expected = beforePublish.resolveFilename(stored.title, old, fileName);
        let art;
        try {
          art = resolveArtwork("gb", stored.title, now, { now: 1, ...(fileName !== undefined ? { fileName } : {}) });
        } catch {
          // A lone surrogate makes `encodeURIComponent` throw, before and after alike.
          continue;
        }
        // Every box the old matcher found is found again; where it found none, the stripped-tags
        // tier (`match:v2` and later) may now find one, which is the point of it.
        if (expected === null) continue;
        assert.deepEqual(art === null ? null : { filename: art.filename, region: art.region }, expected, stored.title);
        if (art !== null) assert.ok(art.url.endsWith(`/Named_Boxarts/${beforePublish.quoteLikePython(art.filename)}`), art.url);
      }
    }
  });

  it("artUrl encodes as Python's quote did", () => {
    const next = random(24);
    for (let round = 0; round < 1500; round += 1) {
      const name = `${releaseName(next)}${pick(next, ["", "!", "*", "'", "(", ")", "#", "%", "&", "+", "~"])}.png`;
      if (name.includes("\ud800")) continue; // `encodeURIComponent` throws on a lone surrogate, before and after
      assert.ok(artUrl("Nintendo - Game Boy", name).endsWith(`/Named_Boxarts/${beforePublish.quoteLikePython(name)}`), name);
    }
  });

  it("the LaunchBox lookup resolves the same entry", () => {
    const next = random(25);
    for (let round = 0; round < 20; round += 1) {
      const names = Array.from({ length: 200 }, () => releaseName(next));
      // Collisions on purpose: a forgiving key with two owners must still be refused.
      for (let at = 0; at < 20; at += 1) {
        names.push(names[at]!.replace(/ /g, ""), `${bareTitle(names[at]!)} ${pick(next, ["v1.0", "Rev 2", "(Set 2)"])}`);
      }
      const index = { ...indexEntries(names.map((name) => titleForms(name))), images: {} };
      for (let at = 0; at < 300; at += 1) {
        const asked = next() < 0.7
          ? `${names[Math.floor(next() * names.length)]!}${pick(next, ["", ".zip", " (USA)", ". Mario"])}`
          : releaseName(next);
        assert.equal(locate(index, asked), beforePublish.locate(index, asked), asked);
      }
    }
  });
});
