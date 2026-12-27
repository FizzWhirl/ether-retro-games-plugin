// A set whose files sit in one pack, prepared in one job call (ADR-0111).
//
// What this file pins:
//
//   * every small file of the set a pack holds is read in one job call: one read of the pack's directory
//     and one batch for the members, not a directory read twice for each file;
//   * each is still checked: bytes that do not match the catalogue's SHA-1 are never accepted;
//   * a file the batch cannot read is left to the file-by-file loop, which gets it as before.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkVerified } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { configure, dispatch } from "../src/plugin.ts";
import type { SetSource } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

const SET = "nongoodvpac-finale";
const ZIP = "NonGoodVPac.zip";
const ZIP_URL = `https://archive.org/download/${SET}/${ZIP}`;
const TITLE = "Pack Tale (Europe)";
const SIDES = [1, 2, 3].map((side) => {
  const bytes = utf8Encode(`Pack Tale, side ${side}: ${"data ".repeat(40 + side)}`);
  return { stored: `Pack Tale/Pack Tale - Side ${side}.bin`, bytes, part: { rom: `${TITLE} (Side ${side}).bin`, sha1: sha1Hex(bytes), crc32: crc32(bytes), size: bytes.length } };
});

/** A host whose one pack holds every side; the pack's directory order puts other files between. */
async function packHost(): Promise<MemoryHost> {
  const pack = zipBuild([{ name: "Readme.txt", data: utf8Encode("a pack") }, ...SIDES.map(({ stored, bytes }) => ({ name: stored, data: bytes }))]);
  const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: pack } } });
  const provider: SetSource = {
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      return [{ identifier: SET, publicDate: "2020-01-01", filesCount: 1 }];
    },
    async files() {
      return [{ name: ZIP, size: pack.length }];
    },
    async members() {
      return SIDES.map(({ stored, part }) => ({ name: stored, size: part.size, crc32: part.crc32 }));
    },
  };
  for (let call = 0; call < 5; call += 1) {
    const step = await advanceSetIndex(host, "videopac", { provider, blobs: new BlobStore(host, LIBRARY_KEY), label: "Videopac", deadlineAt: Number.POSITIVE_INFINITY });
    if (step.state === "complete") break;
  }
  host.requests.length = 0;
  host.fetchManyCalls = 0;
  configure({ host });
  return host;
}

async function prepare(files: Array<(typeof SIDES)[number]["part"]>, continuation?: unknown) {
  // Part 0 is the ZIP's opening header, which stands for the whole download (`zipRun` 0).
  const parts = [{ size: 30, zip: 0 }, ...files];
  const body = { item: { title: TITLE, hints: { platformSlug: "videopac", zipName: TITLE, parts } }, partIndex: 0, ...(continuation === undefined ? {} : { continuation }) };
  return bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body })) as { done?: boolean; progress: string; continuation?: unknown };
}

const held = async (host: MemoryHost, sha1: string): Promise<boolean> => (await checkVerified(host, sha1)).blob !== null;

describe("a set whose files one pack holds", () => {
  it("is prepared in one call, the directory read once and the members together", async () => {
    const host = await packHost();
    const answer = await prepare(SIDES.map(({ part }) => part));
    assert.equal(answer.done, true, JSON.stringify(answer));
    for (const { part } of SIDES) assert.ok(await held(host, part.sha1), part.rom);
    assert.equal(host.fetchManyCalls, 1, "one batch");
    assert.equal(host.cached.filter((request) => request.url === ZIP_URL).length, 0, "no member fetched alone");
  });

  it("never accepts bytes that are not the catalogue's file", async () => {
    const host = await packHost();
    const wrong = { ...SIDES[1]!.part, sha1: "f".repeat(40) };
    await prepare([SIDES[0]!.part, wrong, SIDES[2]!.part]);
    assert.ok(await held(host, SIDES[0]!.part.sha1));
    assert.equal(await held(host, wrong.sha1), false);
  });

  it("falls back to one file at a time when the batch fails", async () => {
    const host = await packHost();
    host.http.fetchMany = async (requests) => requests.map(() => ({ error: { code: "fetch_failed", message: "no" } }));
    let answer = await prepare(SIDES.map(({ part }) => part));
    assert.notEqual(answer.done, true, "one file a call, as before");
    for (let call = 0; call < 5 && answer.done !== true; call += 1) answer = await prepare(SIDES.map(({ part }) => part), answer.continuation);
    for (const { part } of SIDES) assert.ok(await held(host, part.sha1), part.rom);
  });
});
