// The listed copy's two serving rules (ADR-0070, #5) and the one title rule every caller decides by.
// The decision itself is driven end to end in `trusted.test.ts` and `minerva-whole.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { servesCopy, servesWhole, type ListedCopy, type QuickerArchive } from "../src/intake/listed-copy.ts";
import { JOB_LABEL_BYTES, jobLabel, requestTitle } from "../src/intake/request.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import type { TrustedCopy } from "../src/sources/trusted.ts";

const ARCHIVE: QuickerArchive = {
  identifier: "GameCube-Set",
  name: "Folder/Game (USA).zip",
  url: "https://archive.org/download/GameCube-Set/Folder/Game%20(USA).zip",
  size: 100,
  proven: null,
  debrid: null,
};
const QUICKER: ListedCopy = { kind: "quicker", archive: ARCHIVE };
const copy = (origin: string, name: string): TrustedCopy => ({ blob: "blob:x", size: 1, name, mime: "application/zip", origin, at: "2026-12-02T00:00:00Z" });

describe("a remembered trusted copy", () => {
  it("answers a game listed as its archive only when it came from that archive, whole or as a member", () => {
    assert.equal(servesCopy(QUICKER, copy("GameCube-Set/Folder/Game (USA).zip", "Game (USA).zip"), "Game (USA).iso"), true);
    assert.equal(servesCopy(QUICKER, copy("GameCube-Set/Folder/Game (USA).zip (Game (USA).rvz inside)", "Game (USA).zip"), "Game (USA).iso"), true);
    assert.equal(servesCopy(QUICKER, copy("Other-Set/Game (USA).zip", "Game (USA).zip"), "Game (USA).iso"), false);
  });

  it("never answers a game listed as its proven file", () => {
    assert.equal(servesCopy({ kind: "proven" }, copy("GameCube-Set/Folder/Game (USA).zip", "Game (USA).iso"), "Game (USA).iso"), false);
  });

  it("answers a game listed as the catalogue's file only in that file's format (#5)", () => {
    for (const listed of [{ kind: "unproven" }, { kind: "debrid", copy: {} }] as ListedCopy[]) {
      assert.equal(servesCopy(listed, copy("Set/Game (USA).zip", "Game (USA).iso"), "Game (USA).iso"), true, listed.kind);
      assert.equal(servesCopy(listed, copy("Set/Game (USA).zip", "Game (USA).zip"), "Game (USA).iso"), false, listed.kind);
    }
  });
});

describe("an archive served whole", () => {
  it("is only the archive the decision lists", () => {
    assert.equal(servesWhole(QUICKER, { identifier: "GameCube-Set", name: "Folder/Game (USA).zip" }), true);
    assert.equal(servesWhole(QUICKER, { identifier: "GameCube-Set", name: "Folder/Game (Japan).zip" }), false);
    assert.equal(servesWhole({ kind: "proven" }, { identifier: "GameCube-Set", name: "Folder/Game (USA).zip" }), false);
    assert.equal(servesWhole({ kind: "unproven" }, { identifier: "GameCube-Set", name: "Folder/Game (USA).zip" }), false);
  });
});

describe("the title a request names", () => {
  it("is the item's title, then the request's own, then the sort titles", () => {
    assert.equal(requestTitle({ item: { title: "Item", sortTitle: "Sort" }, title: "Flat", sortTitle: "Flat sort" }), "Item");
    assert.equal(requestTitle({ item: { sortTitle: "Sort" }, title: "Flat", sortTitle: "Flat sort" }), "Flat");
    assert.equal(requestTitle({ item: { sortTitle: "Sort" }, sortTitle: "Flat sort" }), "Sort");
    assert.equal(requestTitle({ sortTitle: "Flat sort" }), "Flat sort");
    assert.equal(requestTitle({ item: { title: "  " } }), "", "a blank title is no title");
  });
});

describe("a pending job's label", () => {
  it("is the text, on one line", () => {
    assert.equal(jobLabel("  Downloading   Game (USA)\n to play "), "Downloading Game (USA) to play");
  });

  it("is cut at a character to fit Ether's limit, which drops a longer label whole", () => {
    const long = `Downloading ${"ゲーム".repeat(400)} to play`;
    const label = jobLabel(long);
    assert.ok(utf8Encode(label).length <= JOB_LABEL_BYTES, `${utf8Encode(label).length} bytes`);
    assert.ok(utf8Encode(label).length > JOB_LABEL_BYTES - 4, "as much as fits");
    assert.ok(label.endsWith("…"));
    assert.ok(!label.includes("\uFFFD"), "no character split");
  });
});
