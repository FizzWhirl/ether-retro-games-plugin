// What the source plugin gets with the library's account (`editions/members.ts`): both plugins as they are built, one
// host each, and between them what Ether does with a source plugin's release.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { withMembersItems } from "../src/editions/members-client.ts";
import { membersKey, membersRoute, serveMembers } from "../src/editions/members-library.ts";
import { membersId, membersRequest, type MembersRequest } from "../src/editions/members.ts";
import type { FetchCacheRequest, Host, HostFetchRequest } from "../src/host.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { itemFileUrl } from "../src/providers/collections.ts";
import { PASSWORD_SECRET, forgetArchiveSessions } from "../src/sources/archive-account.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { rangedZipFiles, rangedZipMember, readRange } from "../src/sources/ranged-zip.ts";
import { RESTRICTED_KEY, restrictedItems } from "../src/sources/restricted.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const LOGIN = JSON.stringify({ success: true, values: { s3: { access: "a", secret: "s" }, cookies: { "logged-in-user": "u", "logged-in-sig": "g" } } });
const GAME = utf8Encode("a game's bytes, for members");
const ZIP = zipBuild([{ name: "Folder/Game (USA).bin", data: GAME }]);
const ITEM = "members-item";
const FILES: Record<string, Uint8Array> = { [itemFileUrl(ITEM, "Game & more (USA).bin")]: GAME, [itemFileUrl(ITEM, "Pack.zip")]: ZIP, [itemFileUrl("open-item", "Game.bin")]: GAME };

let refuse = false;
/** The Internet Archive: an item for members answers 401 without the account's headers. */
function archive(request: HostFetchRequest): { status: number; body: string | Uint8Array; headers?: Record<string, string> } {
  if (request.url.includes("/services/xauthn")) return { status: 200, body: LOGIN };
  const signed = Object.keys(request.headers ?? {}).some((name) => /authorization|cookie/i.test(name));
  if (refuse || (request.url.includes(`/${ITEM}/`) && !signed)) return { status: 401, body: "" };
  const file = FILES[request.url];
  if (file === undefined) return { status: 404, body: "" };
  const range = Object.entries(request.headers ?? {}).find(([name]) => name.toLowerCase() === "range")?.[1];
  if (range === undefined) return { status: 200, body: file };
  const [from = "", to = ""] = range.replace("bytes=", "").split("-");
  const part = from === "" ? file.slice(-Number(to)) : file.slice(Number(from), Number(to) + 1);
  return { status: 206, body: part, headers: { "Content-Range": `bytes ${from}-${to}/${file.length}` } };
}

/** The library with an account, the source plugin, and Ether between them; `jobs` false when Ether has no place for one. */
async function plugins(options: { account?: boolean; jobs?: boolean } = {}) {
  const { account = true, jobs = true } = options;
  const library = new MemoryHost({ respond: archive as never });
  if (account) {
    library.settings.get = () => ({ archiveOrgUsername: "someone@example.com" });
    library.secrets.set(PASSWORD_SECRET, "password");
  }
  const own = new MemoryHost({ respond: archive as never });
  const asked: string[] = [];
  const routes = async (path: string, body = ""): Promise<{ status: number; body: any }> => (asked.push(path.split("/")[2]!), (await membersRoute(library, path, body))!);
  const state = { jobs };
  (own as unknown as { sources: unknown }).sources = {
    resolve: async ({ kind, candidate }: { kind: string; candidate: { pluginRelease: { id: string } } }) => {
      assert.equal(kind, "release_files");
      const { id } = candidate.pluginRelease;
      const { status, body } = await routes(`/ether/files/${encodeURIComponent(id)}`);
      if (status !== 200) throw new Error(`status ${status}`);
      if (body.pending !== true) return { candidates: [{ files: body.files }] };
      if (!state.jobs) throw new Error('__ETHER_FAULT__{"code":"unavailable","message":"plugins: host service unavailable"}');
      await routes(body.job, JSON.stringify({ release: id }));
      return { started: true };
    },
  };
  const direct = own.http.fetchToCache.bind(own.http);
  (own.http as { fetchToCache: unknown }).fetchToCache = async (request: FetchCacheRequest & { release?: { id: string } }) => {
    if (request.release === undefined) return await direct(request);
    const { status, body } = await routes(`/ether/open/${encodeURIComponent(request.release.id)}`);
    if (status !== 200) throw new Error(`status ${status}`);
    const bytes = await library.cache.open(body.blobRef);
    return { blob: own.putBlob(bytes as Uint8Array), size: (bytes as Uint8Array).length, sha1: "", crc32: "", md5: "", status: 200 };
  };
  await own.kv.put(RESTRICTED_KEY, JSON.stringify([ITEM]));
  const key = await membersKey(library);
  const source = withMembersItems(own as unknown as Host, async () => key, Date.now() + 20_000);
  return { library, own, source, asked, key, state };
}

describe("an item for members, asked of the library", () => {
  beforeEach(() => {
    refuse = false;
    forgetArchiveSessions();
  });

  it("gets a whole file, one member of a ZIP, a ZIP's list and a range", async () => {
    const { source, asked } = await plugins();
    const blobs = new BlobStore(source, LIBRARY_KEY);
    const text = async (blob: string) => utf8Decode(await blobs.read(blob));
    assert.equal(await text((await blobs.fetch(itemFileUrl(ITEM, "Game & more (USA).bin"), "x")).blob), utf8Decode(GAME));
    assert.ok(asked.includes("job"), "a whole file is a job's, which Ether gives several connections");
    asked.length = 0;
    const zip = itemFileUrl(ITEM, "Pack.zip");
    assert.deepEqual((await rangedZipFiles(source, zip)).map(({ name, size }) => [name, size]), [["Folder/Game (USA).bin", GAME.length]]);
    assert.equal(utf8Decode(await readRange(source, zip, 0, 2)), "PK");
    assert.ok(!asked.includes("job"), "a small range is read while Ether waits");
    assert.equal(await text((await rangedZipMember(source, blobs, zip, "Folder/Game (USA).bin", "x")).blob), utf8Decode(GAME));
  });

  it("leaves every other address to the source plugin, and learns of an item it did not know was for members", async () => {
    const { own, source, asked } = await plugins();
    const blobs = new BlobStore(source, LIBRARY_KEY);
    await blobs.fetch(itemFileUrl("open-item", "Game.bin"), "x");
    assert.deepEqual(asked, []);
    await own.kv.delete(RESTRICTED_KEY);
    await blobs.fetch(itemFileUrl(ITEM, "Pack.zip"), "x");
    assert.ok((await restrictedItems(own.kv)).has(ITEM));
  });

  it("is got by a waiting game's job where Ether has no place for another", async () => {
    const { library, source, state } = await plugins({ jobs: false });
    const { resolve } = source.sources as unknown as { resolve: (query: unknown) => Promise<unknown> };
    let polls = 0;
    (source.sources as unknown as { resolve: unknown }).resolve = async (query: unknown) => {
      if (++polls === 6) await serveMembers(library);
      return await resolve(query);
    };
    assert.equal((await new BlobStore(source, LIBRARY_KEY).fetch(itemFileUrl(ITEM, "Pack.zip"), "x")).size, ZIP.length);
    assert.equal(state.jobs, false);
  });

  it("signs in only in a job: Ether gives a listing too little time for it", async () => {
    const { source, asked } = await plugins();
    await readRange(source, itemFileUrl(ITEM, "Pack.zip"), 0, 2);
    assert.ok(asked.includes("job"));
  });

  it("says what the Internet Archive said, once, and tries again the next time", async () => {
    const { source } = await plugins();
    const blobs = new BlobStore(source, LIBRARY_KEY);
    refuse = true;
    await assert.rejects(blobs.fetch(itemFileUrl(ITEM, "Pack.zip"), "x"), /401/);
    refuse = false;
    assert.equal((await blobs.fetch(itemFileUrl(ITEM, "Pack.zip"), "x")).size, ZIP.length);
  });

  it("deletes what it handed over a while ago", async () => {
    const { library, source } = await plugins();
    await new BlobStore(source, LIBRARY_KEY).fetch(itemFileUrl(ITEM, "Pack.zip"), "x");
    const [key] = await library.kv.list("members:v1:");
    const held = JSON.parse((await library.kv.get(key!))!) as { at: number };
    await library.kv.put(key!, JSON.stringify({ ...held, at: Date.now() - 60 * 60_000 }));
    await serveMembers(library);
    assert.deepEqual(await library.kv.list("members:v1:"), []);
  });

  it("hands nothing to who does not have the key, or without an account", async () => {
    const { library } = await plugins();
    const url = itemFileUrl(ITEM, "Pack.zip");
    for (const id of [membersId("guessed", { get: "file", url })!, "ia.", "at.f.x/y"]) {
      for (const call of ["files", "open"]) assert.equal((await membersRoute(library, `/ether/${call}/${encodeURIComponent(id)}`, ""))!.status, 404);
    }
    assert.equal((await plugins({ account: false })).key, null);
  });

  it("answers no search, so that no other plugin finds anything by it", async () => {
    assert.deepEqual((await membersRoute((await plugins()).library, "/ether/search", ""))!.body, { streams: [] });
    assert.equal(await membersRoute((await plugins()).library, "/ether/view/catalogue", ""), null);
  });
});

describe("a request's id", () => {
  it("reads back as the same request, and names nothing but a file on the Internet Archive", () => {
    const odd = "https://archive.org/download/item/Pok%C3%A9%20(USA)+[!].zip";
    const requests: MembersRequest[] = [
      { get: "page", url: "https://archive.org/download/item/Pack%20one.zip/" },
      { get: "range", url: itemFileUrl("item", "Pokémon (USA).zip"), range: "-131072" },
      { get: "file", url: odd, member: "a/b.bin" },
      { get: "sum", url: odd },
    ];
    for (const request of requests) assert.deepEqual(membersRequest("k", membersId("k", request)!), request);
    assert.equal(membersId("k", { get: "page", url: "https://archive.org/services/user.php" }), null);
    assert.equal(membersId("k", { get: "page", url: "https://example.com/download/item/x" }), null);
    assert.equal(membersRequest("k", membersId("k", { get: "page", url: "https://archive.org/download/item/../../services/user.php" })!), null);
    assert.equal(membersId("k", { get: "file", url: itemFileUrl("item", "x".repeat(600)) }), null);
  });
});
