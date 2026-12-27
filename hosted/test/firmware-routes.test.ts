// RomM's firmware routes: the list, the identifiers, and the honest refusal.
//
// Two things are being pinned here and they are different.
//
// The **wire shape** is snake_case, because Grout carries JSON tags and a camelCase row decodes
// to zero values — a firmware list where every row is blank. The port had exactly that bug:
// `FirmwarePayload` was camelCase while its own docstring claimed to be "the shape RomM's
// `Firmware` model decodes", and the test asserted the camelCase fields, so it passed.
//
// The **refusal** is the interesting behaviour: hosted cannot read the operator's file bytes,
// so `/content` answers 503 with a reason and a requirement reference rather than 404. A 404
// would tell a client "no such firmware" and it would stop looking.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch, withoutBodyWhenBlob } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { parseManifest } from "../src/sources/firmware.ts";
import { BIOS_MANIFEST_JSON } from "../src/sources/bios_manifest.ts";
import { platformId } from "../src/romm/payload.ts";
import { BIOS_FILE_KEY, biosUrl } from "../src/sources/bios-file.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { sha1Hex } from "../src/sources/sha1.ts";

/** Every key Grout's `Firmware` struct decodes. A missing one is a silently blank row. */
const WIRE_KEYS = [
  "id",
  "platform_id",
  "file_name",
  "file_name_no_tags",
  "file_name_no_ext",
  "file_extension",
  "file_path",
  "file_size_bytes",
  "full_path",
  "missing_from_fs",
  "is_verified",
  "crc_hash",
  "md5_hash",
  "sha1_hash",
  "created_at",
  "updated_at",
];

async function call(host: MemoryHost, path: string): Promise<{ status: number; body: any }> {
  configure({ host });
  const response = await dispatch({ method: "GET", path });
  const body = typeof response.body === "string" ? response.body : JSON.stringify(response.body);
  return { status: response.status, body: JSON.parse(body as string) };
}

const MANIFEST = parseManifest(BIOS_MANIFEST_JSON);

describe("the firmware list", () => {
  it("answers every manifest entry in the rows Grout decodes", async () => {
    const { status, body } = await call(new MemoryHost(), "/api/firmware");
    assert.equal(status, 200);
    assert.equal(body.length, MANIFEST.size);
    assert.deepEqual(Object.keys(body[0]).sort(), [...WIRE_KEYS].sort());
  });

  it("carries the platform id a client already holds, not a row id", async () => {
    // Grout filters by the id it got from `/api/platforms`, so it has to be the same integer.
    const { body } = await call(new MemoryHost(), "/api/firmware");
    const gameBoy = body.find((row: any) => row.file_path.startsWith("bios/gb/"));
    assert.ok(gameBoy !== undefined);
    assert.equal(gameBoy.platform_id, platformId("gb"));
  });

  it("puts the real RomM path in file_path", async () => {
    // The client matches on the basename of this path as well as on the name, so the path has
    // to be the library convention and not a label.
    const { body } = await call(new MemoryHost(), "/api/firmware");
    const row = body.find((entry: any) => entry.file_name === "3do_arcade_saot.bin");
    assert.equal(row.file_path, "bios/3do/3do_arcade_saot.bin");
    assert.equal(row.file_name_no_ext, "3do_arcade_saot");
    assert.equal(row.file_extension, "bin");
    assert.equal(row.file_size_bytes, 524288);
  });

  it("filters to one platform", async () => {
    const id = platformId("psx");
    const { body } = await call(new MemoryHost(), `/api/firmware?platform_id=${id}`);
    assert.ok(body.length > 0);
    for (const row of body) assert.equal(row.platform_id, id);
  });

  it("answers an empty list for a platform it knows no BIOS for", async () => {
    // The client reads an empty list as "this platform needs none", which is the truthful
    // answer. A 404 here would say the route is missing.
    const { status, body } = await call(new MemoryHost(), "/api/firmware?platform_id=12345");
    assert.equal(status, 200);
    assert.deepEqual(body, []);
  });

  it("reports a file the BIOS repository lacks as absent, and every other as present", async () => {
    // Claiming a file that cannot be fetched would be the dangerous direction: the client would
    // offer a download that can only fail.
    const { body } = await call(new MemoryHost(), "/api/firmware");
    const absent = body.filter((row: any) => biosUrl({ sha1: row.sha1_hash } as never) === null);
    assert.ok(absent.length > 0 && absent.length < 5, `${absent.length} absent`);
    for (const row of body) assert.equal(row.missing_from_fs, biosUrl({ sha1: row.sha1_hash } as never) === null, row.file_name);
    assert.equal(absent[0].full_path, "");
  });
});

describe("a CD platform's BIOS the manifest files elsewhere or not at all", () => {
  it("lists the TurboGrafx-CD System Cards under the CD platform, as present", async () => {
    // RomM files them under `tg16` alone; Argosy will not start a TurboGrafx-CD game without
    // `syscard3.pce` on that platform.
    const { body } = await call(new MemoryHost(), `/api/firmware?platform_id=${platformId("turbografx-cd")}`);
    const names = body.map((row: any) => row.file_name);
    for (const name of ["syscard1.pce", "syscard2.pce", "syscard3.pce"]) assert.ok(names.includes(name), name);
    const card = body.find((row: any) => row.file_name === "syscard3.pce");
    assert.equal(card.md5_hash, "38179df8f4ac870017db21ebcbf53114");
    assert.equal(card.missing_from_fs, false);
    assert.equal(card.file_path, "bios/turbografx-cd/syscard3.pce");
  });

  it("lists the CD-i's MAME sets, which the manifest names nowhere, at the repository's address", async () => {
    const { body } = await call(new MemoryHost(), `/api/firmware?platform_id=${platformId("philips-cd-i")}`);
    assert.deepEqual(body.map((row: any) => row.file_name).sort(), ["cdimono1.zip", "cdimono2.zip"]);
    const mono1 = body.find((row: any) => row.file_name === "cdimono1.zip");
    assert.equal(mono1.missing_from_fs, false);
    assert.equal(
      biosUrl({ sha1: mono1.sha1_hash } as never),
      "https://raw.githubusercontent.com/Abdess/retrobios/v2026.11.11/bios/Philips/CD-i/cdimono1.zip",
    );
  });
});

describe("a BIOS file the repository holds", () => {
  async function withPack(): Promise<MemoryHost> {
    return new MemoryHost();
  }

  it("is reported present, so Argosy offers it, with nothing downloaded first", async () => {
    // Argosy drops every row marked `missing_from_fs` (`BiosRepository.reconcilePlatformFirmware`):
    // with all of them missing it offered no BIOS and the player was asked to supply one.
    const { body } = await call(await withPack(), `/api/firmware?platform_id=${platformId("3do")}`);
    const held = body.find((row: any) => row.file_name === "panafz10.bin");
    assert.equal(held.missing_from_fs, false);
    assert.equal(held.full_path, "bios/3do/panafz10.bin");
  });

  it("is listed in its platform's `firmware`, the only place Argosy reads BIOS files from", async () => {
    const host = await withPack();
    configure({ host, catalogue: new InMemoryCatalogue([{ id: 1, platformSlug: "3do", title: "Game", fsName: "Game.iso", region: "", revision: "", parts: [] }]) });
    const response = await dispatch({ method: "GET", path: "/api/platforms" });
    const platforms = (typeof response.body === "string" ? JSON.parse(response.body) : response.body) as Array<{ slug: string; firmware: any[] }>;
    const threeDo = platforms.find((platform) => platform.slug === "3do")!;
    const row = threeDo.firmware.find((entry) => entry.file_name === "panafz10.bin");
    // Every key Argosy's `RomMFirmware` declares non-null.
    for (const key of ["id", "file_name", "file_path", "full_path", "file_size_bytes"]) assert.notEqual(row[key], undefined, key);
    assert.equal(row.missing_from_fs, false);
    assert.ok(threeDo.firmware.every((entry) => entry.platform_id === platformId("3do")));
  });
});

describe("the identifiers", () => {
  it("lists every id in ascending order", async () => {
    const { status, body } = await call(new MemoryHost(), "/api/firmware/identifiers");
    assert.equal(status, 200);
    assert.equal(body.length, MANIFEST.size);
    assert.deepEqual(body, [...body].sort((a: number, b: number) => a - b));
  });

  it("names the same ids the list reports", async () => {
    // A client diffs the two answers to spot firmware it has not seen.
    const host = new MemoryHost();
    const ids = (await call(host, "/api/firmware/identifiers")).body as number[];
    const rows = (await call(host, "/api/firmware")).body as Array<{ id: number }>;
    assert.deepEqual(ids, rows.map((row) => row.id).sort((a, b) => a - b));
  });
});

describe("firmware content", () => {
  async function known(): Promise<{ host: MemoryHost; row: any }> {
    const host = new MemoryHost();
    const { body } = await call(host, "/api/firmware");
    return { host, row: body[0] };
  }

  /** A host whose GitHub answers `bytes` for the file's own address, and counts the fetches. */
  function serving(host: MemoryHost, bytes: Uint8Array): void {
    host.http.fetchToCache = async (request) => {
      host.cached.push(request);
      return { blob: host.putBlob(bytes), size: bytes.length, crc32: "", md5: "", sha1: sha1Hex(bytes), status: 200 };
    };
  }

  it("fetches the one file from its own address and serves it when the SHA-1 is the manifest's", async () => {
    const { host, row } = await known();
    // The manifest's digest is what the test must produce, so the host is told to report it.
    const bytes = new Uint8Array([1, 2, 3]);
    host.http.fetchToCache = async (request) => {
      host.cached.push(request);
      return { blob: host.putBlob(bytes), size: bytes.length, crc32: "", md5: "", sha1: row.sha1_hash, status: 200 };
    };
    configure({ host });
    const first = await dispatch({ method: "GET", path: `/api/firmware/${row.id}/content/${row.file_name}` });
    assert.equal(first.status, 200);
    assert.equal(first.blob?.ref, await host.kv.get(`${BIOS_FILE_KEY}${row.sha1_hash}`));
    assert.equal(first.blob?.memberIndex, undefined, "the blob is the file, not a member of a pack");
    assert.match(host.cached[0]!.url, /^https:\/\/raw\.githubusercontent\.com\/Abdess\/retrobios\/v[\d.]+\/bios\//);
    assert.equal(host.cached[0]!.url, biosUrl({ sha1: row.sha1_hash } as never));

    // Held: the second request fetches nothing.
    await dispatch({ method: "GET", path: `/api/firmware/${row.id}/content/${row.file_name}` });
    assert.equal(host.cached.length, 1);

    // Evicted (the live failure, 2026-11-29): the next request fetches it again and still serves.
    host.evict();
    const again = await dispatch({ method: "GET", path: `/api/firmware/${row.id}/content/${row.file_name}` });
    assert.equal(again.status, 200);
    assert.equal(host.cached.length, 2);
  });

  it("refuses and discards a file whose SHA-1 is not the manifest's", async () => {
    // A wrong BIOS does not fail loudly, so a near match is never served.
    const { host, row } = await known();
    serving(host, new Uint8Array([9, 9, 9]));
    const { status, body } = await call(host, `/api/firmware/${row.id}/content/${row.file_name}`);
    assert.equal(status, 503);
    assert.match(body.detail, /does not have the manifest's SHA-1/);
    assert.equal(await host.kv.get(`${BIOS_FILE_KEY}${row.sha1_hash}`), null);
    assert.equal(body.firmware_id, row.id);
  });

  it("refuses with 503 and the reason, not 404, when the fetch fails", async () => {
    // The entry exists and is identified. "Not found" would end the client's search for a file
    // that is genuinely needed.
    const { host, row } = await known();
    host.http.fetchToCache = async () => {
      throw new Error("upstream answered 502");
    };
    const { status, body } = await call(host, `/api/firmware/${row.id}/content/${row.file_name}`);
    assert.equal(status, 503);
    assert.match(body.detail, /could not be fetched: upstream answered 502/);
  });

  it("answers 404 for an id no entry claims", async () => {
    const { status } = await call(new MemoryHost(), "/api/firmware/999999999/content/game.bin");
    assert.equal(status, 404);
  });

  it("sends no body alongside a blob, because Ether rejects the pair", async () => {
    // **This shipped.** Ether's `writeBlob` refuses `502 invalid blob response` unless
    // `len(resp.Body) == 0`, and `body: ""` is two bytes of JSON — so every successful BIOS serve
    // was answered 502 with the response looking, in the plugin's own tests, exactly right.
    // Measured on a live install: the pack downloaded (451 files), the digests matched, the member
    // verified, and the client still got nothing.
    const shaped = withoutBodyWhenBlob({
      status: 200,
      body: "",
      blob: { libraryKey: "platform", ref: "blob:abc" },
    });
    assert.equal("body" in shaped, false, "a blob response must not carry a body key at all");
    assert.equal(shaped.blob?.ref, "blob:abc");
    assert.equal(shaped.status, 200);
  });

  it("leaves a response that has no blob alone", async () => {
    const plain = { status: 200, body: JSON.stringify({ ok: true }) };
    assert.equal(withoutBodyWhenBlob(plain).body, plain.body);
  });

  it("refuses a filename the entry does not have", async () => {
    // Serving whichever file happens to be there is how one game gets another's BIOS.
    const { row } = await known();
    const { status, body } = await call(new MemoryHost(), `/api/firmware/${row.id}/content/wrong.bin`);
    assert.equal(status, 404);
    assert.match(body.detail, new RegExp(row.file_name));
  });

  it("accepts the file name in another case, as the client may spell it", async () => {
    // Firmware names arrive upper-cased in the wild; a case difference is not a different file.
    const { row } = await known();
    const { status } = await call(
      new MemoryHost(),
      `/api/firmware/${row.id}/content/${row.file_name.toUpperCase()}`,
    );
    assert.equal(status, 503);
  });
});

