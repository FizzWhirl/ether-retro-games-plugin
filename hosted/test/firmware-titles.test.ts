// A console's own software is left out of its games (`intake/firmware.ts`). Names from the published
// catalogue, 2026-11-25.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isFirmware } from "../src/intake/firmware.ts";

describe("a console's firmware", () => {
  it("is not one of its games", () => {
    for (const title of [
      "Sony PlayStation 2 SCPH-39001 System ROM v5.0-01.60 (USA)",
      "NEC PC-8801MC BIOS (1989)(NEC)[N88 BASIC ROM]",
      "Kernal 901439-16 BASIC3",
      "Sega CD Model 2 BIOS v2.11x (USA)",
      "[BIOS] Nintendo DS ARM9 Boot ROM",
      "PSP Firmware v2.00",
      "[BIOS] PS3 System Software Update",
      "Sharp X1 8x8 Font ROM",
      "Toshiba Kanji ROM Cartridge HX-M200 (Japan)",
      "Nintendo Game Boy Pocket Boot ROM (World)",
    ]) assert.equal(isFirmware(title), true, title);
  });

  it("is not confused with software a player runs on it", () => {
    for (const title of [
      "Diagnostic Test Cartridge 2.6P (PAL)",
      "C64/C128/C128D Diagnostic Dead Test (rev 781220)",
      "Simple BIOS (World) (Demo) (Aftermarket) (Unl)",
      "Harmony Bios Updater",
      "Bleem! Bios vB5.1",
      "Super Mario Bros. (World)",
      "Biosphere (Europe)",
    ]) assert.equal(isFirmware(title), false, title);
  });
});
