// PICO-8's carts from PICOwesome on archive.org (ADR-0094): the cart a catalogue file names, and a play
// that downloads it from archive.org's extraction and checks it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { resolveItem } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { downloadUrl } from "../src/providers/archiveorg.ts";
import { PICOWESOME_ITEM, PICOWESOME_ZIP, PicowesomeProvider, cartsByName } from "../src/providers/picowesome.ts";
import { loadProviders } from "../src/providers/registry.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32, sha1 } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const CART = utf8Encode("a PICO-8 cart image's bytes");
const MEMBER = "pico8/[Platform]/Celeste (v1.0).p8.png";
const LISTING_URL = `${downloadUrl(PICOWESOME_ITEM, PICOWESOME_ZIP)}/`;
const MEMBER_URL = downloadUrl(PICOWESOME_ITEM, `${PICOWESOME_ZIP}/${MEMBER}`);

const row = (name: string, size: number): string =>
  `<tr><td><a href="//x">${name.replace(/&/g, "&amp;")}</a><td><td>2024-04-12 00:00<td id="size">${size}</tr>`;

function hostServing(cart: Uint8Array = CART): { host: MemoryHost; fetched: string[] } {
  const fetched: string[] = [];
  const listing = `<table>${row(MEMBER, CART.length)}${row("pico8/manuals/Celeste (v1.0).txt", 200)}${row("pico8/itch.io/[Platform]/Celeste (v1.0).p8.png", 99)}</table>`;
  const host = new MemoryHost({
    respond: (request) => {
      fetched.push(request.url);
      if (request.url === LISTING_URL) return { status: 200, body: listing };
      if (request.url === MEMBER_URL) return { status: 200, body: cart };
      return undefined;
    },
  });
  return { host, fetched };
}

beforeEach(() => {
  mock.method(console, "log", () => undefined);
});

afterEach(() => {
  mock.restoreAll();
});

describe("PICOwesome's carts", () => {
  it("are its `.p8.png` members, named as the catalogue names them, the first listed kept", () => {
    const carts = cartsByName([
      { name: MEMBER, size: 10 },
      { name: "pico8/manuals/Celeste (v1.0).txt", size: 2 },
      { name: "pico8/itch.io/[Platform]/Celeste (v1.0).p8.png", size: 99 },
    ]);
    assert.deepEqual([...carts.entries()], [["Celeste (v1.0).p8", { name: MEMBER, size: 10 }]]);
  });

  it("offer a `.p8` file's cart from archive.org's extraction, and nothing for any other file", async () => {
    const { host, fetched } = hostServing();
    const provider = new PicowesomeProvider(host);
    assert.deepEqual(await provider.candidates("Tetris", "Tetris.gb"), []);
    assert.deepEqual(fetched, [], "no other platform's play lists the ZIP");
    const [found] = await provider.candidates("Celeste", "Celeste (v1.0).p8");
    assert.equal(found?.url, MEMBER_URL);
    assert.equal(found?.size, CART.length);
    const listed = fetched.length;
    assert.deepEqual(await new PicowesomeProvider(host).candidates("Celeste", "Celeste (v1.0).p8"), [found]);
    assert.equal(fetched.length, listed, "another instance of the plugin reads the kept list");
  });
});

describe("a PICO-8 game played", () => {
  const request = { title: "Celeste (v1.0)", parts: [{ rom: "Celeste (v1.0).p8", sha1: sha1(CART), crc32: crc32(CART), size: CART.length }], platformSlug: "pico-8" };

  it("is the cart downloaded and verified", async () => {
    const { host } = hostServing();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new PicowesomeProvider(host)], request);
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]!.origin, "verified");
  });

  it("is refused when the member is another cart", async () => {
    const { host } = hostServing(utf8Encode("a different cart"));
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new PicowesomeProvider(host)], request);
    assert.deepEqual(answer.sources, [], "a cart checked and wrong is never served");
    assert.ok(answer.reasons.some((reason) => /not the catalogued file/.test(reason)), answer.reasons.join(" | "));
  });

  it("comes with Internet Archive, which has the switch", () => {
    assert.ok(loadProviders(new MemoryHost(), { enabled: ["archive_org"] }).providers.some((provider) => provider.key === "picowesome"));
    assert.ok(!loadProviders(new MemoryHost(), { enabled: ["minerva"] }).providers.some((provider) => provider.key === "picowesome"));
  });
});
