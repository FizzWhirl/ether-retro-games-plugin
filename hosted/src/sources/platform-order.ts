// The order platforms are imported, published and indexed in: the consoles most people own first.
//
// A Build takes a while, and what is listed first is what an owner can play first. The rule is units
// sold, one public fact with no judgement in it; every other platform follows in its pinned order.
// Maintenance and the Build both take their platforms from `ingestable`, the only caller of `bestSellingFirst`.

/**
 * The best-selling consoles and handhelds, most sold first (a family's models together): each that sold
 * more than about five million. Also the "main platforms" of the Essential collections (`settings.ts`).
 */
export const BEST_SELLING_PLATFORMS: readonly string[] = [
  "ps2",
  "nds",
  "gb",
  "gbc",
  "psx",
  "wii",
  "ps3",
  "gba",
  "psp",
  "3ds",
  "nes",
  "snes",
  "n64",
  "genesis",
  "atari2600",
  "xbox",
  "ngc",
  "wiiu",
  "sms",
  "gamegear",
  "saturn",
  "dc",
  "tg16",
];

/** `platforms`, the best-selling first; the rest keep their order. */
export function bestSellingFirst<T extends { slug: string }>(platforms: readonly T[]): T[] {
  const rank = (platform: T): number => {
    const at = BEST_SELLING_PLATFORMS.indexOf(platform.slug);
    return at < 0 ? BEST_SELLING_PLATFORMS.length : at;
  };
  return [...platforms].sort((a, b) => rank(a) - rank(b));
}
