// A console's own software is not one of its games (publish, beside 1G1R).
//
// The DATs file firmware beside the games: Redump's and TOSEC's BIOS dumps, No-Intro's `[BIOS]` boot
// ROMs, Commodore's Kernal ROMs, Sony's system software updates. Published, each was a "game" in
// Argosy's library that a player could download and could not play. Measured over the published
// catalogue (2026-11-25): 344 titles matched a firmware-like word, and 299 of them are firmware (PS2
// 79 system ROMs, PC-8801 45 BIOS ROMs, about 60 Kernal ROMs on PET, C128 and VIC-20, the disc
// consoles' BIOSes, PSP and PS3 firmware).
//
// **Left out at publish, not at ingest**, as 1G1R is: the record stays, so the plugin's BIOS handling
// (`sources/firmware.ts`) and a later change of rule lose nothing. **Diagnostic cartridges and disks are
// kept**: they are software a player runs on the console, and the other 45 matches were those, an
// updater, or homebrew with "BIOS" in its name.

/** Bumped when the rule changes, so every platform is published again under it. */
export const FIRMWARE_RULE_REVISION = 1;

const FIRMWARE =
  /^\[BIOS\]|\bBIOS\b|\b(?:System|Boot|IPL|Font|Kanji|Character)\s+ROM\b|^Kernal(?:part)?\b|\bFirmware\b|System Software Update/i;

/** Software that names "BIOS" or a ROM and is still something a player runs. */
const NOT_FIRMWARE = /Diagnos|Bleem|Simple BIOS|Updater|Jiko Shindan/i;

/** Whether a title is the console's own software rather than a game for it. */
export function isFirmware(title: string): boolean {
  return FIRMWARE.test(title) && !NOT_FIRMWARE.test(title);
}
