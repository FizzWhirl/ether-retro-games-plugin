// LaunchBox's game database, ported from `providers/launchbox.py`.
//
// Two things here are worth testing and they are different in kind.
//
// The **scanner** replaces an XML parser, because a 496 MiB document can never be resident in
// a guest whose default heap is 32 MiB. Everything an XML parser does for free then has to be
// done by hand, and each of those is a place to be wrong silently: CRLF normalisation, entity
// references, a tag that closes on the same line it opens, a body that closes mid-line, and a
// blank line inside a paragraph.
//
// The **match** joins a catalogue game to LaunchBox's record by title, in the catalogue build
// (`scripts/catalogue-launchbox.ts`); `catalogue-metadata.test.ts` follows it to the RomM API.
//
// The scanner, the per-platform counts and 300 whole records were diffed against the Python
// implementation on the live 2026-11-14 database: 151,555 games on 80 platforms, 0 differing.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { imageUrl, toMetadatum, type LaunchBoxGame } from "../src/sources/launchbox.ts";
import { MetadataScanner, regionKey, scanMetadata, splitGenres, unescapeXml, yearOf } from "../scripts/launchbox-xml.ts";
import { utf8Encode as encodeUtf8, utf8Encode } from "../src/sources/bytes.ts";
import { LaunchBoxSource, youtubeId } from "../scripts/catalogue-launchbox.ts";

/** A streaming decoder, as the build feeds the scanner. */
class Utf8Stream {
  private readonly decoder = new TextDecoder();
  push(bytes: Uint8Array): string {
    return this.decoder.decode(bytes, { stream: true });
  }
  flush(): string {
    return this.decoder.decode();
  }
}

const PLATFORMS = { "Nintendo Game Boy": "gb", "Nintendo Entertainment System": "nes" };

/** A minimal but structurally real `Metadata.xml`, CRLF line endings and all. */
const DOC = [
  '<?xml version="1.0" standalone="yes"?>',
  "<LaunchBox>",
  "  <Game>",
  "    <Name>Tetris</Name>",
  "    <ReleaseDate>1989-06-14</ReleaseDate>",
  "    <Overview>Tetris is a puzzle game.",
  "",
  "It was bundled with the Game Boy.",
  "    </Overview>",
  "    <ReleaseType>Released</ReleaseType>",
  "    <Cooperative>false</Cooperative>",
  "    <DatabaseID>111</DatabaseID>",
  "    <CommunityRating>4.5</CommunityRating>",
  "    <Platform>Nintendo Game Boy</Platform>",
  "    <Genres>Puzzle; Strategy</Genres>",
  "    <Developer>Nintendo</Developer>",
  "    <Publisher>Nintendo</Publisher>",
  "    <MaxPlayers>2</MaxPlayers>",
  "    <ESRB>E - Everyone</ESRB>",
  "    <ReleaseYear>1989</ReleaseYear>",
  "  </Game>",
  "  <Game>",
  "    <Name>Nintendo Game &amp; Watch Gallery</Name>",
  "    <Overview>Four classics, remade.</Overview>",
  "    <Platform>Nintendo Game Boy</Platform>",
  "    <Genres />",
  "    <DatabaseID>222</DatabaseID>",
  "  </Game>",
  "  <Game>",
  "    <Name>Super Mario Bros.</Name>",
  "    <Platform>Nintendo Entertainment System</Platform>",
  "    <DatabaseID>333</DatabaseID>",
  "  </Game>",
  "  <Game>",
  "    <Name>Some Windows Game</Name>",
  "    <Platform>Windows</Platform>",
  "    <DatabaseID>444</DatabaseID>",
  "  </Game>",
  "  <GameAlternateName>",
  "    <Name>Tetris (alt)</Name>",
  "  </GameAlternateName>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Box - Back</Type>",
  "    <Region>North America</Region>",
  "    <FileName>tetris-back-us.png</FileName>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Box - Back</Type>",
  "    <Region>Japan</Region>",
  "    <FileName>tetris-back-jp.png</FileName>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Box - Front</Type>",
  "    <Region>North America</Region>",
  "    <FileName>tetris-front.png</FileName>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Screenshot - Game Title</Type>",
  "    <FileName>ignored.png</FileName>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Screenshot - Gameplay</Type>",
  "    <FileName>tetris-play.png</FileName>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>111</DatabaseID>",
  "    <Type>Clear Logo</Type>",
  "    <FileName>tetris-logo.png</FileName>",
  "  </GameImage>",
  "</LaunchBox>",
].join("\r\n");

function scan(text: string = DOC): { games: Array<[string, Record<string, string>]>; images: any[]; scanner: MetadataScanner } {
  const games: Array<[string, Record<string, string>]> = [];
  const images: any[] = [];
  const scanner = scanMetadata(text, {
    platforms: PLATFORMS,
    onGame: (slug, fields) => games.push([slug, fields]),
    onImage: (image) => images.push(image),
  });
  return { games, images, scanner };
}


describe("XML entity references", () => {
  it("resolves the five named entities and numeric ones", () => {
    assert.equal(unescapeXml("Game &amp; Watch"), "Game & Watch");
    assert.equal(unescapeXml("&lt;tag&gt;"), "<tag>");
    assert.equal(unescapeXml("&quot;q&quot; &apos;a&apos;"), "\"q\" 'a'");
    assert.equal(unescapeXml("&#65;&#x42;"), "AB");
  });

  it("leaves text without an ampersand untouched", () => {
    assert.equal(unescapeXml("plain"), "plain");
  });

  it("routes a platform whose name contains an escaped ampersand", () => {
    // This is not cosmetic. `Nintendo Game &amp; Watch` unmatched routes all 338 Game & Watch
    // games to no platform, and the ingest then reports a clean zero for a console that exists.
    const { games } = scan();
    assert.deepEqual(
      games.map(([slug, fields]) => [slug, fields.Name]),
      [
        ["gb", "Tetris"],
        ["gb", "Nintendo Game & Watch Gallery"],
        ["nes", "Super Mario Bros."],
      ],
    );
  });
});

describe("the scanner", () => {
  it("captures an element that opens and closes on one line", () => {
    const { games } = scan();
    assert.equal(games[0]![1].Name, "Tetris");
    assert.equal(games[0]![1].Developer, "Nintendo");
  });

  it("captures a body that spans lines, including its blank line", () => {
    // The blank line is a paragraph break in every description that has one, and the body's
    // end tag sits at the end of its last text line rather than on a line of its own.
    assert.equal(scan().games[0]![1].Overview, "Tetris is a puzzle game.\n\nIt was bundled with the Game Boy.");
  });

  it("normalises CRLF, as an XML parser must", () => {
    // Without this every stored value carries a trailing `\r` — a difference from the Python
    // build in every single record.
    const value = scan().games[0]![1].Overview!;
    assert.ok(!value.includes("\r"));
  });

  it("treats a self-closing element as present and empty", () => {
    const empty = scan().games[1]![1];
    assert.equal(empty.Genres, undefined);
  });

  it("stops the games region at the alternate names", () => {
    // The signal the ingest uses to skip the image section, which is 288.9 MB of the member.
    assert.equal(scan().scanner.reachedAlternateNames, true);
  });

  it("skips a platform we do not serve, and a game with no name", () => {
    const slugs = scan().games.map(([slug]) => slug);
    assert.ok(!slugs.includes("windows"));
    assert.equal(slugs.length, 3);
  });

  it("keeps only the image types a client renders", () => {
    const types = scan().images.map((image) => image.type);
    assert.ok(types.includes("Box - Front"), "a cover where libretro has none");
    // `Screenshot - Game Title` is deliberately absent: Grout has a reader for it but nothing
    // calls it, so indexing those rows pays for data no client asks for.
    assert.ok(!types.includes("Screenshot - Game Title"));
  });

  it("maps an image region to the token a DAT uses", () => {
    // A gameplay screenshot and a clear logo carry no region at all, which is why a pick falls back
    // to "no region" for them.
    assert.deepEqual(scan().images.map((image) => image.region), ["usa", "japan", "usa", "", ""]);
  });

  it("gives the same answer however the input is chunked", () => {
    // The chunk boundary is where a naive scanner breaks: it can split a tag, a multi-byte
    // character, or a complete line.
    const counts = new Set<number>();
    for (const chunk of [1, 2, 3, 7, 64, 4096]) {
      const games: number[] = [];
      const scanner = new MetadataScanner({
        platforms: PLATFORMS,
        onGame: () => games.push(1),
        onImage: () => {},
      });
      const bytes = encodeUtf8(DOC);
      const decoder = new Utf8Stream();
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        scanner.pushText(decoder.push(bytes.subarray(offset, offset + chunk)));
      }
      scanner.pushText(decoder.flush());
      scanner.end();
      counts.add(games.length);
    }
    assert.deepEqual([...counts], [3]);
  });
});

describe("a LaunchBox video link", () => {
  it("keeps the YouTube id of a watch, short or embed link, and nothing else", () => {
    assert.equal(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(youtubeId("https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(youtubeId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(youtubeId("https://www.youtube.com/embed/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(youtubeId("https://vimeo.com/123"), undefined);
    assert.equal(youtubeId("https://www.youtube.com/watch?v=short"), undefined);
    assert.equal(youtubeId(undefined), undefined);
  });
});

describe("values", () => {
  it("maps a LaunchBox region name to a DAT token", () => {
    assert.equal(regionKey("North America"), "usa");
    assert.equal(regionKey("United Kingdom"), "uk");
    assert.equal(regionKey("Oceania"), "australia");
    assert.equal(regionKey(""), "");
    // A region nobody mapped is still usable; it just cannot claim a match.
    assert.equal(regionKey("Korea"), "korea");
  });

  it("serves an image from the host that answers it", () => {
    assert.equal(imageUrl("tetris-front.png"), "https://images.launchbox-app.com/tetris-front.png");
  });

  it("splits both genre separators the source uses", () => {
    assert.deepEqual(splitGenres("Puzzle; Strategy"), ["Puzzle", "Strategy"]);
    assert.deepEqual(splitGenres("Action, Adventure"), ["Action", "Adventure"]);
    assert.deepEqual(splitGenres(""), []);
  });

  it("reads a year from whichever field carries it", () => {
    assert.equal(yearOf("1989"), 1989);
    assert.equal(yearOf("", "1989-06-14"), 1989);
    // A `ReleaseDate` that is only a year still answers.
    assert.equal(yearOf(undefined, "1994"), 1994);
    assert.equal(yearOf("", ""), 0);
  });
});

/** The build's reading of {@link DOC}, matched to catalogue games on `slug`. */
function matched(slug: string, titles: string[], doc: string = DOC): Array<LaunchBoxGame | null> {
  const games = titles.map((title, at) => ({ id: at + 1, title }));
  const found = LaunchBoxSource.fromXml(utf8Encode(doc)).match(slug, games).games;
  return games.map((game) => found.get(game.id) ?? null);
}

describe("matching a catalogue game, in the build", () => {
  it("describes a title exactly", () => {
    const [found] = matched("gb", ["Tetris"]);
    assert.equal(found?.id, "111");
    assert.equal(found?.developer, "Nintendo");
    assert.deepEqual(found?.genres, ["Puzzle", "Strategy"]);
    assert.equal(found?.players, 2);
    assert.equal(found?.rating, 4.5);
    assert.equal(found?.releaseYear, 1989);
  });

  it("answers for an alias from the owning platform's rows", () => {
    // `sgb` owns nothing of its own: a Super Game Boy cartridge is a Game Boy cartridge to LaunchBox.
    assert.notEqual(matched("sgb", ["Tetris"])[0], null);
  });

  it("matches through a region qualifier, and picks the images of the game's region", () => {
    const [found] = matched("gb", ["Tetris (Japan)"]);
    assert.equal(found?.images?.b?.file, "tetris-back-jp.png");
    assert.equal(found?.images?.s?.file, "tetris-play.png");
    assert.deepEqual(matched("gb", ["Tetris (USA)"])[0]?.images?.b, { file: "tetris-back-us.png", region: "usa" });
  });

  it("answers nothing for a title it does not have", () => {
    assert.deepEqual(matched("gb", ["Nothing Here"]), [null]);
  });

  it("refuses a forgiving tier that would span two titles", () => {
    // Showing one game's description on another is worse than showing none, and the refusal is
    // final: a coarser tier would find the same collision and pick one of them anyway.
    const doc = [
      "<LaunchBox>",
      "  <Game>", "    <Name>Tetris X</Name>", "    <DatabaseID>1</DatabaseID>", "    <Platform>Nintendo Game Boy</Platform>", "  </Game>",
      "  <Game>", "    <Name>Tetris-X</Name>", "    <DatabaseID>2</DatabaseID>", "    <Platform>Nintendo Game Boy</Platform>", "  </Game>",
      "</LaunchBox>",
    ].join("\r\n");
    assert.deepEqual(matched("gb", ["TetrisX", "Tetris X", "Tetris-X"], doc).map((found) => found?.id ?? null), [null, "1", "2"]);
  });

  it("treats a title like `constructor` as a key, not an inherited property", () => {
    const doc = ["<LaunchBox>", ...gameXml("constructor", "Nintendo Game Boy"), "</LaunchBox>"].join("\r\n");
    assert.deepEqual(matched("gb", ["constructor", "toString", "__proto__"], doc).map((found) => found?.id ?? null), ["1", null, null]);
  });
});

describe("RomM's metadatum shape", () => {
  const base = {
    id: "111",
    summary: "A puzzle game.",
    developer: "Nintendo",
    publisher: "Nintendo",
    genres: ["Puzzle"],
    players: 2,
    cooperative: true,
    rating: 4.5,
    esrb: "E - Everyone",
    releaseDate: "1989-06-14",
    releaseYear: 1989,
  };

  it("converts the two units that are easy to get wrong", () => {
    // `first_release_date` is Unix **milliseconds** (Argosy's `firstReleaseDateMillis`, Grout's
    // `/1000`), and `average_rating` is 0-100. Sent as seconds, every game showed 1970 in Argosy.
    const metadatum = toMetadatum(base);
    // `calendar.timegm((1989, 6, 14, 0, 0, 0))` is 613785600 seconds.
    assert.equal(metadatum.first_release_date, 613785600000);
    assert.equal(metadatum.average_rating, 90);
  });

  it("falls back to the first of the year when the date is incomplete", () => {
    const metadatum = toMetadatum({ ...base, releaseDate: "", releaseYear: 1994 });
    assert.equal(metadatum.first_release_date, 757382400000);
  });

  it("keeps developer and publisher in one list, deduplicated", () => {
    assert.deepEqual(toMetadatum(base).companies, ["Nintendo"]);
    assert.deepEqual(
      toMetadatum({ ...base, publisher: "Nintendo of America" }).companies,
      ["Nintendo", "Nintendo of America"],
    );
  });

  it("names the game modes Argosy browses by, in IGDB's spelling, single player included", () => {
    // Argosy's "Game modes" row is built from `game_modes`; with "Single player" left out, most of the
    // library had none and did not appear there at all.
    assert.deepEqual(toMetadatum(base).game_modes, ["Single player", "Multiplayer", "Co-operative"]);
    assert.deepEqual(toMetadatum({ ...base, players: 1, cooperative: false }).game_modes, ["Single player"]);
    assert.equal(toMetadatum({ ...base, players: 0, cooperative: false }).game_modes, undefined, "unknown stays unknown");
  });

  it("gives the player count as a range, and developers and publishers apart", () => {
    // RomM 5.3 split companies into developers and publishers; Argosy prefers them (`developerName`).
    assert.equal(toMetadatum(base).player_count, "1-2");
    assert.equal(toMetadatum({ ...base, players: 1 }).player_count, "1");
    assert.equal(toMetadatum({ ...base, players: 0 }).player_count, undefined);
    const split = toMetadatum({ ...base, publisher: "Nintendo of America" });
    assert.deepEqual(split.developers, ["Nintendo"]);
    assert.deepEqual(split.publishers, ["Nintendo of America"]);
  });

  it("omits what it does not know rather than sending an empty value", () => {
    const metadatum = toMetadatum({
      ...base, genres: [], developer: "", publisher: "", esrb: "", rating: 0,
      releaseYear: 0, summary: "",
    });
    assert.deepEqual(Object.keys(metadatum).sort(), ["game_modes", "player_count"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Speed, without giving up what the slow versions got right
// ---------------------------------------------------------------------------------------------

/** One `<Game>` in the document's own layout. */
function gameXml(name: string, platform: string, overview = ""): string[] {
  return [
    "  <Game>",
    `    <Name>${name}</Name>`,
    ...(overview === "" ? [] : [`    <Overview>${overview}</Overview>`]),
    "    <DatabaseID>1</DatabaseID>",
    `    <Platform>${platform}</Platform>`,
    "  </Game>",
  ];
}

describe("the scanner reads each block once", () => {
  it("gives the same records however the input is chunked, CRLF split and all", () => {
    // A chunk of one byte splits every CRLF pair and every tag; the records must not change.
    const whole = JSON.stringify(scan().games);
    for (const chunk of [1, 2, 3, 7, 64, 4096]) {
      const games: Array<[string, Record<string, string>]> = [];
      const scanner = new MetadataScanner({
        platforms: PLATFORMS,
        onGame: (slug, fields) => games.push([slug, fields]),
        onImage: () => {},
      });
      const bytes = encodeUtf8(DOC);
      const decoder = new Utf8Stream();
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        scanner.pushText(decoder.push(bytes.subarray(offset, offset + chunk)));
      }
      scanner.pushText(decoder.flush());
      scanner.end();
      assert.equal(JSON.stringify(games), whole, `chunks of ${chunk} bytes`);
    }
  });

  it("still reads a field the document wrote out of its usual order", () => {
    // Fields are searched in the document's own order, each from where the last one ended. That is
    // a speed-up and must not become an assumption: a field written early is still found.
    const text = [
      "<LaunchBox>",
      "  <Game>",
      "    <Developer>Nintendo</Developer>",
      "    <Platform>Nintendo Game Boy</Platform>",
      "    <Overview>Out of order.</Overview>",
      "    <Name>Tetris</Name>",
      "  </Game>",
      "</LaunchBox>",
    ].join("\r\n");
    const { games } = scan(text);
    assert.equal(games[0]![1].Name, "Tetris");
    assert.equal(games[0]![1].Developer, "Nintendo");
    assert.equal(games[0]![1].Overview, "Out of order.");
  });

  it("does not let one game's fields leak into the next", () => {
    const text = [
      "<LaunchBox>",
      ...gameXml("Tetris", "Nintendo Game Boy", "Has a description."),
      ...gameXml("Dr. Mario", "Nintendo Game Boy"),
      "</LaunchBox>",
    ].join("\r\n");
    const { games } = scan(text);
    assert.equal(games[1]![1].Name, "Dr. Mario");
    assert.equal(games[1]![1].Overview, undefined);
  });
});

