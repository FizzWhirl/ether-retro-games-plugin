// The gate's check that no settings key or kept record is dropped with nothing reading it (ADR-0112).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { keptProblems, settingsKeys } from "../scripts/check-kept.ts";

const CODE = `const KEY = "save:v3:record:"; read("oldName");`;

describe("the check on what an upgrade keeps", () => {
  it("passes when the list, the settings and the code agree", () => {
    assert.deepEqual(keptProblems("# why\nsetting name\nkv save:v3\n", ["name"], CODE), []);
  });

  it("refuses a setting or a record that is gone, and a new one that is not listed", () => {
    assert.match(keptProblems("setting name\nkv save:v3", [], CODE).join(), /setting name is gone/);
    assert.match(keptProblems("setting name\nkv save:v3\nkv state:v3", ["name"], CODE).join(), /kv state:v3 is gone/);
    assert.match(keptProblems("kv save:v3", ["name"], CODE).join(), /setting name is not in kept-keys/);
    assert.match(keptProblems("setting name", ["name"], CODE).join(), /kv save:v3 is not in kept-keys/);
  });

  it("allows a replacement only while the old key is still read", () => {
    const list = (old: string) => `setting ${old} -> name\nkv save:v3`;
    assert.deepEqual(keptProblems(list("oldName"), ["name"], CODE), []);
    assert.match(keptProblems(list("older"), ["name"], CODE).join(), /nothing reads the old one/);
    assert.match(keptProblems("setting name\nkv save:v2 -> save:v3", ["name"], CODE).join(), /save:v2 was replaced by save:v3/);
  });

  it("reads every field's key out of the schema's groups", () => {
    assert.deepEqual(settingsKeys({ groups: [{ id: "a", fields: [{ key: "x", kind: "toggle", visibleWhen: { key: "y" } }], groups: [{ fields: [{ key: "z", kind: "text" }] }] }] }), ["z", "x"].reverse());
  });
});
