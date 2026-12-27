// Ether v0.4.2 refuses a playable source whose file name is an executable (`executableKindSource`,
// `internal/plugins/adapters/kindresolver.go:4855` at v0.4.2): DOS and Windows games, J2ME's
// `.jar`s. A play drops what Ether would refuse, and a game left with nothing waits for the job's
// verified download, which Ether opens by its blob (`sources/executable.ts`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { executableFile, executableTitle, refusedAsExecutable } from "../src/sources/executable.ts";
import { withoutExecutables, type PlayAnswer, type PlayRequest } from "../src/intake/play.ts";
import type { PlayableSource } from "../src/sources/verify.ts";

const base = { id: "x", origin: "verified", mime: "application/octet-stream" } as const;

describe("Ether's executable names", () => {
  it("reads a file name ending in an executable extension as one, decorations and all", () => {
    for (const name of ["Doom (1993).exe", "GAME.COM", "Snake.jar", "setup.msi", "run.bat [!]", "Game.exe.001"]) {
      assert.ok(executableFile(name), name);
    }
    for (const name of ["Tetris (World).gb", "Doom.zip", "disc.iso", "jar", "Game.exe.txt"]) assert.ok(!executableFile(name), name);
  });

  it("reads a label as one only for an unambiguous extension at its end", () => {
    assert.ok(executableTitle("archive.org/doom/DOOM.EXE"));
    assert.ok(!executableTitle("archive.org/j2me/Snake.jar"), "a bare .jar ends many titles");
    assert.ok(!executableTitle("archive.org/doom/DOOM.EXE (verified by sha1)"));
  });

  it("refuses what Ether refuses and keeps the plugin's own verified blob", () => {
    const range: PlayableSource = { ...base, pattern: "range", url: "https://archive.org/download/j2me/Snake%20II.jar", label: "archive.org/j2me (verified by the provider's sha1)" };
    const member: PlayableSource = { ...base, pattern: "container", label: "a member", container: { volumes: [{ url: "https://archive.org/download/x/y.zip", size: 9 }], member: "DOOM.EXE" } };
    const release: PlayableSource = { ...base, pattern: "release", label: "Minerva", release: { file: "Windows/Cave Story.exe" } as PlayableSource["release"] };
    const blob: PlayableSource = { ...base, pattern: "download", blobRef: "blob:abc", size: 9, label: "archive.org/j2me/Snake II.jar (verified by downloading it)" };
    const zip: PlayableSource = { ...base, pattern: "range", url: "https://archive.org/download/dos/Doom.zip" };
    assert.deepEqual([range, member, release, blob, zip].map(refusedAsExecutable), [true, true, true, false, false]);
  });

  it("reads volume and password tags after the extension, as Ether's `executableTail` does", () => {
    for (const name of ["Game.exe password=abc", "Game.exe.passworded", "Game.exe (passworded)", "Game.exe [pwd hunter2]", "Game.exe {{secret}}", "Game.exe.part01"]) {
      assert.ok(executableFile(name), name);
      assert.ok(executableTitle(name), name);
    }
  });

  it("counts a label's `.com`, `.js` or `.jar` only after a media extension", () => {
    for (const name of ["Movie.mkv.com", "Movie.mp4.js", "Pack.zip.jar"]) assert.ok(executableTitle(name), name);
    for (const name of ["Snake.jar", "example.com", "Pack.zip.exe.jar"]) assert.ok(!executableTitle(name), name);
  });

  describe("a release, by the release Ether builds from it (`releaseFromSource`)", () => {
    const release = (over: Partial<PlayableSource>, hint: NonNullable<PlayableSource["release"]>): PlayableSource => ({
      ...base,
      pattern: "release",
      release: { magnet: "magnet:?xt=urn:btih:abc", ...hint },
      ...over,
    });
    const member = (name: string): Pick<PlayableSource, "container"> => ({ container: { format: "", volumes: [], member: name } });

    it("refuses an executable member of the selected file, as Minerva names one", () => {
      assert.ok(refusedAsExecutable(release({ label: "Windows/Game.zip", ...member("Game/Setup.exe") }, { file: "Windows/Game.zip" })));
      assert.ok(refusedAsExecutable(release({ label: "Redump/PC/Doom.zip", ...member("DOOM.EXE") }, { file: "Redump/PC/Doom.zip" })));
      assert.ok(!refusedAsExecutable(release({ ...member("Tetris (World).gb") }, { file: "Tetris.zip" })));
    });

    it("reads no member of a video, nor the container's when `fileHint` stands in for it", () => {
      assert.ok(!refusedAsExecutable(release({ mime: "video/mp4", ...member("Setup.exe") }, { file: "Movie.zip" })));
      assert.ok(!refusedAsExecutable(release({ ...member("Setup.exe") }, { fileHint: "Game.zip" })));
      assert.ok(refusedAsExecutable(release({}, { fileHint: "Game/Setup.exe" })));
    });

    it("reads the candidate's title in place of the label, and the candidate's file", () => {
      assert.ok(refusedAsExecutable(release({ label: "Doom" }, { candidate: { title: "Doom.exe" } })));
      assert.ok(!refusedAsExecutable(release({ label: "DOOM.EXE" }, { candidate: { title: "Doom" } })));
      assert.ok(refusedAsExecutable(release({ label: "DOOM.EXE" }, {})));
      assert.ok(refusedAsExecutable(release({}, { candidate: { file: "Doom/DOOM.EXE" } })));
    });

    it("is read as any other source when it carries no release", () => {
      assert.ok(refusedAsExecutable({ ...base, pattern: "release", url: "https://example.org/DOOM.EXE" }));
    });
  });
});

describe("a play's answer", () => {
  const request: PlayRequest = {
    title: "Snake II",
    hints: { platformSlug: "j2me", parts: [{ rom: "Snake II.jar" }], partCount: 1, files: [] } as unknown as PlayRequest["hints"],
  };
  const range: PlayableSource = { ...base, pattern: "range", url: "https://archive.org/download/j2me/Snake%20II.jar" };
  const blob: PlayableSource = { ...base, pattern: "download", blobRef: "blob:abc", size: 9 };

  it("drops a source Ether would refuse and keeps the rest", () => {
    const answer: PlayAnswer = { kind: "settled", sources: [range, blob], reasons: [] };
    assert.deepEqual(withoutExecutables(answer, request, true), { kind: "settled", sources: [blob], reasons: [] });
  });

  it("waits for the job's download when nothing Ether would open is left", () => {
    const answer = withoutExecutables({ kind: "settled", sources: [range], reasons: ["found by digest"] }, request, true);
    assert.equal(answer.kind, "pending");
    assert.deepEqual(answer.sources, []);
    if (answer.kind !== "pending") return;
    assert.equal(answer.wait, "download");
    assert.equal(answer.platformSlug, "j2me");
    assert.equal(answer.item, "Snake II");
    assert.match(answer.reasons[answer.reasons.length - 1]!, /executable/);
  });

  it("refuses, with the reason, a file the job may not download either", () => {
    const answer = withoutExecutables({ kind: "settled", sources: [range], reasons: [] }, request, false);
    assert.equal(answer.kind, "settled");
    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons[answer.reasons.length - 1]!, /download limit/);
  });

  it("is unchanged when Ether opens every source, or there were none", () => {
    const none: PlayAnswer = { kind: "settled", sources: [], reasons: ["nothing"] };
    assert.equal(withoutExecutables(none, request, true), none);
    const pending: PlayAnswer = { kind: "pending", wait: "index", sources: [range], platformSlug: "j2me", item: "Snake II", reasons: [] };
    assert.deepEqual(withoutExecutables(pending, request, true), { ...pending, sources: [] });
  });
});
