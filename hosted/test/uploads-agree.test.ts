// The upload routes answer the same question the same way: a device's id, a save's name, a save that has gone.
import assert from "node:assert/strict";
import { it } from "node:test";
import { saveStore } from "../src/intake/keepsakes.ts";
import { SaveStore } from "../src/intake/saves.ts";
import { configure } from "../src/plugin.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";
import { dispatch, SIGNED_IN } from "./signed-in.ts";

const ROM = String(FIXTURE_GAMES[0]!.id);
const base64 = (text: string): string => Buffer.from(text).toString("base64");

function install(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

function file(field: string, name: string, data: string) {
  const edge = "BOUNDARYxyz";
  const body = `--${edge}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${data}\r\n--${edge}--\r\n`;
  return { headers: { "Content-Type": `multipart/form-data; boundary=${edge}` }, bodyBase64: base64(body) };
}

async function device(name: string): Promise<string> {
  const made = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: JSON.stringify({ name, platform: "android", client: "argosy" }) })) as Record<string, string>;
  return (made.device_id ?? made.id)!;
}

it("a state from a device the list has dropped is kept, as its save is", async () => {
  install();
  const id = await device("Handheld");
  await dispatch({ method: "DELETE", path: `/api/devices/${id}` });
  const state = await dispatch({ method: "POST", path: "/api/states", query: { rom_id: ROM, emulator: "x", device_id: id }, ...file("stateFile", "g.state", "abc") });
  const save = await dispatch({ method: "POST", path: "/api/saves", query: { rom_id: ROM, device_id: id }, ...file("saveFile", "g.srm", "abc") });
  assert.deepEqual([state.status, save.status], [200, 200]);
});

it("a save deleted while its new bytes arrive is a 404, not a 200 that kept nothing", async () => {
  const host = install();
  const made = bodyOf(await dispatch({ method: "POST", path: "/api/saves", query: { rom_id: ROM }, ...file("saveFile", "g.srm", "old") })) as { id: number };
  const replace = SaveStore.prototype.replace;
  SaveStore.prototype.replace = async function (id, input) {
    await saveStore(host, SIGNED_IN).remove(id);
    return await replace.call(this, id, input);
  };
  try {
    assert.equal((await dispatch({ method: "PUT", path: `/api/saves/${made.id}`, ...file("saveFile", "g.srm", "new") })).status, 404);
  } finally {
    SaveStore.prototype.replace = replace;
  }
});

for (const shape of ["raw", "JSON"] as const) {
  it(`a ${shape} upload whose name holds a path meets the same overwrite check`, async () => {
    const host = install();
    const [a, b] = [await device("A"), await device("B")];
    const send = async (from: string, name: string, text: string) =>
      (
        await dispatch(
          shape === "raw"
            ? { method: "POST", path: "/api/saves", query: { rom_id: ROM, device_id: from, file_name: name }, bodyBase64: base64(text), headers: { "Content-Type": "application/octet-stream" } }
            : { method: "POST", path: "/api/saves", query: { device_id: from }, body: JSON.stringify({ rom_id: Number(ROM), file_name: name, data: base64(text) }) },
        )
      ).status;
    assert.equal(await send(a, "Game.srm", "one"), 200);
    await new Promise((done) => setTimeout(done, 5));
    assert.equal(await send(b, "Game.srm", "two!"), 200);
    assert.equal(await send(a, "Game.srm", "stale"), 409);
    assert.equal(await send(a, "saves/Game.srm", "stale"), 409);
    assert.deepEqual((await saveStore(host, SIGNED_IN).list()).map((save) => [save.fileName, save.size]), [["Game.srm", 4]]);
  });
}
