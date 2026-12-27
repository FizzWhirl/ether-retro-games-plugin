// TIC-80's carts from the TIC-80 website (ADR-0093): the DAT's carts, the cart of a catalogue file by
// its CRC-32 and size, and a play that downloads it and checks it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { resolveItem } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { loadProviders } from "../src/providers/registry.ts";
import { Tic80Provider, parseCarts, tic80DatUrl } from "../src/providers/tic80.ts";
import { SOURCE_TOGGLES } from "../src/settings.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32, md5 } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const CART = utf8Encode("a TIC-80 cart's bytes");
const OTHER = utf8Encode("another cart");
const URL_OF = (bytes: Uint8Array): string => `https://tic80.com/cart/${md5(bytes)}/cart.tic`;

/** A TIC-80 DAT as libretro publishes it: a download line, then the rom with its MD5 and CRC-32, no SHA-1. */
function dat(): string {
  const game = (name: string, bytes: Uint8Array, download = URL_OF(bytes)) =>
    `game (\n\tname "${name}"\n\tdescription "x"\n\thomepage "https://tic80.com/play?cart=1"\n\tdeveloper "someone"\n\tdownload "${download}"\n` +
    `\trom ( name "${name}.tic" size "${bytes.length}" md5 "${md5(bytes)}" crc "${crc32(bytes)}" )\n)\n`;
  return `clrmamepro (\n\tname "TIC-80"\n)\n\n${game("12 Paces Joe", CART)}\n${game("15", OTHER)}\n${game("Elsewhere", OTHER, "https://example.test/cart.tic")}`;
}

function hostWith(cart: Uint8Array = CART): { host: MemoryHost; fetched: string[] } {
  const fetched: string[] = [];
  const host = new MemoryHost({
    respond: (request) => {
      fetched.push(request.url);
      if (request.url === tic80DatUrl()) return { status: 200, body: dat() };
      if (request.url === URL_OF(CART)) return { status: 200, body: cart };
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

describe("the TIC-80 DAT's carts", () => {
  it("reads each cart's download and digests, and only downloads from tic80.com", () => {
    const carts = parseCarts(dat());
    assert.deepEqual(
      carts.map((cart) => [cart.name, cart.size, cart.crc32, cart.url]),
      [
        ["12 Paces Joe.tic", CART.length, crc32(CART), URL_OF(CART)],
        ["15.tic", OTHER.length, crc32(OTHER), URL_OF(OTHER)],
      ],
    );
  });

  it("is the pinned DAT the catalogue's TIC-80 games come from", () => {
    assert.match(tic80DatUrl(), /libretro-database\/v[\d.]+\/dat\/TIC-80\.dat$/);
  });
});

describe("a TIC-80 cart found by the catalogue's checksum", () => {
  it("is the cart of that CRC-32 and size, its download with the DAT's digests", async () => {
    const { host } = hostWith();
    const found = await new Tic80Provider(host).verified("12 Paces Joe", { crc32: crc32(CART).toUpperCase(), size: CART.length }, { wanted: "12 Paces Joe.tic" });
    assert.equal(found?.url, URL_OF(CART));
    assert.equal(found?.crc32, crc32(CART));
    assert.equal(found?.size, CART.length);
    assert.equal(await new Tic80Provider(host).verified("12 Paces Joe", { crc32: crc32(CART), size: CART.length + 1 }, { wanted: "12 Paces Joe.tic" }), null, "another size");
  });

  it("asks nothing for a file that is not a cart, so no other platform reads the DAT", async () => {
    const { host, fetched } = hostWith();
    assert.equal(await new Tic80Provider(host).verified("Tetris", { crc32: crc32(CART), size: CART.length }, { wanted: "Tetris.gb" }), null);
    assert.deepEqual(fetched, []);
  });

  it("is downloaded and verified when played", async () => {
    const { host } = hostWith();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new Tic80Provider(host)], {
      title: "12 Paces Joe",
      parts: [{ rom: "12 Paces Joe.tic", sha1: "", crc32: crc32(CART), size: CART.length }],
      platformSlug: "tic-80",
    });
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]!.origin, "verified");
    assert.match(answer.sources[0]!.label ?? "", /tic80:.*verified by downloading it/);
  });

  it("is not served when the website answers other bytes", async () => {
    const { host } = hostWith(utf8Encode("a cart changed since the DAT"));
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), [new Tic80Provider(host)], {
      title: "12 Paces Joe",
      parts: [{ rom: "12 Paces Joe.tic", sha1: "", crc32: crc32(CART), size: CART.length }],
      platformSlug: "tic-80",
    });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => /the download is not the catalogued file/.test(reason)), answer.reasons.join(" | "));
  });
});

describe("the TIC-80 source's switch", () => {
  it("is a source toggle that loads the provider", () => {
    assert.ok(SOURCE_TOGGLES.some((toggle) => toggle.flat === "sourceTic80" && toggle.key === "tic80"));
    assert.deepEqual(loadProviders(new MemoryHost(), { enabled: ["tic80"] }).providers.map((provider) => provider.key), ["tic80"]);
  });
});
