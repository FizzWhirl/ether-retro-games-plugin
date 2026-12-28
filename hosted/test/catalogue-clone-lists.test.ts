// The commit of retool's clone lists a catalogue build names (ADR-0124, `scripts/catalogue-clone-lists.ts`).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { countsOf, faults, listsAt } from "../scripts/catalogue-clone-lists.ts";
import { CLONE_LISTS, SUPPORTED_LISTS } from "../src/sources/clonelists.ts";

const counts = (groups: number, languages = 1000, supported = 500) => ({ groups, languages, supported });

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

  it("reads a platform's lists from a copy of the repository as an install does, and throws for one it lacks", () => {
    const dir = mkdtempSync(join(tmpdir(), "clone-lists-test-"));
    const write = (folder: string, name: string, value: unknown) => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, `${name}.json`), JSON.stringify(value));
    };
    write("clonelists", CLONE_LISTS.snes!, { variants: [{ group: "A", titles: [{ searchTerm: "A" }, { searchTerm: "B" }] }] });
    write("metadata", CLONE_LISTS.snes!, { "A (Japan)": { languages: ["Ja"] } });
    write("retroachievements", SUPPORTED_LISTS.snes![0]!, { retroachievements: [{ name: "A (USA)", sha1: "a".repeat(40) }] });
    assert.deepEqual(countsOf(listsAt(dir, "snes")), counts(1, 1, 2));
    assert.throws(() => listsAt(dir, "gb"), /must be an object/);
  });
});
