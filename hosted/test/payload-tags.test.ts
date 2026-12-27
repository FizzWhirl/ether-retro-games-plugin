// RomM's `tags`: the release tags a client filters by (Argosy's "Exclude Beta/Prototype/Demo/Hacks/
// Unlicensed" sync filters read them, `RomMSyncFilter.VariantTags`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { languagesIn, tagsIn } from "../src/romm/payload.ts";

describe("a title's release tags", () => {
  it("are every tag but its regions, languages and revision", () => {
    assert.deepEqual(tagsIn("Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2)"), []);
    assert.deepEqual(tagsIn("Vegas Stakes (USA) (Beta)"), ["Beta"]);
    assert.deepEqual(tagsIn("Pit Fighter (USA) (Proto)"), ["Proto"]);
    assert.deepEqual(tagsIn("Mike Tyson Boxing (USA) (En,Fr,De,Es,It)"), []);
    assert.deepEqual(tagsIn("Trogdor! (World) (v3.1) (Aftermarket) (Unl)"), ["Aftermarket", "Unl"]);
    assert.deepEqual(tagsIn("Dejiko no Mahjong Party (Japan) (Rev 1) (Proto)"), ["Proto"]);
    assert.deepEqual(tagsIn("Golden Sun - The Lost Age (Virtual Console)"), ["Virtual Console"]);
  });
});

describe("a title's languages", () => {
  it("are the ones its language group names, by RomM's names", () => {
    assert.deepEqual(languagesIn("Mike Tyson Boxing (USA) (En,Fr,De,Es,It)"), ["English", "French", "German", "Spanish", "Italian"]);
    assert.deepEqual(languagesIn("Tetris (World)"), []);
    assert.deepEqual(languagesIn("Pokemon (Brazil) (Pt-BR) (Japanese)"), ["Japanese"]);
    assert.deepEqual(languagesIn("Game (Europe) (En,En)"), ["English"]);
  });
});
