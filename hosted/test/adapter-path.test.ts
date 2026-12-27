// Ether hands the plugin a decoded path (Go's `URL.Path`), so a character with a meaning in a URL is a
// file name's own by the time it arrives. Decoding it again answered 500 for every game with a `%` in
// its name.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure } from "../src/plugin.ts";
import { splitPath } from "../src/routes/envelope.ts";
import { adapterRequest } from "../src/testing/ether-proxy.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";
import { dispatch } from "./signed-in.ts";

/** Names a client percent-encodes, one for each character that means something in a URL. */
const NAMES = ["100% Star", "Item %41", "Who Dares? Wins", "Game #1", "A+B", "50%25 Off", "Pokémon & Friends"];

const get = (url: string) => dispatch({ method: "GET", ...adapterRequest(url) });

describe("a name with a URL's own characters, through the adapter", () => {
  for (const name of NAMES) {
    it(`downloads ${name}`, async () => {
      const games = JSON.parse(JSON.stringify(FIXTURE_GAMES).replace(/Tetris/g, name)) as typeof FIXTURE_GAMES;
      const host = new MemoryHost();
      configure({ host, catalogue: new InMemoryCatalogue(games) });
      const id = games[0]!.id;
      const rom = bodyOf(await get(`/api/roms/${id}`)) as { fs_name: string; files: Array<{ id: number; file_name: string }> };
      assert.ok(rom.fs_name.startsWith(name), rom.fs_name);
      const byGame = await get(`/api/roms/${id}/content/${encodeURIComponent(rom.fs_name)}?probe=1`);
      assert.equal(byGame.status, 302, String(byGame.body));
      const file = rom.files[0]!;
      assert.equal((await get(`/api/roms/${file.id}/files/content/${encodeURIComponent(file.file_name)}`)).status, 302);
    });

    it(`registers and finds a device whose id is ${name}`, async () => {
      configure({ host: new MemoryHost() });
      const path = `/api/devices/${encodeURIComponent(name)}`;
      assert.equal((await dispatch({ method: "PUT", ...adapterRequest(path), body: { name: "x" } })).status, 200);
      assert.equal((bodyOf(await get(path)) as { id: string }).id, name);
    });

    it(`answers 404, not 500, for a firmware file named ${name}`, async () => {
      configure({ host: new MemoryHost() });
      assert.equal((await get(`/api/firmware/1/content/${encodeURIComponent(name)}`)).status, 404);
    });
  }

  it("reads a path outside the adapter as the URL a client writes", () => {
    assert.equal(splitPath("/api/roms/1/content/100%25%20Star.gb?x=1").route, "/api/roms/1/content/100% Star.gb");
    assert.equal(splitPath("/api/roms/1/content/100% Star.gb").route, "/api/roms/1/content/100% Star.gb");
  });
});
