// The name a client asks a download by, against the name it was listed.
//
// Argosy cleans a listed name before it saves the file and puts the cleaned name in the download's
// address (`FileNames.sanitize`, 3.13.0); Grout asks for the listed name and saves under it. RomM reads no
// name in the address at all, so only this server can refuse one. The rule below says in this repository's
// words what Argosy's does; none of its code is here (it is GPL-3).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { clientFileName, setFileName } from "../src/index-catalogue.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { fileSafe, sameFileName } from "../src/romm/names.ts";
import { itemPayload } from "../src/romm/payload.ts";
import { setLayout } from "../src/sources/zip-layout.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import type { Game } from "../src/catalogue.ts";
import { bodyOf } from "./body.ts";

const ARGOSY = { "User-Agent": "okhttp/4.12.0" };
const GROUT = { "User-Agent": "Go-http-client/1.1" };

function asArgosySaves(name: string): string {
  const kept = [...name].filter((char) => char >= " " && !'\\:*?"<>|/'.includes(char)).join("");
  return kept.replace(/\s+/g, " ").trim().replace(/[. ]+$/, "") || "file";
}

const NAMES = [
  "Alpha: The Third Age", "Alpha/Beta 2", "Alpha / Beta (EU) (PSN)", "A.B.C.", "Alpha in Time...", "Where Is Alpha?", "A*bert",
  'Alpha Collection (5.25" disks)', "Alpha (One|Two)", "File:0 - Alpha", "Alpha  Beta", "100% Alpha", "Alpha (UK, v0.9/v1.0)",
];

const part = (romName: string, digit: string) => ({ romName, size: 4000, crc32: digit.repeat(8), md5: "", sha1: digit.repeat(40) });
const one = (id: number, title: string): Game =>
  ({ ...FIXTURE_GAMES[0]!, id, platformSlug: "gb", title, fsName: clientFileName("gb", title, `${title}.gb`), parts: [part(`${title}.gb`, "1")] }) as Game;
const set = (id: number, title: string): Game =>
  ({ ...FIXTURE_GAMES[0]!, id, platformSlug: "amiga", title, fsName: setFileName(title), parts: [part("Disk 1.adf", "2"), part("Disk 2.adf", "3")] }) as Game;

describe("a listed file name", () => {
  it("is one a device can save, and stays the same when Argosy cleans it", () => {
    for (const name of NAMES) {
      const safe = fileSafe(name);
      assert.equal(asArgosySaves(safe), safe, name);
      assert.doesNotMatch(safe, /%/, "Argosy sends a bare % in the address, which a server refuses");
      assert.equal(fileSafe(safe), safe, "cleaning twice changes nothing");
    }
    assert.equal(fileSafe("Alpha: The Third Age (USA).zip"), "Alpha - The Third Age (USA).zip");
    assert.equal(fileSafe("Alpha Beta (USA) (Rev 1).gb"), "Alpha Beta (USA) (Rev 1).gb", "an ordinary name is kept");
    assert.equal(fileSafe("???"), "file");
  });

  it("downloads by the name Argosy asks, by the listed name, and by the name listed before", async () => {
    const games = [...NAMES.map((title, at) => one(1000 + at * 10, title)), ...NAMES.map((title, at) => set(2000 + at * 10, title))];
    const host = new MemoryHost();
    configure({ host, catalogue: new InMemoryCatalogue(games) });
    const ask = async (path: string, headers: Record<string, string>) => await dispatch({ method: "GET", path, headers });
    for (const game of games) {
      const row = bodyOf(await ask(`/api/roms/${game.id}`, ARGOSY)) as Record<string, any>;
      const file = row.files[0] as { id: number; file_name: string };
      const old = game.parts.length > 1 ? `${game.title}.zip` : `${game.title}.gb`;
      for (const name of new Set([file.file_name, asArgosySaves(file.file_name), row.fs_name, asArgosySaves(row.fs_name), old, asArgosySaves(old)])) {
        assert.equal((await ask(`/api/roms/${game.id}/content/${encodeURIComponent(name)}`, ARGOSY)).status, 302, `${game.title}: ${name}`);
      }
      assert.equal((await ask(`/api/roms/${file.id}/files/content/${encodeURIComponent(asArgosySaves(file.file_name))}`, ARGOSY)).status, 302, game.title);
      const grout = bodyOf(await ask(`/api/roms/${game.id}`, GROUT)) as Record<string, any>;
      assert.equal((await ask(`/api/roms/${game.id}/content/${encodeURIComponent(grout.fs_name)}`, GROUT)).status, 302, game.title);
      assert.equal((await ask(`/api/roms/${game.id}/content/${encodeURIComponent("Another Game.zip")}`, ARGOSY)).status, 404, "another file's name");
    }
  });

  it("differs from another file's by a word, a number or an extension", () => {
    assert.ok(sameFileName("Alpha The Third Age.zip", "Alpha: The Third Age.zip"));
    assert.ok(!sameFileName("Alpha (Disc 1).chd", "Alpha (Disc 2).chd"));
    assert.ok(!sameFileName("Alpha.zip", "Alpha.chd"));
    assert.ok(!sameFileName("??", "!!"));
    assert.ok(sameFileName("ゲーム: 1.zip", "ゲーム 1.zip"));
  });

  it("is the game's title when the file is named only for its part", () => {
    assert.equal(clientFileName("pc-9800-series", "Alpha", "main.fdi"), "Alpha.fdi");
    assert.equal(clientFileName("pc-9800-series", "Alpha", "disk_1.fdi"), "Alpha.fdi");
    assert.equal(clientFileName("pc-9800-series", "Alpha", "data disk 2.d88"), "Alpha.d88");
    assert.equal(clientFileName("pc-9800-series", "Alpha", "1.d88"), "Alpha.d88");
    assert.equal(clientFileName("pc-9800-series", "Alpha", "alpha98.d88"), "alpha98.d88", "a name of its own is kept");
    assert.equal(clientFileName("gb", "Boot (USA)", "Boot.gb"), "Boot.gb", "the game's own title");
  });
});

describe("a set's playlist", () => {
  it("has a name a device can save, as long as the title, so the archive's size stays", () => {
    const files = ["Alpha (Disk 1).adf", "Alpha (Disk 2).adf"].map((name) => ({ name, size: 10, crc32: "11111111" }));
    const bytesOf = (title: string) => setLayout(title, files)!;
    const text = Buffer.from(JSON.stringify(bytesOf("Alpha/Beta: 2"), (_, value) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value))).toString();
    assert.match(text, /Alpha-Beta- 2\.m3u/);
    assert.doesNotMatch(text, /Alpha\/Beta/);
  });
});

describe("a game's tags", () => {
  it("come from its file's name when the title leaves them out", () => {
    const game = { ...one(3000, "Alpha (Europe)"), parts: [part("Alpha (Europe) (En,Fr) (Rev 1).gb", "4")] } as Game;
    const payload = itemPayload(game);
    assert.deepEqual(payload.languages, ["English", "French"]);
    assert.equal(payload.revision, "1");
  });
});
