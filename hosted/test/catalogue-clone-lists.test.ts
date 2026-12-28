// The commit of retool's clone lists a catalogue build names (ADR-0124, `scripts/catalogue-clone-lists.ts`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { countsOf, faults, listsAt } from "../scripts/catalogue-clone-lists.ts";
import { CLONE_LIST_SOURCE, CLONE_LISTS, SUPPORTED_LISTS } from "../src/sources/clonelists.ts";
import type { PrebuiltIndex } from "../src/sources/prebuilt.ts";

const counts = (groups: number, languages = 1000, supported = 500) => ({ groups, languages, supported });
const root = mkdtempSync(join(tmpdir(), "clone-lists-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A copy of retool's repository holding one platform's lists. */
function repository(name: string, groups: number, slug = "snes"): string {
  const dir = join(root, name, "repo");
  const write = (folder: string, file: string, value: unknown): void => {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, `${file}.json`), JSON.stringify(value));
  };
  const variants = Array.from({ length: groups }, (_, at) => ({ group: `A${at}`, titles: [{ searchTerm: `A${at}` }, { searchTerm: `B${at}` }] }));
  write("clonelists", CLONE_LISTS[slug]!, { variants });
  write("metadata", CLONE_LISTS[slug]!, { "A (Japan)": { languages: ["Ja"] } });
  write("retroachievements", SUPPORTED_LISTS[slug]![0]!, { retroachievements: [{ name: "A (USA)", sha1: "a".repeat(40) }] });
  return dir;
}

describe("whether newer clone lists are taken", () => {
  it("takes a few corrections and any growth", () => {
    assert.deepEqual(faults(counts(400), counts(390), 2000, 40), []);
    assert.deepEqual(faults(counts(400), counts(900, 5000, 900), 2000, 0), []);
    assert.deepEqual(faults(counts(10), counts(5), 40, 20), [], "a small platform moves a lot by a little");
  });

  it("refuses lists that shrank, a part that is gone, or many other choices", () => {
    assert.deepEqual(faults(counts(400), counts(300), 2000, 0), ["groups 400 to 300"]);
    assert.deepEqual(faults(counts(400, 1000, 12), counts(400, 1000, 0), 2000, 0), ["supported 12 to 0"]);
    assert.deepEqual(faults(counts(400), counts(400), 2000, 101), ["101 of 2000 chosen releases change"]);
  });

  it("reads a platform's lists from a copy of the repository, and throws for one it lacks", () => {
    const dir = repository("read", 1);
    assert.deepEqual(countsOf(listsAt(dir, "snes")), counts(1, 1, 2));
    assert.throws(() => listsAt(dir, "gb"), /must be an object/);
  });
});

describe("the commit a build names", () => {
  const [HELD, NEWEST] = ["1".repeat(40), "2".repeat(40)];
  const BUILT = "2026-12-28T00:00:00.000Z";
  let runs = 0;

  /** Run the script as the workflow does, with `gh` answering from two copies of the repository. */
  function build(options: { since?: string; held?: string; newest?: string; args?: string[] }): { index: PrebuiltIndex; notes: string } {
    const dir = join(root, `run-${(runs += 1)}`);
    for (const folder of ["bin", "previous", "new"]) mkdirSync(join(dir, folder), { recursive: true });
    const archive = (repo: string | undefined, ref: string): void => {
      if (repo !== undefined) execFileSync("tar", ["-czf", join(dir, `${ref}.tar.gz`), "-C", join(repo, ".."), "repo"]);
    };
    archive(options.held, HELD!);
    archive(options.newest, NEWEST!);
    writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\ncase "$2" in */commits/HEAD) echo ${NEWEST} ;; *) cat "${dir}/\${2##*/}.tar.gz" ;; esac\n`);
    chmodSync(join(dir, "bin", "gh"), 0o755);
    const index = { version: 3, builtAt: BUILT, platforms: { snes: {} } };
    writeFileSync(join(dir, "new", "catalogue.json"), JSON.stringify(index));
    if (options.since !== undefined) writeFileSync(join(dir, "previous", "catalogue.json"), JSON.stringify({ ...index, cloneLists: { ref: HELD, since: options.since } }));
    writeFileSync(join(dir, "guard.md"), "Before.\n");
    execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/catalogue-clone-lists.ts", import.meta.url)), join(dir, "previous"), join(dir, "new"), "--notes", join(dir, "guard.md"), ...(options.args ?? [])], {
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
      stdio: "pipe",
    });
    return { index: JSON.parse(readFileSync(join(dir, "new", "catalogue.json"), "utf8")) as PrebuiltIndex, notes: readFileSync(join(dir, "guard.md"), "utf8") };
  }
  const old = "2026-11-01T00:00:00.000Z";
  const refused = /^\*\*Clone lists not/m;

  it("is kept for four weeks, then the newest whose lists are sound", () => {
    const recent = "2026-12-14T00:00:00.000Z";
    assert.deepEqual(build({ since: recent }).index.cloneLists, { ref: HELD, since: recent });
    const { index, notes } = build({ since: old, held: repository("a", 40), newest: repository("b", 41) });
    assert.deepEqual(index.cloneLists, { ref: NEWEST, since: BUILT });
    assert.doesNotMatch(notes, refused);
    assert.match(notes, /^Before\./, "added to the notes, not in their place");
  });

  it("stays when the newer lists shrank, until they are accepted", () => {
    const lists = { since: old, held: repository("c", 400), newest: repository("d", 40) };
    const kept = build(lists);
    assert.deepEqual(kept.index.cloneLists, { ref: HELD, since: old }, "so the next build tries again");
    assert.match(kept.notes, refused);
    assert.match(kept.notes, /- snes: groups 400 to 40/);
    assert.equal(build({ ...lists, args: ["--accept"] }).index.cloneLists?.ref, NEWEST);
  });

  it("is never one whose list cannot be read, but a list only the held one lacks does not hold it back", () => {
    const other = repository("other", 40, "gb");
    const unreadable = build({ since: old, held: repository("e", 40), newest: other, args: ["--accept"] });
    assert.equal(unreadable.index.cloneLists?.ref, HELD);
    assert.match(unreadable.notes, refused);
    assert.equal(build({ since: old, held: other, newest: repository("f", 40) }).index.cloneLists?.ref, NEWEST);
  });

  it("stands when the lists cannot be asked for, and the build goes on", () => {
    const { index, notes } = build({ since: old });
    assert.deepEqual(index.cloneLists, { ref: HELD, since: old });
    assert.match(notes, /^\*\*Clone lists not checked/m);
  });

  it("is the plugin's own when the last build could not be read, and says so", () => {
    const { index, notes } = build({});
    assert.equal(index.cloneLists?.ref, CLONE_LIST_SOURCE.ref);
    assert.match(notes, refused);
  });
});
