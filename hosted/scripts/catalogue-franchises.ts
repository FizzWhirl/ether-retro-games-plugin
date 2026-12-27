// libretro's franchise lists, read by the catalogue build per platform (spec #11, ADR-0081): which of
// the platform's games belong to which series, what Argosy shows as "Browse by Series".
//
// The libretro database (pinned by `FRANCHISE_BASE`, CC-BY-SA-4.0) has `metadat/franchise/<system>.dat` for
// about fifty systems: `game ( comment "<name>" franchise "<series>" rom ( crc <CRC-32> ) )`. An install
// used to fetch each list and walk it in maintenance slices; the build reads it once, finds each entry's
// game by the first of its CRC-32s the catalogue holds (grouping, not identity, so no size is needed),
// and writes the platform's series into its metadata file (`metadataFranchises`).
import { resolvePlatform } from "../src/sources/platforms.ts";

export const FRANCHISE_BASE = "https://raw.githubusercontent.com/libretro/libretro-database/v1.22.1/metadat/franchise/";

/** One franchise list entry: a series and the CRC-32s of the game's files. */
export interface FranchiseEntry {
  series: string;
  crcs: string[];
}

/** The list's URL for a platform, or null when libretro names no system for it. */
export function franchiseUrl(slug: string): string | null {
  const name = resolvePlatform(slug)?.libretroName;
  return name ? FRANCHISE_BASE + encodeURIComponent(name) + ".dat" : null;
}

/** Every `game ( … )` block's series and CRC-32s; a block with either missing is left out. */
export function parseFranchiseDat(text: string): FranchiseEntry[] {
  const out: FranchiseEntry[] = [];
  for (const block of text.split(/\n\s*game\s*\(/).slice(1)) {
    const series = /\bfranchise\s+"((?:[^"\\]|\\.)*)"/.exec(block)?.[1]?.trim() ?? "";
    if (series === "") continue;
    const crcs: string[] = [];
    for (const match of block.matchAll(/\bcrc\s+([0-9A-Fa-f]{8})\b/g)) crcs.push(match[1]!.toLowerCase());
    if (crcs.length > 0) out.push({ series, crcs });
  }
  return out;
}

/**
 * The platform's series, `{series: game ids}`, from its list: each entry's game is the first of its
 * CRC-32s that `gameOf` finds. A series keeps its games in the list's order.
 */
export async function franchisesOf(text: string, gameOf: (crc32: string) => Promise<number | null>): Promise<Record<string, number[]>> {
  const groups: Record<string, number[]> = {};
  for (const entry of parseFranchiseDat(text)) {
    for (const crc of entry.crcs) {
      const id = await gameOf(crc);
      if (id === null) continue;
      const ids = (groups[entry.series] ??= []);
      if (!ids.includes(id)) ids.push(id);
      break;
    }
  }
  return groups;
}
