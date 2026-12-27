// Hasheous dumps read for their ids alone, on platforms whose games come from MAME or libretro rather
// than from Hasheous (owner, 2026-12-14: connect every source). Hasheous matched each member by
// checksum to IGDB, RetroAchievements and the rest, so a game here gets `ra_id`, `igdb_id` and IGDB's
// fields like any game on a Hasheous platform. Where Hasheous has two dumps for one system, both are
// read; the 144 MB "Sinclair ZX Spectrum" is left out for the build's time.
//
// Names as Hasheous lists them (https://hasheous.org/api/v1/Dumps/platforms, read 2026-12-14). PC-98
// and TVC's carts have none that fits.

const DUMPS: Record<string, string[]> = {
  arcade: ["Neo Geo", "SNK - Neo Geo"],
  atari2600: ["Atari 2600"],
  c16: ["Commodore 16"],
  // Matched by title and year, not checksum: no member holds a Total DOS Collection ZIP (`catalogue-build.ts`).
  dos: ["Microsoft DOS"],
  colecovision: ["ColecoVision"],
  "fairchild-channel-f": ["Fairchild Channel F"],
  fds: ["Family Computer Disk System", "Nintendo Famicom Disk System"],
  "g-and-w": ["Nintendo Game & Watch"],
  msx: ["MSX"],
  "pico-8": ["PICO-8"],
  satellaview: ["Nintendo Satellaview"],
  "sega-pico": ["Sega Pico"],
  "sufami-turbo": ["Nintendo Sufami Turbo"],
  "tic-80": ["TIC-80"],
  vectrex: ["Vectrex"],
  videopac: ["Videopac G7000", "Magnavox Odyssey 2"],
  "videopac-g7400": ["Philips - Videopac+"],
  "wonderswan-color": ["Bandai WonderSwan Color"],
  zx81: ["Sinclair - ZX 81", "Sinclair ZX81"],
  zxs: ["Sinclair - ZX Spectrum"],
};

/** The Hasheous dumps whose ids this platform's games take, besides its own source. */
export function hasheousIdDumps(slug: string): string[] {
  return (DUMPS[slug] ?? []).map((name) => `https://hasheous.org/api/v1/Dumps/platforms/${encodeURIComponent(name)}.zip`);
}
